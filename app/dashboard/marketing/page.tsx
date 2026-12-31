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
import { assignmentDayWindow, isWorkDate, leadWorkflowLabel } from "@/lib/daily-work";

const PAGE_SIZE = 25;
const panel = "rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-950";
const field = "min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-900";
const receivedDate = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" });
const receivedDateTime = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const followUpDateFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" });

function defaultRangeStart(today: string): string {
  return metaCsvToday(new Date(Date.parse(`${today}T12:00:00+05:30`) - 6 * 86_400_000));
}

function displayFollowUpDate(value: string | null | undefined): string {
  if (!value || value === "-") return "Not set";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return followUpDateFormat.format(new Date(`${value}T12:00:00+05:30`));
}

export default async function MarketingPage({ searchParams }: {
  searchParams: Promise<{ campaign?: string; page?: string; meta?: string; from?: string; to?: string }>;
}) {
  const viewer = await getViewer();
  if (!viewer.success || !viewer.data) redirect("/login");
  if (!["admin", "manager"].includes(viewer.data.role)) redirect("/dashboard");

  const params = await searchParams;
  const campaignId = /^\d{5,32}$/.test(params.campaign ?? "") ? params.campaign : undefined;
  const unmatched = params.campaign === "unmatched";
  const pageNumber = /^\d{1,4}$/.test(params.page ?? "") ? Math.max(1, Number(params.page)) : 1;
  const today = metaCsvToday();
  const defaultFrom = defaultRangeStart(today);
  const parsedFrom = params.from && isWorkDate(params.from) && params.from <= today ? params.from : undefined;
  const parsedTo = params.to && isWorkDate(params.to) && params.to <= today ? params.to : undefined;
  const invalidRange = (params.from !== undefined && !parsedFrom) || (params.to !== undefined && !parsedTo) || Boolean(parsedFrom && parsedTo && parsedFrom > parsedTo);
  const dateFrom = invalidRange ? defaultFrom : parsedFrom ?? defaultFrom;
  const dateTo = invalidRange ? today : parsedTo ?? today;
  const rangeStart = assignmentDayWindow(dateFrom).from;
  const rangeEnd = assignmentDayWindow(dateTo).to;
  const supabase = await createClient();
  let leadsQuery = supabase.from("leads")
    .select("id,lead_sequence_id,name,phone,city,disease,meta_campaign_name,meta_campaign_id,assigned_to,status,workflow_bucket,fresh_pending_since,assigned_fresh_since,follow_up_date,remarks,created_at", { count: "exact" })
    .eq("source", "Meta Ads")
    .gte("created_at", rangeStart)
    .lt("created_at", rangeEnd);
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
  const leadsByDay = new Map<string, typeof leads>();
  for (const lead of leads) {
    const day = metaCsvToday(new Date(lead.created_at));
    leadsByDay.set(day, [...(leadsByDay.get(day) ?? []), lead]);
  }
  const campaignHref = (campaign?: string) => `/dashboard/marketing?${new URLSearchParams({
    ...(campaign ? { campaign } : {}),
    from: dateFrom,
    to: dateTo,
  })}`;
  const href = (page: number) => `/dashboard/marketing?${new URLSearchParams({
    ...(campaignId ? { campaign: campaignId } : unmatched ? { campaign: "unmatched" } : {}),
    from: dateFrom,
    to: dateTo,
    page: String(page),
  })}`;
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
              <Link prefetch={false} aria-current={campaign.id === campaignId ? "page" : undefined} className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-3 text-sm hover:border-blue-500 dark:border-slate-800 aria-[current=page]:border-blue-600" href={campaignHref(campaign.id)}>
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
          <Link className="underline" href={campaignHref()} prefetch={false}>All Meta leads</Link>
          <Link className="underline" href={campaignHref("unmatched")} prefetch={false}>Unmatched</Link>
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
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-semibold">{title}{leadResult.count !== null ? ` · ${leadResult.count.toLocaleString()} leads` : ""}</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Meta leads received from {dateFrom} to {dateTo} (IST), grouped by day.</p>
          </div>
        </div>
        <form action="/dashboard/marketing" method="get" className="mt-4 flex flex-wrap items-end gap-3">
          {(campaignId || unmatched) && <input type="hidden" name="campaign" value={campaignId ?? "unmatched"} />}
          <label className="flex flex-col gap-1 text-sm font-medium">
            From (IST)
            <input name="from" type="date" required defaultValue={dateFrom} max={today} className={field} />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            To (IST)
            <input name="to" type="date" required defaultValue={dateTo} max={today} className={field} />
          </label>
          <button type="submit" className="min-h-10 rounded-lg bg-blue-700 px-3 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2">
            Apply date range
          </button>
          <button type="submit" formAction="/dashboard/marketing/export" className="min-h-10 rounded-lg border border-slate-300 px-3 text-sm font-medium hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:border-slate-700 dark:hover:bg-slate-900">
            Download this range
          </button>
        </form>
        {invalidRange && <p role="alert" className="mt-2 text-sm text-rose-700">Choose a valid date range that ends today or earlier. Showing the latest 7 days instead.</p>}
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
          Includes current owner, CRM status, follow-up date, and notes. {campaignId || unmatched ? "The campaign selection is preserved." : "All campaigns, including unmatched leads, are included."}
        </p>
        {leadResult.error ? <p role="alert" className="mt-3 text-sm">Saved Meta leads could not be loaded.</p>
          : leads.length === 0 ? <p className="mt-4 rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">No Meta leads were received in this date range.</p>
          : <div className="mt-4 space-y-5">
            {[...leadsByDay.entries()].map(([day, dayLeads]) => (
              <section key={day} aria-labelledby={`meta-day-${day}`}>
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
                  <h3 id={`meta-day-${day}`} className="font-semibold">{receivedDate.format(new Date(`${day}T12:00:00+05:30`))}</h3>
                  <span className="text-sm tabular-nums text-slate-500">{dayLeads.length} on this page</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[66rem] text-left text-sm">
                    <thead className="bg-slate-50 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                      <tr>
                        <th scope="col" className="px-3 py-2">Received</th>
                        <th scope="col" className="px-3 py-2">Lead</th>
                        <th scope="col" className="px-3 py-2">Campaign</th>
                        <th scope="col" className="px-3 py-2">Owner</th>
                        <th scope="col" className="px-3 py-2">Status</th>
                        <th scope="col" className="px-3 py-2">Follow-up</th>
                        <th scope="col" className="px-3 py-2">Latest note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {dayLeads.map((lead) => (
                        <tr key={lead.id} className="align-top hover:bg-slate-50 dark:hover:bg-slate-900/60">
                          <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-600">{receivedDateTime.format(new Date(lead.created_at))}</td>
                          <td className="px-3 py-3">
                            <Link prefetch={false} href={`/dashboard/leads?month=all&focusLead=${encodeURIComponent(lead.id)}#lead-list`} className="font-semibold text-blue-700 underline-offset-2 hover:underline dark:text-blue-300">{lead.name || "Unnamed lead"}</Link>
                            <p className="mt-1 text-xs text-slate-600">{lead.phone || "No phone"}{lead.city ? ` · ${lead.city}` : ""}{lead.disease ? ` · ${lead.disease}` : ""}</p>
                          </td>
                          <td className="max-w-48 px-3 py-3">{lead.meta_campaign_name || "Unmatched"}</td>
                          <td className="whitespace-nowrap px-3 py-3">{lead.assigned_to && lead.assigned_to !== "-" ? lead.assigned_to : "Unassigned"}</td>
                          <td className="whitespace-nowrap px-3 py-3"><span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-medium text-slate-800 dark:bg-slate-800 dark:text-slate-100">{leadWorkflowLabel(lead, new Date())}</span></td>
                          <td className="whitespace-nowrap px-3 py-3 text-xs">{displayFollowUpDate(lead.follow_up_date)}</td>
                          <td className="max-w-64 px-3 py-3"><p className="line-clamp-3 min-w-0 break-words text-xs text-slate-600 dark:text-slate-300" title={lead.remarks && lead.remarks !== "-" ? lead.remarks : undefined}>{lead.remarks && lead.remarks !== "-" ? lead.remarks : "No note"}</p></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>}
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
