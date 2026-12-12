// Regression checks for the OPD / IPD appointment rules. Run with:
//   npm run verify:appointments
//
// The whole feature rests on ONE table (status → which date column it owns).
// If that table is ever edited carelessly, a date box can appear that saves to
// the wrong column, or "Won" can stop firing — and neither is visible until a
// patient's booking day quietly disappears from the calendar. So it is pinned
// here rather than trusted.
import assert from "node:assert/strict";

import {
  APPOINTMENT_COLUMNS,
  appointmentForStatus,
  isAppointmentColumn,
  selectCurrentStatusAppointments,
  selectCalendarAppointments,
  summarizeCalendarVisits,
  isWonStatus,
  normaliseAppointmentDate,
} from "../lib/appointments.ts";
import { MASTER_DATA_SEED } from "../lib/master-data.ts";

// ---------------------------------------------------------------------------
// 1. Each appointment status owns its OWN column. "OPD Booked" and "OPD Done"
//    differ by one word — a loose /opd/ match would give both the same field
//    and silently overwrite the booking date when the status advanced.
// ---------------------------------------------------------------------------
assert.equal(appointmentForStatus("OPD Booked")?.column, "opd_booked_date", "OPD Booked owns the booking date");
assert.equal(appointmentForStatus("OPD Done")?.column, "opd_done_date", "OPD Done owns the OPD date");
assert.equal(appointmentForStatus("IPD Done")?.column, "ipd_done_date", "IPD Done owns the surgery date");

// ---------------------------------------------------------------------------
// 2. The three columns are all distinct — the whole reason for three columns.
// ---------------------------------------------------------------------------
assert.deepEqual(
  [...APPOINTMENT_COLUMNS],
  ["opd_booked_date", "opd_done_date", "ipd_done_date"],
  "each status writes to its own column",
);
for (const column of APPOINTMENT_COLUMNS) assert.equal(isAppointmentColumn(column), true, `${column} is allowed`);
for (const column of ["status", "assigned_to", "source", null, 4]) {
  assert.equal(isAppointmentColumn(column), false, `${String(column)} cannot be written through appointment updates`);
}
assert.equal(
  new Set(APPOINTMENT_COLUMNS).size,
  3,
  "no two statuses share a column, so no date can overwrite another",
);

// ---------------------------------------------------------------------------
// 3. Only the three appointment statuses reveal a date box. Everything else —
//    including the non-surgical and dead-end statuses — must stay dateless, or
//    the Leads row would sprout an irrelevant input.
// ---------------------------------------------------------------------------
for (const status of ["New", "Follow Up", "Contacted", "Surgery Completed"]) {
  assert.equal(appointmentForStatus(status), null, `${status} has no appointment date`);
}
for (const status of ["Not Interested", "Budget Issue", "DNP", "Dropped", "Invalid Number"]) {
  assert.equal(appointmentForStatus(status), null, `${status} must not show a date box`);
}

// ---------------------------------------------------------------------------
// 4. Matching tolerates the casing and padding a real spreadsheet brings, and
//    stays EXACT — a hand-typed "IPD done - Amit" gets no box rather than a
//    wrong one, because guessing would write to the wrong column.
// ---------------------------------------------------------------------------
assert.equal(appointmentForStatus("Consultation Booked")?.column, "opd_booked_date", "the legacy consultation alias uses the OPD booking date");
assert.equal(appointmentForStatus("opd booked")?.kind, "opdBooked", "lower case still matches");
assert.equal(appointmentForStatus("  OPD Done  ")?.kind, "opdDone", "surrounding spaces still match");
assert.equal(appointmentForStatus("IPD DONE")?.kind, "ipdDone", "all caps still matches");
const appointmentRows = [
  { id: "old-opd", kind: "opdBooked" as const, legacy_column: null, updated_at: "2026-10-16T08:00:00Z", starts_on: "2026-10-16", lead: { id: "lead-1", status: "IPD Booked" } },
  { id: "current-ipd", kind: "ipdDone" as const, legacy_column: "ipd_done_date", updated_at: "2026-10-17T08:00:00Z", starts_on: "2026-10-20", lead: { id: "lead-1", status: "IPD Booked" } },
  { id: "old-ipd", kind: "ipdDone" as const, legacy_column: null, updated_at: "2026-10-16T08:00:00Z", starts_on: "2026-10-20", lead: { id: "lead-2", status: "OPD Booked" } },
  { id: "current-opd", kind: "opdBooked" as const, legacy_column: "opd_booked_date", updated_at: "2026-10-17T08:00:00Z", starts_on: "2026-10-18", lead: { id: "lead-2", status: "OPD Booked" } },
  { id: "stale-lead", kind: "opdBooked" as const, legacy_column: null, updated_at: "2026-10-17T08:00:00Z", starts_on: "2026-10-18", lead: { id: "lead-3", status: "New" } },
];
assert.deepEqual(selectCurrentStatusAppointments(appointmentRows.map((row) => ({ ...row, status: "booked" }))).map((row) => row.id).sort(), ["current-ipd", "current-opd"], "one current-status appointment per lead is shown; old unlinked visits and non-appointment statuses are hidden");
const sunilVisits = [
  { ...appointmentRows[3], id: "first-opd", status: "booked", starts_on: "2026-10-01" },
  { ...appointmentRows[3], id: "second-opd", status: "completed", starts_on: "2026-10-05", legacy_column: null, additional_visit: true },
  { ...appointmentRows[2], id: "first-ipd", status: "booked", starts_on: "2026-10-11", additional_visit: true },
  { ...appointmentRows[3], id: "second-ipd", kind: "ipdDone" as const, status: "confirmed", starts_on: "2026-10-12", additional_visit: true, legacy_column: null },
  { ...appointmentRows[3], id: "detached", status: "completed", starts_on: "2026-10-13", legacy_column: null },
];
const shown = selectCalendarAppointments(sunilVisits).visible;
assert.deepEqual(shown.map((row) => row.id), ["first-opd", "second-opd", "first-ipd", "second-ipd"]);
const asVisit = (row: typeof shown[number]) => ({ dateSource: "appointment", kind: row.kind, leadId: row.lead.id, appointmentStatus: row.status });
assert.deepEqual(summarizeCalendarVisits(shown.map(asVisit)), { visits: 4, patients: 1, opdPatients: 1, ipdPatients: 1 });
assert.deepEqual(summarizeCalendarVisits([
  ...shown.slice(0, 2).map(asVisit),
  { ...asVisit(shown[0]), leadId: "cancelled", appointmentStatus: "cancelled" },
  { ...asVisit(shown[0]), leadId: "no-show", appointmentStatus: "no_show" },
  { ...asVisit(shown[0]), leadId: "undated", dateSource: "status-change" },
]), { visits: 2, patients: 1, opdPatients: 1, ipdPatients: 0 });
assert.equal(appointmentForStatus(""), null, "an empty status has no date");
assert.equal(appointmentForStatus("   "), null, "whitespace is not a status");
assert.equal(appointmentForStatus("OPD Booked extra"), null, "a near-miss is NOT matched");
assert.equal(appointmentForStatus("IPD Booked")?.column,"ipd_done_date","IPD booking uses the scheduled admission date");
assert.equal(isWonStatus("IPD Booked"),false,"a scheduled admission is not completed work");

// ---------------------------------------------------------------------------
// 6. "Won" is derived, never stored. Reaching an OPD or IPD IS the win.
// ---------------------------------------------------------------------------
assert.equal(isWonStatus("OPD Done"), true, "a completed OPD wins");
assert.equal(isWonStatus("IPD Done"), true, "a completed IPD wins");
assert.equal(isWonStatus("Surgery Completed"), true, "the canonical surgery stage wins");
assert.equal(isWonStatus("won"), true, "a legacy stored 'Won' row still reads as won");
assert.equal(isWonStatus("OPD Booked"), false, "BOOKING is not winning — the patient has not come yet");
assert.equal(isWonStatus("New"), false, "a new lead has not won");
assert.equal(isWonStatus("Dropped"), false, "a dropped lead has not won");
assert.equal(isWonStatus(""), false, "an empty status has not won");

// ---------------------------------------------------------------------------
// 7. A Won status must not fire on a SUBSTRING — "Surgery Scheduled" is still
//    in the future, and celebrating it early is worse than not celebrating.
// ---------------------------------------------------------------------------
assert.equal(isWonStatus("Surgery Scheduled"), false, "a scheduled surgery is not a win");
assert.equal(isWonStatus("IPD Booked"), false, "a booked IPD is not a win");

// ---------------------------------------------------------------------------
// 8. "Won" is computed; existing workflow labels are not changed.
// ---------------------------------------------------------------------------
assert.ok(!MASTER_DATA_SEED.statuses.includes("Won"), "Won must not be selectable");
assert.ok(MASTER_DATA_SEED.statuses.includes("Lost"), "Lost remains a selectable workflow label");
for (const status of ["OPD Booked", "OPD Done", "IPD Done"]) {
  assert.ok(MASTER_DATA_SEED.statuses.includes(status), `${status} stays selectable`);
}

// ---------------------------------------------------------------------------
// 9. Dates normalise: the '-' placeholder means "unset", never a fake date.
// ---------------------------------------------------------------------------
assert.equal(normaliseAppointmentDate("2026-10-05"), "2026-10-05", "a real date passes through");
assert.equal(normaliseAppointmentDate("2024-02-29"), "2024-02-29", "a leap day passes through");
assert.equal(normaliseAppointmentDate("-"), "", "the table's dash placeholder means unset");
assert.equal(normaliseAppointmentDate("  "), "", "whitespace means unset");
assert.equal(normaliseAppointmentDate(null), "", "null means unset");
assert.equal(normaliseAppointmentDate(undefined), "", "undefined means unset");
assert.equal(normaliseAppointmentDate("05/10/2026"), "", "a non-ISO date is rejected rather than guessed");
assert.equal(normaliseAppointmentDate("2026-02-29"), "", "a non-leap-year February 29 is rejected");
assert.equal(normaliseAppointmentDate("2026-04-31"), "", "a day outside the selected month is rejected");
assert.equal(normaliseAppointmentDate("2026-13-01"), "", "an out-of-range month is rejected");

console.log("✓ all appointment assertions passed");
console.log("  columns:", APPOINTMENT_COLUMNS.join(", "));
console.log("  won statuses: OPD Done, IPD Done, Surgery Completed");
console.log("  picker offers Won:", MASTER_DATA_SEED.statuses.includes("Won"));
// ---------------------------------------------------------------------------
// 5. Every appointment status carries label + hint copy for its date box.
// ---------------------------------------------------------------------------
for (const status of ["OPD Booked", "OPD Done", "IPD Done"]) {
  const field = appointmentForStatus(status)!;
  assert.ok(field.label.length > 0, `${status} has a label`);
  assert.ok(field.hint.length > 0, `${status} has a helper line`);
}
