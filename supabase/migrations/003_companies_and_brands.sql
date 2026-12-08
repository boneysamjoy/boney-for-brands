-- Company / brand structure. Preserves existing dashboards and brand-specific access.
-- Run once after 001 and 002. Does not add real brands or grant access automatically.
begin;
create table public.portal_companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check(length(trim(name)) between 1 and 200),
  name_key text generated always as (lower(btrim(name))) stored unique,
  created_at timestamptz not null default now()
);
alter table public.portal_companies enable row level security;
revoke all on public.portal_companies from anon,authenticated;
grant select,insert,update,delete on public.portal_companies to authenticated;
create policy admin_manage on public.portal_companies for all to authenticated
using ((select public.portal_is_admin())) with check ((select public.portal_is_admin()));

alter table public.portal_clients add column company_id uuid references public.portal_companies(id);
insert into public.portal_companies(name)
select min(coalesce(nullif(trim(business_name),''),trim(brand_name))) from public.portal_clients
group by lower(coalesce(nullif(trim(business_name),''),trim(brand_name)));
update public.portal_clients c set company_id=p.id from public.portal_companies p
where p.name_key=lower(coalesce(nullif(trim(c.business_name),''),trim(c.brand_name)));
alter table public.portal_clients alter column company_id set not null;
create index portal_clients_company on public.portal_clients(company_id);
create unique index portal_brand_name_per_company on public.portal_clients(company_id,lower(btrim(brand_name)));

-- Older saved drafts continue to save without knowing about company_id.
create function public.portal_assign_company() returns trigger language plpgsql security invoker set search_path='' as $$
declare company_name text;
begin
  if new.company_id is null then
    company_name:=coalesce(nullif(trim(new.business_name),''),trim(new.brand_name));
    insert into public.portal_companies(name) values(company_name) on conflict(name_key) do nothing;
    select id into strict new.company_id from public.portal_companies where name_key=lower(company_name);
  end if;
  if tg_op='UPDATE' and old.company_id is distinct from new.company_id then
    raise exception 'A brand cannot be moved between companies through the dashboard.';
  end if;
  select name into strict new.business_name from public.portal_companies where id=new.company_id;
  return new;
end;
$$;
create trigger portal_client_company before insert or update on public.portal_clients
for each row execute function public.portal_assign_company();

create table public.portal_company_members (
  company_id uuid not null references public.portal_companies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key(company_id,user_id)
);
create index portal_company_members_user on public.portal_company_members(user_id);
alter table public.portal_company_members enable row level security;
revoke all on public.portal_company_members from anon,authenticated;
grant select,insert,update,delete on public.portal_company_members to authenticated;
create policy admin_manage on public.portal_company_members for all to authenticated
using ((select public.portal_is_admin())) with check ((select public.portal_is_admin()));

create or replace function public.portal_can_read_client(target_client uuid) returns boolean
language sql stable security definer set search_path='' as $$
select exists(select 1 from public.portal_clients c where c.id=target_client and not c.archived and (
  exists(select 1 from public.portal_client_members m where m.client_id=c.id and m.user_id=auth.uid()) or
  exists(select 1 from public.portal_company_members m where m.company_id=c.company_id and m.user_id=auth.uid())
));
$$;

-- Only minimal brand labels are exposed before a first publication; no draft content.
create function public.portal_accessible_brands() returns table(id uuid,brand_name text,company_id uuid,company_name text)
language sql stable security definer set search_path='' as $$
select c.id,c.brand_name,c.company_id,p.name from public.portal_clients c
join public.portal_companies p on p.id=c.company_id
where not c.archived and public.portal_can_read_client(c.id) order by p.name,c.brand_name;
$$;

create function public.portal_create_company(company_name text,brand_names text[]) returns uuid
language plpgsql security invoker set search_path='' as $$
declare result uuid; brand text; cid uuid;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  if coalesce(length(trim(company_name)),0) not between 1 and 200 then raise exception 'Enter the company name.'; end if;
  if coalesce(array_length(brand_names,1),0) not between 1 and 25 then raise exception 'Add between 1 and 25 brands.'; end if;
  if exists(select 1 from unnest(brand_names) b where b is null or length(trim(b)) not between 1 and 200) then raise exception 'Enter a name for every brand.'; end if;
  if (select count(distinct lower(trim(b))) from unnest(brand_names) b)<>array_length(brand_names,1) then raise exception 'Brand names must be different.'; end if;
  if exists(select 1 from public.portal_companies where name_key=lower(trim(company_name))) then
    raise exception 'This company already exists. Open it and use Add brand.';
  end if;
  insert into public.portal_companies(name) values(trim(company_name)) returning id into result;
  foreach brand in array brand_names loop
    insert into public.portal_clients(company_id,brand_name,business_name) values(result,trim(brand),trim(company_name)) returning id into cid;
    insert into public.portal_engagements(client_id) values(cid);
  end loop;
  return result;
end;
$$;

create function public.portal_add_brand(target_company uuid,brand_name text) returns uuid
language plpgsql security invoker set search_path='' as $$
declare cid uuid; company_name text;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  select name into strict company_name from public.portal_companies where id=target_company;
  if coalesce(length(trim(brand_name)),0) not between 1 and 200 then raise exception 'Enter the brand name.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('company:'||target_company::text,0));
  if exists(select 1 from public.portal_clients c where c.company_id=target_company and lower(trim(c.brand_name))=lower(trim(portal_add_brand.brand_name))) then
    raise exception 'This brand already exists in this company.';
  end if;
  insert into public.portal_clients(company_id,brand_name,business_name) values(target_company,trim(brand_name),company_name) returning id into cid;
  insert into public.portal_engagements(client_id) values(cid);
  return cid;
end;
$$;

create function public.portal_grant_company_access(target_company uuid,target_email text) returns void
language plpgsql security definer set search_path='' as $$
declare target_user uuid;
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  if not exists(select 1 from public.portal_companies where id=target_company) then raise exception 'Company not found.'; end if;
  select id into target_user from auth.users where lower(email)=lower(trim(target_email)) and email_confirmed_at is not null;
  if target_user is null then raise exception 'Create and confirm this portal account in Supabase first.'; end if;
  if exists(select 1 from public.portal_admins where user_id=target_user) then raise exception 'This account already has administrator access.'; end if;
  insert into public.portal_company_members(company_id,user_id) values(target_company,target_user) on conflict do nothing;
end;
$$;
create function public.portal_revoke_company_access(target_company uuid,target_email text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not public.portal_is_admin() then raise exception 'Administrator access required.'; end if;
  delete from public.portal_company_members where company_id=target_company and user_id in(select id from auth.users where lower(email)=lower(trim(target_email)));
end;
$$;

revoke all on function public.portal_assign_company() from public,anon,authenticated;
revoke all on function public.portal_can_read_client(uuid) from public,anon;
revoke all on function public.portal_accessible_brands() from public,anon;
revoke all on function public.portal_create_company(text,text[]) from public,anon;
revoke all on function public.portal_add_brand(uuid,text) from public,anon;
revoke all on function public.portal_grant_company_access(uuid,text) from public,anon;
revoke all on function public.portal_revoke_company_access(uuid,text) from public,anon;
grant execute on function public.portal_can_read_client(uuid) to authenticated;
grant execute on function public.portal_accessible_brands() to authenticated;
grant execute on function public.portal_create_company(text,text[]) to authenticated;
grant execute on function public.portal_add_brand(uuid,text) to authenticated;
grant execute on function public.portal_grant_company_access(uuid,text) to authenticated;
grant execute on function public.portal_revoke_company_access(uuid,text) to authenticated;
commit;
