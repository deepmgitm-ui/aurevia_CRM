import Link from "next/link";
import Alert from "@mui/material/Alert";
import { X } from "lucide-react";

import {
  getLeadsPage,
  getLeadPipelineSummary,
  getDailyWorkCounts,
  getTeamStats,
  getViewer,
  getPipelineInsights,
} from "@/app/actions/leads";
import { getMasterData } from "@/app/actions/master-data";
import { MASTER_DATA_SEED } from "@/lib/master-data";

import { DashboardStats } from "../dashboard-stats";
import {
  describeActiveFilters,
  hasLeadFilters,
  leadsHref,
  parseLeadFilters,
} from "../lead-filters";
import { LeadsTable } from "../leads-table";
import { TeamOverview } from "../team-overview";
import { AssignmentFilterTabs } from "./assignment-filter-tabs";
import { clinicDate } from "@/lib/attendance";
import { GlobalLeadFilters } from "./global-lead-filters";
import { LeadsBySource } from "./leads-by-source";

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Drill-down filters come straight from the URL (?stage=&treatment=&age=&city=)
  // so a chart click, a shared link and a page refresh all resolve identically.
  const params = await searchParams;
  const today = clinicDate();
  const parsedFilters = parseLeadFilters(params);
  const filters = parsedFilters;
  const leadId = (value: string | string[] | undefined) =>
    typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : "";
  const initialOpenLeadId = leadId(params.openLead);
  const focusedLeadId = leadId(params.focusLead);
  const isFiltered = hasLeadFilters(filters);
  const activeChips = isFiltered ? describeActiveFilters(filters) : [];

  // Server-side pagination: only the first 50 leads are fetched, counts feed
  // the stat cards so they stay accurate without loading the whole table.
  const [leadsResult, viewerResult, teamResult, employeeSummaryResult, dailyNewLeadsResult, focusedLeadResult, sourceInsightsResult, masterDataResult] = await Promise.all([
    getLeadsPage(1, 50, filters.q, "", "", filters),
    getViewer(),
    getTeamStats(filters.appointmentMonth),
    getLeadPipelineSummary(filters.assigned, filters.appointmentMonth),
    getDailyWorkCounts(today),
    initialOpenLeadId || focusedLeadId
      ? getLeadsPage(1, 2, "", "", "", {}, [...new Set([initialOpenLeadId, focusedLeadId].filter(Boolean))])
      : Promise.resolve(null),
    getPipelineInsights(),
    getMasterData(),
  ]);
  const viewer = viewerResult.success ? viewerResult.data : null;
  const leadsPage = leadsResult.success ? leadsResult.data : { leads: [], total: 0, totalPages: 1 };
  const requestedRows = focusedLeadResult?.success ? focusedLeadResult.data.leads : [];
  const focusedLead = requestedRows.find((row) => row.id === focusedLeadId) ?? null;
  const openLead = requestedRows.find((row) => row.id === initialOpenLeadId) ?? null;
  const team = teamResult.success ? teamResult.data : null;
  const sourceCounts = new Map<string, number>();
  if (sourceInsightsResult.success) {
    for (const row of sourceInsightsResult.data.bySource) sourceCounts.set(row.label, row.count);
  }
  for (const source of (masterDataResult.success ? masterDataResult.data?.lists.sources : null) ?? MASTER_DATA_SEED.sources) {
    if (!sourceCounts.has(source)) sourceCounts.set(source, 0);
  }
  const sourceRows = [...sourceCounts].map(([source, count]) => ({
    source,
    label: source === "-" ? "Unknown source" : source,
    count,
  })).sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
  const canViewAssignments = viewer?.role === "admin" || viewer?.role === "manager";
  const pipelineSummary = employeeSummaryResult.success ? employeeSummaryResult.data : null;
  const cardAssignedTo = viewer?.role === "employee" ? viewer.name : filters.assigned;
  const dailyNewLeadsCount = viewer?.role !== "employee" && filters.assigned
    ? team?.employees.find((employee) => employee.name.toLocaleLowerCase() === filters.assigned.toLocaleLowerCase())?.newLeads ?? null
    : dailyNewLeadsResult.success ? dailyNewLeadsResult.data.assigned : null;

  // `counts` is the viewer's whole pipeline (unfiltered), `leadsPage.total` is the
  // filtered result — the difference is what the filters are hiding. When that is
  // the whole pipeline (e.g. 892 leads, 0 shown) the page says so instead of
  // looking like an empty database.
  const totalInScope = pipelineSummary?.total ?? leadsPage.total;
  const hiddenByFilters = Math.max(totalInScope - leadsPage.total, 0);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-950 sm:text-3xl">
          {isFiltered ? "Filtered Leads" : "All Leads"}
        </h1>
        <p className="mt-2 text-sm text-slate-500">
          {isFiltered
            ? `Showing leads matching ${activeChips.join(" · ")}.`
            : "Review and manage every lead in your pipeline."}
        </p>
      </div>
      {viewer && <GlobalLeadFilters filters={filters} params={params} />}
      {(!viewer || !leadsResult.success || !employeeSummaryResult.success) && (
        <Alert severity="error" role="alert">
          Some lead information could not be loaded. <a href="" className="font-semibold underline">Reload this page</a> to try again.
        </Alert>
      )}
      {viewer && pipelineSummary && <DashboardStats
        summary={pipelineSummary}
        assignedTo={cardAssignedTo}
        dailyNewLeads={{ count: dailyNewLeadsCount, day: today }}
        showTotal={viewer?.role !== "employee"}
        showPreviousMonthAppointments={!filters.assigned}
        appointmentMonth={filters.appointmentMonth}
        filterParams={params}
      />}
      {viewer?.role === "admin" && <LeadsBySource rows={sourceRows} filters={filters} />}
      {viewer && params.openLead && !openLead && (
        <Alert severity="warning">This lead is unavailable or you do not have access.</Alert>
      )}
      {viewer && !dailyNewLeadsResult.success && !filters.assigned && (
        <Alert severity="warning">Today’s new lead count is temporarily unavailable. Reload this page to try again.</Alert>
      )}
      {viewer && !teamResult.success && canViewAssignments && (
        <Alert severity="warning">Team assignment counts are temporarily unavailable. Reload this page to try again.</Alert>
      )}
      {canViewAssignments && team && !filters.assigned && (
        <>
          <AssignmentFilterTabs team={team} filters={filters} />
          <section aria-label="Leads by team member" className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Agent-wise assigned leads</h2>
              <p className="mt-1 text-xs text-slate-500">
                Tap a category to view that agent’s matching leads, or their name to view all assigned leads.
              </p>
            </div>
            <TeamOverview team={team} filters={filters} />
          </section>
        </>
      )}
      {/* "Leads 0" scare: a filtered list (from a chart click or a shared link)
          used to look like an empty database. The banner always states how many
          leads exist and how many the filters are hiding. */}
      {isFiltered && leadsResult.success && employeeSummaryResult.success && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <div>
            <p className="text-sm font-semibold text-amber-900">
              {hiddenByFilters > 0
                ? `${hiddenByFilters.toLocaleString()} of ${totalInScope.toLocaleString()} leads in this selection are hidden by these filters.`
                : "Filters are active on this list."}
            </p>
            <p className="mt-1 text-xs text-amber-800">
              Showing {leadsPage.total.toLocaleString()} matching lead{leadsPage.total === 1 ? "" : "s"} ·{" "}
              {activeChips.join(" · ")}
            </p>
          </div>
          <Link
            href={leadsHref({ assigned: filters.assigned, allMonths: true })}
            className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-medium text-amber-900 shadow-sm transition-colors hover:bg-amber-100"
          >
            <X className="size-4" aria-hidden="true" />
            Show all {totalInScope.toLocaleString()} leads
          </Link>
        </div>
      )}
      {/* Key remounts on every filter change so the table drops its loaded page
          and refetches page 1 of the new result set. */}
      {viewer && leadsResult.success && <section id="lead-list" className="scroll-mt-6" aria-label="Matching leads">
        <LeadsTable
          key={`${today}:${JSON.stringify(filters)}:${focusedLeadId}`}
          leads={leadsPage.leads}
          initialTotal={leadsPage.total}
          initialTotalPages={leadsPage.totalPages}
          workflowNow={new Date().toISOString()}
          initialOpenLeadId={initialOpenLeadId}
          initialOpenLead={openLead}
          initialFocusedLead={isFiltered ? null : focusedLead}
          role={viewer?.role ?? "employee"}
          viewerId={viewer?.id ?? ""}
          filters={filters}
        />
      </section>}
    </div>
  );
}
