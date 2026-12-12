import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/app/actions/leads";
import { getCampaignAssignmentSetup } from "@/app/actions/campaign-assignment";
import { CampaignAgentRouting } from "./campaign-agent-routing";
import { createClient } from "@/lib/supabase/server";
import {
  fetchConnectedMetaCampaigns,
  fetchAureviaCampaignAds,
  getAureviaMetaLeadSubscription,
  hasMetaSystemConnection,
  META_PRODUCTION_ORIGIN,
} from "@/lib/meta-integration";
import { connectAureviaMeta } from "./actions";
import { metaCsvToday } from "@/lib/meta-daily-csv";

const PAGE_SIZE = 25;
const panel = "rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-950";

export default async function MarketingPage({ searchParams }: {
  searchParams: Promise<{ campaign?: string; page?: string; meta?: string }>;
}) {
  const viewer = await getViewer();
  if (!viewer.success || !viewer.data) redirect("/login");
  if (!["admin", "manager"].includes(viewer.data.role)) redirect("/dashboard");

  const params = await searchParams;
  const campaignId = /^\d{5,32}$/.test(params.campaign ?? "") ? params.campaign : undefined;
  const unmatched = params.campaign === "unmatched";
  const pageNumber = /^\d{1,4}$/.test(params.page ?? "") ? Math.max(1, Number(params.page)) : 1;
  const supabase = await createClient();
  let leadsQuery = supabase.from("leads").select("id,name,meta_campaign_name,assigned_to,status", { count: "exact" })
    .eq("source", "Meta Ads");
  if (campaignId) leadsQuery = leadsQuery.eq("meta_campaign_id", campaignId);
  if (unmatched) leadsQuery = leadsQuery.is("meta_campaign_id", null);
  const serverConfigured = hasMetaSystemConnection();
  const [live, leadResult, subscribed, routingSetup] = await Promise.all([
    fetchConnectedMetaCampaigns(),
    leadsQuery.order("created_at", { ascending: false }).order("id").range((pageNumber - 1) * PAGE_SIZE, pageNumber * PAGE_SIZE - 1),
    serverConfigured ? getAureviaMetaLeadSubscription().catch(() => null) : Promise.resolve(null),
    getCampaignAssignmentSetup(false),
  ]);
  const campaignRules = routingSetup.success
    ? new Map(routingSetup.data.routes.filter((rule) => rule.campaignId && !rule.formId).map((rule) => [rule.campaignId, rule]))
    : new Map();
  const campaigns = [...live.campaigns].sort((a, b) =>
    Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE") || a.name.localeCompare(b.name));
  const activeCount = campaigns.filter((campaign) => campaign.status === "ACTIVE").length;
  const selectedCampaign = campaigns.find((campaign) => campaign.id === campaignId);
  const adsets = selectedCampaign && campaignId
    ? await fetchAureviaCampaignAds(campaignId).catch(() => null)
    : null;
  const leads = leadResult.data ?? [];
  const href = (page: number) => `/dashboard/marketing?${new URLSearchParams({
    ...(campaignId ? { campaign: campaignId } : unmatched ? { campaign: "unmatched" } : {}),
    page: String(page),
  })}`;
  const exportToday = metaCsvToday();
  const title = unmatched ? "Unmatched Meta leads" : campaignId
    ? selectedCampaign?.name ?? leads[0]?.meta_campaign_name ?? "Campaign leads"
    : "All Meta leads";

  return (
    <div className="space-y-5">
      <section className={panel}>
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-600">Marketing</p>
        <h1 className="mt-1 text-2xl font-semibold">{selectedCampaign?.name ?? "Meta Campaigns"}</h1>
        {campaigns.length > 0 && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{activeCount} active · {campaigns.length} total</p>}
        {campaigns.length === 0 ? <p className="mt-3 text-sm text-slate-500">No live campaign list is available.</p> : (
          <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {campaigns.map((campaign) => {
              const rule = campaignRules.get(campaign.id);
              return <li key={campaign.id}>
              <Link prefetch={false} aria-current={campaign.id === campaignId ? "page" : undefined} className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-3 text-sm hover:border-blue-500 dark:border-slate-800 aria-[current=page]:border-blue-600" href={`/dashboard/marketing?campaign=${campaign.id}`}>
                <span className="min-w-0 break-words font-semibold">
                  {campaign.name}
                  <span className="mt-1 block text-xs font-normal text-slate-600 dark:text-slate-400">
                    {!routingSetup.success ? "Assignment unavailable" : rule
                      ? `${rule.assignmentMode === "manual" ? "Manual" : rule.isActive ? "Auto" : "Paused"}: ${rule.targetNames.join(", ")}`
                      : "No agent rule"}
                  </span>
                </span>
                <span className={`shrink-0 rounded-full px-2 py-1 text-xs font-medium ${campaign.status === "ACTIVE" ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"}`}>
                  {campaign.status === "ACTIVE" ? "Active" : campaign.status === "PAUSED" ? "Paused" : campaign.status ?? "Unknown"}
                </span>
              </Link>
            </li>;
            })}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap gap-3 text-sm">
          <Link className="underline" href="/dashboard/marketing" prefetch={false}>All Meta leads</Link>
          <Link className="underline" href="/dashboard/marketing?campaign=unmatched" prefetch={false}>Unmatched</Link>
          <Link className="font-medium text-blue-700 underline dark:text-blue-300"
            href={"/dashboard/marketing/agent-report" + (campaignId || unmatched ? "?" + new URLSearchParams({ campaign: campaignId ?? "unmatched" }) : "")}
            prefetch={false}>Campaign agent report</Link>
        </div>
      </section>
      {selectedCampaign && routingSetup.success && (
        <CampaignAgentRouting
          key={`${selectedCampaign.id}:${campaignRules.get(selectedCampaign.id)?.updatedAt ?? "new"}`}
          campaign={selectedCampaign}
          agents={routingSetup.data.employees}
          route={campaignRules.get(selectedCampaign.id)}
          canEdit={viewer.data.role === "admin"}
        />
      )}
      {selectedCampaign && !routingSetup.success && <p role="alert" className={panel}>{routingSetup.error}</p>}
      {selectedCampaign && (
        <section className={panel}>
          <h2 className="font-semibold">Ad sets and ads</h2>
          {adsets === null ? <p className="mt-3 text-sm">Meta could not load ads for this campaign.</p>
            : adsets.length === 0 ? <p className="mt-3 text-sm">No ad sets in this campaign.</p>
            : <ul className="mt-3 divide-y">
              {adsets.map((set) => <li key={set.id} className="py-2 text-sm">
                <p className="font-medium">{set.name} · {set.status}</p>
                <ul className="ml-4 mt-1 list-disc">{set.ads.map((ad) => <li key={ad.id}>{ad.name} · {ad.status}</li>)}</ul>
              </li>)}
            </ul>}
        </section>
      )}
      <section className={panel}>
        <h2 className="font-semibold">{title}{leadResult.count !== null ? ` (${leadResult.count})` : ""}</h2>
        <form action="/dashboard/marketing/export" method="get" className="mt-3 flex flex-wrap items-end gap-2">
          {(campaignId || unmatched) && <input type="hidden" name="campaign" value={campaignId ?? "unmatched"} />}
          <label className="flex flex-col gap-1 text-sm font-medium">
            Received date (IST)
            <input name="date" type="date" required defaultValue={exportToday} max={exportToday}
              className="min-h-10 rounded-lg border border-slate-300 bg-transparent px-2 dark:border-slate-700" />
          </label>
          <button type="submit" className="min-h-10 rounded-lg bg-blue-600 px-3 text-sm font-medium text-white hover:bg-blue-700">
            Download CSV
          </button>
        </form>
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
          Exports leads received on the selected date with their current CRM status.
          {campaignId || unmatched ? " This selection only." : " All campaigns, including unmatched leads."}
        </p>
        {leadResult.error ? <p role="alert" className="mt-3 text-sm">Saved Meta leads could not be loaded.</p>
          : leads.length === 0 ? <p className="mt-3 text-sm text-slate-500">No saved leads on this page.</p>
          : <ul className="mt-3 divide-y">
            {leads.map((lead) => <li key={lead.id}>
              <Link prefetch={false} href={`/dashboard/leads?month=all&openLead=${encodeURIComponent(lead.id)}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm hover:text-blue-600">
                <span className="font-medium">{lead.name}</span>
                <span>{lead.meta_campaign_name || "Unmatched"} · {lead.assigned_to === "-" ? "Unassigned" : lead.assigned_to} · {lead.status}</span>
              </Link>
            </li>)}
          </ul>}
        <nav aria-label="Meta leads pages" className="mt-4 flex gap-4 text-sm">
          {pageNumber > 1 && <Link prefetch={false} className="underline" href={href(pageNumber - 1)}>Previous</Link>}
          {(leadResult.count ?? 0) > pageNumber * PAGE_SIZE && <Link prefetch={false} className="underline" href={href(pageNumber + 1)}>Next</Link>}
        </nav>
      </section>
      <section className={panel}>
        <h2 className="font-semibold">Meta connection</h2>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <span role="status">{subscribed === true ? "Page subscribed" : subscribed === false ? "Page not subscribed" : "Page subscription not verified"}</span>
          {serverConfigured && subscribed !== true && viewer.data.role === "admin" && (
            <form action={connectAureviaMeta}>
              <button className="rounded-lg bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-700" type="submit">Connect Aurevia Page</button>
            </form>
          )}
          {!serverConfigured && (
            <a className="text-blue-700 underline dark:text-blue-300" href={`${META_PRODUCTION_ORIGIN}/dashboard/marketing`}>Open the Render CRM to connect Meta</a>
          )}
        </div>
        {params.meta === "error" && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">Meta could not complete the connection. Check the system user&apos;s Page permissions and Meta app settings before retrying.</p>}
        {params.meta === "connected" && <p role="status" className="mt-3 text-sm">Meta accepted the subscription. Send a test lead to verify delivery.</p>}
        {live.error && <p role="alert" className="mt-3 text-sm text-amber-800 dark:text-amber-200">{live.error}</p>}
      </section>
    </div>
  );
}
