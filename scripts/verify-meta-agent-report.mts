import assert from "node:assert/strict";
import { registerHooks } from "node:module";

import { buildMetaAgentRollup, metaAgentFilters, renderMetaAgentCsv, type MetaAgentInput } from "../lib/meta-agent-report.ts";

const now = new Date("2026-03-15T21:00:00Z"); // Monday 16 March in India.
const day = metaAgentFilters(new URLSearchParams("campaign=12345"), now);
assert.ok(day);
assert.equal(day.date, "2026-03-16");
assert.deepEqual(metaAgentFilters(new URLSearchParams("date=2026-03-01&period=week"), now), {
  campaign: null, date: "2026-03-01", period: "week", startDate: "2026-02-23", endDate: "2026-03-01",
});
assert.deepEqual(metaAgentFilters(new URLSearchParams("date=2024-02-15&period=month"), now), {
  campaign: null, date: "2024-02-15", period: "month", startDate: "2024-02-01", endDate: "2024-02-29",
});
assert.equal(metaAgentFilters(new URLSearchParams("date=2026-03-17"), now), null);
assert.equal(metaAgentFilters(new URLSearchParams("date=2026-02-29"), now), null);
assert.equal(metaAgentFilters(new URLSearchParams("campaign=all"), now), null);
assert.equal(metaAgentFilters(new URLSearchParams("period=year"), now), null);

const seed: MetaAgentInput = {
  assigned_to: "Alpha", created_at: "2026-03-15T18:30:00.000Z",
  meta_campaign_id: "12345", meta_campaign_name: "Campaign A",
};
const rollup = buildMetaAgentRollup(day, ["Alpha", "New agent", " \t=Unknown"], []);
rollup.add(seed); // Inclusive India midnight.
rollup.add({ ...seed, assigned_to: " alpha ", created_at: "2026-03-16T18:30:00.000Z" }); // End exclusive.
rollup.add({ ...seed, assigned_to: "-", created_at: "2026-03-15T18:29:59.999Z" }); // Before day.
rollup.add({ ...seed, assigned_to: null });
rollup.add({ ...seed, assigned_to: "unassigned" });
rollup.add({ ...seed, meta_campaign_id: "54321", meta_campaign_name: "Campaign B" });
rollup.add({ ...seed, meta_campaign_id: null, meta_campaign_name: null });
const report = rollup.finish();
assert.deepEqual(report.campaigns, [
  { id: "12345", name: "Campaign A" }, { id: "54321", name: "Campaign B" },
]);
assert.deepEqual(report.rows.find((row) => row.owner === "Alpha")?.inPeriod, 1);
assert.deepEqual(report.rows.find((row) => row.owner === "Alpha")?.allTime, 2);
assert.deepEqual(report.rows.find((row) => row.owner === "New agent")?.allTime, 0);
assert.deepEqual(report.rows.find((row) => row.owner === "Unassigned")?.inPeriod, 2);
assert.deepEqual(report.rows.find((row) => row.owner === "Unassigned")?.allTime, 3);
assert.deepEqual(report.total, { inPeriod: 3, allTime: 5 });
assert.match(renderMetaAgentCsv(day, report), /"'=Unknown","0","0"/);
assert.match(renderMetaAgentCsv(day, report), /"Total","3","5"/);

// Stub the database and auth, not the route or aggregation logic.
const calls: (string | null)[] = [];
let clientCalls = 0;
let queryError = false;
let role: string | null = "admin";
let setupOk = true;
const fixtures = Array.from({ length: 501 }, (_, i) => ({ ...seed, id: String(i).padStart(4, "0") }));
fixtures.push({ ...seed, id: "0501", meta_campaign_id: null, meta_campaign_name: null });
const mock = {
  getViewer: async () => ({ success: true, data: role ? { role } : null }),
  getCampaignAssignmentSetup: async (includeLive: boolean) => {
    assert.equal(includeLive, false);
    return setupOk ? {
      success: true,
      data: {
        employees: [{ id: "z", name: "Configured zero" }, { id: "p", name: "Other campaign only" }],
        routes: [
          { campaignId: "12345", campaignName: "Picked campaign", targetProfileIds: ["z"] },
          { campaignId: "54321", campaignName: "Another campaign", targetProfileIds: ["p"] },
        ],
      },
    } : { success: false, error: "Unavailable" };
  },
  createClient: async () => {
    clientCalls++;
    return { from(table: string) {
      assert.equal(table, "leads");
      let cursor: string | null = null;
      const chain = {
        select(fields: string) {
          assert.equal(fields, "id,assigned_to,created_at,meta_campaign_id,meta_campaign_name");
          return chain;
        },
        eq(field: string, value: string) {
          assert.equal(field, "source");
          assert.equal(value, "Meta Ads");
          return chain;
        },
        gt(field: string, value: string) {
          assert.equal(field, "id");
          cursor = value;
          return chain;
        },
        order(field: string, options: { ascending: boolean }) {
          assert.equal(field, "id");
          assert.equal(options.ascending, true);
          return chain;
        },
        limit(n: number) {
          calls.push(cursor);
          // Simulate a server cap lower than requested. The reader must keep
          // paging until empty, not stop at a short page.
          const data = fixtures.filter((lead) => cursor === null || lead.id > cursor).slice(0, Math.min(n, 300));
          return queryError ? { data: null, error: {} } : { data, error: null };
        },
      };
      return chain;
    } };
  },
};
Object.assign(globalThis, { metaAgentTest: mock });
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const name = ({
      "@/app/actions/leads": "getViewer",
      "@/app/actions/campaign-assignment": "getCampaignAssignmentSetup",
      "@/lib/supabase/server": "createClient",
    } as Record<string, string>)[specifier];
    if (name) return { shortCircuit: true, url: "data:text/javascript,export const " + name + "=globalThis.metaAgentTest." + name };
    if (specifier.startsWith("@/lib/")) return nextResolve(new URL("../" + specifier.slice(2) + ".ts", import.meta.url).href, context);
    return nextResolve(specifier, context);
  },
});

const { GET } = await import("../app/dashboard/marketing/agent-report/export/route.ts");
const request = (params: string) => GET(new Request("https://crm.invalid/dashboard/marketing/agent-report/export?" + params));
const valid = "date=2026-03-16&period=week";
const success = await request(valid + "&campaign=12345");
assert.equal(success.status, 200);
assert.equal(success.headers.get("cache-control"), "private, no-store");
const csv = await success.text();
assert.match(csv, /"Picked campaign","week","2026-03-16","2026-03-22","Alpha","501","501"/);
assert.match(csv, /"Configured zero","0","0"/);
assert.doesNotMatch(csv, /Other campaign only/);
assert.deepEqual(calls, [null, "0299", "0501"]);

role = "manager";
const unmatched = await request(valid + "&campaign=unmatched");
assert.match(await unmatched.text(), /"Total","1","1"/);
setupOk = false;
const all = await request(valid);
assert.match(await all.text(), /"Total","502","502"/);
const before = clientCalls;
role = "employee";
assert.equal((await request(valid)).status, 403);
role = null;
assert.equal((await request(valid)).status, 401);
role = "admin";
assert.equal((await request(valid + "&campaign=invalid")).status, 400);
assert.equal(clientCalls, before);

queryError = true;
const failure = await request(valid);
assert.equal(failure.status, 503);
assert.equal(failure.headers.get("content-disposition"), null);
hook.deregister();
console.log("Meta agent report: date scopes, current ownership, configured zeroes, keyset pages, protected aggregate CSV, and errors passed.");
