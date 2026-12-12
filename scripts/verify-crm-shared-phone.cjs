/* eslint-disable @typescript-eslint/no-require-imports -- Isolated verification runtime uses CommonJS. */
// Isolated PostgreSQL/WASM verification. Never connects to the live project.
const {
  PGlite,
} = require("../.crm-verification/node_modules/@electric-sql/pglite");
const fs = require("node:fs"),
  assert = require("node:assert/strict");
let db;
(async () => {
  db = new PGlite();
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;
create schema cron;create table cron.job(jobid bigint,jobname text);
create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
create function cron.unschedule(bigint) returns boolean language sql as $$select true$$;
create table auth.users(id uuid primary key);
insert into auth.users values
('00000000-0000-4000-8000-000000000001'),
('00000000-0000-4000-8000-000000000002'),
('00000000-0000-4000-8000-000000000003');
create schema storage;create table storage.objects(metadata jsonb);
insert into storage.objects(metadata) values ('{"size":100}'::jsonb), ('{"size":250}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table public.profiles(id uuid primary key,name text,role text,phone text,email text,gender text,blood_group text,emergency_contact text,manager_name text,photo_url text);
insert into profiles values('00000000-0000-4000-8000-000000000001','Admin','admin'),('00000000-0000-4000-8000-000000000002','Agent A','employee'),('00000000-0000-4000-8000-000000000003','Agent B','employee');
create table public.attendance(id uuid primary key default gen_random_uuid(),employee_id uuid references public.profiles(id),attendance_date date not null,status text not null,marked_by uuid references public.profiles(id));
grant select,insert on public.attendance to authenticated;
-- calendar_events is created by the documented manual setup SQL, outside the
-- versioned migration chain. Seed its pre-hardening PUBLIC policies so later
-- policy migrations are replayed against the same shape as production.
create table public.calendar_events(id uuid primary key default gen_random_uuid(),owner_id uuid not null references auth.users(id),event_date date not null,title text not null,kind text not null default 'note',notes text,created_at timestamptz not null default now());
alter table public.calendar_events enable row level security;
create policy calendar_events_select_own on public.calendar_events for select using(auth.uid()=owner_id);
create policy calendar_events_insert_own on public.calendar_events for insert with check(auth.uid()=owner_id);
create policy calendar_events_update_own on public.calendar_events for update using(auth.uid()=owner_id) with check(auth.uid()=owner_id);
create policy calendar_events_delete_own on public.calendar_events for delete using(auth.uid()=owner_id);
grant select,insert,update,delete on public.calendar_events to anon,authenticated;
update profiles set phone='9999999999',email='admin@example.test',gender='Other',blood_group='O+',emergency_contact='8888888888',manager_name='Owner',photo_url='https://example.test/admin.png' where id='00000000-0000-4000-8000-000000000001';
create function public.handle_new_user() returns trigger language plpgsql security definer as $$begin return new;end$$;
create function public.rls_auto_enable() returns void language plpgsql security definer as $$begin return;end$$;
create function public.set_updated_at() returns trigger language plpgsql as $$begin new.updated_at:=now();return new;end$$;
create function public.current_user_role() returns text language sql stable security definer set search_path='' as $$select role from public.profiles where id=auth.uid()$$;
create type public.lead_temp as enum ('Hot','Warm','Cold');
create table public.leads(id uuid primary key default gen_random_uuid(),name text not null,phone text,email text,source text not null default 'Manual',status text not null default 'New',temperature public.lead_temp not null default 'Warm',created_at timestamptz not null default now(),updated_at timestamptz not null default now(),gender text,city text,disease text,insurance_status text,remarks text,lead_date text,assigned_to text,follow_up_date text,opd_booked_date text,opd_done_date text,ipd_done_date text,assigned_at timestamptz,source_batch_id uuid,source_batch_label text,source_batch_created_at timestamptz);
create table public.lead_activities(id uuid primary key default gen_random_uuid(),lead_id uuid references public.leads on delete cascade,user_id uuid references public.profiles,action_type text,description text,created_at timestamptz default now());
create table public.lead_deletion_backups(id uuid primary key default gen_random_uuid(),deleted_by uuid,deleted_by_name text,scope text,search text,row_count integer not null default 0,activity_count integer not null default 0,lead_rows jsonb not null default '[]',activity_rows jsonb not null default '[]',restored_at timestamptz,created_at timestamptz default now());
create table public.crm_automation_rules(id uuid primary key default gen_random_uuid(),key text unique,label text,stage text,enabled boolean default true,last_run_at timestamptz,last_run_summary text);
create table public.crm_automation_runs(id uuid primary key default gen_random_uuid(),rule_key text,run_by uuid,run_by_name text,affected integer,detail jsonb default '[]',created_at timestamptz default now());
create function public.test_updated() returns trigger language plpgsql as $$begin new.updated_at:=clock_timestamp();return new;end$$;
create trigger leads_set_updated_at before update on leads for each row execute function public.test_updated();
alter table public.leads enable row level security;create policy fixture_lead_scope on public.leads for all to authenticated using(public.current_user_role() in('admin','manager') or assigned_to=(select name from public.profiles where id=auth.uid())) with check(public.current_user_role() in('admin','manager') or assigned_to=(select name from public.profiles where id=auth.uid()));
alter table public.lead_activities enable row level security;create policy fixture_activity_scope on public.lead_activities for all to authenticated using(public.current_user_role() in('admin','manager') or user_id=auth.uid()) with check(public.current_user_role() in('admin','manager') or user_id=auth.uid());
grant usage on schema public,auth to authenticated;grant select on profiles to authenticated;grant select,insert,update,delete on leads,lead_activities to authenticated;
insert into leads(name,phone,assigned_to,lead_date,opd_booked_date) values('Legacy fixture','9876543210','Agent A','10/10/2026','2026-10-12');
insert into leads(id,name,phone,source,status,assigned_to,assigned_at,created_at,updated_at)
values('00000000-0000-4000-8000-000000000101','Legacy untouched imported follow-up','9191000101','Excel/CSV','Follow-Up','Agent A','2026-10-12T05:00:00Z','2026-10-11T05:00:00Z','2026-10-12T05:00:00Z'),
      ('00000000-0000-4000-8000-000000000102','Legacy touched imported follow-up','9191000102','Excel/CSV','Follow-Up','Agent A','2026-10-12T05:00:00Z','2026-10-11T05:00:00Z','2026-10-12T05:00:00Z'),
      ('00000000-0000-4000-8000-000000000103','Legacy untouched imported closed','9191000103','Excel/CSV','Dropped','-','2026-10-11T05:00:00Z','2026-10-11T05:00:00Z','2026-10-11T05:00:00Z');
insert into lead_activities(lead_id,user_id,action_type,description,created_at)
values('00000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000002','note','Legacy user note','2026-10-13T05:00:00Z');
`);
  for (const file of fs
    .readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql") && (f < "20261114150602" || f.startsWith("20261212095000")))
    .sort()) {
    await db.exec(
      fs
        .readFileSync("supabase/migrations/" + file, "utf8")
        .replace(/-- CRON_SETUP_BEGIN[\s\S]*?-- CRON_SETUP_END/g, ""),
    );
    console.log("Migration syntax passed:", file);
    if (file === "20261022095339_agent_lead_buckets_and_deletion_reviews.sql") {
      await db.query(`insert into crm_lead_deletion_reviews
        (lead_id, closed_status, closed_since, delete_after)
        values('00000000-0000-4000-8000-000000000103','Dropped','2026-10-11T05:00:00Z','2026-10-18T05:00:00Z')`);
    }
  }
  await db.exec("reset role; set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001'");
  const familyPrimary = (await db.query("insert into leads(name,phone,status) values('Family Primary','2025550147','New') returning id,lead_sequence_id")).rows[0];
  await db.exec("set role authenticated");
  const addFamily = (req, name, phone='2025550147', confirmed='2025550147') => db.query(
    "select public.crm_create_manual_shared_phone_lead($1,$2,$3,$4::jsonb) as lead",
    ["10000000-0000-4000-8000-00000000000"+req, confirmed, name,
      JSON.stringify({name,phone,status:'New',source:'Meta Ads',assigned_to:'Agent A'})]);
  for (const source of ['Manual','Added from Site','Meta Ads','Excel/CSV']) {
    await assert.rejects(db.query("insert into leads(name,phone,status,source) values('Ordinary fixture','+1 202-555-0147','New',$1)",[source]), /duplicate|already exists/i);
  }
  await assert.rejects(addFamily(1,'Family-Primary'), /already has a lead/i);
  await assert.rejects(addFamily(1,'Family Two','2025550147','2025550146'), /confirm again/i);
  await assert.rejects(addFamily(1,'Family Two','2025550146','2025550146'), /no longer shared/i);
  const familySecond=(await addFamily(1,'Family Two')).rows[0].lead;
  assert.equal(familySecond.source,'Manual');
  assert.equal(familySecond.assigned_to,'-');
  assert.notEqual(familySecond.lead_sequence_id,familyPrimary.lead_sequence_id);
  assert.equal((await addFamily(1,'Family Two')).rows[0].lead.id,familySecond.id);
  assert.equal((await db.query("select count(*)::int as n from lead_activities where lead_id=$1 and action_type='note'",[familySecond.id])).rows[0].n,1);
  await db.exec("set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';");
  await assert.rejects(addFamily(3,'Family Three'), /only admins and managers/i);
  await db.exec("reset role; update profiles set role='manager' where id='00000000-0000-4000-8000-000000000003'; set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003'; set role authenticated;");
  await assert.rejects(addFamily(1,'Family Two'), /new shared-number confirmation/i);
  const familyThird=(await addFamily(3,'Family Three')).rows[0].lead;
  assert.notEqual(familyThird.id,familySecond.id);
  await db.exec("reset role; set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001'");
  await db.query("select crm_capture_duplicate_review_candidates($1::jsonb,'Synthetic retry')", [JSON.stringify([{phone_identity:'2025550147',phone:'2025550147',name:'Duplicate candidate'}])]);
  const familyQueue=(await db.query("select id from crm_duplicate_review_queue where phone_identity='2025550147' and resolved_at is null limit 1")).rows[0].id;
  const versions=(await db.query("select id,updated_at::text as version from leads where id=any($1::uuid[])",[[familyPrimary.id,familySecond.id]])).rows;
  const version=(id)=>versions.find((row)=>row.id===id).version;
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select crm_choose_duplicate_review_candidate($1,0)",[familyQueue]), /shared by separate patients/i);
  await assert.rejects(db.query("select crm_merge_leads($1,$2,$3,$4,$5)",[familyPrimary.id,familySecond.id,version(familyPrimary.id),version(familySecond.id),'2025550147']), /confirmed shared contact/i);
  const recoverFamily = (backup,id) => db.query("select * from public.crm_restore_verified_shared_phone_rows($1,array[$2]::uuid[])",[backup,id]);
  for (const member of [familyPrimary,familySecond]) {
    await db.exec("reset role");
    const snapshots=(await db.query("select to_jsonb(l) as snapshot from leads l where id=$1",[member.id])).rows;
    const real=snapshots[0].snapshot;
    const saveBackup=(row)=>db.query("insert into lead_deletion_backups(lead_rows,row_count) values($1::jsonb,1) returning id",[JSON.stringify([row])]);
    await assert.rejects(db.query("delete from leads where id=$1",[member.id]), /does not have a current backup/i);
    await saveBackup({...real,remarks:'Stale deletion snapshot'});
    await assert.rejects(db.query("delete from leads where id=$1",[member.id]), /does not have a current backup/i);
    const backup = member.id === familySecond.id
      ? (await db.query("select crm_private.snapshot_leads_for_permanent_delete(array[$1]::uuid[],'Synthetic retention',null,'Synthetic cleanup') as id",[member.id])).rows[0].id
      : (await saveBackup(real)).rows[0].id;
    await db.query("delete from leads where id=$1",[member.id]);
    const altered=(await saveBackup({...real,remarks:'Not the deleted record'})).rows[0].id;
    await db.exec("set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003'; set role authenticated;");
    await assert.rejects(recoverFamily(backup,member.id),/only admins can recover/i);
    await db.exec("set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001'");
    assert.deepEqual((await recoverFamily(altered,member.id)).rows,[]);
    assert.deepEqual((await recoverFamily(backup,member.id)).rows,[{lead_id:member.id,inserted:true}]);
    assert.deepEqual((await recoverFamily(backup,member.id)).rows,[{lead_id:member.id,inserted:false}]);
    assert.equal((await db.query("select lead_sequence_id from leads where id=$1",[member.id])).rows[0].lead_sequence_id,member.lead_sequence_id);
  }
  assert.equal((await db.query("select count(*)::int as n from leads where phone='2025550147'")).rows[0].n,3);
  await db.exec("reset role");
  assert.equal((await db.query("select has_function_privilege('anon','public.crm_create_manual_shared_phone_lead(uuid,text,text,jsonb)','execute') as allowed")).rows[0].allowed,false);
  assert.equal((await db.query("select has_function_privilege('service_role','public.crm_restore_verified_shared_phone_rows(uuid,uuid[])','execute') as allowed")).rows[0].allowed,false);
  await db.exec(fs.readFileSync("supabase/migrations/20261212102100_allow_assigned_agents_to_add_shared_patients.sql","utf8"));
  const adminId='00000000-0000-4000-8000-000000000001';
  const employeeA='00000000-0000-4000-8000-000000000002';
  const employeeB='00000000-0000-4000-8000-000000000003';
  const actor=(id)=>db.exec(`reset role; set request.jwt.claim.sub='${id}'; set role authenticated`);
  const patientPhone='2025550147';
  const newPatient=(requestNumber,name,extra={})=>db.query(
    "select public.crm_create_manual_shared_phone_lead($1,$2,$3,$4::jsonb) as lead",
    [`30000000-0000-4000-8000-${String(requestNumber).padStart(12,'0')}`,extra.phone??patientPhone,name,
      JSON.stringify({name,phone:patientPhone,status:'New',...extra})]);
  await db.exec("update profiles set role='employee' where id='00000000-0000-4000-8000-000000000003';");
  await db.query("update leads set assigned_to='Agent A' where id=$1",[familyPrimary.id]);
  await actor(employeeA);
  await assert.rejects(newPatient(1,'Agent New Patient'),/open your assigned lead/i);
  await assert.rejects(newPatient(1,'Agent New Patient',{anchor_lead_id:familySecond.id}),/no longer available/i);
  await assert.rejects(newPatient(1,'Agent New Patient',{anchor_lead_id:familyPrimary.id,phone:'2025550146'}),/no longer available/i);
  await assert.rejects(newPatient(1,'Agent New Patient',{anchor_lead_id:familyPrimary.id,assign_profile_id:employeeB}),/assigned to you/i);
  await assert.rejects(newPatient(1,'Family Two',{anchor_lead_id:familyPrimary.id}),/check the name or ask an admin/i);
  const agentOptions={anchor_lead_id:familyPrimary.id};
  const agentLead=(await newPatient(1,'Agent New Patient',agentOptions)).rows[0].lead;
  assert.equal(agentLead.assigned_to,'Agent A');
  assert.equal((await newPatient(1,'Agent New Patient',agentOptions)).rows[0].lead.id,agentLead.id);
  assert.notEqual(agentLead.lead_sequence_id,familyPrimary.lead_sequence_id);
  await actor(employeeB);
  assert.equal((await db.query("select id from leads where id=$1",[agentLead.id])).rows.length,0);
  await assert.rejects(newPatient(2,'Another agent patient',agentOptions),/no longer available/i);
  await actor(adminId);
  await assert.rejects(newPatient(2,'Admin Allocated',{assign_profile_id:'invalid'}),/eligible assignee/i);
  const assignedByAdmin=(await newPatient(2,'Admin Allocated',{assign_profile_id:employeeB})).rows[0].lead;
  assert.equal(assignedByAdmin.assigned_to,'Agent B');
  assert.equal((await db.query("select count(*)::int as n from leads where phone=$1",[patientPhone])).rows[0].n,5);
  console.log('Shared phone: ordinary duplicate/recovery regression passed; own-agent creation and retry scoped, cross-agent and fake contact rejected, admin-selected assignee saved.');
  await db.close();
})().catch(async (error) => {
  console.error(error.message, error.code, error.where);
  await db?.close();
  process.exitCode = 1;
});
