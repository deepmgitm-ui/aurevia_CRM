/* eslint-disable @typescript-eslint/no-require-imports -- Isolated database verifier. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { PGlite } = require("../.crm-verification/node_modules/@electric-sql/pglite");

const ids = Array.from({ length: 10 }, (_, i) => `00000000-0000-4000-8000-${String(i+1).padStart(12,"0")}`);
(async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      grant usage on schema auth to authenticated;
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.actor_id',true),'')::uuid$$;
      create function public.current_user_role() returns text language sql stable as $$select current_setting('test.actor_role',true)$$;
      create table leads (id uuid primary key, lead_sequence_id bigint, name text, phone text, visible boolean);
      alter table leads enable row level security;
      grant select on leads to authenticated;
      create policy test_visible on leads for select to authenticated using (visible);
      insert into leads values
        ('${ids[0]}',1,'Patient A','+91 98765 43210',true),
        ('${ids[1]}',2,'Patient B','9876543210',true),
        ('${ids[2]}',3,'Patient C','09876543210',true),
        ('${ids[3]}',4,'Patient D','98765-43210',true),
        ('${ids[4]}',5,'Hidden patient','9876543210',false),
        ('${ids[5]}',6,'Short number','876543210',true),
        ('${ids[6]}',7,'Empty phone','-',true),
        ('${ids[7]}',8,'Another contact','9976543210',true);
    `);
    await db.exec(readFileSync("supabase/migrations/20261212100200_add_shared_contact_directory.sql","utf8"));
    const as = (role) => db.exec(`reset role; set test.actor_id='${ids[9]}'; set test.actor_role='${role}'; set role authenticated`);
    const counts = (arg) => db.query("select lead_id,patient_count::int from public.crm_shared_contact_counts($1::uuid[]) order by lead_id", [arg]);
    const members = (id) => db.query("select lead_id, patient_count::int from public.crm_shared_contact_patients($1::uuid)", [id]);
    for (const role of ["admin","manager"]) {
      await as(role);
      assert.deepEqual((await counts([ids[0], ids[2], ids[4], ids[5], ids[6], ids[7]])).rows, [
        { lead_id:ids[0],patient_count:4 }, { lead_id:ids[2],patient_count:4 },
      ], "count includes saved visible siblings outside the page and excludes hidden/invalid leads");
      assert.deepEqual((await members(ids[2])).rows.map(row=>row.lead_id), [ids[2],ids[0],ids[1],ids[3]]);
      assert.ok((await members(ids[2])).rows.every(row => row.patient_count===4));
      assert.deepEqual((await members(ids[4])).rows, [], "an invisible anchor cannot expose a shared group");
      assert.deepEqual((await counts(Array(76).fill(ids[0]))).rows, []);
    }
    await as("employee");
    assert.deepEqual((await counts([ids[0]])).rows, []);
    assert.deepEqual((await members(ids[0])).rows, []);
    await db.exec("reset role; set role anon");
    await assert.rejects(counts([ids[0]]),/permission denied/);
    await assert.rejects(members(ids[0]),/permission denied/);
    console.log("Shared contact directory: four saved patients, exact normalized matching, cross-page counts and role/RLS permissions passed.");
  } finally { await db.close(); }
})().catch((error)=>{ console.error(error); process.exitCode=1; });
