/* eslint-disable @typescript-eslint/no-require-imports -- Isolated PostgreSQL fixture, same runtime as verify-crm-migrations. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PGlite } = require("../.crm-verification/node_modules/@electric-sql/pglite");

const ids = {
  admin: "00000000-0000-4000-8000-000000000001",
  manager: "00000000-0000-4000-8000-000000000002",
  agent: "00000000-0000-4000-8000-000000000003",
  other: "00000000-0000-4000-8000-000000000004",
  sunil: "00000000-0000-4000-8000-000000000011",
  unrelated: "00000000-0000-4000-8000-000000000012",
  primary: "00000000-0000-4000-8000-000000000021",
  opd2: "00000000-0000-4000-8000-000000000022",
  opd3: "00000000-0000-4000-8000-000000000023",
  ipd1: "00000000-0000-4000-8000-000000000024",
  ipd2: "00000000-0000-4000-8000-000000000025",
  agentDoneOpd: "00000000-0000-4000-8000-000000000028",
  agentDoneIpd: "00000000-0000-4000-8000-000000000027",
  agentVisit: "00000000-0000-4000-8000-000000000026",
};
async function test() {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema crm_private;
      grant usage on schema auth to authenticated;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.actor_id',true),'')::uuid $$;
      create function public.current_user_role() returns text language sql stable as $$ select current_setting('test.actor_role',true) $$;
      create function public.crm_date(raw text) returns date language sql immutable as $$ select nullif(raw,'')::date $$;
      create table public.profiles (id uuid primary key, name text not null);
      insert into public.profiles values ('${ids.agent}','Agent'), ('${ids.other}','Other');
      grant select on public.profiles to authenticated;
      create table public.leads (
        id uuid primary key, status text, opd_booked_date text, opd_done_date text, ipd_done_date text,
        follow_up_date text, follow_up_at timestamptz, follow_up_day date, assigned_profile_id uuid, assigned_to text
      );
      create table public.lead_activities (lead_id uuid, user_id uuid, action_type text, description text);
      create table public.crm_appointments (
        id uuid primary key default gen_random_uuid(), lead_id uuid not null references public.leads(id),
        kind text not null, status text not null default 'booked', starts_on date not null, starts_at time,
        notes text not null default '', legacy_column text, created_by uuid, performed_by uuid,
        assigned_profile_id uuid, updated_at timestamptz not null default clock_timestamp()
      );
      create unique index crm_appointment_legacy_idx on public.crm_appointments (lead_id,legacy_column) where legacy_column is not null;
      create table public.fixture_appointment_events(appointment_id uuid,new_date date,new_status text);
      create function crm_private.fixture_event() returns trigger language plpgsql security definer set search_path='' as $$
      begin
        if tg_op='INSERT' or (new.starts_on,new.status) is distinct from (old.starts_on,old.status) then
          insert into public.fixture_appointment_events values(new.id,new.starts_on,new.status);
        end if;
        return new;
      end $$;
      create trigger fixture_event after insert or update on public.crm_appointments
      for each row execute function crm_private.fixture_event();
      alter table public.leads enable row level security;
      alter table public.crm_appointments enable row level security;
      grant select,insert,update on public.crm_appointments to authenticated;
      grant select,update on public.leads to authenticated;
      grant insert on public.lead_activities to authenticated;
      create policy leads_read on public.leads for select to authenticated using
        (public.current_user_role() in ('admin','manager') or assigned_profile_id=auth.uid());
      create policy leads_edit on public.leads for update to authenticated using
        (public.current_user_role() in ('admin','manager') or assigned_profile_id=auth.uid());
      create policy appointment_read on public.crm_appointments for select to authenticated using
        (public.current_user_role() in ('admin','manager') or assigned_profile_id=auth.uid());
      create policy appointment_edit on public.crm_appointments for update to authenticated using
        (public.current_user_role() in ('admin','manager') or assigned_profile_id=auth.uid());
      create policy appointment_insert on public.crm_appointments for insert to authenticated with check
        (public.current_user_role() in ('admin','manager'));
      insert into public.leads (id,status,opd_booked_date,assigned_profile_id,assigned_to)
      values ('${ids.sunil}','OPD Booked','2026-10-01','${ids.agent}','Agent'), ('${ids.unrelated}','New',null,'${ids.other}','Other');
      insert into public.crm_appointments (id,lead_id,kind,status,starts_on,legacy_column,assigned_profile_id)
      values ('${ids.primary}','${ids.sunil}','opdBooked','booked','2026-10-01','opd_booked_date','${ids.agent}');
    `);
    await db.exec(fs.readFileSync("supabase/migrations/20261212093500_add_repeat_appointments.sql","utf8"));
    await db.exec(fs.readFileSync("supabase/migrations/20261212095300_allow_assigned_employee_repeat_completed_visits.sql","utf8"));
    await db.exec(`
      create trigger crm_appointment_guard before insert or update on public.crm_appointments
      for each row execute function crm_private.appointment_guard();
      create trigger crm_legacy_appointment after update of opd_booked_date,opd_done_date,ipd_done_date on public.leads
      for each row execute function crm_private.sync_legacy_appointment();
      revoke all on function public.crm_change_appointment_status(uuid,text) from public,anon;
      grant execute on function public.crm_change_appointment_status(uuid,text) to authenticated;
    `);
    const actor = (id, role) => db.exec(`reset role; set test.actor_id='${id}'; set test.actor_role='${role}'; set role authenticated`);
    const input = (requestId, kind, date, other = {}) => ({ requestId, kind, date, appointmentStatus: "booked", leadId: ids.sunil, ...other });
    const save = (payload) => db.query("select public.crm_save_additional_appointment($1::jsonb) as saved",[JSON.stringify(payload)]);
    const visit = async (id) => (await db.query("select id, starts_on::text,kind,status, legacy_column, additional_visit, updated_at::text, assigned_profile_id, performed_by from public.crm_appointments where id=$1",[id])).rows[0];
    const change = (id, status) => db.query("select public.crm_change_appointment_status($1,$2)",[id,status]);
    const lead = async () => (await db.query("select status,opd_booked_date,opd_done_date,ipd_done_date from public.leads where id=$1",[ids.sunil])).rows[0];
    await actor(ids.admin,"admin");
    const originalLead = await lead();
    const originalVisit = await visit(ids.primary);
    const addOpd = input(ids.opd2,"opdBooked","2026-10-05");
    assert.deepEqual((await save(addOpd)).rows,(await save(addOpd)).rows);
    await assert.rejects(save({...addOpd,date:"2026-10-06"}),/could not be saved again/);
    await save(input(ids.opd3,"opdBooked","2026-10-05",{ time:"13:00" }));
    await save(input(ids.ipd1,"ipdDone","2026-10-07"));
    await save(input(ids.ipd2,"ipdDone","2026-10-12"));
    await assert.rejects(save(input("", "ipdDone","2099-10-12",{appointmentStatus:"completed"})),/future appointment/);
    assert.equal((await db.query("select count(*)::integer as n from public.crm_appointments where additional_visit")).rows[0].n,4);
    assert.deepEqual(await visit(ids.primary),originalVisit);
    assert.deepEqual(await lead(),originalLead);
    await assert.rejects(db.query("update public.crm_appointments set legacy_column='opd_done_date' where id=$1",[ids.opd2]),/crm_additional_visit_is_independent/);
    await assert.rejects(db.query("update public.crm_appointments set additional_visit=false where id=$1",[ids.opd2]),/Cannot change/);

    await actor(ids.manager,"manager");
    const before = await visit(ids.ipd1);
    await save(input("", "ipdDone","2026-10-09",{ appointmentId: ids.ipd1, expectedAppointmentUpdatedAt: before.updated_at }));
    assert.equal((await visit(ids.ipd1)).starts_on,"2026-10-09");
    assert.equal((await visit(ids.ipd2)).starts_on,"2026-10-12");
    await assert.rejects(save(input("", "ipdDone","2026-10-11",{ appointmentId: ids.ipd1, expectedAppointmentUpdatedAt: before.updated_at })),/changed or is unavailable/);
    await assert.rejects(db.query("update public.crm_appointments set lead_id=$1 where id=$2",[ids.unrelated,ids.ipd1]),/Only admins can change/);

    await actor(ids.other,"employee");
    assert.equal(await visit(ids.opd2),undefined);
    await assert.rejects(change(ids.opd2,"completed"),/Appointment unavailable/);
    await actor(ids.agent,"employee");
    assert.equal((await visit(ids.opd2)).assigned_profile_id,ids.agent);
    await save(input(ids.agentVisit, "opdBooked","2026-10-08"));
    assert.equal((await visit(ids.agentVisit)).assigned_profile_id,ids.agent);
    await assert.rejects(save(input("", "opdBooked","2026-10-08",{leadId:ids.unrelated})),/Patient unavailable/);
    const added = input(ids.agentDoneOpd, "opdBooked","2026-10-08",{appointmentStatus:"completed"});
    assert.deepEqual((await save(added)).rows, (await save(added)).rows);
    await save(input(ids.agentDoneIpd, "ipdDone","2026-10-10",{appointmentStatus:"completed"}));
    assert.equal((await visit(ids.agentDoneOpd)).status,"completed");
    assert.equal((await visit(ids.agentDoneIpd)).kind,"ipdDone");
    assert.equal((await visit(ids.agentDoneIpd)).performed_by,ids.agent);
    await assert.rejects(save(input("", "ipdDone","2099-10-08",{appointmentStatus:"completed"})),/future appointment/);
    await assert.rejects(save(input("", "opdBooked","2026-10-08",{appointmentStatus:"arrived"})),/Agents can only add/);
    await assert.rejects(save(input("", "opdBooked","2026-10-08",{leadId:ids.unrelated,appointmentStatus:"completed"})),/Patient unavailable/);
    await assert.rejects(save(input("", "opdBooked","2026-10-08",{appointmentId:ids.agentDoneOpd,appointmentStatus:"completed"})),/Agents can only add/);
    await assert.rejects(db.query("insert into public.crm_appointments (lead_id, kind, starts_on, additional_visit, assigned_profile_id, created_by) values ($1,'opdBooked','2026-10-09',true,$2,$2)", [ids.unrelated,ids.agent]),/row-level security/);
    await assert.rejects(db.query("insert into public.crm_appointments (lead_id, kind, starts_on, assigned_profile_id, created_by) values ($1,'opdBooked','2026-10-09',$2,$2)", [ids.sunil,ids.agent]),/row-level security/);
    await change(ids.opd2,"completed");
    assert.equal((await visit(ids.opd2)).status,"completed");
    assert.equal((await visit(ids.opd3)).status,"booked");
    assert.deepEqual(await lead(),originalLead);

    await actor(ids.admin,"admin");
    await db.query("update public.leads set status='OPD Done',opd_done_date='2026-10-05' where id=$1",[ids.sunil]);
    assert.equal((await visit(ids.opd3)).status,"booked","legacy same-day completion cannot complete an explicit repeat");
    assert.equal((await db.query("select count(*)::integer n from public.crm_appointments where legacy_column='opd_done_date'")).rows[0].n,1,"a same-day explicit visit does not absorb the legacy completion");
    await db.exec("reset role");
    assert.deepEqual((await db.query("select new_status from fixture_appointment_events where appointment_id=$1",[ids.opd2])).rows,[{new_status:"booked"},{new_status:"completed"}]);
    await db.exec("set role anon");
    await assert.rejects(save(addOpd),/permission denied/);
    console.log("✓ repeat OPD/IPD inserts, retry deduplication, role scoping, per-visit changes and legacy isolation");
  } finally {
    await db.close();
  }
}
test().catch((error) => { console.error(error); process.exitCode = 1; });
