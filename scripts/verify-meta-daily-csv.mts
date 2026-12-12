import assert from "node:assert/strict";
import { registerHooks } from "node:module";

import { metaCsvToday, renderMetaDailyCsv, type MetaCsvLead } from "../lib/meta-daily-csv.ts";

const date = "2026-03-15";
const lead: MetaCsvLead = {
  id: "a",
  lead_sequence_id: 77,
  name: 'Anu, "quoted"',
  phone: '  =example',
  assigned_to: "-",
  created_at: "2026-03-14T18:30:00Z",
  workflow_bucket: "fresh",
  status: "New",
  meta_campaign_name: "Campaign A",
  meta_campaign_id: "12345",
};

assert.equal(metaCsvToday(new Date("2026-03-14T18:29:59Z")), "2026-03-14");
assert.equal(metaCsvToday(new Date("2026-03-14T18:30:00Z")), date);
const fixtureCsv = renderMetaDailyCsv([lead], new Date("2026-03-14T18:30:00Z"));
assert.match(fixtureCsv, /^\uFEFF"Lead ID"/);
assert.match(fixtureCsv, /"77","Anu, ""quoted""","'  =example","Campaign A","Unassigned","Fresh","2026-03-15 00:00:00"/);
assert.match(renderMetaDailyCsv([lead], new Date("2026-03-15T18:30:00Z")), /"New"/);
assert.match(renderMetaDailyCsv([{ ...lead, name: "\tcmd" }], new Date()), /"'\tcmd"/);
assert.equal(renderMetaDailyCsv([], new Date()).trimEnd().split("\n").length, 1);

// Exercise the actual route, with stand-ins only for auth and the database.
type Predicate = [string, string, string | number | boolean | null];
const calls: Predicate[][] = [];
let actor: string | null = "admin";
let queryError = false;
let queryRows = [lead];
let clientCalls = 0;
const mock = {
  getViewer: async () => ({ success: true, data: actor === null ? null : { role: actor } }),
  createClient: async () => {
    clientCalls++;
    return {
      from: (table: string) => {
        assert.equal(table, "leads");
        const ops: Predicate[] = [];
        calls.push(ops);
        const chain = {
          select: (columns: string) => {
            assert.match(columns, /workflow_bucket/);
            assert.doesNotMatch(columns, /remarks|disease|email/);
            return chain;
          },
          eq: (c: string, v: string) => (ops.push(["eq", c, v]), chain),
          gte: (c: string, v: string) => (ops.push(["gte", c, v]), chain),
          lt: (c: string, v: string) => (ops.push(["lt", c, v]), chain),
          is: (c: string, v: null) => (ops.push(["is", c, v]), chain),
          gt: (c: string, v: string) => (ops.push(["gt", c, v]), chain),
          order: (c: string, o: { ascending: boolean }) => (ops.push(["order", c, o.ascending]), chain),
          limit: (n: number) => {
            ops.push(["limit", "limit", n]);
            const cursor = ops.find(([operation]) => operation === "gt")?.[2];
            return queryError ? { data: null, error: {} } : {
              data: queryRows.filter((row) => typeof cursor !== "string" || row.id > cursor).slice(0, n),
              error: null,
            };
          },
        };
        return chain;
      },
    };
  },
};
Object.assign(globalThis, { metaCsvTest: mock });
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/app/actions/leads" || specifier === "@/lib/supabase/server") {
      const name = specifier.endsWith("leads") ? "getViewer" : "createClient";
      return { shortCircuit: true, url: "data:text/javascript,export const " + name + "=globalThis.metaCsvTest." + name };
    }
    if (specifier.startsWith("@/lib/")) {
      return nextResolve(new URL("../" + specifier.slice(2) + ".ts", import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});
const { GET } = await import("../app/dashboard/marketing/export/route.ts");
const request = (parameters: string) => GET(new Request("https://crm.invalid/dashboard/marketing/export?" + parameters));

const ok = await request("date=" + date + "&campaign=12345");
assert.equal(ok.status, 200);
assert.equal(ok.headers.get("cache-control"), "private, no-store");
assert.equal(ok.headers.get("content-disposition"), 'attachment; filename="meta-leads-2026-03-15.csv"');
assert.match(await ok.text(), /"New"/);
assert.deepEqual(calls[0], [
  ["eq", "source", "Meta Ads"],
  ["gte", "created_at", "2026-03-14T18:30:00.000Z"],
  ["lt", "created_at", "2026-03-15T18:30:00.000Z"],
  ["eq", "meta_campaign_id", "12345"],
  ["order", "id", true],
  ["limit", "limit", 500],
]);

queryRows = [{ ...lead, workflow_bucket: "followup", status: "Callback" }];
actor = "manager";
assert.match(await (await request("date=" + date + "&campaign=unmatched")).text(), /"Callback"/);
assert.deepEqual(calls.at(-1)?.[3], ["is", "meta_campaign_id", null]);

queryRows = Array.from({ length: 501 }, (_, i) => ({ ...lead, id: String(i).padStart(4, "0"), lead_sequence_id: i + 1 }));
const all = await request("date=" + date);
assert.equal((await all.text()).trimEnd().split("\r\n").length, 502);
assert.deepEqual(calls.at(-1)?.[3], ["gt", "id", "0499"]);

const beforeRejected = clientCalls;
assert.equal((await request("date=2026-02-30")).status, 400);
assert.equal((await request("date=2099-01-01")).status, 400);
assert.equal((await request("date=" + date + "&campaign=unknown")).status, 400);
actor = "employee";
assert.equal((await request("date=" + date)).status, 403);
actor = null;
assert.equal((await request("date=" + date)).status, 401);
assert.equal(clientCalls, beforeRejected);

actor = "admin";
queryError = true;
const failed = await request("date=" + date);
assert.equal(failed.status, 503);
assert.equal(failed.headers.get("content-disposition"), null);
hooks.deregister();
console.log("Meta daily CSV: IST boundaries, live workflow display, access, campaigns, pagination, and CSV escaping passed.");
