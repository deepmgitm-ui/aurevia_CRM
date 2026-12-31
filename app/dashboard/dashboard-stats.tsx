"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";

import { leadsHref } from "./lead-filters";
import { LEAD_STATUS_OPTIONS, leadStatusLabel } from "@/lib/lead-status";

export interface LeadPipelineCardsSummary {
  total: number;
  new: number;
  fresh: number;
  nextFreshAt?: string | null;
  followUp: number;
  dnp: number;
  lost: number;
  opdBooked: number;
  opdDone: number;
  ipdBooked: number;
  ipdDone: number;
  statuses: Record<string, number>;
  appointmentPeriod: { from: string; to: string };
  previousMonthAppointments: {
    opdBooked: number;
    opdDone: number;
    ipdBooked: number;
    ipdDone: number;
  };
  previousMonthAppointmentPeriod: { from: string; to: string };
}

const MONTHLY_APPOINTMENT_STATUSES = new Set(["OPD Booked", "OPD Done", "IPD Booked", "IPD Done"]);

function monthlyAppointmentLabel(period: { from: string; to: string }): string {
  const from = new Date(period.from + "T12:00:00Z");
  const to = new Date(period.to + "T12:00:00Z");
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) return "Current calendar month";
  const monthYear = new Intl.DateTimeFormat("en-IN", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(to);
  return String(from.getUTCDate()) + "-" + String(to.getUTCDate()) + " " + monthYear;
}

export function DashboardStats({
  summary,
  assignedTo,
  dailyNewLeads,
  showTotal,
  showPreviousMonthAppointments = true,
  appointmentMonth,
  filterParams,
}: {
  summary: LeadPipelineCardsSummary;
  assignedTo?: string;
  dailyNewLeads?: { count: number | null; day: string };
  showTotal?: boolean;
  showPreviousMonthAppointments?: boolean;
  appointmentMonth?: string;
  filterParams?: Record<string, string | string[] | undefined>;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!summary.nextFreshAt) return;
    const dueAt = Date.parse(summary.nextFreshAt);
    if (!Number.isFinite(dueAt)) return;
    const timer = window.setTimeout(() => router.refresh(), Math.max(0, dueAt - Date.now() + 25));
    return () => window.clearTimeout(timer);
  }, [router, summary.nextFreshAt]);
  const scope = assignedTo ? { assigned: assignedTo } : {};
  const workflowCards = [
    ...((showTotal ?? !dailyNewLeads) ? [{ label: "Total Leads", value: summary.total, href: leadsHref({ ...scope, allMonths: true }), tone: "border-slate-200 bg-white text-slate-800" }] : []),
    { label: "New", detail: "Untouched leads carried over from earlier days.", value: summary.new, href: leadsHref({ ...scope, bucket: "new", age: "", month: "", allMonths: true }), tone: "border-indigo-200 bg-indigo-50 text-indigo-800" },
    { label: "Fresh", detail: "Today's newly added leads. Untouched leads move to New at midnight.", value: summary.fresh, href: leadsHref({ ...scope, bucket: "fresh", age: "", month: "", allMonths: true }), tone: "border-blue-200 bg-blue-50 text-blue-800" },
    { label: "Follow Up Work", detail: "Today's scheduled callbacks and pending tasks.", value: summary.followUp, href: leadsHref({ ...scope, bucket: "followup", age: "", month: "", allMonths: true }), tone: "border-sky-200 bg-sky-50 text-sky-800" },
  ];
  // New and Fresh share the stored untouched bucket; their displayed counts
  // split at India midnight, so Fresh resets every clinic day.
  const statusCards = LEAD_STATUS_OPTIONS.filter((status) => status !== "New" && !MONTHLY_APPOINTMENT_STATUSES.has(status)).map((status) => ({
    label: status === "IPD Done" ? "Converted / Won" : leadStatusLabel(status),
    detail: status === "Follow-Up" ? "Contacted leads scheduled for a specific callback date."
      : status === "DNP" || status.startsWith("DNP") ? "Attempted calls with no response. Needs retry."
      : status === "Dropped" ? "Uninterested or disqualified leads. Pending review/deletion."
      : status === "OPD Done" || status === "IPD Done" ? "Successfully closed leads."
      : undefined,
    value: summary.statuses[status] ?? 0,
    href: leadsHref({ ...scope, status, age: "", month: "", allMonths: true }),
    tone: status.includes("OPD") ? (status === "OPD Done" ? "border-blue-200 bg-blue-50 text-blue-800" : "border-amber-200 bg-amber-50 text-amber-800")
      : status.includes("IPD") ? (status === "IPD Done" ? "border-purple-200 bg-purple-50 text-purple-800" : "border-violet-200 bg-violet-50 text-violet-800")
      : ["Dropped", "Not Interested", "Didn't Enquired", "Budget Issue", "Location Issue", "Non Surgical", "Invalid Number", "Wrong Number"].includes(status) ? "border-rose-200 bg-rose-50 text-rose-800"
      : status === "Follow-Up" ? "border-sky-200 bg-sky-50 text-sky-800"
      : "border-slate-200 bg-white text-slate-800",
  }));

  const monthlyAppointmentCards = [
    { label: "OPD Booked", appointment: "opdBooked" as const, value: summary.opdBooked, previousMonthValue: summary.previousMonthAppointments.opdBooked, tone: "border-amber-200 bg-amber-50 text-amber-800" },
    { label: "OPD Done", appointment: "opdDone" as const, value: summary.opdDone, previousMonthValue: summary.previousMonthAppointments.opdDone, tone: "border-blue-200 bg-blue-50 text-blue-800" },
    { label: "IPD Booked", appointment: "ipdBooked" as const, value: summary.ipdBooked, previousMonthValue: summary.previousMonthAppointments.ipdBooked, tone: "border-violet-200 bg-violet-50 text-violet-800" },
    { label: "IPD Done", appointment: "ipdDone" as const, value: summary.ipdDone, previousMonthValue: summary.previousMonthAppointments.ipdDone, tone: "border-purple-200 bg-purple-50 text-purple-800" },
  ];
  const currentAppointmentMonth = appointmentMonth || summary.appointmentPeriod.from.slice(0, 7);
  const selectedAppointmentLabel = monthlyAppointmentLabel(summary.appointmentPeriod);
  const currentMonth = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
  const preservedFilterEntries = Object.entries(filterParams ?? {}).flatMap(([key, value]) => {
    if (key === "appointmentMonth" || key === "page" || value === undefined) return [];
    return (Array.isArray(value) ? value : [value]).map((item, index) => ({ key: `${key}-${index}`, name: key, value: item }));
  });
  const previousAppointmentMonth = summary.previousMonthAppointmentPeriod.from.slice(0, 7);
  const previousMonthLabel = summary.previousMonthAppointmentPeriod.from
    ? monthlyAppointmentLabel(summary.previousMonthAppointmentPeriod)
    : "last month";

  const renderCard = (card: { label: string; detail?: string; value: number | null; href: string; tone: string }, index: number, compact = false) => (
    <Link
      key={card.label}
      href={`${card.href}#lead-list`}
      style={{ animationDelay: `${index * 30}ms` }}
      aria-label={`${card.label}: ${card.value === null ? "unavailable" : card.value.toLocaleString()}. View matching leads`}
      className={`crm-motion-in crm-card-interactive rounded-lg border shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${compact ? "flex min-h-[62px] flex-col items-center justify-center px-1.5 py-1.5 text-center" : "px-3 py-2.5"} ${card.tone}`}
    >
      <p className={compact ? "line-clamp-2 min-h-7 text-[10px] font-semibold leading-tight" : "text-[11px] font-semibold leading-snug"}>{card.label}</p>
      <p className={`${compact ? "mt-0.5 text-lg" : "mt-1 text-xl"} font-semibold tabular-nums leading-none`}>{card.value === null ? "-" : card.value.toLocaleString()}</p>
      {card.detail && !compact && <p className="mt-1 text-[10px] leading-snug opacity-80">{card.detail}</p>}
      {!compact && <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium">
        View leads <ArrowRight className="size-3" aria-hidden="true" />
      </span>}
    </Link>
  );

  return (
    <div className="space-y-5">
      <section aria-label="Lead workflow summary" className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-800">Workflow overview</h2>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{workflowCards.map((card, index) => renderCard(card, index))}</div>
      </section>
      <section aria-label="Lead counts by current status">
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 2xl:grid-cols-8">{statusCards.map((card, index) => renderCard(card, index, true))}</div>
      </section>
      <section aria-label="Monthly appointment counts" className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
          <h2 className="text-sm font-semibold text-slate-800">Monthly appointment counts</h2>
          <p className="mt-1 text-xs text-slate-500">{selectedAppointmentLabel} appointment totals{showPreviousMonthAppointments ? ", with the previous month for comparison." : "."}</p>
          </div>
          <form action="/dashboard/leads" method="get" className="flex items-end gap-2">
            {preservedFilterEntries.map((entry) => <input key={entry.key} type="hidden" name={entry.name} value={entry.value} />)}
            <label className="text-xs font-medium text-slate-700">
              Month
              <input aria-label="Choose OPD and IPD month" className="mt-1 block min-h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900 shadow-sm outline-none focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600/20" type="month" name="appointmentMonth" defaultValue={appointmentMonth || currentMonth} />
            </label>
            <button type="submit" className="min-h-9 rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">Apply</button>
          </form>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {monthlyAppointmentCards.map((card) => (
            <div key={card.label} className={"crm-motion-in rounded-lg border px-2.5 py-2 shadow-sm " + card.tone}>
              <a href={`${leadsHref({ ...scope, appointment: card.appointment, appointmentMonth: currentAppointmentMonth })}#lead-list`} aria-label={`${card.label}: ${card.value.toLocaleString()} this month. View matching leads`} className="block rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
                <p className="text-[11px] font-semibold leading-snug">{card.label}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums leading-none">{card.value.toLocaleString()}</p>
                <p className="mt-1 text-[10px] font-semibold leading-snug underline underline-offset-2">{selectedAppointmentLabel} · Open matching leads →</p>
              </a>
              {showPreviousMonthAppointments && <a href={`${leadsHref({ ...scope, appointment: card.appointment, appointmentMonth: previousAppointmentMonth })}#lead-list`} aria-label={`${card.label}: ${card.previousMonthValue.toLocaleString()} ${previousMonthLabel}. View matching leads`} className="mt-0.5 block rounded py-1 text-[10px] leading-snug underline underline-offset-2 opacity-90 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">{previousMonthLabel}: <span className="font-semibold tabular-nums">{card.previousMonthValue.toLocaleString()}</span> · Open leads →</a>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
