import { getCampaignAssignmentSetup } from "@/app/actions/campaign-assignment";
import { createClient } from "@/lib/supabase/server";
import { buildMetaAgentRollup, type MetaAgentFilters } from "@/lib/meta-agent-report";

const PAGE_SIZE = 500;

export async function loadMetaAgentReport(filters: MetaAgentFilters) {
  const [supabase, setup] = await Promise.all([createClient(), getCampaignAssignmentSetup(false)]);
  const routes = setup.success ? setup.data.routes : [];
  const names = new Map(setup.success ? setup.data.employees.map((user) => [user.id, user.name]) : []);
  const applicableRoutes = routes.filter((route) => filters.campaign === null ||
    (filters.campaign === "unmatched" ? route.campaignId === null : route.campaignId === filters.campaign));
  const configured = applicableRoutes.flatMap((route) => route.targetProfileIds.flatMap((id) => {
    const name = names.get(id);
    return typeof name === "string" ? [name] : [];
  }));
  const options = routes.flatMap((route) => route.campaignId && /^\d{5,32}$/.test(route.campaignId)
    ? [{ id: route.campaignId, name: route.campaignName }] : []);
  const rollup = buildMetaAgentRollup(filters, configured, options);

  // Read narrow owner and date fields only. Keyset paging keeps one count per
  // stored lead (including pages beyond PostgREST's default maximum).
  let lastId: string | undefined;
  while (true) {
    let query = supabase.from("leads")
      .select("id,assigned_to,created_at,meta_campaign_id,meta_campaign_name").eq("source", "Meta Ads");
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query.order("id", { ascending: true }).limit(PAGE_SIZE);
    if (error || !data) throw new Error("Campaign agent report could not be loaded.");
    if (data.length === 0) break;
    for (const lead of data) rollup.add(lead);
    lastId = data[data.length - 1].id;
  }
  return { ...rollup.finish(), configurationAvailable: setup.success };
}
