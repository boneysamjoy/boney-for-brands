-- Apply AFTER 001_initial_schema.sql, in the Mumbai project only.
-- Transactional editing, draft loading, and explicitly confirmed client access.
begin;
alter table public.portal_engagements add column revision integer not null default 0;
alter table public.portal_months add column revision integer not null default 0;

create function public.portal_load_dashboard(target_engagement uuid, target_date date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare e public.portal_engagements; m public.portal_months; c public.portal_clients;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  if extract(day from target_date) <> 1 then raise exception 'Select a valid reporting month.'; end if;
  select * into strict e from public.portal_engagements where id=target_engagement;
  select * into strict c from public.portal_clients where id=e.client_id;
  select * into m from public.portal_months where engagement_id=e.id and reporting_month=target_date;
  return jsonb_build_object(
    'client',to_jsonb(c),'engagement',to_jsonb(e),
    'month',case when m.id is null then jsonb_build_object('id',gen_random_uuid(),'reporting_month',target_date,'revision',0) else to_jsonb(m) end,
    'ongoing_tasks',(select coalesce(jsonb_agg(to_jsonb(t) order by sort_order,id),'[]'::jsonb) from public.portal_ongoing_tasks t where engagement_id=e.id and active),
    'additional_tasks',(select coalesce(jsonb_agg(to_jsonb(t) order by sort_order,id),'[]'::jsonb) from public.portal_additional_tasks t where month_id=m.id),
    'notes',coalesce((select body from public.portal_notes where month_id=m.id),''),
    'calendar_entries',(select coalesce(jsonb_agg(to_jsonb(t) order by activity_date,start_time,id),'[]'::jsonb) from public.portal_calendar_entries t where month_id=m.id),
    'publication',(select jsonb_build_object('published_at',published_at,'engagement_revision',payload->'overview'->'engagement'->'revision','month_revision',payload->'month_revision') from public.portal_publications where month_id=m.id)
  );
end;
$$;

create function public.portal_save_dashboard(dashboard jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare c jsonb := dashboard->'client'; e jsonb := dashboard->'engagement'; m jsonb := dashboard->'month';
  cid uuid := (c->>'id')::uuid; eid uuid := (e->>'id')::uuid; mid uuid := (m->>'id')::uuid;
  reporting date := (m->>'reporting_month')::date; existing_e public.portal_engagements; existing_m public.portal_months;
  item jsonb; position integer;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  if cid is null or eid is null or mid is null or reporting is null or extract(day from reporting)<>1 then
    raise exception 'Dashboard identity and reporting month are required.';
  end if;
  if coalesce(length(trim(c->>'brand_name')),0)=0 then raise exception 'Enter a brand or client name.'; end if;
  if jsonb_typeof(dashboard->'ongoing_tasks') is distinct from 'array'
    or jsonb_typeof(dashboard->'additional_tasks') is distinct from 'array'
    or jsonb_typeof(dashboard->'calendar_entries') is distinct from 'array' then
    raise exception 'Task and calendar lists are required.';
  end if;
  if jsonb_array_length(dashboard->'ongoing_tasks')>300 or jsonb_array_length(dashboard->'additional_tasks')>300
    or jsonb_array_length(dashboard->'calendar_entries')>300 then raise exception 'Too many activities.'; end if;
  -- Serialize all writes to this client, then reject stale editors.
  perform pg_advisory_xact_lock(hashtextextended('portal:'||cid::text,0));
  select * into existing_e from public.portal_engagements where id=eid for update;
  if existing_e.id is not null and (existing_e.client_id<>cid or existing_e.revision<>coalesce((e->>'revision')::int,0)) then
    raise exception using errcode='40001',message='Engagement changed elsewhere. Reload before saving.';
  end if;
  if existing_e.id is null and exists(select 1 from public.portal_clients where id=cid) then
    raise exception 'Select the existing client engagement before saving.';
  end if;
  select * into existing_m from public.portal_months where id=mid for update;
  if existing_m.id is not null and (existing_m.engagement_id<>eid or existing_m.reporting_month<>reporting
    or existing_m.revision<>coalesce((m->>'revision')::int,0)) then
    raise exception using errcode='40001',message='Month changed elsewhere. Reload before saving.';
  end if;
  if existing_m.id is null and exists(select 1 from public.portal_months where engagement_id=eid and reporting_month=reporting) then
    raise exception using errcode='40001',message='This month already exists. Reload before saving.';
  end if;
  insert into public.portal_clients(id,brand_name,business_name,representative_name,representative_designation,contact_email)
  values(cid,trim(c->>'brand_name'),coalesce(c->>'business_name',''),coalesce(c->>'representative_name',''),coalesce(c->>'representative_designation',''),coalesce(c->>'contact_email',''))
  on conflict(id) do update set brand_name=excluded.brand_name,business_name=excluded.business_name,representative_name=excluded.representative_name,
    representative_designation=excluded.representative_designation,contact_email=excluded.contact_email;
  insert into public.portal_engagements(id,client_id,consultant_name,consulting_role,start_date,end_date,dedicated_days_per_month,working_hours_per_month,working_arrangement,working_days_and_timings,timezone,revision)
  values(eid,cid,coalesce(e->>'consultant_name',''),coalesce(e->>'consulting_role',''),nullif(e->>'start_date','')::date,nullif(e->>'end_date','')::date,
    nullif(e->>'dedicated_days_per_month','')::numeric,nullif(e->>'working_hours_per_month','')::numeric,coalesce(e->>'working_arrangement',''),coalesce(e->>'working_days_and_timings',''),'Asia/Kolkata',1)
  on conflict(id) do update set consultant_name=excluded.consultant_name,consulting_role=excluded.consulting_role,start_date=excluded.start_date,end_date=excluded.end_date,
    dedicated_days_per_month=excluded.dedicated_days_per_month,working_hours_per_month=excluded.working_hours_per_month,working_arrangement=excluded.working_arrangement,
    working_days_and_timings=excluded.working_days_and_timings,revision=public.portal_engagements.revision+1;
  insert into public.portal_months(id,engagement_id,reporting_month,revision) values(mid,eid,reporting,1)
  on conflict(id) do update set revision=public.portal_months.revision+1;
  delete from public.portal_ongoing_tasks where engagement_id=eid;
  position:=0;
  for item in select value from jsonb_array_elements(dashboard->'ongoing_tasks') loop
    insert into public.portal_ongoing_tasks(engagement_id,category,activity,sort_order) values(eid,coalesce(item->>'category','Other'),item->>'activity',position);
    position:=position+1;
  end loop;
  delete from public.portal_additional_tasks where month_id=mid;
  position:=0;
  for item in select value from jsonb_array_elements(dashboard->'additional_tasks') loop
    insert into public.portal_additional_tasks(month_id,activity,objective,consultant_involvement,optional_output,planned_date,status,remarks,sort_order)
    values(mid,item->>'activity',coalesce(item->>'objective',''),coalesce(item->>'consultant_involvement',''),coalesce(item->>'optional_output',''),nullif(item->>'planned_date','')::date,coalesce(item->>'status','Planned'),coalesce(item->>'remarks',''),position);
    position:=position+1;
  end loop;
  insert into public.portal_notes(month_id,body) values(mid,coalesce(dashboard->>'notes','')) on conflict(month_id) do update set body=excluded.body;
  delete from public.portal_calendar_entries where month_id=mid;
  for item in select value from jsonb_array_elements(dashboard->'calendar_entries') loop
    insert into public.portal_calendar_entries(month_id,activity_date,title,entry_type,start_time,end_time,location_or_mode,details)
    values(mid,(item->>'activity_date')::date,item->>'title',coalesce(item->>'entry_type','Other'),nullif(item->>'start_time','')::time,nullif(item->>'end_time','')::time,coalesce(item->>'location_or_mode',''),coalesce(item->>'details',''));
  end loop;
  return public.portal_load_dashboard(eid,reporting);
end;
$$;

-- Replaces publisher with a serialized, versioned snapshot of all five sections.
create or replace function public.portal_publish_month(target_month uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare bundle jsonb; m public.portal_months; e public.portal_engagements; c public.portal_clients; document jsonb;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  select * into strict m from public.portal_months where id=target_month;
  select * into strict e from public.portal_engagements where id=m.engagement_id;
  perform pg_advisory_xact_lock(hashtextextended('portal:'||e.client_id::text,0));
  select * into strict c from public.portal_clients where id=e.client_id;
  if c.archived then raise exception 'Cannot publish an archived client.'; end if;
  bundle:=public.portal_load_dashboard(e.id,m.reporting_month);
  document:=jsonb_build_object('overview',jsonb_build_object('client',bundle->'client','engagement',bundle->'engagement'),
    'ongoing_tasks',bundle->'ongoing_tasks','additional_tasks',bundle->'additional_tasks','notes',bundle->'notes','calendar_entries',bundle->'calendar_entries','month_revision',bundle->'month'->'revision');
  insert into public.portal_publications(month_id,client_id,reporting_month,payload,published_by)
  values(m.id,c.id,m.reporting_month,document,auth.uid())
  on conflict(month_id) do update set client_id=excluded.client_id,reporting_month=excluded.reporting_month,payload=excluded.payload,published_at=now(),published_by=excluded.published_by;
end;
$$;

-- Linking an EXISTING, confirmed account by email. No emails or invitations are sent.
-- No browser API can make another administrator.
create function public.portal_grant_client_access(target_client uuid,target_email text) returns void
language plpgsql security definer set search_path='' as $$
declare target_user uuid;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  if not exists(select 1 from public.portal_clients where id=target_client and not archived) then raise exception 'Client not found.'; end if;
  select id into target_user from auth.users where lower(email)=lower(trim(target_email)) and email_confirmed_at is not null;
  if target_user is null then raise exception 'Create and confirm this account in Supabase Authentication first, then link it here.'; end if;
  if exists(select 1 from public.portal_admins where user_id=target_user) then raise exception 'This account already has administrator access.'; end if;
  insert into public.portal_client_members(client_id,user_id) values(target_client,target_user) on conflict do nothing;
end;
$$;
create function public.portal_revoke_client_access(target_client uuid,target_email text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  delete from public.portal_client_members where client_id=target_client and user_id in(select id from auth.users where lower(email)=lower(trim(target_email)));
end;
$$;

revoke all on function public.portal_load_dashboard(uuid,date) from public,anon;
revoke all on function public.portal_save_dashboard(jsonb) from public,anon;
revoke all on function public.portal_publish_month(uuid) from public,anon;
revoke all on function public.portal_grant_client_access(uuid,text) from public,anon;
revoke all on function public.portal_revoke_client_access(uuid,text) from public,anon;
grant execute on function public.portal_load_dashboard(uuid,date) to authenticated;
grant execute on function public.portal_save_dashboard(jsonb) to authenticated;
grant execute on function public.portal_publish_month(uuid) to authenticated;
grant execute on function public.portal_grant_client_access(uuid,text) to authenticated;
grant execute on function public.portal_revoke_client_access(uuid,text) to authenticated;
commit;
