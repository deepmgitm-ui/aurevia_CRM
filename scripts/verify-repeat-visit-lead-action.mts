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
  if (["/daily-work", "/calendar-entry", "/attendance"].some((path) => name === `@/lib${path}`))
    return { url: new URL(`../${name.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
  if (name === "next/cache") return mock("export function revalidatePath(path){globalThis.repeatVisitActionTest.revalidate(path)}");
  if (name === "@/app/actions/leads") return mock("export function getViewer(){};export function getLeadsPage(){}");
  if (name === "@/lib/supabase/server") return mock("export async function createClient(){return globalThis.repeatVisitActionTest}");
  return next(name, context);
} });

try {
  const { bookRepeatVisit } = await import("../app/dashboard/calendar/entry-actions.ts");
  const input = { leadId, requestId, visitType: "opdBooked" as const, date: "2026-12-05" };
  assert.equal((await bookRepeatVisit({ ...input, date: "2026-02-30" })).success, false);
  assert.equal((await bookRepeatVisit({ ...input, visitType: "__proto__" as typeof input.visitType })).success, false);
  assert.deepEqual(await bookRepeatVisit({ ...input, visitType: "ipdDone", date: "2099-12-05" }), {
    success: false, error: "An appointment marked Done must be today or earlier (IST).",
  });
  assert.equal(visits.length, 0);
  for (const [visitType, kind, appointmentStatus] of [
    ["opdBooked", "opdBooked", "booked"], ["opdDone", "opdBooked", "completed"],
    ["ipdBooked", "ipdDone", "booked"], ["ipdDone", "ipdDone", "completed"],
  ] as const) {
    assert.equal((await bookRepeatVisit({ ...input, visitType })).success, true);
    assert.deepEqual(visits.at(-1), { p: { leadId, requestId, kind, date: input.date, appointmentStatus } });
  }
  assert.deepEqual(invalidations, Array.from({ length: 4 }, () => ["/dashboard/calendar", "/dashboard"]).flat());
  rejected = true;
  assert.deepEqual(await bookRepeatVisit({ ...input, visitType: "ipdDone" }), {
    success: false, error: "This lead is no longer available to you.",
  });
  console.log("Leads repeat date action accepts all four choices, rejects future completion, and refreshes Calendar.");
} finally {
  hooks.deregister();
  Reflect.deleteProperty(globalThis, "repeatVisitActionTest");
}
