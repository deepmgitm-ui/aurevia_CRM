import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const agents = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const id = "00000000-0000-4000-8000-000000000010";
let patch: Record<string, unknown> = {};
const api = {
  auth: { getUser: async () => ({ data: { user: { id } } }) },
  from: (table: string) => {
    if (table === "profiles") return { select: (column: string) => ({
      eq: () => column === "role"
        ? { single: async () => ({ data: { role: "admin" } }) }
        : { in: async (_: string, ids: string[]) => ({ data: ids.map((agent) => ({ id: agent })) }) },
    }) };
    assert.equal(table, "crm_campaign_assignment_rules");
    return {
      select: () => ({ eq: () => ({ single: async () => ({ data: { target_profile_ids: agents.slice(0, 3) } }) }) }),
      update: (input: Record<string, unknown>) => {
        patch = input;
        return { eq: async () => ({ error: null }) };
      },
    };
  },
};
Object.assign(globalThis, { campaignRouteTestApi: api });
const useMock = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (specifier === "@/lib/supabase/server") return useMock("export async function createClient(){return globalThis.campaignRouteTestApi}");
    if (specifier === "@/lib/meta-integration") return useMock("export async function fetchConnectedMetaCampaigns(){}");
    if (specifier === "next/cache") return useMock("export function revalidatePath(){}");
    return next(specifier, ctx);
  },
});

try {
  const { saveCampaignAssignmentRule } = await import("../app/actions/campaign-assignment.ts");
  const input = { id, campaignId: "12345", campaignName: "Fixture", assignmentMode: "round_robin" as const };
  for (const order of [agents.slice(0, 3), [agents[2], agents[0], agents[1]]]) {
    assert.equal((await saveCampaignAssignmentRule({ ...input, targetProfileIds: order })).success, true);
    assert.equal(Object.hasOwn(patch, "next_target_index"), false, "unchanged members must not reset or rewrite a live turn");
    assert.equal(Object.hasOwn(patch, "target_profile_ids"), false, "unchanged membership preserves rotation order");
    assert.equal(Object.hasOwn(patch, "is_active"), false, "ordinary save must not overwrite a pause");
  }
  const newMembership = [agents[0], agents[2], agents[3]];
  assert.equal((await saveCampaignAssignmentRule({ ...input, targetProfileIds: newMembership })).success, true);
  assert.deepEqual(patch.target_profile_ids, newMembership);
  assert.equal(patch.next_target_index, 0);
  console.log("Campaign routing save preserves the active rotation unless membership changes.");
} finally {
  hooks.deregister();
  Reflect.deleteProperty(globalThis, "campaignRouteTestApi");
}
