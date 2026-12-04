import Link from "next/link";
import { ChevronDown } from "lucide-react";

import type { TeamStats } from "@/app/actions/leads";
import { getInitials } from "@/lib/utils";
import { leadsHref, type LeadListFilters } from "./lead-filters";

function StatChip({ label, value, className, href, name, countLabel = "leads", reloadOnOpen = false }: { label: string; value: number; className: string; href: string; name: string; countLabel?: string; reloadOnOpen?: boolean }) {
  const content = (
    <>
      <span className="text-xl font-semibold leading-none tracking-tight tabular-nums">{value.toLocaleString()}</span>
      <span className="mt-1 text-[11px] font-medium leading-tight">{label}</span>
    </>
  );
  const classNames = `flex min-h-12 min-w-0 flex-col justify-center rounded-lg px-2 py-1.5 transition-colors hover:ring-1 hover:ring-blue-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${className}`;
  const ariaLabel = `${name}: ${label}, ${value} ${countLabel}. View matching leads`;

  return reloadOnOpen
    ? <a href={`${href}#lead-list`} aria-label={ariaLabel} className={classNames}>{content}</a>
    : <Link href={`${href}#lead-list`} prefetch={false} aria-label={ariaLabel} className={classNames}>{content}</Link>;
}

// Keep the full current-status breakdown available when an agent card expands.
const PERMANENT_STATUSES = [
  "DNP", "DNP2", "DNP3", "RNR", "Not Interested", "Didn't Enquired",
  "Budget Issue", "Location Issue", "Language Issue", "Non Surgical",
  "Lost", "Invalid Number", "CallBack", "Wrong Number", "Follow-Up",
] as const;

function appointmentPeriodLabel(period: { from: string; to: string }): string {
  const from = new Date(period.from + "T12:00:00Z");
  const to = new Date(period.to + "T12:00:00Z");
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) return "This calendar month";
  const monthYear = new Intl.DateTimeFormat("en-IN", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(to);
  return String(from.getUTCDate()) + "–" + String(to.getUTCDate()) + " " + monthYear;
}
export function TeamOverview({
  team,
  filters,
}: {
  team: TeamStats;
  filters?: Pick<LeadListFilters, "assigned">;
}) {
  const assignedFilter = filters?.assigned ?? "";
  const currentMonth = team.appointmentPeriod.from.slice(0, 7);
  const employees = assignedFilter
    ? team.employees.filter((employee) => employee.name.toLocaleLowerCase() === assignedFilter.toLocaleLowerCase())
    : team.employees;

  if (employees.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        {assignedFilter
          ? "No matching agent summary is available for this selection."
          : "No team members found yet. Add employees from the settings page to see their lead stats here."}
      </p>
    );
  }

  return (
    <section aria-label="Team overview" className="grid grid-cols-1 items-start gap-3 md:grid-cols-2 2xl:grid-cols-3">
      {employees.map((employee) => (
        <article
          key={employee.id}
          className="min-w-0 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition-colors hover:border-blue-200"
        >
          <details className="group/agent">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 [&::-webkit-details-marker]:hidden">
              <span className="flex min-w-0 items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-sm font-semibold text-blue-800 ring-1 ring-blue-100">
                  {getInitials(employee.name)}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-slate-950">{employee.name}</span>
                  <span className="block text-xs text-slate-500">Expand for all lead statuses</span>
                </span>
              </span>
              <ChevronDown className="size-4 shrink-0 text-slate-500 transition-transform group-open/agent:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
            </summary>
            <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-600">Lost review queue</p>
                <StatChip name={employee.name} href={leadsHref({ assigned: employee.name, bucket: "lost" })} label="Lost review queue" value={employee.lost} className="bg-rose-50 text-rose-700" />
              </div>
              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-600">All current dispositions · all dates</p>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-5">
                  {PERMANENT_STATUSES.map((status) => (
                    <StatChip
                      key={status}
                      name={employee.name}
                      href={leadsHref({ assigned: employee.name, status })}
                      label={status}
                      value={status === "Lost" ? employee.statuses.Dropped ?? employee.statuses.Lost ?? 0 : employee.statuses[status] ?? 0}
                      className="bg-blue-50 text-blue-800"
                    />
                  ))}
                </div>
              </div>
              <p className="text-[10px] text-slate-500">Disposition counts are all-time. Appointment counts use this month&apos;s appointment dates.</p>
            </div>
          </details>
          <div className="mt-3">
            <h3 className="mb-1.5 text-xs font-semibold text-slate-700">Lead activity</h3>
            <div className="grid grid-cols-6 gap-1.5 [&>a]:col-span-2 [&>a:nth-child(n+4)]:col-span-3">
              <StatChip name={employee.name} href={leadsHref({ assigned: employee.name })} label="Total leads" value={employee.total} className="bg-slate-100 text-slate-700" />
              <StatChip name={employee.name} href={leadsHref({ assigned: employee.name, bucket: "fresh" })} label="Fresh leads" value={employee.fresh} className="bg-blue-50 text-blue-700" />
              <StatChip name={employee.name} href={leadsHref({ assigned: employee.name, bucket: "new", allMonths: true })} label="New leads" value={employee.newLeads} className="bg-indigo-50 text-indigo-700" />
              <StatChip name={employee.name} href={leadsHref({ assigned: employee.name, bucket: "dnp" })} label="DNP" value={(employee.statuses.DNP ?? 0) + (employee.statuses.DNP2 ?? 0) + (employee.statuses.DNP3 ?? 0)} className="bg-amber-50 text-amber-800" />
              <StatChip name={employee.name} href={leadsHref({ assigned: employee.name, bucket: "followup" })} label="Follow up" value={employee.followUp} className="bg-sky-50 text-sky-700" />
            </div>
          </div>
          <div className="mt-3 border-t border-slate-100 pt-2.5">
            <h3 className="mb-1.5 text-xs font-semibold text-slate-700">
              Appointments <span className="font-normal text-slate-500">· {appointmentPeriodLabel(team.appointmentPeriod)}</span>
            </h3>
            <div className="grid grid-cols-4 gap-1.5">
              <StatChip name={employee.name} label="OPD Done" value={employee.opdDone} href={leadsHref({ assigned: employee.name, appointment: "opdDone", appointmentMonth: currentMonth })} reloadOnOpen className="bg-blue-50 text-blue-700" />
              <StatChip name={employee.name} label="OPD Booked" value={employee.opdBooked} href={leadsHref({ assigned: employee.name, appointment: "opdBooked", appointmentMonth: currentMonth })} reloadOnOpen className="bg-amber-50 text-amber-700" />
              <StatChip name={employee.name} label="IPD Done" value={employee.ipd} href={leadsHref({ assigned: employee.name, appointment: "ipdDone", appointmentMonth: currentMonth })} reloadOnOpen className="bg-blue-50 text-blue-800" />
              <StatChip name={employee.name} label="IPD Booked" value={employee.ipdBooked} href={leadsHref({ assigned: employee.name, appointment: "ipdBooked", appointmentMonth: currentMonth })} reloadOnOpen className="bg-blue-50 text-blue-800" />
            </div>
          </div>
        </article>
      ))}
    </section>
  );
}
