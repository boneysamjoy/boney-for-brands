-- Boney for Brands: initial client portal schema.
-- Target: NEW Mumbai project murkhefdctuntiriyaak only.
-- Run once in Supabase SQL Editor. Entire migration is transactional.
-- No users, client records, invitations, or administrator privileges are created.
-- Bootstrap the verified owner account separately after login setup.
begin;

create table public.portal_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.portal_admins enable row level security;
revoke all on public.portal_admins from anon, authenticated;

create function public.portal_is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists(select 1 from public.portal_admins where user_id = auth.uid()); $$;
revoke all on function public.portal_is_admin() from public, anon;
grant execute on function public.portal_is_admin() to authenticated;

create table public.portal_clients (
  id uuid primary key default gen_random_uuid(),
  brand_name text not null check (length(trim(brand_name)) > 0),
  business_name text not null default '',
  representative_name text not null default '',
  representative_designation text not null default '',
  contact_email text not null default '',
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create table public.portal_client_members (
  client_id uuid not null references public.portal_clients(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (client_id, user_id)
);
create index portal_members_user on public.portal_client_members(user_id);

create function public.portal_can_read_client(target_client uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.portal_client_members m
    join public.portal_clients c on c.id = m.client_id
    where m.client_id = target_client and m.user_id = auth.uid() and not c.archived
  );
$$;
revoke all on function public.portal_can_read_client(uuid) from public, anon;
grant execute on function public.portal_can_read_client(uuid) to authenticated;

create table public.portal_engagements (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.portal_clients(id),
  consultant_name text not null default 'Boney Samuel Joy',
  consulting_role text not null default 'Brand Strategy & Communication Consultant',
  start_date date,
  end_date date,
  dedicated_days_per_month numeric(5,2) check (dedicated_days_per_month between 0 and 31),
  working_hours_per_month numeric(6,2) check (working_hours_per_month between 0 and 744),
  working_arrangement text not null default '',
  working_days_and_timings text not null default '',
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date)
);
create index portal_engagement_client on public.portal_engagements(client_id);
create table public.portal_ongoing_tasks (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null references public.portal_engagements(id) on delete cascade,
  category text not null,
  activity text not null check (length(trim(activity)) > 0),
  sort_order integer not null default 0,
  active boolean not null default true
);
create index portal_ongoing_engagement on public.portal_ongoing_tasks(engagement_id);
create table public.portal_months (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null references public.portal_engagements(id),
  reporting_month date not null check (extract(day from reporting_month) = 1),
  created_at timestamptz not null default now(),
  unique(engagement_id, reporting_month)
);
create table public.portal_additional_tasks (
  id uuid primary key default gen_random_uuid(),
  month_id uuid not null references public.portal_months(id) on delete cascade,
  activity text not null check (length(trim(activity)) > 0),
  objective text not null default '',
  consultant_involvement text not null default '',
  optional_output text not null default '',
  planned_date date,
  status text not null default 'Planned'
    check (status in ('Planned','In progress','Under review','Completed','On hold','Cancelled')),
  remarks text not null default '',
  sort_order integer not null default 0
);
create index portal_additional_month on public.portal_additional_tasks(month_id);
create table public.portal_notes (
  month_id uuid primary key references public.portal_months(id) on delete cascade,
  body text not null default ''
);
create table public.portal_calendar_entries (
  id uuid primary key default gen_random_uuid(),
  month_id uuid not null references public.portal_months(id) on delete cascade,
  activity_date date not null,
  title text not null check (length(trim(title)) > 0),
  entry_type text not null default 'Other'
    check (entry_type in ('Working day','Office visit','Consultation','Meeting','Review','Other')),
  start_time time,
  end_time time,
  location_or_mode text not null default '',
  details text not null default '',
  check (end_time is null or start_time is null or end_time >= start_time)
);
create index portal_calendar_month on public.portal_calendar_entries(month_id, activity_date);

-- Reject dates assigned to a different reporting month.
create function public.portal_validate_month_date() returns trigger
language plpgsql set search_path = '' as $$
declare month_start date; activity_day date;
begin
  select reporting_month into strict month_start from public.portal_months where id = new.month_id;
  if tg_table_name = 'portal_calendar_entries' then activity_day := new.activity_date;
  else activity_day := new.planned_date; end if;
  if activity_day is not null and date_trunc('month', activity_day)::date <> month_start then
    raise exception 'The activity date must be within its reporting month.';
  end if;
  return new;
end;
$$;
create trigger portal_calendar_date before insert or update on public.portal_calendar_entries
for each row execute function public.portal_validate_month_date();
create trigger portal_task_date before insert or update on public.portal_additional_tasks
for each row execute function public.portal_validate_month_date();
-- A populated month's identity is immutable; create another month instead.
create function public.portal_keep_month_identity() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.reporting_month <> old.reporting_month or new.engagement_id <> old.engagement_id then
    raise exception 'Create a new monthly record instead of changing its month or engagement.';
  end if;
  return new;
end;
$$;
create trigger portal_month_identity before update on public.portal_months
for each row execute function public.portal_keep_month_identity();

-- Published copies isolate clients from ongoing draft edits, including overview changes.
-- A client reads this table only, never the administrative working tables above.
create table public.portal_publications (
  month_id uuid primary key references public.portal_months(id) on delete cascade,
  client_id uuid not null references public.portal_clients(id),
  reporting_month date not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  published_at timestamptz not null default now(),
  published_by uuid not null references auth.users(id)
);
create index portal_publications_client on public.portal_publications(client_id, reporting_month);

-- Default-deny every table. Only verified administrators can edit working records.
do $$
declare table_name text;
begin
  foreach table_name in array array[
    'portal_clients','portal_client_members','portal_engagements','portal_ongoing_tasks',
    'portal_months','portal_additional_tasks','portal_notes','portal_calendar_entries','portal_publications'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from anon, authenticated', table_name);
    execute format('grant select, insert, update, delete on public.%I to authenticated', table_name);
    execute format('create policy admin_manage on public.%I for all to authenticated using ((select public.portal_is_admin())) with check ((select public.portal_is_admin()))', table_name);
  end loop;
end;
$$;
create policy client_read_publication on public.portal_publications for select to authenticated
using (public.portal_can_read_client(client_id));

-- Publish all five sections atomically. Future edits remain private until republished.
create function public.portal_publish_month(target_month uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare m public.portal_months; e public.portal_engagements; c public.portal_clients; document jsonb;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  select * into strict m from public.portal_months where id = target_month;
  select * into strict e from public.portal_engagements where id = m.engagement_id;
  select * into strict c from public.portal_clients where id = e.client_id;
  if c.archived then raise exception 'Cannot publish an archived client.'; end if;
  document := jsonb_build_object(
    'overview', jsonb_build_object('client', to_jsonb(c) - 'created_at', 'engagement', to_jsonb(e) - 'created_at'),
    'ongoing_tasks', (select coalesce(jsonb_agg(to_jsonb(t) order by t.sort_order, t.id), '[]'::jsonb) from public.portal_ongoing_tasks t where t.engagement_id=e.id and t.active),
    'additional_tasks', (select coalesce(jsonb_agg(to_jsonb(t) order by t.sort_order, t.id), '[]'::jsonb) from public.portal_additional_tasks t where t.month_id=m.id),
    'notes', (select coalesce((select body from public.portal_notes where month_id=m.id), '')),
    'calendar_entries', (select coalesce(jsonb_agg(to_jsonb(t) order by t.activity_date, t.start_time, t.id), '[]'::jsonb) from public.portal_calendar_entries t where t.month_id=m.id)
  );
  insert into public.portal_publications(month_id,client_id,reporting_month,payload,published_by)
  values(m.id,c.id,m.reporting_month,document,auth.uid())
  on conflict(month_id) do update set payload=excluded.payload, published_at=now(), published_by=excluded.published_by;
end;
$$;
revoke all on function public.portal_publish_month(uuid) from public, anon;
grant execute on function public.portal_publish_month(uuid) to authenticated;
-- Internal trigger functions are not callable through the Data API.
revoke all on function public.portal_validate_month_date() from public, anon, authenticated;
revoke all on function public.portal_keep_month_identity() from public, anon, authenticated;
commit;
