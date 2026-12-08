-- Monthly consultation sections use the existing month RLS and revision/atomic-save flow.
-- Old open tabs that omit advisory preserve the new content on save.
begin;
alter table public.portal_months add column advisory jsonb not null
  default '{"focus":[],"recommendations":[],"attention":[]}'::jsonb
  check (jsonb_typeof(advisory)='object');
create or replace function public.portal_load_dashboard(target_engagement uuid, target_date date)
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
    'advisory',coalesce(m.advisory,'{"focus":[],"recommendations":[],"attention":[]}'::jsonb),
    'additional_tasks',(select coalesce(jsonb_agg(to_jsonb(t) order by sort_order,id),'[]'::jsonb) from public.portal_additional_tasks t where month_id=m.id),
    'notes',coalesce((select body from public.portal_notes where month_id=m.id),''),
    'calendar_entries',(select coalesce(jsonb_agg(to_jsonb(t) order by activity_date,start_time,id),'[]'::jsonb) from public.portal_calendar_entries t where month_id=m.id),
    'publication',(select jsonb_build_object('published_at',published_at,'engagement_revision',payload->'overview'->'engagement'->'revision','month_revision',payload->'month_revision') from public.portal_publications where month_id=m.id)
  );
end;
$$;

create or replace function public.portal_save_dashboard(dashboard jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare c jsonb := dashboard->'client'; e jsonb := dashboard->'engagement'; m jsonb := dashboard->'month';
  cid uuid := (c->>'id')::uuid; eid uuid := (e->>'id')::uuid; mid uuid := (m->>'id')::uuid;
  reporting date := (m->>'reporting_month')::date; existing_e public.portal_engagements; existing_m public.portal_months;
  item jsonb; position integer; section_key text; field_key text; section_limit integer;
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
  if dashboard ? 'advisory' then
    if jsonb_typeof(dashboard->'advisory') is distinct from 'object' then raise exception 'Invalid monthly consultation sections.'; end if;
    foreach section_key in array array['focus','recommendations','attention'] loop
      section_limit:=case section_key when 'focus' then 10 when 'recommendations' then 30 else 50 end;
      if jsonb_typeof(dashboard->'advisory'->section_key) is distinct from 'array' then raise exception 'Consultation entries must be lists.'; end if;
      if jsonb_array_length(dashboard->'advisory'->section_key)>section_limit then raise exception 'Too many consultation entries.'; end if;
      for item in select value from jsonb_array_elements(dashboard->'advisory'->section_key) loop
        if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'title') is distinct from 'string' or length(trim(item->>'title'))=0 or length(item->>'title')>200 then raise exception 'Give each consultation entry a valid title.'; end if;
        foreach field_key in array case section_key when 'focus' then array['title','why'] when 'recommendations' then array['title','observation','recommendation','benefit'] else array['title','details','owner','due_date','status'] end loop
          if item ? field_key and (jsonb_typeof(item->field_key) is distinct from 'string' or length(item->>field_key)>case field_key when 'title' then 200 when 'owner' then 500 else 5000 end) then raise exception 'Invalid consultation text.'; end if;
        end loop;
        if section_key='attention' then
          if coalesce(item->>'status','') not in ('','Awaiting input','In discussion','Resolved') then raise exception 'Invalid request status.'; end if;
          if coalesce(item->>'due_date','')<>'' then
            if (item->>'due_date') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Invalid response date.'; end if;
            perform (item->>'due_date')::date;
          end if;
        end if;
      end loop;
    end loop;
  end if;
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
  insert into public.portal_months(id,engagement_id,reporting_month,revision,advisory)
  values(mid,eid,reporting,1,coalesce(dashboard->'advisory','{"focus":[],"recommendations":[],"attention":[]}'::jsonb))
  on conflict(id) do update set revision=public.portal_months.revision+1,
    advisory=case when dashboard ? 'advisory' then excluded.advisory else public.portal_months.advisory end;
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
    'advisory',bundle->'advisory','ongoing_tasks',bundle->'ongoing_tasks','additional_tasks',bundle->'additional_tasks','notes',bundle->'notes','calendar_entries',bundle->'calendar_entries','month_revision',bundle->'month'->'revision');
  insert into public.portal_publications(month_id,client_id,reporting_month,payload,published_by)
  values(m.id,c.id,m.reporting_month,document,auth.uid())
  on conflict(month_id) do update set client_id=excluded.client_id,reporting_month=excluded.reporting_month,payload=excluded.payload,published_at=now(),published_by=excluded.published_by;
end;
$$;

commit;
