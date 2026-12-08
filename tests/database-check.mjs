// Run using an external disposable PGlite install, not the live Supabase project:
// PGLITE_MODULE=/absolute/path/to/pglite/dist/index.js node tests/database-check.mjs
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
await db.exec(`create role anon; create role authenticated; create schema auth;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;`);
for(const file of ['001_initial_schema.sql','002_dashboard_operations.sql','003_companies_and_brands.sql','20261208082727_monthly_advisory_sections.sql'])await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
const owner=randomUUID(),clientA=randomUUID(),clientB=randomUUID();
for(const [id,email] of [[owner,'owner@example.com'],[clientA,'a@example.com'],[clientB,'b@example.com']])await db.query('insert into auth.users values($1,$2,now())',[id,email]);
await db.query('insert into public.portal_admins(user_id) values($1)',[owner]);
async function asUser(id){await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role authenticated')}
async function query(sql,args=[]){return (await db.query(sql,args)).rows}
async function scalar(sql,args=[]){return Object.values((await query(sql,args))[0])[0]}
function draft(brand){return {client:{id:randomUUID(),brand_name:brand},engagement:{id:randomUUID(),revision:0,consultant_name:'Boney',consulting_role:'Consultant'},month:{id:randomUUID(),reporting_month:'2026-12-01',revision:0},ongoing_tasks:[{category:'Strategy',activity:'Brand guidance'}],additional_tasks:[],notes:'Initial notes',calendar_entries:[]}}
async function save(d){return scalar('select public.portal_save_dashboard($1::jsonb)',[JSON.stringify(d)])}
await asUser(owner);assert.equal(await scalar('select public.portal_is_admin()'),true);
let a=await save(draft('Client A')),b=await save(draft('Client B'));
await db.query('select public.portal_grant_client_access($1,$2)',[a.client.id,'a@example.com']);
await db.query('select public.portal_grant_client_access($1,$2)',[b.client.id,'b@example.com']);
a.advisory={focus:[{title:'Category leadership',why:'Build trust'}],recommendations:[{title:'Positioning',observation:'Unclear offer',recommendation:'Clarify the message',benefit:'Easier choice'}],attention:[{title:'Approve priority',details:'Confirm direction',owner:'Founder',due_date:'2026-12-20',status:'Awaiting input'}]};
a=await save(a);assert.equal(a.advisory.focus[0].title,'Category leadership');
const legacy=structuredClone(a);delete legacy.advisory;a=await save(legacy);assert.equal(a.advisory.attention[0].owner,'Founder');
const next=await scalar('select public.portal_load_dashboard($1,$2)',[a.engagement.id,'2027-01-01']);assert.equal(next.advisory.focus.length,0);assert.equal(b.advisory.focus.length,0);
for(const wrong of [{focus:'bad',recommendations:[],attention:[]},{focus:[{title:''}],recommendations:[],attention:[]},{focus:[],recommendations:[],attention:[{title:'Bad date',due_date:'2026-02-30'}]}]){const rejected=structuredClone(a);rejected.advisory=wrong;await assert.rejects(()=>save(rejected));}
await db.query('select public.portal_publish_month($1)',[a.month.id]);await db.query('select public.portal_publish_month($1)',[b.month.id]);
const stale=structuredClone(a);a.advisory.focus[0].why='Private new strategy';a.notes='Private changed note';a.client.brand_name='Private draft name';a=await save(a);
await assert.rejects(()=>save(stale),e=>e.code==='40001');
const invalid=structuredClone(a);invalid.client.brand_name='MUST ROLL BACK';invalid.calendar_entries=[{title:'Wrong month',activity_date:'2027-01-02'}];
await assert.rejects(()=>save(invalid),/reporting month/);
assert.equal(await scalar('select brand_name from public.portal_clients where id=$1',[a.client.id]),'Private draft name');
const valid=structuredClone(a);valid.calendar_entries=[{title:'Review',activity_date:'2026-12-15',start_time:'11:00',end_time:'12:00'},{title:'Office visit',activity_date:'2026-12-15'}];
valid.additional_tasks=[{activity:'Review',planned_date:'2026-12-18',status:'Planned'}];a=await save(valid);
assert.equal(a.calendar_entries.length,2);assert.equal(a.additional_tasks.length,1);
await asUser(clientA);assert.equal(await scalar('select public.portal_is_admin()'),false);
assert.equal((await query('select * from public.portal_clients')).length,0);
assert.equal((await query('select * from public.portal_notes')).length,0);
const visible=await query('select * from public.portal_publications');assert.equal(visible.length,1);assert.equal(visible[0].client_id,a.client.id);
assert.equal(visible[0].payload.advisory.focus[0].why,'Build trust');assert.equal(visible[0].payload.notes,'Initial notes');assert.equal(visible[0].payload.overview.client.brand_name,'Client A');
await assert.rejects(()=>db.query("insert into public.portal_clients(brand_name) values('unauthorised')"),/row-level security/);
await assert.rejects(()=>save(a),/Administrator access/);
await assert.rejects(()=>db.query('select public.portal_grant_client_access($1,$2)',[b.client.id,'a@example.com']),/Administrator access/);
await assert.rejects(()=>db.query('select public.portal_publish_month($1)',[a.month.id]),/Administrator access/);
await assert.rejects(()=>db.query('select * from public.portal_admins'),/permission denied/);
await asUser(clientB);assert.equal((await query('select * from public.portal_publications'))[0].client_id,b.client.id);
await asUser(owner);await db.query('select public.portal_publish_month($1)',[a.month.id]);
await asUser(clientA);assert.equal((await query('select payload from public.portal_publications'))[0].payload.notes,'Private changed note');
await asUser(owner);await db.query('select public.portal_revoke_client_access($1,$2)',[a.client.id,'a@example.com']);
await asUser(clientA);assert.equal((await query('select * from public.portal_publications')).length,0);
await asUser(owner);
const company=await scalar('select public.portal_create_company($1,$2)', ['Global Healthfit',['Neuherbs','MyShake']]);
await assert.rejects(()=>db.query('select public.portal_create_company($1,$2)',['Another',['Same',' same ']]),/different/);
assert.equal((await query('select * from public.portal_clients where company_id=$1',[company])).length,2);
const thirdBrand=await scalar('select public.portal_add_brand($1,$2)',[company,'Future Brand']);
await assert.rejects(()=>db.query('select public.portal_add_brand($1,$2)',[company,' myshake ']),/already exists/);
await db.query('select public.portal_grant_client_access($1,$2)',[thirdBrand,'a@example.com']);
await asUser(clientA);assert.equal((await query('select * from public.portal_accessible_brands()')).length,1);
await assert.rejects(()=>db.query('select public.portal_create_company($1,$2)',['Forbidden',['Brand']]),/Administrator/);
await assert.rejects(()=>db.query('select public.portal_grant_company_access($1,$2)',[company,'a@example.com']),/Administrator/);
await asUser(owner);await db.query('select public.portal_grant_company_access($1,$2)',[company,'a@example.com']);
const linked=await query('select c.id,e.id as engagement_id from public.portal_clients c join public.portal_engagements e on e.client_id=c.id where c.company_id=$1',[company]);
for(const brand of linked){let dashboard=await scalar('select public.portal_load_dashboard($1,$2)',[brand.engagement_id,'2026-12-01']);dashboard.notes='Published '+dashboard.client.brand_name;dashboard=await save(dashboard);await db.query('select public.portal_publish_month($1)',[dashboard.month.id]);}
await asUser(clientA);assert.equal((await query('select * from public.portal_accessible_brands()')).length,3);assert.equal((await query('select * from public.portal_publications')).length,3);
await asUser(clientB);assert.equal((await query('select * from public.portal_accessible_brands()')).length,1);assert.equal((await query('select * from public.portal_publications')).length,1);
await asUser(owner);await db.query('select public.portal_revoke_company_access($1,$2)',[company,'a@example.com']);
await asUser(clientA);assert.equal((await query('select * from public.portal_accessible_brands()')).length,1);assert.equal((await query('select * from public.portal_publications')).length,1);
await db.exec('reset role; set role anon');await assert.rejects(()=>db.query('select * from public.portal_publications'),/permission denied/);
await db.close();console.log('PASS: all four migrations; monthly advisory validation, legacy saves preserve advice, next-month isolation, private/published consultation snapshots; atomic saves and company creation; revisions; dates; calendar; private drafts; cross-client/company isolation; selected-brand and all-brand permissions; scoped revocation; anonymous denial.');
