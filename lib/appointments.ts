// Aurevia CRM — OPD / IPD appointment dates.
//
// ONE place that answers three questions the whole app keeps asking:
//   1. Which date field does this status own? (OPD Booked → booked date, …)
//   2. Is this status a "Won"? (OPD Done / IPD Done → yes)
//   3. Which date column do I write to?
//
// Keeping all three here is what stops the Leads table, the calendar and the
// dashboard from disagreeing: they all read the SAME map, so a status can
// never show a date box that saves to the wrong column.
//
// "Won" is deliberately NOT a status the team can pick. It is a computed tag:
// reaching OPD Done or IPD Done IS the win, so storing "Won" as a separate
// status would only create a second thing to keep in sync.
export type AppointmentKind = "opdBooked" | "opdDone" | "ipdDone";
export type AppointmentCategory = "opdBooked" | "opdDone" | "ipdBooked" | "ipdDone";

export function appointmentCategory(kind: AppointmentKind, status: string): AppointmentCategory {
  const done = status === "completed" || kind === "opdDone";
  if (kind === "ipdDone") return done ? "ipdDone" : "ipdBooked";
  return done ? "opdDone" : "opdBooked";
}

export interface AppointmentField {
  kind: AppointmentKind;
  /** Column written on the `leads` row. */
  column: "opd_booked_date" | "opd_done_date" | "ipd_done_date";
  /** Label + helper text shown next to the date input. */
  label: string;
  hint: string;
}

/** Status → its date column. Missing key means "this status has no date". */
const APPOINTMENT_BY_STATUS: Record<string, AppointmentField> = {
  "opd booked": {
    kind: "opdBooked",
    column: "opd_booked_date",
    label: "OPD appointment date",
    hint: "The day the patient is scheduled to attend OPD, rather than the day the booking was entered.",
  },
  "consultation booked": {
    kind: "opdBooked",
    column: "opd_booked_date",
    label: "OPD appointment date",
    hint: "The day the patient is scheduled to attend OPD, rather than the day the booking was entered.",
  },
  "opd done": {
    kind: "opdDone",
    column: "opd_done_date",
    label: "OPD date",
    hint: "The day the OPD actually happened.",
  },
  "consultation attended": {
    kind: "opdDone",
    column: "opd_done_date",
    label: "OPD date",
    hint: "The day the OPD actually happened.",
  },
  "ipd booked": {kind:"ipdDone",column:"ipd_done_date",label:"IPD admission date",hint:"The planned day of admission; completion is recorded separately."},
  "surgery scheduled": {kind:"ipdDone",column:"ipd_done_date",label:"IPD admission date",hint:"The planned day of admission; completion is recorded separately."},
  "ipd done": {
    kind: "ipdDone",
    column: "ipd_done_date",
    label: "IPD / surgery date",
    hint: "The day of admission and surgery.",
  },
};

/**
 * The date field this status owns, or null when it has none.
 *
 * Matching is by exact lowered value, NOT a regex: "OPD Booked" and "OPD Done"
 * differ by one word, and a loose /opd/ match would give both the same field.
 * Anything the clinic typed by hand ("ipd done - amit") simply gets no date
 * box rather than a wrong one.
 */
export function appointmentForStatus(status: string): AppointmentField | null {
  const value = (status ?? "").trim().toLowerCase();
  if (!value) return null;
  return APPOINTMENT_BY_STATUS[value] ?? null;
}

interface CalendarRow {
  lead: { id: string; status: string };
  kind: AppointmentKind;
  status: string;
  legacy_column: string | null;
  updated_at: string;
  starts_on: string;
  starts_at?: string | null;
  id: string;
  additional_visit?: boolean;
}

/** Pick one legacy calendar row per lead using its current status and date field. */
export function selectCurrentStatusAppointments<T extends CalendarRow>(rows: T[]): T[] {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    if (row.additional_visit) continue;
    const group = grouped.get(row.lead.id) ?? [];
    group.push(row);
    grouped.set(row.lead.id, group);
  }

  const current: T[] = [];
  for (const group of grouped.values()) {
    const status = group[0].lead.status.trim().toLowerCase();
    const field = appointmentForStatus(status);
    const kind = status === "surgery completed" ? "ipdDone" : field?.kind;
    const column = status === "surgery completed" ? "ipd_done_date" : field?.column;
    if (!kind || !column) continue;

    const candidates = group.filter((row) => row.kind === kind && row.legacy_column === column);
    // Completing an OPD can leave its original booked row marked completed without
    // creating a separate opdDone row. Treat that completed booking as today's OPD Done.
    if (!candidates.length && kind === "opdDone") {
      candidates.push(...group.filter((row) =>
        row.kind === "opdBooked" && row.legacy_column === "opd_booked_date" && row.status === "completed",
      ));
    }
    candidates.sort((a, b) => {
      return b.updated_at.localeCompare(a.updated_at) || b.starts_on.localeCompare(a.starts_on) || a.id.localeCompare(b.id);
    });
    if (candidates[0]) current.push(candidates[0]);
  }
  return current;
}

/** Include explicit repeats, but never mistake detached legacy rows for repeats. */
export function selectCalendarAppointments<T extends CalendarRow>(rows: T[]) {
  const current = selectCurrentStatusAppointments(rows);
  const visible = [...current, ...rows.filter((row) => row.additional_visit)]
    .sort((a, b) => a.starts_on.localeCompare(b.starts_on) ||
      (a.starts_at ?? "").localeCompare(b.starts_at ?? "") || a.id.localeCompare(b.id));
  return { current, visible };
}

/** Count dated, non-cancelled visits and distinct patients in the same view. */
export function summarizeCalendarVisits(rows: readonly {
  dateSource: string; leadId: string; kind: AppointmentKind; appointmentStatus: string;
}[]) {
  const visits = rows.filter((row) =>
    row.dateSource === "appointment" && !["cancelled", "no_show"].includes(row.appointmentStatus),
  );
  return {
    visits: visits.length,
    patients: new Set(visits.map((row) => row.leadId)).size,
    opdPatients: new Set(visits.filter((row) => row.kind !== "ipdDone").map((row) => row.leadId)).size,
    ipdPatients: new Set(visits.filter((row) => row.kind === "ipdDone").map((row) => row.leadId)).size,
  };
}

/**
 * Has this lead won? Reached an OPD or an IPD.
 *
 * "Surgery Completed" counts too — it is the canonical stage name and older
 * leads already carry it.
 */
export function isWonStatus(status: string): boolean {
  const value = (status ?? "").trim().toLowerCase();
  if (!value) return false;
  if (value === "won") return true;
  return value === "opd done" || value === "ipd done" || value === "surgery completed";
}

/** Every column that must exist on `leads` for appointments to save. */
export const APPOINTMENT_COLUMNS = [
  "opd_booked_date",
  "opd_done_date",
  "ipd_done_date",
] as const;

export function isAppointmentColumn(value: unknown): value is (typeof APPOINTMENT_COLUMNS)[number] {
  return typeof value === "string" && APPOINTMENT_COLUMNS.some((column) => column === value);
}

/** Local-calendar yyyy-mm-dd, or "" for the placeholders the table stores. */
export function normaliseAppointmentDate(value: string | null | undefined): string {
  const text = (value ?? "").trim();
  if (!text || text === "-" || text === "--") return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const [year, month, day] = text.split("-").map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1] ? text : "";
}
