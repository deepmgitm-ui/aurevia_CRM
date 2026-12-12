import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/app/actions/leads";
import { META_AGENT_PERIODS, metaAgentFilters } from "@/lib/meta-agent-report";
import { loadMetaAgentReport } from "@/lib/meta-agent-report-server";
import { metaCsvToday } from "@/lib/meta-daily-csv";

const PATH = "/dashboard/marketing/agent-report";
const panel = "rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-950";
const field = "min-h-10 rounded-lg border border-slate-300 bg-transparent px-2 dark:border-slate-700";

export default async function MetaAgentReportPage({ searchParams }: {
  searchParams: Promise<{ campaign?: string; date?: string; period?: string }>;
}) {
  const viewer = await getViewer();
  if (!viewer.success || !viewer.data) redirect("/login");
  if (viewer.data.role !== "admin" && viewer.data.role !== "manager") redirect("/dashboard");
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const field of ["campaign", "date", "period"] as const) {
    if (typeof raw[field] === "string") params.set(field, raw[field]);
  }
  const now = new Date();
  const today = metaCsvToday(now);
  const filters = metaAgentFilters(params, now);
  const report = filters ? await loadMetaAgentReport(filters).catch(() => null) : null;
  const download = filters ? new URLSearchParams({
    ...(filters.campaign ? { campaign: filters.campaign } : {}),
    date: filters.date,
    period: filters.period,
  }) : null;
  const scopeParams = filters?.campaign ? "?" + new URLSearchParams({ campaign: filters.campaign }) : "";

  return (
    <div className="space-y-5">
      <section className={panel}>
        <Link className="text-sm underline" href={"/dashboard/marketing" + scopeParams} prefetch={false}>Back to Marketing</Link>
        <h1 className="mt-3 text-2xl font-semibold">Campaign agent report</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          See who owns each campaign&apos;s saved Meta leads today. The date filter uses when the CRM received the lead, not when it was assigned.
        </p>
        <form action={PATH} method="get" className="mt-4 flex flex-wrap items-end gap-3">
          <label className="flex max-w-full flex-col gap-1 text-sm font-medium">
            Campaign
            <select name="campaign" defaultValue={filters?.campaign ?? ""} className={field + " max-w-full"}>
              <option value="">All campaigns</option>
              <option value="unmatched">Unmatched</option>
              {report?.campaigns.map((campaign) => <option value={campaign.id} key={campaign.id}>{campaign.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Period
            <select name="period" defaultValue={filters?.period ?? "day"} className={field}>
              {META_AGENT_PERIODS.map((period) => <option key={period} value={period}>{period[0].toUpperCase() + period.slice(1)}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Date in period (IST)
            <input name="date" type="date" required defaultValue={filters?.date ?? today} max={today} className={field} />
          </label>
          <button type="submit" className="min-h-10 rounded-lg bg-blue-600 px-3 text-sm font-medium text-white hover:bg-blue-700">Apply filters</button>
        </form>
        {!filters && <p role="alert" className="mt-3 text-sm">Choose a valid date, period, and campaign.</p>}
      </section>

      {filters && !report && <p role="alert" className={panel}>Campaign agent report is unavailable. Please refresh and try again.</p>}
      {filters && report && (
        <section className={panel}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">{report.campaignLabel}</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {filters.startDate}{filters.startDate !== filters.endDate && " to " + filters.endDate} (IST)
              </p>
            </div>
            <a href={PATH + "/export?" + download} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium underline dark:border-slate-700">Download report CSV</a>
          </div>
          {!report.configurationAvailable && <p className="mt-3 text-sm">Routing settings could not be loaded; agents with no leads may not appear.</p>}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[24rem] text-left text-sm">
              <thead className="border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th scope="col" className="py-3 pr-3">Current owner</th>
                  <th scope="col" className="px-3 py-3 text-right">Received in period</th>
                  <th scope="col" className="py-3 pl-3 text-right">All-time current leads</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {report.rows.map((row) => (
                  <tr key={row.key}>
                    <th scope="row" className="py-3 pr-3 font-medium">{row.owner}</th>
                    <td className="px-3 py-3 text-right tabular-nums">{row.inPeriod}</td>
                    <td className="py-3 pl-3 text-right tabular-nums">{row.allTime}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-slate-300 font-semibold dark:border-slate-700">
                <tr>
                  <th scope="row" className="py-3 pr-3">Total</th>
                  <td className="px-3 py-3 text-right tabular-nums">{report.total.inPeriod}</td>
                  <td className="py-3 pl-3 text-right tabular-nums">{report.total.allTime}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">
            Reassigned leads count under their current owner. This is not an assignment history.
          </p>
        </section>
      )}
    </div>
  );
}
