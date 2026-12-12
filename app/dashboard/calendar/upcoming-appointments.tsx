"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarCheck, Phone, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppointmentStatusActions } from "./appointment-status-actions";
import { AppointmentEditor } from "./appointment-editor";
import { PhonePreview } from "../phone-preview";
import type { CalendarAppointment } from "./actions";
import { appointmentCategory, summarizeCalendarVisits } from "@/lib/appointments";

export function UpcomingAppointments({ items, pastItems, undatedItems, todayIso, canEdit, showAttribution, agents, initialView = "upcoming" }: { items: CalendarAppointment[]; pastItems: CalendarAppointment[]; undatedItems: CalendarAppointment[]; todayIso: string; canEdit: boolean; showAttribution: boolean; agents: string[]; initialView?: "upcoming" | "past" }) {
  const [view, setView] = useState(initialView);
  const [period, setPeriod] = useState("all");
  const [kind, setKind] = useState("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(12);
  const weekEnd = new Date(todayIso + "T00:00:00Z");
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
  const query = search.trim().toLowerCase();
  const yesterday = new Date(todayIso + "T00:00:00Z");
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const pastWeekStart = new Date(todayIso + "T00:00:00Z");
  pastWeekStart.setUTCDate(pastWeekStart.getUTCDate() - 7);
  const undatedWeekStart = new Date(todayIso + "T00:00:00Z");
  undatedWeekStart.setUTCDate(undatedWeekStart.getUTCDate() - 6);
  const [appointmentStatus,setAppointmentStatus]=useState("all");
  const sourceItems = view === "past" ? pastItems : items;
  const filtered = sourceItems.filter((item) =>
    (appointmentStatus==="all" || item.appointmentStatus===appointmentStatus) &&
    (period !== "today" || item.date === (view === "past" ? yesterday.toISOString().slice(0, 10) : todayIso)) &&
    (period !== "week" || (view === "past" ? item.date >= pastWeekStart.toISOString().slice(0, 10) : item.date <= weekEnd.toISOString().slice(0, 10))) &&
    (kind === "all" || (kind === "ipd" ? item.kind === "ipdDone" : item.kind !== "ipdDone")) &&
    (!query || `${item.leadName} ${item.phone} ${item.agent}`.toLowerCase().includes(query)),
  );
  const filteredUndated = view === "upcoming" ? undatedItems.filter((item) =>
    (appointmentStatus === "all" || item.appointmentStatus === appointmentStatus) &&
    (period === "all" || (period === "today" ? item.date === todayIso : item.date >= undatedWeekStart.toISOString().slice(0, 10) && item.date <= todayIso)) &&
    (kind === "all" || (kind === "ipd" ? item.kind === "ipdDone" : item.kind !== "ipdDone")) &&
    (!query || `${item.leadName} ${item.phone} ${item.agent} ${item.bookedBy ?? ""}`.toLowerCase().includes(query)),
  ) : [];
  const todayTotals = summarizeCalendarVisits(items.filter((item) => item.date === todayIso));
  return (
    <section aria-label={view === "past" ? "Past appointments" : "Upcoming appointments"} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 bg-slate-50/60 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-semibold text-slate-900"><CalendarCheck aria-hidden="true" className="size-5 text-blue-600" />Patient schedule</h2>
          <p className="text-sm text-slate-600">Today: <strong>{todayTotals.patients} unique patients</strong> · <strong>{todayTotals.visits} appointments</strong></p>
        </div>
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Appointment view">
          {[{ key: "upcoming", label: "Upcoming Appointments", count: items.length + undatedItems.length }, { key: "past", label: "Past Appointments", count: pastItems.length }].map((tab) => <button key={tab.key} type="button" aria-pressed={view === tab.key} onClick={() => { setView(tab.key as "upcoming" | "past"); setPeriod("all"); setLimit(12); }} className={`rounded-lg px-3 py-2 text-sm font-semibold ${view === tab.key ? "bg-blue-600 text-white" : "bg-white text-slate-600 hover:bg-slate-100"}`}>{tab.label} ({tab.count})</button>)}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <select aria-label="Appointment period" value={period} onChange={(event) => { setPeriod(event.target.value); setLimit(12); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
            <option value="all">{view === "past" ? "Past 90 days" : "Next 90 days"}</option><option value="today">{view === "past" ? "Yesterday" : "Today"}</option><option value="week">{view === "past" ? "Last 7 days" : "Next 7 days"}</option>
          </select>
          <select aria-label="Appointment type" value={kind} onChange={(event) => { setKind(event.target.value); setLimit(12); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
            <option value="all">All appointments</option><option value="opd">OPD</option><option value="ipd">IPD / Surgery</option>
          </select>
          <select aria-label="Appointment status" value={appointmentStatus} onChange={event=>{setAppointmentStatus(event.target.value);setLimit(12);}} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="all">All statuses</option>{["booked","confirmed","arrived","completed","cancelled","no_show"].map(value=><option key={value} value={value}>{value.replace("_"," ")}</option>)}</select>
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 focus-within:ring-2 focus-within:ring-blue-500">
            <Search aria-hidden="true" className="size-4 shrink-0 text-slate-400" /><input aria-label="Search appointments" placeholder="Search patient, phone, or agent…" value={search} onChange={(event) => { setSearch(event.target.value); setLimit(12); }} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          </label>
        </div>
      </div>
      <div className="p-4 sm:p-5">
        <p role="status" className="mb-3 text-xs text-slate-500">{filtered.length + filteredUndated.length} entries · Dates in clinic time (IST). Entries without an appointment date show when their OPD/IPD booking status was recorded.</p>
        {filtered.length === 0 && filteredUndated.length === 0 ? <div className="rounded-xl bg-slate-50 p-8 text-center"><CalendarCheck aria-hidden="true" className="mx-auto mb-3 size-8 text-slate-400" /><p className="font-medium text-slate-700">No appointments {period === "today" ? (view === "past" ? "yesterday" : "today") : "in this view"}</p><p className="mt-1 text-sm text-slate-500">Try another filter or choose a date in the calendar below.</p></div> : filtered.length > 0 && <>
          {filteredUndated.length > 0 && <h3 className="mb-3 text-sm font-semibold text-slate-700">Appointments with dates</h3>}
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {filtered.slice(0, limit).map((item) => <AppointmentCard key={item.appointmentId} item={item} todayIso={todayIso} canEdit={canEdit} showAttribution={showAttribution} agents={agents} />)}
          </ul>
        </>}
        {filtered.length > limit && <Button variant="outline" className="mt-4 w-full" onClick={() => setLimit((current) => current + 12)}>Show more appointments ({filtered.length - limit} remaining)</Button>}
        {filteredUndated.length > 0 && <section aria-label="OPD and IPD status updates without an appointment date" className="mt-5 border-t border-slate-200 pt-4">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold text-slate-800">OPD/IPD · appointment date needed <span className="font-medium text-slate-500">({filteredUndated.length})</span></h3>
            <p className="text-xs text-slate-500">Status update date and agent are shown.</p>
          </div>
          <ul className="divide-y divide-amber-100 rounded-lg border border-amber-200 bg-amber-50/40">{filteredUndated.slice(0, limit).map((item) => <AppointmentCard key={item.leadId} item={item} todayIso={todayIso} canEdit={canEdit} showAttribution={showAttribution} agents={agents} compact />)}</ul>
          {filteredUndated.length > limit && <Button variant="outline" size="sm" className="mt-2 w-full" onClick={() => setLimit((current) => current + 12)}>Show more date-needed bookings ({filteredUndated.length - limit} remaining)</Button>}
        </section>}
      </div>
    </section>
  );
}

function AppointmentCard({ item, todayIso, canEdit, showAttribution, agents, compact = false }: {
  item: CalendarAppointment;
  todayIso: string;
  canEdit: boolean;
  showAttribution: boolean;
  agents: string[];
  compact?: boolean;
}) {
  const undated = item.dateSource !== "appointment";
  const dateLabel = new Date(item.date + "T00:00:00Z").toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
  const statusUpdatedLabel = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(item.updatedAt));
  const category = appointmentCategory(item.kind, item.appointmentStatus);
  const categoryStyles = {
    opdBooked: "border-cyan-200 bg-cyan-50/70 text-cyan-900",
    opdDone: "border-emerald-200 bg-emerald-50/70 text-emerald-900",
    ipdBooked: "border-orange-200 bg-orange-50/70 text-orange-900",
    ipdDone: "border-violet-200 bg-violet-50/60 text-violet-800",
  }[category];
  const categoryLabels = { opdBooked: "OPD Booked", opdDone: "OPD Done", ipdBooked: "IPD Booked", ipdDone: "IPD Done" };
  if (compact) return <li className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link prefetch={false} href={`/dashboard/leads?q=${encodeURIComponent(item.phone === "-" ? item.leadName : item.phone)}#lead-list`} className="truncate text-sm font-semibold text-slate-900 hover:text-blue-700">{item.leadName}</Link>
        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${categoryStyles}`}>{categoryLabels[category]}</span>
      </div>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
        <span>{item.dateSource === "status-change" ? "Status updated" : "Status recorded"}: <time dateTime={item.updatedAt}>{statusUpdatedLabel}</time></span>
        {showAttribution && item.bookedBy && <span>Updated by {item.bookedBy}</span>}
        <span>Agent: {item.agent === "-" ? "Unassigned" : item.agent}</span>
        {item.phone !== "-" && <PhonePreview value={item.phone} className="text-xs text-slate-600" />}
      </p>
    </div>
    {canEdit && <div className="shrink-0"><AppointmentEditor agents={agents} defaultDate={todayIso} leadId={item.leadId} defaultKind={item.kind} status={item.appointmentStatus} label="Set date" /></div>}
  </li>;
  return <li className={`rounded-xl border p-4 ${categoryStyles}`}>
    <div className="flex items-start justify-between gap-3">
      <Link prefetch={false} href={`/dashboard/leads?q=${encodeURIComponent(item.phone === "-" ? item.leadName : item.phone)}#lead-list`} className="min-w-0 truncate font-semibold text-slate-900 hover:text-blue-700">{item.leadName}</Link>
      <span className={`shrink-0 rounded-lg px-2 py-1 text-xs font-semibold ${undated ? "bg-amber-100 text-amber-900" : item.date === todayIso ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"}`}>{undated ? "Date needed" : item.date === todayIso ? "Today" : dateLabel}</span>
    </div>
    <p className="mt-2 text-xs font-semibold">{item.kindLabel}{item.additionalVisit ? " · Additional visit" : ""}{!undated && item.time ? ` · ${item.time} IST` : ""}{undated ? " · date needed" : ""}</p>
    {undated && <p className="mt-1 text-xs text-slate-600">{item.dateSource === "status-change" ? "Status changed" : "Status first recorded"}: {dateLabel}</p>}
    <p className="mt-1 truncate text-xs text-slate-500">Agent: {item.agent === "-" ? "Unassigned" : item.agent}</p>
    {showAttribution && item.bookedBy && <p className="mt-1 truncate text-xs text-slate-500">Booked by: {item.bookedBy}</p>}
    {showAttribution && item.completedBy && <p className="mt-1 truncate text-xs text-slate-500">Completed by: {item.completedBy}</p>}
    {item.phone !== "-" && <div className="mt-3 flex flex-wrap items-center gap-2"><PhonePreview value={item.phone} className="text-xs text-slate-600" /><a href={`tel:${item.phone.replace(/[^+\d]/g, "")}`} className="inline-flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"><Phone aria-hidden="true" className="size-3.5" />Call</a></div>}
    {item.appointmentId && <AppointmentStatusActions id={item.appointmentId} status={item.appointmentStatus} />}
    {canEdit && <div className="mt-3 flex flex-wrap gap-2">
      <AppointmentEditor agents={agents} defaultDate={undated ? todayIso : item.date} leadId={item.leadId} defaultKind={item.kind} appointmentId={item.appointmentId ?? undefined} updatedAt={item.updatedAt} status={item.appointmentStatus} time={item.time} notes={item.notes} additionalVisit={item.additionalVisit} label={undated ? "Set appointment date" : "Edit appointment"} />
      {!undated && <AppointmentEditor agents={agents} defaultDate={todayIso} defaultKind={item.kind === "ipdDone" ? "ipdDone" : "opdBooked"} leadId={item.leadId} additionalVisit label="Add another visit" />}
    </div>}
  </li>;
}
