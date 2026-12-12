import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const leadId = "00000000-0000-4000-8000-000000000011";
const requestId = "00000000-0000-4000-8000-000000000021";
const visits: unknown[] = [];
const invalidations: string[] = [];
let rejected = false;
Object.assign(globalThis, { repeatVisitActionTest: {
  rpc: async (name: string, payload: unknown) => {
    assert.equal(name, "crm_save_additional_appointment");
    visits.push(payload);
    return { error: rejected ? { message: "Patient unavailable" } : null };
  },
  revalidate: (path: string) => invalidations.push(path),
} });
const mock = (text: string) => ({ url: `data:text/javascript,${encodeURIComponent(text)}`, shortCircuit: true });
const hooks = registerHooks({ resolve(name, context, next) {
  if (name === "@/lib/daily-work" || name === "@/lib/calendar-entry")
    return { url: new URL(`../${name.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
  if (name === "next/cache") return mock("export function revalidatePath(path){globalThis.repeatVisitActionTest.revalidate(path)}");
  if (name === "@/app/actions/leads") return mock("export function getViewer(){};export function getLeadsPage(){}");
  if (name === "@/lib/supabase/server") return mock("export async function createClient(){return globalThis.repeatVisitActionTest}");
  return next(name, context);
} });

try {
  const { bookRepeatVisit } = await import("../app/dashboard/calendar/entry-actions.ts");
  const input = { leadId, requestId, kind: "opdBooked" as const, date: "2026-12-05" };
  assert.equal((await bookRepeatVisit({ ...input, date: "2026-02-30" })).success, false);
  assert.equal(visits.length, 0);
  assert.equal((await bookRepeatVisit(input)).success, true);
  assert.deepEqual(visits, [{ p: { ...input, appointmentStatus: "booked" } }]);
  assert.deepEqual(invalidations, ["/dashboard/calendar", "/dashboard"]);
  rejected = true;
  assert.deepEqual(await bookRepeatVisit({ ...input, kind: "ipdDone" }), {
    success: false, error: "This lead is no longer available to you.",
  });
  console.log("Leads repeat date action validates input, books independently and refreshes Calendar.");
} finally {
  hooks.deregister();
  Reflect.deleteProperty(globalThis, "repeatVisitActionTest");
}
