"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cache } from "react";
import { normaliseCallOutcome, isCallTime } from "@/lib/calls";
import { clinicDate } from "@/lib/attendance";
import { applyAssignmentDayFilter, applyDailyFreshLeadFilter, applyUntouchedNewLeadFilter, isDailyWorkKind, isWorkDate, type DailyWorkKind } from "@/lib/daily-work";

import {
  ageBucketWindow,
  escapeLikePattern,
  isAppointmentFilterKey,
  isMonthFilterKey,
  monthWindow,
  inListExpression,
  isLeadBucketKey,
  isUnrecordedTreatment,
  stageFilterKeys,
  type AgeWindow,
  type LeadListFilters,
} from "@/app/dashboard/lead-filters";
import {
  PIPELINE_STAGES,
  SEGMENT_LEAD_LIMIT,
  STAGE_TARGET_STATUS,
  UNRECORDED_TREATMENT_KEY,
  resolveDashboardWindow,
  stageForStatus,
  toAnalyticsLead,
  type StageKey,
} from "@/app/dashboard/overview/analytics";
import {
  DELETE_ALL_CONFIRMATION,
  isMissingBackupTableError,
  LEAD_DELETION_BACKUP_SETUP_HINT,
  type LeadDeletionBackup,
} from "@/lib/lead-deletion";
import { isAppointmentColumn, isWonStatus, normaliseAppointmentDate } from "@/lib/appointments";
import { assignmentOrExpression } from "@/lib/lead-assignment-filter";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils";
import { canonicalLeadStatus, isLeadStatusOption, leadStatusStorageValues } from "@/lib/lead-status";
import {
  cleanImportedLeadRemarks,
  findLeadImportValue,
  importedLeadStatus,
  isDuplicatePhoneImportError,
  normalizeImportedLeadStatus,
} from "@/lib/lead-import";

export type LeadStatus = string;

export interface Lead {
  id: string;
  lead_sequence_id?: number;
  name: string;
  phone: string | null;
  email: string | null;
  gender: string;
  city: string;
  disease: string;
  insurance_status: string;
  remarks: string;
  remarks_updated_at?: string | null;
  lead_date: string;
  follow_up_date: string;
  source: string;
  status: LeadStatus;
  /** The status that arrived in the source sheet, before any CRM change. */
  imported_status?: string | null;
  /** The status recorded when this lead first entered the CRM. */
  intake_status?: string | null;
  assigned_to: string | null;
  assigned_at?: string | null;
  assigned_fresh_since?: string | null;
  fresh_pending_since?: string | null;
  first_agent_touch_at?: string | null;
  workflow_bucket?: string | null;
  created_at: string;
  updated_at: string;
  source_batch_id?: string | null;
  source_batch_label?: string | null;
  source_batch_created_at?: string | null;
  assignment_batch_id?: string | null;
  /** True after a lead has moved from an existing owner to another owner. */
  had_previous_assignment?: boolean;
  /**
   * OPD / IPD appointment dates — one per status (see lib/appointments.ts).
   * Nullable rather than "-": these columns were added after the original
   * schema, and NULL is what lets the calendar filter on "has an appointment".
   */
  opd_booked_date?: string | null;
  opd_done_date?: string | null;
  ipd_done_date?: string | null;
}

// Keep the retired temperature field out of dashboard responses while
// preserving its stored legacy values in Supabase.
const LEAD_SELECT_COLUMNS = [
  "id", "lead_sequence_id", "name", "phone", "email", "gender", "city", "disease", "insurance_status",
  "remarks", "remarks_updated_at", "lead_date", "follow_up_date", "source", "status", "assigned_to",
  "created_at", "updated_at", "imported_status", "intake_status", "assigned_at", "assigned_fresh_since", "fresh_pending_since", "first_agent_touch_at", "workflow_bucket",
  "source_batch_id", "source_batch_label",
  "source_batch_created_at", "assignment_batch_id", "had_previous_assignment", "opd_booked_date", "opd_done_date",
  "ipd_done_date",
].join(", ");

export interface LeadActivity {
  id: string;
  lead_id: string;
  user_id: string;
  actor_name?: string;
  action_type: string;
  description: string | null;
  created_at: string;
}

export interface CreateLeadInput {
  name: string;
  phone?: string | null;
  email?: string | null;
  gender?: string | null;
  city?: string | null;
  disease?: string | null;
  insurance_status?: string | null;
  remarks?: string | null;
  source?: string;
  lead_date?: string | null;
  status?: string | null;
  follow_up_date?: string | null;
}

export interface BulkLeadInput {
  name: string;
  phone: string;
  email: string;
  gender: string;
  city: string;
  disease: string;
  insurance_status: string;
  remarks: string;
  lead_date: string;
  follow_up_date: string;
  source: string;
  status: string;
  imported_status?: string;
  assigned_to: string;
}

export interface Employee {
  id: string;
  name: string;
  role: "admin" | "manager" | "employee";
}

export interface UpdateLeadStatusInput {
  id: string;
  status: string;
  expectedStatus: string | null;
}

export interface AddLeadActivityInput {
  lead_id: string;
  action_type: string;
  description?: string | null;
}

export type ActionResult<T> =
  | { success: true; data: T; warning?: string }
  | { success: false; error: string; code?: string };

function dashIfEmpty(value: unknown): string {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return "-";
}

function sanitizePhone(value: unknown): string {
  const digits = dashIfEmpty(value).replace(/\D/g, "");
  if (!digits) return "-";
  if (digits.length === 10) return digits;
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

// Normalizes any phone string to bare digits (last 10 when longer) so stored
// values and uploaded values can be compared for duplicate detection.
function normalizePhoneDigits(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function todayDate(): string {
  return new Date().toLocaleDateString("en-GB");
}

// Converts any cell value (string, number, boolean, Date, nested junk) into safe
// trimmed text. Unknown shapes become "" instead of throwing.
function toTextField(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return String(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toLocaleDateString("en-GB");
  }
  return "";
}

// The exact column list of the public.leads table. The bulk-insert payload is
// filtered down to these keys so a stray field from a spreadsheet can never
// reach Supabase and trigger a "schema cache" (PGRST204) error.
const LEADS_INSERT_COLUMNS = [
  "name",
  "phone",
  "email",
  "gender",
  "city",
  "disease",
  "insurance_status",
  "remarks",
  "lead_date",
  "follow_up_date",
  "source",
  "status",
  "imported_status",
  "assigned_to",
  // Exported so a clinic can open the sheet and see which patients are
  // booked for OPD/IPD and on what date, without opening the CRM.
  "opd_booked_date",
  "opd_done_date",
  "ipd_done_date",
] as const;

function pickLeadColumns(record: Record<string, unknown>): Record<string, string> {
  const payload: Record<string, string> = {};
  for (const column of LEADS_INSERT_COLUMNS) {
    const value = record[column];
    if (typeof value === "string" && value.length > 0) {
      payload[column] = value;
    }
  }
  return payload;
}

function parseLeadDate(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(Date.UTC(1899, 11, 30) + value * 86400000);
    return date.toLocaleDateString("en-GB");
  }

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toLocaleDateString("en-GB");
  }

  if (typeof value !== "string" || !value.trim()) return todayDate();
  const text = value.trim();
  const dayFirst = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})$/);
  if (dayFirst) {
    const [, day, month, yearValue] = dayFirst;
    const year = yearValue.length === 2 ? `20${yearValue}` : yearValue;
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    if (!Number.isNaN(date.getTime())) return date.toLocaleDateString("en-GB");
  }

  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? todayDate() : date.toLocaleDateString("en-GB");
}

// NOTE: the old `getLeads()` (which fetched every column with `select('*')`)
// was removed — analytics pages must use `getAnalyticsLeads()` below, and the
// paginated table uses `getLeadsPage()`.

// ---------------------------------------------------------------------------
// Light analytics projection
//
// The overview/analysis pages never use `select('*')`. This action requests
// only the columns the dashboard cards actually read, which keeps the network
// payload tiny even with tens of thousands of leads:
//
//   status           → KPIs, month trend, stage/pipeline grouping
//   treatment_type   → LASIK / Cataract / ICL grouping (probed, see below)
//   lead_date, created_at → month-by-month trend (lead_date preferred)
//   city             → "Top Cities" chart
//   source           → "Lead Source Performance" chart + filter
//   assigned_to      → agent roster + agent filter
//   name, disease    → patients table / legacy treatment fallback
/**
 * The window every dashboard screen should OPEN on, resolved once per request.
 *
 * The header date button lives in the layout while the data lives in the page,
 * so without a shared value the button can claim one window and the cards show
 * another — which is exactly what the "leads fall between 2026-03-01 and
 * 2026-03-31" note was contradicting. Both now read this.
 *
 * Wrapped in cache() so it costs nothing extra: getAnalyticsLeads() is itself
 * cached, and the page's own ?from/?to handling still wins when the user has
 * picked dates themselves.
 */
export const getDashboardWindow = cache(async () => {
 const supabase=await createClient();const [first,last]=await Promise.all([
 supabase.from("leads").select("lead_day,created_at").order("lead_day").limit(1),supabase.from("leads").select("lead_day,created_at").order("lead_day",{ascending:false}).limit(1)]);
 if(first.error||last.error)throw new Error("Dashboard dates could not be loaded.");
 return resolveDashboardWindow({},[...(first.data??[]),...(last.data??[])].map(row=>toAnalyticsLead({...row,lead_date:row.lead_day} as unknown as Lead)));
});

/**
 * All leads (RLS-scoped) for the dashboard, projected to the analytics columns only.
 *
 * Wrapped in React's `cache()` so that everything ONE page render asks for is
 * fetched once. Without this wrapper, pages that request multiple analytics
 * summaries could read every lead row more than once; subsequent callers reuse
 * the first call's result. The scope is a single request
 * (never shared between users), so RLS stays exactly as strict as before.
 */
export const getAnalyticsLeads=cache(async(from?:string,to?:string):Promise<ActionResult<Lead[]>>=>{
 try{const supabase=await createClient();const viewer=await getViewer();if(!viewer.success||!viewer.data)return {success:false,error:"Sign in to view analytics."};
 const window=await getDashboardWindow();const range=isWorkDate(from??"")&&isWorkDate(to??"")&&from!<=to!?{from:from!,to:to!}:window.range;
 // Supabase’s default PostgREST row cap is 1,000; use the full page to reduce
 // sequential round trips while keeping the same complete analytics dataset.
 const pageSize=1000;const rows:Lead[]=[];for(let offset=0;;offset+=pageSize){const {data,error}=await supabase.rpc("crm_analytics_groups",{p_from:range.from,p_to:range.to}).range(offset,offset+pageSize-1);if(error)return {success:false,error:"Analytics could not be loaded. Please retry."};rows.push(...(data??[]) as Lead[]);if(!data||data.length<pageSize)break;}
 return {success:true,data:rows};}catch(error){return {success:false,error:getErrorMessage(error,"Analytics unavailable.")};}
});

// Page size for server-side pagination. The table fetches 50 leads per page so
// the dashboard stays fast with 1k+ leads instead of loading the entire table.
const LEADS_PAGE_SIZE = 50;

export interface LeadsPageData {
  leads: Lead[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// ---------------------------------------------------------------------------
// Kanban board ("pipeline at a glance")
// ---------------------------------------------------------------------------

/**
 * The fields a board card renders. Deliberately a SHORT projection: a board can
 * show hundreds of cards, and pulling `select("*")` for all of them is exactly
 * the kind of egress the free tier hates.
 */
export interface BoardLead {
  id: string;
  name: string;
  phone: string | null;
  city: string;
  disease: string;
  status: LeadStatus;
  assigned_to: string | null;
  follow_up_date: string;
  created_at: string;
}

export interface BoardColumn {
  key: StageKey;
  label: string;
  /** Status written when a card is dropped here (see STAGE_TARGET_STATUS). */
  status: string;
  /** Exact number of leads in this stage for the viewer (not the card count). */
  total: number;
  leads: BoardLead[];
}

export interface PipelineBoardData {
  columns: BoardColumn[];
  total: number;
  /** Cards returned per column; `total` may be larger ("N more" hint in the UI). */
  cardLimit: number;
}

// Returns the signed-in user's role (null when unauthenticated) for server-side
// RBAC checks. Employees are rejected from destructive and bulk operations —
// UI hiding alone is never treated as security.
async function getViewerRole(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  return profile?.role ?? null;
}

function canManageAssignments(role: string | null): boolean {
  return role === "admin" || role === "manager";
}

// Builds a PostgREST `.or()` expression for server-side search across the
// name/phone/disease columns. Wildcards (%, _) are backslash-escaped and
// double quotes are stripped so the term can never break the filter syntax;
// values are double-quoted so commas/parentheses inside the term stay literal.
// Returns null when the search term is empty (no filter to apply).
function buildLeadSearchFilter(search: string): string | null {
  const term = search.trim();
  if (!term) return null;
  const safe = term.replace(/"/g, "").replace(/[%_\\]/g, (ch) => `\\${ch}`);
  return [
    `name.ilike."%${safe}%"`,
    `phone.ilike."%${safe}%"`,
    `email.ilike."%${safe}%"`,
    `disease.ilike."%${safe}%"`,
    `city.ilike."%${safe}%"`,
    `status.ilike."%${safe}%"`,
    `source.ilike."%${safe}%"`,
    `assigned_to.ilike."%${safe}%"`,
  ].join(",");
}

export interface GlobalLeadSearchResult {
  id: string;
  name: string;
  phone: string;
  city: string;
  disease: string;
  status: string;
  assigned_to: string;
}

/** Small, RLS-scoped search result for the dashboard-wide search. */
export async function searchLeadsForGlobalSearch(
  search: string,
): Promise<ActionResult<GlobalLeadSearchResult[]>> {
  if (typeof search !== "string") return { success: false, error: "Enter a valid search term." };
  const term = search.trim().slice(0, 100);
  if (term.length < 2) return { success: true, data: [] };

  try {
    const supabase = await createClient();
    const searchFilter = buildLeadSearchFilter(term);
    if (!searchFilter) return { success: true, data: [] };

    // The leads RLS policies scope employees to their own assigned records and
    // admins/managers to the team. Query RLS directly so each keystroke needs
    // one database round trip instead of auth → profile → leads sequentially.
    const { data, error } = await supabase
      .from("leads")
      .select("id, name, phone, city, disease, status, assigned_to")
      .or(searchFilter)
      .order("created_at", { ascending: false })
      .limit(8);
    if (error) return { success: false, error: error.message };
    return { success: true, data: (data ?? []) as GlobalLeadSearchResult[] };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to search leads.") };
  }
}

// ---------------------------------------------------------------------------
// Chart drill-down filters (?stage= &treatment= &age= &city= ... on
// /dashboard/leads). Stage and treatment grouping reuse the SAME JS helpers the
// charts use (stageForStatus / canonicalTreatment), backed by indexed database treatment keys and scoped status groups — so a drill-down list always agrees with
// the bar that was clicked.
// ---------------------------------------------------------------------------

type LeadsSupabaseClient = Awaited<ReturnType<typeof createClient>>;

// Stage filters use scoped distinct statuses; treatment filters use indexed keys.

/** Distinct `status` values; `null` = query failed → the stage filter is skipped. */
async function getDistinctStatuses(supabase: LeadsSupabaseClient): Promise<string[] | null> {
  const { data, error } = await supabase.rpc("crm_status_values");
  if (error) return null;
  const values = (data ?? []) as string[];
  return values;
}

/** The resolved drill-down filters, ready to chain onto any leads query. */
interface ResolvedLeadFilters {
  work: DailyWorkKind | null;
  workIds?: string[];
  appointmentIds?: string[];
  day: string;
  /** No row can match — the caller short-circuits with an empty page. */
  empty: boolean;
  inFilters: { column: string; values: string[] }[];
  orExpressions: string[];
  ageWindow: AgeWindow | null;
  monthWindow: AgeWindow | null;
  city: string | null;
  name: string | null;
  disease: string | null;
  source: string | null;
  assigned: string | null;
  assignmentStatus: "" | "assigned" | "unassigned";
  assignmentNames: string[];
  assignmentBatchId: string;
  bucket: LeadListFilters["bucket"];
}

function emptyResolvedFilters(): ResolvedLeadFilters {
  return {
    work: null,
    day: "",
    empty: false,
    inFilters: [],
    orExpressions: [],
    ageWindow: null,
    monthWindow: null,
    city: null,
    name: null,
    disease: null,
    source: null,
    assigned: null,
    assignmentStatus: "",
    assignmentNames: [],
    assignmentBatchId: "",
    bucket: "",
  };
}

/**
 * Minimal structural view of the PostgREST builder so ONE helper can filter
 * both the paginated page query and the CSV export query.
 */
interface LeadFilterQuery<Q> {
  in(column: string, values: readonly string[]): Q;
  or(filters: string): Q;
  ilike(column: string, pattern: string): Q;
  gte(column: string, value: string): Q;
  lt(column: string, value: string): Q;
  eq(column: string, value: string): Q;
}

/**
 * Intersects the two date windows (`age` and `month`).
 *
 * The UI treats them as alternatives — picking a month clears the age chip and
 * vice versa — but a hand-typed URL can carry both, so intersect rather than let
 * one silently win. `null` bounds mean "open", so the overlap is the tighter of
 * the two on each side.
 */

function applyLeadFilters<Q extends LeadFilterQuery<Q>>(query: Q, resolved: ResolvedLeadFilters): Q {
  let filtered = query;
  if (resolved.appointmentIds) filtered = filtered.in("id", resolved.appointmentIds);
  else if(resolved.workIds) filtered=filtered.in("id",resolved.workIds);
  else if (resolved.work === "assigned" && resolved.day === clinicDate()) filtered = applyDailyFreshLeadFilter(filtered);
  else if (resolved.work === "assigned") filtered = applyAssignmentDayFilter(filtered, resolved.day);
  if (resolved.bucket === "dnp") {
    filtered = filtered.in("status", ["DNP", "DNP2", "DNP 2", "DNP3", "DNP 3"]);
  } else if (resolved.bucket === "new") {
    filtered = applyUntouchedNewLeadFilter(filtered);
  } else if (resolved.bucket === "fresh") {
    filtered = applyDailyFreshLeadFilter(filtered);
  } else if (resolved.bucket === "lost") {
    filtered = filtered.eq("workflow_bucket", "closed").in("status", ["Dropped", "Lost", "Not Interested"]);
  } else if (resolved.bucket) {
    filtered = filtered.eq("workflow_bucket", resolved.bucket);
    if (resolved.bucket === "followup") {
      // Follow-up Work is the continuation queue: touched New leads and
      // explicit Follow-Up statuses belong here, while DNP/RNR/CallBack and
      // closed outcomes are shown by their own status cards.
      filtered = filtered.or(
        'status.is.null,status.in.(New,"New Lead","-","--",Follow-Up,"Follow Up",Contacted)',
      );
    }
  }
  for (const filter of resolved.inFilters) filtered = filtered.in(filter.column, filter.values);
  // Every entry is its own `or=(...)` param, so separate entries AND together
  // (stage AND treatment AND age ...).
  for (const expression of resolved.orExpressions) filtered = filtered.or(expression);
  const dateWindow = resolved.ageWindow;
  if(resolved.monthWindow?.fromIso)filtered=filtered.gte("lead_day",new Date(resolved.monthWindow.fromIso).toLocaleDateString("en-CA",{timeZone:"Asia/Kolkata"}));
  if(resolved.monthWindow?.toIso)filtered=filtered.lt("lead_day",new Date(resolved.monthWindow.toIso).toLocaleDateString("en-CA",{timeZone:"Asia/Kolkata"}));
  if (dateWindow) {
    if (dateWindow.fromIso) filtered = filtered.gte("created_at", dateWindow.fromIso);
    if (dateWindow.toIso) filtered = filtered.lt("created_at", dateWindow.toIso);
  }
  if (resolved.city) filtered = filtered.ilike("city", resolved.city);
  if (resolved.name) filtered = filtered.ilike("name", `%${resolved.name}%`);
  if (resolved.disease) filtered = filtered.ilike("disease", `%${resolved.disease}%`);
  if (resolved.source) filtered = filtered.ilike("source", resolved.source);
  if (resolved.assigned) filtered = filtered.ilike("assigned_to", escapeLikePattern(resolved.assigned));
  if (resolved.assignmentBatchId) filtered = filtered.eq("assignment_batch_id", resolved.assignmentBatchId);
  if (resolved.assignmentStatus === "assigned") {
    filtered = filtered.in("assigned_to", resolved.assignmentNames);
  } else if (resolved.assignmentStatus === "unassigned" && resolved.assignmentNames.length > 0) {
    filtered = filtered.or(
      `assigned_to.is.null,assigned_to.not.in.(${inListExpression(resolved.assignmentNames)})`,
    );
  }
  return filtered;
}

/**
 * Turns URL drill-down filters into PostgREST conditions. Runs two extra
 * (cached, light) queries so `stage` and `treatment` resolve with EXACTLY the
 * grouping the dashboard charts perform in the browser.
 */
async function resolveLeadFilters(
  supabase: LeadsSupabaseClient,
  filters?: Partial<LeadListFilters>,
): Promise<ResolvedLeadFilters> {
  const resolved = emptyResolvedFilters();
  if (!filters) return resolved;
  const requestedBucket = filters.bucket ?? "";
  if (isLeadBucketKey(requestedBucket)) resolved.bucket = requestedBucket;
  const appointment = filters.appointment ?? "";
  const appointmentMonth = filters.appointmentMonth ?? "";
  if (isAppointmentFilterKey(appointment) && isMonthFilterKey(appointmentMonth)) {
    const ids: string[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabase
        .rpc("crm_monthly_appointment_lead_ids", {
          p_assigned_to: (filters.assigned ?? "").trim() || null,
          p_kind: appointment,
          p_month: `${appointmentMonth}-01`,
        })
        .range(offset, offset + 499);
      if (error) throw new Error("Monthly appointment leads unavailable");
      ids.push(...(data ?? []).map((row: { id: string }) => row.id));
      if (!data || data.length < 500) break;
    }
    resolved.appointmentIds = ids;
    resolved.empty = ids.length === 0;
  }
  const dayColumn = filters.dateField === "follow_up_date" ? "follow_up_day" : "lead_day";
  if (isWorkDate(filters.dateFrom ?? "")) resolved.orExpressions.push(`${dayColumn}.gte.${filters.dateFrom}`);
  if (isWorkDate(filters.dateTo ?? "")) resolved.orExpressions.push(`${dayColumn}.lte.${filters.dateTo}`);
  if (isDailyWorkKind(filters.work ?? "") && isWorkDate(filters.day ?? "")) {
    resolved.work = filters.work as DailyWorkKind;
    resolved.day = filters.day!;
    if(resolved.work!=="assigned"){
      const ids:string[]=[];for(let offset=0;;offset+=500){const {data,error}=await supabase.rpc("crm_daily_lead_ids",{p_kind:resolved.work,p_day:resolved.day}).range(offset,offset+499);if(error)throw new Error("Daily appointment leads unavailable");ids.push(...(data??[]).map((row:{id:string})=>row.id));if(!data||data.length<500)break;}
      resolved.workIds=ids;resolved.empty=ids.length===0;
    }
  }

  const stageKeys = stageFilterKeys(filters.stage ?? "");
  const treatment = (filters.treatment ?? "").trim();
  const age = (filters.age ?? "").trim();
  // Appointment drilldowns are scoped by appointment dates; applying the lead
  // added-month picker as well would hide valid appointments on older leads.
  const month = resolved.appointmentIds ? "" : (filters.month ?? "").trim();
  const city = (filters.city ?? "").trim();
  const name = (filters.name ?? "").trim().slice(0, 120);
  const disease = (filters.disease ?? "").trim().slice(0, 120);
  const source = (filters.source ?? "").trim();
  const assigned = (filters.assigned ?? "").trim();
  const assignmentBatchId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(filters.assignmentBatchId ?? "") ? filters.assignmentBatchId!.trim() : "";
  const assignmentStatus = filters.assignmentStatus === "assigned" || filters.assignmentStatus === "unassigned"
    ? filters.assignmentStatus
    : "";
  if (stageKeys.length === 0 && !treatment && !age && !month && !city && !name && !disease && !source && !assigned && !assignmentStatus && !assignmentBatchId) {
    return resolved;
  }
  resolved.assignmentBatchId = assignmentBatchId;
  if (assignmentStatus) {
    const { data: profiles, error } = await supabase
      .from("profiles")
      .select("name");
    if (error) throw new Error(`Unable to resolve lead assignments: ${error.message}`);
    resolved.assignmentNames = [...new Set(
      (profiles ?? []).map((profile) => profile.name?.trim()).filter((name): name is string => Boolean(name)),
    )];
    resolved.assignmentStatus = assignmentStatus;
    if (assignmentStatus === "assigned" && resolved.assignmentNames.length === 0) {
      resolved.empty = true;
    }
  }

  // --- Stage: run every distinct status through stageForStatus() (the exact
  // function the pipeline chart uses), then ask Postgres for those statuses.
  if (stageKeys.length > 0) {
    const statuses = await getDistinctStatuses(supabase);
    if (statuses) {
      const wanted = new Set<string>(stageKeys);
      const matching = statuses.filter((value) => wanted.has(stageForStatus(value)));
      if (matching.length === 0) {
        resolved.empty = true;
      } else if (matching.includes("")) {
        // Blank AND NULL statuses both read as stage "new".
        resolved.orExpressions.push(`status.is.null,status.in.(${inListExpression(matching)})`);
      } else {
        resolved.inFilters.push({ column: "status", values: matching });
      }
    }
  }

  // --- Age bucket → created_at window (server-local calendar; see ageBucketWindow).
  if (age) resolved.ageWindow = ageBucketWindow(age);

  // --- Month picker → that calendar month's window. Validated again here: the URL
  // is user input, and `monthWindow` returns null for anything malformed.
  if (month) resolved.monthWindow = monthWindow(month);

  // Match the same stored treatment key used by the grouped reports.
  if(treatment && !resolved.empty){
    if(treatment==='other'){
      const except=[UNRECORDED_TREATMENT_KEY,...(filters.except??'').split(',').filter(Boolean)];
      resolved.orExpressions.push(`not.or(treatment_key.in.(${inListExpression(except)}))`);
    }else resolved.inFilters.push({column:'treatment_key',values:[isUnrecordedTreatment(treatment)?UNRECORDED_TREATMENT_KEY:treatment]});
  }

  // --- Exact-match filters: ilike without wildcards = case-insensitive equality.
  if (city) resolved.city = escapeLikePattern(city);
  if (name) resolved.name = escapeLikePattern(name);
  if (disease) resolved.disease = escapeLikePattern(disease);
  if (source) resolved.source = escapeLikePattern(source);
  if (assigned) resolved.assigned = assigned;

  return resolved;
}

function applyStatusChoice<Q extends { eq(column: string, value: string): Q; in(column: string, values: readonly string[]): Q; or(filters: string): Q }>(
  query: Q,
  status: string,
): Q {
  const canonical = canonicalLeadStatus(status);
  const values = leadStatusStorageValues(status);
  if (values.length === 1) return query.eq("status", values[0]);
  const clause = `status.in.(${inListExpression(values)})`;
  return query.or(canonical === "New" ? `status.is.null,${clause}` : clause);
}

export async function getLeadsPage(
  page = 1,
  pageSize = LEADS_PAGE_SIZE,
  search = "",
  assignedTo = "",
  statusFilter = "",
  filters?: Partial<LeadListFilters>,
  leadIds?: string[],
): Promise<ActionResult<LeadsPageData>> {
  const safePageSize = Math.min(Math.max(pageSize, 1), 200);
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return { success: false, error: "Sign in to view leads." };
    }

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("name, role")
      .eq("id", user.id)
      .single();

    if (profileError || !profile) {
      return { success: false, error: "Your team profile could not be loaded. Please try again." };
    }

    if (profile.role === "employee" && !profile.name?.trim()) {
      return { success: false, error: "Your team profile needs a name. Please contact an admin." };
    }

    const safePage = Math.max(page, 1);
    const from = (safePage - 1) * safePageSize;
    const to = from + safePageSize - 1;

    // Drill-down filters from the dashboard charts (stage/treatment/age/city).
    // `empty` means no row can possibly match — skip the round-trip entirely.
    const resolved = await resolveLeadFilters(supabase, filters);
    if (resolved.empty) {
      return { success: true, data: { leads: [], total: 0, page: 1, pageSize: safePageSize, totalPages: 1 } };
    }

    // count: "exact" returns the total row count alongside the current page,
    // and .range() fetches only this page's rows from Supabase.
    const searchFilter = buildLeadSearchFilter(search);
    let leadsQuery = supabase.from("leads").select(LEAD_SELECT_COLUMNS, { count: "exact" });
    if (profile.role === "employee") {
      leadsQuery = leadsQuery.ilike("assigned_to", escapeLikePattern(profile.name));
    } else if (assignedTo.trim()) {
      // Admin drill-down: show only the selected employee's leads.
      leadsQuery = leadsQuery.ilike("assigned_to", escapeLikePattern(assignedTo.trim()));
    }
    if (searchFilter) {
      // Server-side search: a single .or() across name/phone/disease matches
      // ALL leads in the database, not just the 50 rows on the current page.
      leadsQuery = leadsQuery.or(searchFilter);
    }
    // Exact-id prefetch: the segment detail dialog asks for "these 25 ids".
    // Ids are UUIDs returned by our own tally, so `in` is safe here.
    if (leadIds && leadIds.length > 0) {
      leadsQuery = leadsQuery.in("id", leadIds.slice(0, SEGMENT_LEAD_LIMIT));
    }
    // ?status= from the URL folds into the existing advanced status filter.
    const effectiveStatus = statusFilter.trim() || (filters?.status ?? "").trim();
    if (effectiveStatus) {
      leadsQuery = applyStatusChoice(leadsQuery, effectiveStatus);
    }
    leadsQuery = applyLeadFilters(leadsQuery, resolved);
    const { data, error, count } = await leadsQuery
      // Keep every page deterministic and put recently touched leads first.
      // `id` breaks timestamp ties so records do not jump between pages.
      .order("updated_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, to);

    if (error) {
      return { success: false, error: error.message };
    }

    const total = count ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / safePageSize));

    return {
      success: true,
      data: {
        leads: (data ?? []) as unknown as Lead[],
        total,
        page: Math.min(safePage, totalPages),
        pageSize: safePageSize,
        totalPages,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Unable to fetch leads."),
    };
  }
}

// Team leads can export a bounded, chunked selection of leads.
export async function getLeadsForExport(
  search = "",
  statusFilter = "",
  assignedTo = "",
  filters?: Partial<LeadListFilters>,
  // Optional explicit id list — used by the pre-delete safety copy, which has to
  // fetch exactly the ticked rows (even when they span several pages).
  ids?: string[],
): Promise<ActionResult<Lead[]>> {
  const EXPORT_LIMIT = 5000;
  const chunkSize = 1000;
  if (ids !== undefined && (
    !Array.isArray(ids) ||
    ids.length > EXPORT_LIMIT ||
    ids.some((id) => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
  )) {
    return { success: false, error: "Select up to 5,000 valid leads for the deletion backup." };
  }
  try {
    const supabase = await createClient();

    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return {
        success: false,
        error: "Only admins and managers can export leads (403 Forbidden).",
      };
    }

    const resolved = await resolveLeadFilters(supabase, filters);
    if (resolved.empty) return { success: true, data: [] };

    // Deletion backups need the complete lead row, including fields not shown
    // in the table projection; ordinary page queries remain narrow.
    let exportQuery = supabase.from("leads").select("*");
    if (ids && ids.length > 0) exportQuery = exportQuery.in("id", ids);
    if (assignedTo.trim()) exportQuery = exportQuery.eq("assigned_to", assignedTo.trim());
    const searchFilter = buildLeadSearchFilter(search);
    if (searchFilter) exportQuery = exportQuery.or(searchFilter);
    const effectiveStatus = statusFilter.trim() || (filters?.status ?? "").trim();
    if (effectiveStatus) {
      exportQuery = applyStatusChoice(exportQuery, effectiveStatus);
    }
    exportQuery = applyLeadFilters(exportQuery, resolved);
    exportQuery = exportQuery.order("created_at", { ascending: false }).order("id");

    const rows: Lead[] = [];
    for (let from = 0; from < EXPORT_LIMIT; from += chunkSize) {
      const { data, error } = await exportQuery.range(from, from + chunkSize - 1);
      if (error) return { success: false, error: error.message };
      const chunk = (data ?? []) as unknown as Lead[];
      rows.push(...chunk);
      if (chunk.length < chunkSize) break;
    }

    if(rows.length===EXPORT_LIMIT){const {data,error}=await exportQuery.range(EXPORT_LIMIT,EXPORT_LIMIT);if(error)return {success:false,error:error.message};if(data?.length)return {success:false,error:"More than 5,000 leads match. Narrow the date, agent or status filters before exporting; no partial export was created."};}
    return { success: true, data: rows };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to export leads.") };
  }
}

/** Export activity rows for the exact lead IDs being deleted; never exposes a team-wide feed. */
export async function getLeadActivitiesForExport(ids: string[]): Promise<ActionResult<LeadActivity[]>> {
  const EXPORT_LEAD_LIMIT = 5000;
  const EXPORT_ACTIVITY_LIMIT = 50000;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > EXPORT_LEAD_LIMIT || ids.some((id) =>
    typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )) return { success: false, error: "Select up to 5,000 valid leads for the activity backup." };

  try {
    const supabase = await createClient();
    const role = await getViewerRole(supabase);
    if (role !== "admin" && role !== "manager") return { success: false, error: "Only admins and managers can export deletion history." };

    const activities: LeadActivity[] = [];
    for (let leadOffset = 0; leadOffset < ids.length; leadOffset += 200) {
      const leadIds = ids.slice(leadOffset, leadOffset + 200);
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from("lead_activities")
          .select("id,lead_id,user_id,action_type,description,created_at")
          .in("lead_id", leadIds)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, offset + 999);
        if (error) return { success: false, error: "The activity history backup could not be prepared." };
        activities.push(...(data ?? []) as LeadActivity[]);
        if (activities.length > EXPORT_ACTIVITY_LIMIT) return { success: false, error: "These leads have more than 50,000 activity records. No deletion was started." };
        if (!data || data.length < 1000) break;
      }
    }

    const userIds = [...new Set(activities.map((activity) => activity.user_id).filter(Boolean))];
    const actorNames = new Map<string, string>();
    for (let offset = 0; offset < userIds.length; offset += 200) {
      const { data, error } = await supabase.from("profiles").select("id,name").in("id", userIds.slice(offset, offset + 200));
      if (error) return { success: false, error: "Activity authors could not be included in the backup." };
      for (const profile of data ?? []) actorNames.set(profile.id, profile.name ?? "Team member");
    }
    return { success: true, data: activities.map((activity) => ({ ...activity, actor_name: actorNames.get(activity.user_id) ?? "System" })) };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to prepare lead activity backup.") };
  }
}

export async function getDailyWorkCounts(day=clinicDate()):Promise<ActionResult<Record<DailyWorkKind,number>>>{if(!isWorkDate(day))return {success:false,error:"Invalid work date."};const viewer=await getViewer();if(!viewer.success||!viewer.data)return {success:false,error:"Sign in to see daily work."};const supabase=await createClient();const {data,error}=await supabase.rpc("crm_daily_work_counts",{p_day:day});return error?{success:false,error:"Daily work could not be loaded."}:{success:true,data:data as Record<DailyWorkKind,number>};}

/** Current status of today's untouched assignments or the full past-day assignment cohort. */
export async function getDailyAssignmentStatuses(day = clinicDate()): Promise<ActionResult<{ status: string | null; count: number }[]>> {
  try {
    if (!isWorkDate(day)) return { success: false, error: "Invalid work date." };
    const viewerResult = await getViewer();
    const viewer = viewerResult.success ? viewerResult.data : null;
    if (!viewer?.name.trim()) return { success: false, error: "Sign in to see your assignments." };
    const supabase = await createClient();
    const counts = new Map<string | null, number>();
    for (let offset = 0; ; offset += 500) {
      let query = supabase.from("leads").select("id,status")
        .ilike("assigned_to", escapeLikePattern(viewer.name)).order("id").range(offset, offset + 499);
      query = day === clinicDate()
      ? applyDailyFreshLeadFilter(query)
        : applyAssignmentDayFilter(query, day);
      const { data, error } = await query;
      if (error) return { success: false, error: "Assignment statuses could not be loaded." };
      for (const row of data ?? []) {
        const status = canonicalLeadStatus(row.status);
        counts.set(status, (counts.get(status) ?? 0) + 1);
      }
      if (!data || data.length < 500) break;
    }
    return { success: true, data: [...counts].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count) };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load assignment statuses.") };
  }
}

export interface MonthlyAppointmentCounts {
  opdBooked: number;
  opdDone: number;
  ipdBooked: number;
  ipdDone: number;
}

export interface EmployeeLeadSummary {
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
  previousMonthAppointments: MonthlyAppointmentCounts;
  previousMonthAppointmentPeriod: { from: string; to: string };
}

// Both dashboard summaries can ask for the same appointment rollup. React
// cache shares it only within this server render; the session and RLS stay in force.
const getMonthlyAppointmentSummary = cache(async (assignedTo: string | null, month = "") => {
  const supabase = await createClient();
  return await supabase.rpc("crm_monthly_appointment_summary", {
    p_assigned_to: assignedTo,
    p_month: month ? `${month}-01` : null,
  });
});

/** Pipeline counts scoped to the signed-in employee or a manager-selected agent. */
export async function getLeadPipelineSummary(assignedTo = "", appointmentMonth = ""): Promise<ActionResult<EmployeeLeadSummary>> {
  try {
    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return { success: false, error: "Sign in to view your lead summary." };
    const { data: profile, error: profileError } = await supabase.from("profiles").select("name, role").eq("id", user.id).single();
    if (profileError || !profile || (profile.role === "employee" && !profile.name?.trim())) {
      return { success: false, error: "Your team profile could not be loaded. Please contact an admin." };
    }

    const assignedScope = profile.role === "employee" ? profile.name : assignedTo.trim();
    const summaryQuery = supabase.rpc("crm_lead_bucket_summary", {
      p_assigned_to: assignedScope || null,
    });
    const monthlyAppointmentsQuery = getMonthlyAppointmentSummary(assignedScope || null, appointmentMonth);
    let dnpQuery = supabase.from("leads").select("id", { count: "exact", head: true })
      .in("status", ["DNP", "DNP2", "DNP 2", "DNP3", "DNP 3"]);
    if (assignedScope) dnpQuery = dnpQuery.ilike("assigned_to", escapeLikePattern(assignedScope));
    const [
      { data, error },
      { count: dnpCount, error: dnpError },
      { data: monthlyAppointments, error: monthlyAppointmentsError },
    ] = await Promise.all([summaryQuery, dnpQuery, monthlyAppointmentsQuery]);
    if (error) return { success: false, error: "Your lead summary could not be loaded." };
    if (dnpError) return { success: false, error: "Your DNP lead count could not be loaded." };
    if (monthlyAppointmentsError) return { success: false, error: "Monthly appointment counts could not be loaded." };
    const row = (data ?? {}) as Partial<EmployeeLeadSummary>;
    const monthly = (monthlyAppointments ?? {}) as {
      counts?: Partial<MonthlyAppointmentCounts>;
      previousMonthCounts?: Partial<MonthlyAppointmentCounts>;
      period?: { from?: string; to?: string };
      previousPeriod?: { from?: string; to?: string };
    };
    const monthlyCounts = monthly.counts ?? {};
    const previousMonthCounts = monthly.previousMonthCounts ?? {};
    const statusCounts = row.statuses && typeof row.statuses === "object" ? row.statuses : {};
    const normalizedCounts: Record<string, number> = {};
    for (const [status, count] of Object.entries(statusCounts)) {
      const canonical = canonicalLeadStatus(status);
      normalizedCounts[canonical] = (normalizedCounts[canonical] ?? 0) + (Number(count) || 0);
    }
    return { success: true, data: {
      total: Number(row.total ?? 0),
      new: Number(row.new ?? 0),
      fresh: Number(row.fresh ?? 0),
      nextFreshAt: typeof row.nextFreshAt === "string" ? row.nextFreshAt : null,
      followUp: Number(row.followUp ?? 0),
      dnp: dnpCount ?? 0,
      lost: Number(row.lost ?? 0),
      opdBooked: Number(monthlyCounts.opdBooked ?? 0),
      opdDone: Number(monthlyCounts.opdDone ?? 0),
      ipdBooked: Number(monthlyCounts.ipdBooked ?? 0),
      ipdDone: Number(monthlyCounts.ipdDone ?? 0),
      statuses: normalizedCounts,
      appointmentPeriod: {
        from: typeof monthly.period?.from === "string" ? monthly.period.from : clinicMonthPeriod().from,
        to: typeof monthly.period?.to === "string" ? monthly.period.to : clinicMonthPeriod().to,
      },
      previousMonthAppointments: {
        opdBooked: Number(previousMonthCounts.opdBooked ?? 0),
        opdDone: Number(previousMonthCounts.opdDone ?? 0),
        ipdBooked: Number(previousMonthCounts.ipdBooked ?? 0),
        ipdDone: Number(previousMonthCounts.ipdDone ?? 0),
      },
      previousMonthAppointmentPeriod: {
        from: typeof monthly.previousPeriod?.from === "string" ? monthly.previousPeriod.from : "",
        to: typeof monthly.previousPeriod?.to === "string" ? monthly.previousPeriod.to : "",
      },
    } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Your lead summary could not be loaded.") };
  }
}

// ---------------------------------------------------------------------------
// Kanban board
// ---------------------------------------------------------------------------

// Cards per column. The header always shows the EXACT stage count, so a long
// column stays honest instead of pretending 40 cards is the whole stage.
const BOARD_CARD_LIMIT = 40;
const BOARD_CARD_COLUMNS =
  "id, name, phone, city, disease, status, assigned_to, follow_up_date, created_at";

const BOARD_COLUMNS: { key: StageKey; label: string }[] = [
  ...PIPELINE_STAGES,
  { key: "lost", label: "Lost" },
];

/**
 * Feeds the Kanban board: one light query per column (cards + an exact count),
 * scoped exactly like every other list — employees only ever see leads assigned
 * to them, and RLS enforces the same rule underneath.
 */
export async function getPipelineBoard(): Promise<ActionResult<PipelineBoardData>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) return { success: false, error: "Sign in to view the pipeline board." };

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("name, role")
      .eq("id", user.id)
      .single();

    if (profileError || !profile) return { success: false, error: "Your team profile could not be loaded. Please try again." };
    if (profile.role === "employee" && !profile.name?.trim()) {
      return { success: false, error: "Your team profile needs a name. Please contact an admin." };
    }

    const isEmployee = profile.role === "employee";
    const employeeName = profile.name ?? "";

    const columns = await Promise.all(
      BOARD_COLUMNS.map(async ({ key, label }) => {
        const status = STAGE_TARGET_STATUS[key];
        const resolved = await resolveLeadFilters(supabase, { stage: key });
        if (resolved.empty) return { key, label, status, total: 0, leads: [] as BoardLead[] };

        const cardsQuery = supabase.from("leads").select(BOARD_CARD_COLUMNS);
        const countQuery = supabase.from("leads").select("id", { count: "exact", head: true });

        const scopedCards = isEmployee ? cardsQuery.ilike("assigned_to", employeeName) : cardsQuery;
        const scopedCount = isEmployee ? countQuery.ilike("assigned_to", employeeName) : countQuery;

        const [cardsResult, countResult] = await Promise.all([
          applyLeadFilters(scopedCards, resolved)
            .order("updated_at", { ascending: false, nullsFirst: false })
            .order("id", { ascending: false })
            .limit(BOARD_CARD_LIMIT),
          applyLeadFilters(scopedCount, resolved),
        ]);

        const failure = cardsResult.error ?? countResult.error;
        if (failure) throw new Error(failure.message);

        return {
          key,
          label,
          status,
          total: countResult.count ?? 0,
          leads: (cardsResult.data ?? []) as unknown as BoardLead[],
        };
      }),
    );

    return {
      success: true,
      data: {
        columns,
        total: columns.reduce((sum, column) => sum + column.total, 0),
        cardLimit: BOARD_CARD_LIMIT,
      },
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load the pipeline board.") };
  }
}

export async function getLeadActivities(
  leadId: string,
): Promise<ActionResult<LeadActivity[]>> {
  if (!leadId) {
    return { success: false, error: "Lead ID is required." };
  }

  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("lead_activities")
      .select("*")
      .eq("lead_id", leadId)
      .order("created_at", { ascending: false });

    if (error) {
      return { success: false, error: error.message };
    }

    const activities = (data ?? []) as LeadActivity[];
    const role = await getViewerRole(supabase);
    const { data: assignmentEvents } = role === "employee" ? { data: [] } : await supabase
      .from("crm_assignment_events")
      .select("id, actor_id, assigned_to, assigned_at, previous_assigned_to, event_kind")
      .eq("lead_id", leadId)
      .order("assigned_at", { ascending: false });
    const assignmentActivities: LeadActivity[] = (assignmentEvents ?? [])
      .filter((event) => event.event_kind !== "unassignment")
      .map((event) => ({
        id: `assignment-${event.id}`,
        lead_id: leadId,
        user_id: event.actor_id ?? "",
        action_type: "Assignment",
        description: `Assigned to ${event.assigned_to || "Unassigned"}`,
        created_at: event.assigned_at,
      }));
    const allActivities = [...activities, ...assignmentActivities];
    const actorIds = [...new Set(allActivities.map((activity) => activity.user_id).filter(Boolean))];
    const actorNames = new Map<string, string>();
    if (actorIds.length > 0) {
      const { data: actors } = await supabase
        .from("profiles")
        .select("id, name")
        .in("id", actorIds);
      for (const actor of actors ?? []) {
        if (actor.name?.trim()) actorNames.set(actor.id, actor.name.trim());
      }
    }
    return {
      success: true,
      data: allActivities
        .map((activity) => ({
        ...activity,
        actor_name: actorNames.get(activity.user_id) ?? (activity.action_type === "Assignment" ? "System" : "Team member"),
      }))
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at)),
    };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Unable to fetch lead activities."),
    };
  }
}

export async function getLeadById(leadId: string): Promise<ActionResult<Lead>> {
  if (typeof leadId !== "string" || !leadId.trim()) return { success: false, error: "Lead ID is required." };

  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "Sign in to reload this lead." };

    const { data, error } = await supabase.from("leads").select("*").eq("id", leadId).maybeSingle();
    if (error) return { success: false, error: error.message };
    if (!data) return { success: false, error: "Lead not found or you do not have access." };
    return { success: true, data: data as Lead };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to reload this lead.") };
  }
}

export async function getEmployees(): Promise<ActionResult<Employee[]>> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("profiles")
      .select("id, name, role")
      .order("name", { ascending: true });

    if (error) return { success: false, error: error.message };
    const employees = (data ?? []).flatMap((row) => {
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const role = row.role;
      if (
        !row.id ||
        !name ||
        (role !== "admin" && role !== "manager" && role !== "employee")
      ) {
        return [];
      }

      return [{ id: row.id, name, role }];
    });
    return { success: true, data: employees };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to fetch employees.") };
  }
}

// ---------------------------------------------------------------------------
// Employee directory (with optional HR details)
// ---------------------------------------------------------------------------

export interface EmployeeDirectoryEntry {
  id: string;
  name: string;
  role: "admin" | "manager" | "employee";
  phone: string | null;
  email: string | null;
  gender: string | null;
  blood_group: string | null;
  emergency_contact: string | null;
  manager_name: string | null;
  photo_url: string | null;
}

// Staff HR details live in the protected table after the privacy migration.
const PRIVATE_PROFILE_COLUMNS =
  "id, phone, email, gender, blood_group, emergency_contact, manager_name, photo_url";

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed !== "-" ? trimmed : null;
}

export async function getEmployeeDirectory(): Promise<ActionResult<EmployeeDirectoryEntry[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: true, data: [] };

    // RBAC: the HR-aware directory (contact numbers, blood group, manager) is an
    // admin/manager capability. Employees get an empty roster instead of the
    // company-wide contact sheet.
    const viewerRole = await getViewerRole(supabase);
    if (!viewerRole || viewerRole === "employee") return { success: true, data: [] };

    const { data: profiles, error: profilesError } = await supabase
      .from("profiles")
      .select("id, name, role")
      .order("name", { ascending: true });
    if (profilesError) return { success: false, error: profilesError.message };

    const { data: privateRows, error: privateError } = await supabase
      .from("employee_private_profiles")
      .select(PRIVATE_PROFILE_COLUMNS);
    if (privateError) return { success: false, error: privateError.message };
    const hrById = new Map((privateRows ?? []).map((row) => [String(row.id), row as Record<string, unknown>]));

    return {
      success: true,
      data: (profiles ?? []).map((row) => {
        const hr = hrById.get(String(row.id)) ?? {};
        return {
          id: String(row.id ?? ""),
          name: String(row.name ?? "").trim(),
          role: row.role === "admin" || row.role === "manager" ? row.role : "employee",
          phone: textOrNull(hr.phone),
          email: textOrNull(hr.email),
          gender: textOrNull(hr.gender),
          blood_group: textOrNull(hr.blood_group),
          emergency_contact: textOrNull(hr.emergency_contact),
          manager_name: textOrNull(hr.manager_name),
          photo_url: textOrNull(hr.photo_url),
        };
      }),
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to fetch the employee directory.") };
  }
}

/** The signed-in employee's own HR profile; never returns another user's data. */
export async function getMyEmployeeProfile(): Promise<ActionResult<EmployeeDirectoryEntry | null>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError) return { success: false, error: authError.message };
    if (!user) return { success: false, error: "Sign in to open your profile." };

    const { data: profile, error } = await supabase
      .from("profiles")
      .select("id, name, role")
      .eq("id", user.id)
      .maybeSingle();
    if (error) return { success: false, error: error.message };
    if (!profile) return { success: true, data: null };

    const { data: privateProfile, error: privateError } = await supabase
      .from("employee_private_profiles")
      .select(PRIVATE_PROFILE_COLUMNS)
      .eq("id", user.id)
      .maybeSingle();
    if (privateError) return { success: false, error: privateError.message };

    const row = (privateProfile ?? {}) as Record<string, unknown>;
    return {
      success: true,
      data: {
        id: String(profile.id ?? ""),
        name: String(profile.name ?? "").trim(),
        role: profile.role === "admin" || profile.role === "manager" ? profile.role : "employee",
        phone: textOrNull(row.phone),
        email: textOrNull(row.email),
        gender: textOrNull(row.gender),
        blood_group: textOrNull(row.blood_group),
        emergency_contact: textOrNull(row.emergency_contact),
        manager_name: textOrNull(row.manager_name),
        photo_url: textOrNull(row.photo_url),
      },
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load your profile.") };
  }
}


export type ViewerRole = "admin" | "manager" | "employee";

export interface Viewer {
  id: string;
  name: string;
  role: ViewerRole;
  gender: string | null;
}

// Returns the signed-in user's profile (or null when signed out) so the
// dashboard can decide between the Team Overview (admin/manager) and the
// employee's own leads table.
export async function getViewer(): Promise<ActionResult<Viewer | null>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) return { success: true, data: null };

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("id, name, role, employee_private_profiles(gender)")
      .eq("id", user.id)
      .single();
    if (profileError || !profile) return { success: true, data: null };

    const privateProfile = Array.isArray(profile.employee_private_profiles)
      ? profile.employee_private_profiles[0]
      : profile.employee_private_profiles;
    const gender = typeof privateProfile?.gender === "string" ? privateProfile.gender : null;

    return {
      success: true,
      data: { id: profile.id, name: profile.name ?? "", role: profile.role as ViewerRole, gender },
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load your profile.") };
  }
}

/** Returns only the signed-in employee's current assignment count for safe portal sync. */
export async function getMyAssignedLeadCount(): Promise<ActionResult<number>> {
  try {
    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return { success: false, error: "Sign in to sync your leads." };
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("name, role")
      .eq("id", user.id)
      .single();
    if (profileError || !profile) return { success: false, error: "Unable to sync your assigned leads." };
    if (profile.role !== "employee") return { success: true, data: 0 };

    const { count, error } = await supabase
      .from("leads")
      .select("id", { count: "exact", head: true })
      .eq("assigned_to", profile.name);
    if (error) return { success: false, error: "Unable to sync your assigned leads." };
    return { success: true, data: count ?? 0 };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to sync your assigned leads.") };
  }
}

export interface EmployeeLeadStats {
  id: string;
  name: string;
  total: number;
  newLeads: number;
  fresh: number;
  followUp: number;
  won: number;
  lost: number;
  opdDone: number;
  opdBooked: number;
  ipd: number;
  ipdBooked: number;
  statuses: Record<string, number>;
}

export interface TeamStats {
  employees: EmployeeLeadStats[];
  // Leads whose assigned_to doesn't match any profile (e.g. "-", removed users).
  unassigned: number;
  total: number;
  appointmentPeriod: { from: string; to: string };
}

function clinicMonthPeriod(): { from: string; to: string } {
  const [year, month] = clinicDate().split("-").map(Number);
  const monthStart = String(year) + "-" + String(month).padStart(2, "0") + "-01";
  const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return { from: monthStart, to: monthEnd };
}

// Team Overview counts are grouped server-side into bounded, small result sets.
export async function getTeamStats(appointmentMonth = ""): Promise<ActionResult<TeamStats>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) {
      return { success: false, error: "Sign in to view team assignments." };
    }

    const { data: viewerProfile, error: viewerProfileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (viewerProfileError || !viewerProfile) {
      return { success: false, error: "Your team profile could not be loaded. Please try again." };
    }
    if (viewerProfile.role === "employee") {
      return { success: true, data: { employees: [], unassigned: 0, total: 0, appointmentPeriod: clinicMonthPeriod() } };
    }

    const { data: profiles, error: profilesError } = await supabase
      .from("profiles")
      .select("id, name")
      .order("name", { ascending: true });
    if (profilesError) return { success: false, error: profilesError.message };

    const statsByName = new Map<string, EmployeeLeadStats>();
    for (const row of profiles ?? []) {
      if (!row.name?.trim()) continue;
      statsByName.set(row.name.trim(), {
        id: row.id,
        name: row.name.trim(),
        total: 0,
        newLeads: 0,
        fresh: 0,
        followUp: 0,
        won: 0,
        lost: 0,
        opdDone: 0,
        opdBooked: 0,
        ipd: 0,
        ipdBooked: 0,
        statuses: {},
      });
    }

    let unassigned = 0;
    let total = 0;
    const chunkSize = 1000;
    let from = 0;
    for (;;) {
      const { data, error } = await supabase.rpc("crm_team_groups")
        .range(from, from + chunkSize - 1);
      if (error) return { success: false, error: error.message };

      const rows = data ?? [];
      for (const row of rows) {
        const weight=Number(row.count ?? 1);
        total += weight;
        const assignedName = typeof row.assigned_to === "string" ? row.assigned_to.trim() : "";
        const stats = assignedName ? statsByName.get(assignedName) : undefined;
        if (!stats) {
          unassigned += weight;
          continue;
        }
        stats.total += weight;
        const rawStatus = typeof row.status === "string" ? row.status.trim() : "";
        const canonicalStatus = canonicalLeadStatus(rawStatus);
        stats.statuses[canonicalStatus] = (stats.statuses[canonicalStatus] ?? 0) + weight;
        const status = rawStatus.toLowerCase();
        if (status === "new") stats.newLeads += weight;
        else if (status === "won") stats.won += weight;
        else if (status === "lost") stats.lost += weight;
        else if (status === "opd done") stats.opdDone += weight;
        else if (status === "opd booked") stats.opdBooked += weight;
        else if (status === "ipd done") stats.ipd += weight;
      }
      if (rows.length < chunkSize) break;
      from += chunkSize;
    }

    const [
      { data: bucketRows, error: bucketError },
      { data: monthlyData, error: monthlyError },
    ] = await Promise.all([
      supabase.rpc("crm_team_bucket_groups"),
      getMonthlyAppointmentSummary(null, appointmentMonth),
    ]);
    if (bucketError) return { success: false, error: bucketError.message };
    if (monthlyError) return { success: false, error: "Monthly team appointment counts could not be loaded." };
    for (const stats of statsByName.values()) {
      stats.newLeads = 0;
      stats.lost = 0;
    }
    for (const row of bucketRows ?? []) {
      const stats = statsByName.get(String(row.assigned_to ?? "").trim());
      if (!stats) continue;
      const value = Number(row.lead_count ?? 0);
      switch (row.bucket) {
        case "new": stats.newLeads = value; break;
        case "fresh": stats.fresh = value; break;
        case "followup": stats.followUp = value; break;
        case "opdBooked": stats.opdBooked = value; break;
        case "opdDone": stats.opdDone = value; break;
        case "ipdBooked": stats.ipdBooked = value; break;
        case "ipdDone": stats.ipd = value; break;
        case "lost": stats.lost = value; break;
      }
    }

    const monthlySummary = (monthlyData ?? {}) as {
      period?: { from?: string; to?: string };
      byAgent?: Array<{
        assignedTo?: string;
        opdBooked?: number;
        opdDone?: number;
        ipdBooked?: number;
        ipdDone?: number;
      }>;
    };
    for (const row of monthlySummary.byAgent ?? []) {
      const stats = statsByName.get(String(row.assignedTo ?? "").trim());
      if (!stats) continue;
      stats.opdBooked = Number(row.opdBooked ?? 0);
      stats.opdDone = Number(row.opdDone ?? 0);
      stats.ipdBooked = Number(row.ipdBooked ?? 0);
      stats.ipd = Number(row.ipdDone ?? 0);
    }
    const defaultPeriod = clinicMonthPeriod();
    const appointmentPeriod = {
      from: typeof monthlySummary.period?.from === "string" ? monthlySummary.period.from : defaultPeriod.from,
      to: typeof monthlySummary.period?.to === "string" ? monthlySummary.period.to : defaultPeriod.to,
    };

    return {
      success: true,
      data: { employees: [...statsByName.values()], unassigned, total, appointmentPeriod },
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to fetch team stats.") };
  }
}

export type SharedLeadPhoneConfirmation = { requestId: string; confirmedPhone: string; confirmedName: string; anchorLeadId?: string; assignProfileId?: string };

export async function createLead(
  input: CreateLeadInput,
  sharedPhone?: SharedLeadPhoneConfirmation,
): Promise<ActionResult<Lead>> {
  if (!input || typeof input !== "object" || typeof input.name !== "string" || !input.name.trim()) {
    return { success: false, error: "Lead name is required." };
  }
  if (input.remarks !== undefined && input.remarks !== null && typeof input.remarks !== "string") {
    return { success: false, error: "Lead remarks must be text." };
  }
  const status = canonicalLeadStatus(input.status);
  if (!isLeadStatusOption(status)) return { success: false, error: "Choose one of the available lead statuses." };

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const { data: profile } = user
      ? await supabase.from("profiles").select("name, role").eq("id", user.id).single()
      : { data: null };
    const leadFields = {
      name: input.name.trim(),
      phone: sanitizePhone(input.phone),
      email: dashIfEmpty(input.email),
      gender: dashIfEmpty(input.gender),
      city: dashIfEmpty(input.city),
      disease: dashIfEmpty(input.disease),
      insurance_status: dashIfEmpty(input.insurance_status),
      remarks: input.remarks?.trim() ?? "",
      lead_date: dashIfEmpty(input.lead_date) === "-" ? todayDate() : dashIfEmpty(input.lead_date),
      follow_up_date: dashIfEmpty(input.follow_up_date),
      status,
    };
    const teamLead = profile?.role === "admin" || profile?.role === "manager";
    if (sharedPhone !== undefined) {
      if (!teamLead && !(profile?.role === "employee" && sharedPhone?.anchorLeadId)) {
        return { success: false, error: "Open your assigned lead and use Add another person." };
      }
      if (!sharedPhone || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sharedPhone.requestId)
        || sharedPhone.confirmedName !== leadFields.name
        || !/^[0-9]{10}$/.test(leadFields.phone)
        || sharedPhone.confirmedPhone !== leadFields.phone) {
        return { success: false, error: "The name or phone changed. Check the current values and confirm again." };
      }
      const { data: sharedLead, error: sharedError } = await supabase.rpc("crm_create_manual_shared_phone_lead", {
        p_request_id: sharedPhone.requestId,
        p_confirmed_phone: sharedPhone.confirmedPhone,
        p_confirmed_name: sharedPhone.confirmedName,
        p_lead: { ...leadFields, anchor_lead_id: sharedPhone.anchorLeadId, assign_profile_id: sharedPhone.assignProfileId },
      });
      if (sharedError || !sharedLead) {
        return { success: false, error: sharedError && ["22023", "23505", "42501"].includes(sharedError.code)
          ? sharedError.message : "Could not confirm the shared-number lead. Retry this confirmation or check the leads list." };
      }
      revalidatePath("/dashboard");
      return { success: true, data: sharedLead as Lead };
    }

    const { data, error } = await supabase.from("leads").insert({
        ...leadFields,
        source: "Manual",
        source_batch_id: randomUUID(),
        source_batch_label: ("Manual entry — " + leadFields.name).slice(0, 240),
        source_batch_created_at: new Date().toISOString(),
        assigned_to: profile?.role === "employee" ? dashIfEmpty(profile.name) : "-",
      })
      .select()
      .single();

    if (error) {
      if (isDuplicatePhoneImportError(error)) {
        const phoneIdentity = normalizePhoneDigits(sanitizePhone(input.phone));
        const reviewError = phoneIdentity.length === 10
          ? await captureDuplicateReviewCandidates(supabase, [{ phone_identity: phoneIdentity, name: input.name }], "Manual entry")
          : null;
        return {
          success: false,
          code: teamLead && phoneIdentity.length === 10 ? "shared-phone-available" : "duplicate-phone",
          error: reviewError
            ? `This phone number already exists. No duplicate lead was added, but the review could not be saved: ${reviewError}`
            : "This phone number already exists. No duplicate lead was added; it has been sent to Duplicate Reviews for the admin.",
        };
      }
      return { success: false, error: sourceBatchMigrationError(error) };
    }

    revalidatePath("/dashboard");
    return { success: true, data: data as Lead };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Unable to create lead."),
    };
  }
}

export interface ImportResult {
  leads: Lead[];
  // Rows skipped because their phone number already exists in the database.
  skippedDuplicates: number;
  // Rows skipped as malformed/blank during parsing.
  skippedRows: number;
  // Imported rows that got no agent (the sheet had no/mismatched "Assigned To").
  // They are stored with assigned_to = "-", so they are invisible to every
  // employee until an admin/manager assigns them — the UI must say so.
  unassigned: number;
  duplicateReviewCaptureError?: string;
  assignmentBatchWarning?: string;
}

export interface DuplicateLeadReviewItem {
  id: string;
  lead_id: string;
  phone_identity: string;
  incoming_name: string;
  source: string;
  attempt_count: number;
  first_seen_at: string;
  last_seen_at: string;
  expires_at: string;
  incoming_candidates: DuplicateLeadCandidate[];
  lead: Pick<Lead, "id" | "name" | "phone" | "status" | "assigned_to" | "assigned_at" | "city" | "disease" | "had_previous_assignment">;
}

type DuplicateReviewCandidate = { phone_identity: string; name: string; lead_data?: DuplicateLeadCandidate };
export type DuplicateLeadCandidate = Pick<BulkLeadInput, "name" | "phone" | "email" | "gender" | "city" | "disease" | "insurance_status" | "remarks" | "source" | "status" | "imported_status">;

async function captureDuplicateReviewCandidates(
  supabase: Awaited<ReturnType<typeof createClient>>,
  candidates: DuplicateReviewCandidate[],
  source: string,
): Promise<string | null> {
  if (!candidates.length) return null;
  const normalized = candidates
    .map((candidate) => ({
      phone_identity: normalizePhoneDigits(candidate.phone_identity),
      name: candidate.name.trim().slice(0, 160),
      lead_data: candidate.lead_data,
    }))
    .filter((candidate) => candidate.phone_identity.length === 10);
  if (!normalized.length) return null;
  const { error } = await supabase.rpc("crm_capture_duplicate_review_candidates", {
    p_candidates: normalized,
    p_source: source.slice(0, 80),
  });
  return error?.message ?? null;
}

/** Keep the selected sheet row's details on the canonical lead and preserve its ID, assignment and history. */
export async function chooseDuplicateLeadReview(input: { reviewId: string; candidateIndex: number | null }): Promise<ActionResult<{ kept: string }>> {
  if (!input || !/^[0-9a-f-]{36}$/i.test(input.reviewId) || (input.candidateIndex !== null && (!Number.isInteger(input.candidateIndex) || input.candidateIndex < 0 || input.candidateIndex > 1000))) {
    return { success: false, error: "Choose one valid lead from the duplicate group." };
  }
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") return { success: false, error: "Only admins and managers can resolve duplicate reviews (403 Forbidden)." };
    const { data, error } = await supabase.rpc("crm_choose_duplicate_review_candidate", {
      p_review_id: input.reviewId,
      p_candidate_index: input.candidateIndex,
    });
    if (error) return { success: false, error: error.message };
    revalidatePath("/dashboard", "layout");
    return { success: true, data: { kept: String((data as { kept?: string } | null)?.kept ?? "existing") } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "The selected duplicate could not be kept.") };
  }
}

/** Resolve selected duplicate reviews atomically, with the database taking a deletion backup first. */
export async function resolveDuplicateLeadReviews(input: {
  reviewIds: string[];
  action: "assign" | "keep" | "delete";
  targetName?: string;
  asFresh?: boolean;
}): Promise<ActionResult<{ action: "assign" | "keep" | "delete"; affected: number; backupId: string | null }>> {
  if (!input || typeof input !== "object" || !Array.isArray(input.reviewIds)) {
    return { success: false, error: "Select duplicate leads to review." };
  }
  if (input.targetName !== undefined && typeof input.targetName !== "string") {
    return { success: false, error: "Choose a valid employee." };
  }
  if (input.asFresh !== undefined && typeof input.asFresh !== "boolean") {
    return { success: false, error: "Choose whether to keep the status or send these leads as fresh." };
  }
  const reviewIds = [...new Set(input.reviewIds.filter((id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))];
  if (!reviewIds.length || reviewIds.length > 500) return { success: false, error: "Select between 1 and 500 duplicate leads." };
  if (!["assign", "keep", "delete"].includes(input.action)) return { success: false, error: "Choose an available review action." };
  if (input.action === "assign" && !input.targetName?.trim()) return { success: false, error: "Choose an employee to assign these leads to." };
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") return { success: false, error: "Only admins and managers can resolve duplicate reviews (403 Forbidden)." };
    const { data, error } = await supabase.rpc("crm_resolve_duplicate_review_items", {
      p_review_ids: reviewIds,
      p_action: input.action,
      p_target_name: input.targetName?.trim() ?? null,
      p_as_fresh: input.asFresh === true,
    });
    if (error) return { success: false, error: error.message };
    revalidatePath("/dashboard", "layout");
    const result = data as { action: "assign" | "keep" | "delete"; affected: number; backup_id: string | null };
    return { success: true, data: { action: result.action, affected: Number(result.affected ?? 0), backupId: result.backup_id ?? null } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Duplicate review could not be saved.") };
  }
}

/** Exact selected duplicate rows for the pre-delete Excel safety copy. */
export async function getDuplicateReviewLeadsForExport(reviewIds: string[]): Promise<ActionResult<Lead[]>> {
  if (!Array.isArray(reviewIds)) return { success: false, error: "Select duplicate leads to export." };
  const ids = [...new Set(reviewIds.filter((id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))];
  if (!ids.length || ids.length > 500) return { success: false, error: "Select between 1 and 500 duplicate leads to export." };
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") return { success: false, error: "Only admins and managers can export duplicate reviews (403 Forbidden)." };
    const { data, error } = await supabase
      .from("crm_duplicate_review_queue")
      .select("lead:leads!crm_duplicate_review_queue_lead_id_fkey(*)")
      .in("id", ids)
      .is("resolved_at", null);
    if (error) return { success: false, error: error.message };
    const leads = (data ?? []).flatMap((item) => Array.isArray(item.lead) ? item.lead : item.lead ? [item.lead] : []) as unknown as Lead[];
    if (leads.length !== ids.length) return { success: false, error: "Some duplicate leads changed. Refresh the review list; nothing was deleted." };
    return { success: true, data: leads };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Duplicate backup could not be prepared.") };
  }
}

/** Load all outstanding admin duplicate reviews in bounded database pages. */
export async function getDuplicateLeadReviewQueue(): Promise<ActionResult<DuplicateLeadReviewItem[]>> {
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Duplicate review is available to admins and managers (403 Forbidden)." };
    }
    const items: DuplicateLeadReviewItem[] = [];
    for (let offset = 0; offset < 5000; offset += 500) {
      const { data, error } = await supabase
        .from("crm_duplicate_review_queue")
        .select("id, lead_id, phone_identity, incoming_name, incoming_candidates, source, attempt_count, first_seen_at, last_seen_at, expires_at, lead:leads!crm_duplicate_review_queue_lead_id_fkey(id, name, phone, status, assigned_to, assigned_at, city, disease, had_previous_assignment)")
        .is("resolved_at", null)
        .order("first_seen_at", { ascending: false })
        .range(offset, offset + 499);
      if (error) return { success: false, error: error.message };
      const page = (data ?? []).filter((item) => item.lead).map((item) => ({
        ...item,
        incoming_candidates: Array.isArray(item.incoming_candidates) ? item.incoming_candidates : [],
        lead: Array.isArray(item.lead) ? item.lead[0] : item.lead,
      })) as DuplicateLeadReviewItem[];
      items.push(...page);
      if (!data || data.length < 500) break;
    }
    return { success: true, data: items };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Duplicate reviews could not be loaded.") };
  }
}

export async function bulkInsertLeads(
  leads: unknown[],
  fileName: string,
): Promise<ActionResult<ImportResult>> {
  if (leads.length === 0) {
    return { success: false, error: "No leads were provided." };
  }

  // A sheet with no Source/Channel column is filed as "Excel/CSV" — a real
  // master-data source. The uploaded FILE NAME is not a source: using it here
  // (as this code used to) put "Untitled spreadsheet.xlsx" on every lead and
  // polluted the Lead Source Performance chart on every import.
  const batchSource = fileName.trim() === "Magic Paste" ? "Copy/Paste" : "Excel/CSV";
  const batchId = randomUUID();
  const batchCreatedAt = new Date().toISOString();
  const batchLabel = `${batchSource} import - ${fileName.trim() || "uploaded file"}`.slice(0, 240);
  const supabase = await createClient();

  // RBAC: bulk import is an Admin/Manager capability. Employees add leads
  // one at a time via createLead.
  const viewerRole = await getViewerRole(supabase);
  if (!viewerRole || viewerRole === "employee") {
    return { success: false, error: "Only admins and managers can bulk-import leads (403 Forbidden)." };
  }

  const { data: profiles, error: profilesError } = await supabase
    .from("profiles")
    .select("name");

  if (profilesError) {
    return { success: false, error: profilesError.message };
  }

  const validProfiles = (profiles ?? [])
    .filter((profile) => profile.name?.trim())
    .map((profile) => ({
      name: profile.name.trim(),
      normalizedName: profile.name.trim().toLowerCase(),
    }));
  const validProfileNames = new Map(
    validProfiles.map((profile) => [profile.normalizedName, profile.name]),
  );

  const records: BulkLeadInput[] = [];
  let skippedRows = 0;
  for (const lead of leads) {
    try {
      if (!lead || typeof lead !== "object" || Array.isArray(lead)) {
        skippedRows += 1;
        continue;
      }

      const candidate = lead as Record<string, unknown>;
      const getField = (field: Parameters<typeof findLeadImportValue>[1]) =>
        findLeadImportValue(candidate, field);
      const text = (field: Parameters<typeof findLeadImportValue>[1]) => toTextField(getField(field));

      const name = text("name");
      const phoneRaw = text("phone");
      const email = text("email");

      // Skip blank filler rows (headers repeated mid-sheet, empty lines, etc.)
      // so they never become junk "-" leads in the database.
      if (!name && !phoneRaw && !email) {
        skippedRows += 1;
        continue;
      }

      // Optional columns: if the spreadsheet does not have them at all,
      // toTextField returns "" and dashIfEmpty turns that into "-".
      const importedDate = getField("date");
      const followUpDate = getField("followUpDate");
      const importedAssignee = text("assignedTo");
      const assignedProfileName = importedAssignee
        ? validProfileNames.get(importedAssignee.toLowerCase()) ?? "-"
        : "-";
      // The sheet's own source column wins whenever it has one.
      const importedSource = text("source");
      const importedStatus = text("status");
      const importedStatusLabel = importedLeadStatus(importedStatus);
      const importedRemarks = cleanImportedLeadRemarks(text("remarks"));

      records.push({
        name: dashIfEmpty(name),
        phone: sanitizePhone(phoneRaw),
        email: dashIfEmpty(email),
        gender: dashIfEmpty(text("gender")),
        // CRITICAL: city/location/area/address all funnel into the dedicated city column.
        city: dashIfEmpty(text("city")),
        disease: dashIfEmpty(text("disease")),
        insurance_status: dashIfEmpty(text("insurance")),
        remarks: importedRemarks,
        lead_date: parseLeadDate(importedDate),
        follow_up_date: dashIfEmpty(toTextField(followUpDate)),
        source: importedSource || batchSource,
        status: dashIfEmpty(importedStatusLabel ?? normalizeImportedLeadStatus(importedStatus)),
        imported_status: importedStatusLabel ?? "",
        assigned_to: assignedProfileName,
      });
    } catch (rowError) {
      // One malformed row must never crash the whole import.
      console.error("[bulkInsertLeads] Skipping malformed row", {
        fileName,
        error: rowError instanceof Error ? rowError.message : rowError,
      });
      skippedRows += 1;
    }
  }

  if (records.length === 0) {
    return {
      success: false,
      error:
        skippedRows > 0
          ? `No valid leads were found in the import (${skippedRows} rows were skipped as invalid or empty).`
          : "No valid leads were found in the import.",
    };
  }

  // ---- Duplicate prevention (phone-number based) ----
  // The database phone guard uses the final 10 digits as a phone identity.
  // Match that rule here so country-code/format variants cannot make an
  // otherwise valid multi-row insert fail as one transaction.
  // 1) Dedupe within the uploaded file itself: the first row with a given
  //    phone wins, later rows with the same number are ignored.
  const seenFilePhones = new Set<string>();
  const duplicateCandidates: DuplicateReviewCandidate[] = [];
  let duplicateRows = 0;
  const uniqueRecords = records.filter((record) => {
    const phoneDigits = normalizePhoneDigits(record.phone);
    if (!phoneDigits) return true; // No phone to compare — keep the lead.
    if (seenFilePhones.has(phoneDigits)) {
      duplicateRows += 1;
      duplicateCandidates.push({ phone_identity: phoneDigits, name: record.name, lead_data: pickLeadColumns(record as unknown as Record<string, unknown>) as DuplicateLeadCandidate });
      return false;
    }
    seenFilePhones.add(phoneDigits);
    return true;
  });

  // 2) Skip leads whose phone number ALREADY EXISTS in the database.
  //    Existing phones are checked in bounded chunks so large imports stay
  //    within PostgREST request limits.
  let skippedDuplicates = duplicateRows;
  const filePhones = [...seenFilePhones];
  const existingPhoneSet = new Set<string>();
  const phoneChunkSize = 500;
  for (let index = 0; index < filePhones.length; index += phoneChunkSize) {
    const { data: existingPhoneIdentities, error: existingError } = await supabase.rpc(
      "crm_existing_phone_identities",
      { p_phone_identities: filePhones.slice(index, index + phoneChunkSize) },
    );
    if (existingError) {
      return {
        success: false,
        error: /crm_existing_phone_identities/i.test(existingError.message)
          ? "Phone duplicate protection is temporarily unavailable. Please retry the import shortly."
          : existingError.message,
      };
    }
    for (const identity of existingPhoneIdentities ?? []) {
      existingPhoneSet.add(String(identity));
    }
  }

  const freshRecords = uniqueRecords.filter((record) => {
    const phoneDigits = normalizePhoneDigits(record.phone);
    if (phoneDigits && existingPhoneSet.has(phoneDigits)) {
      skippedDuplicates += 1;
      duplicateCandidates.push({ phone_identity: phoneDigits, name: record.name, lead_data: pickLeadColumns(record as unknown as Record<string, unknown>) as DuplicateLeadCandidate });
      return false;
    }
    return true;
  });

  if (freshRecords.length === 0) {
    const duplicateReviewCaptureError = await captureDuplicateReviewCandidates(supabase, duplicateCandidates, batchSource);
    return {
      success: true,
      data: { leads: [], skippedDuplicates, skippedRows, unassigned: 0, duplicateReviewCaptureError: duplicateReviewCaptureError ?? undefined },
    };
  }

  // Imported rows without an agent: invisible to employees (their list is
  // scoped to assigned_to = their own name), so the caller warns about them.
  const unassigned = freshRecords.filter((record) => !record.assigned_to || record.assigned_to === "-").length;
  const assignedRecords = freshRecords.filter((record) => record.assigned_to && record.assigned_to !== "-");
  let assignmentBatchId: string | null = null;
  if (assignedRecords.length > 0) {
    const targetNames = [...new Set(assignedRecords.map((record) => record.assigned_to))];
    const assignmentBatch = await createLeadAssignmentBatch(supabase, targetNames, assignedRecords.length);
    if (!assignmentBatch.success) return assignmentBatch;
    assignmentBatchId = assignmentBatch.data.id;
  }

  // Insert in bounded chunks so very large files never exceed PostgREST
  // request limits, and always send exactly the leads-table columns.
  const chunkSize = 500;
  const insertedLeads: Lead[] = [];
  try {
    for (let index = 0; index < freshRecords.length; index += chunkSize) {
      const chunk = freshRecords
        .slice(index, index + chunkSize)
        .map((record) => ({
          ...pickLeadColumns(record as unknown as Record<string, unknown>),
          source_batch_id: batchId,
          source_batch_label: batchLabel,
          source_batch_created_at: batchCreatedAt,
          assignment_batch_id: record.assigned_to && record.assigned_to !== "-" ? assignmentBatchId : null,
        }));
      const { data, error } = await supabase
        .from("leads")
        .insert(chunk)
        .select();

      if (error) {
        // The database trigger is the final authority on duplicate phones. A
        // phone can become duplicate after the preflight lookup, and one such
        // row rolls back the whole PostgREST batch. Retry that exceptional
        // batch row-by-row so valid leads still import and existing leads are
        // never overwritten.
        if (isDuplicatePhoneImportError(error)) {
          for (let rowOffset = 0; rowOffset < chunk.length; rowOffset += 1) {
            const { data: rowData, error: rowError } = await supabase
              .from("leads")
              .insert(chunk[rowOffset])
              .select()
              .maybeSingle();

            if (isDuplicatePhoneImportError(rowError)) {
              skippedDuplicates += 1;
              const record = freshRecords[index + rowOffset];
              const phoneIdentity = normalizePhoneDigits(record?.phone ?? "");
              if (phoneIdentity.length === 10) duplicateCandidates.push({ phone_identity: phoneIdentity, name: record.name, lead_data: pickLeadColumns(record as unknown as Record<string, unknown>) as DuplicateLeadCandidate });
              continue;
            }
            if (rowError) {
              await captureDuplicateReviewCandidates(supabase, duplicateCandidates, batchSource);
              const batchWarning = await reconcileImportedAssignmentBatch(supabase, assignmentBatchId, insertedLeads);
              const rowNumber = index + rowOffset + 1;
              const saved = insertedLeads.length > 0 ? `${insertedLeads.length} leads were saved; ` : "";
              return {
                success: false,
                error: `${saved}${skippedDuplicates} duplicate rows were skipped. Row ${rowNumber} failed: ${sourceBatchMigrationError(rowError)}${batchWarning ? ` Assignment batch update also failed: ${batchWarning}` : ""}`,
              };
            }
            if (rowData) insertedLeads.push(rowData as Lead);
          }
          continue;
        }

        const from = index + 1;
        const to = Math.min(index + chunkSize, freshRecords.length);
        await captureDuplicateReviewCandidates(supabase, duplicateCandidates, batchSource);
        const batchWarning = await reconcileImportedAssignmentBatch(supabase, assignmentBatchId, insertedLeads);
        const saved = insertedLeads.length > 0 ? `${insertedLeads.length} leads were saved before the failure. ` : "";
        return {
          success: false,
          error: `${saved}Rows ${from}-${to} failed: ${sourceBatchMigrationError(error)}${batchWarning ? ` Assignment batch update also failed: ${batchWarning}` : ""}`,
        };
      }

      insertedLeads.push(...((data ?? []) as Lead[]));
    }

    const duplicateReviewCaptureError = await captureDuplicateReviewCandidates(supabase, duplicateCandidates, batchSource);
    const assignmentBatchWarning = await reconcileImportedAssignmentBatch(supabase, assignmentBatchId, insertedLeads);
    revalidatePath("/dashboard");
    return { success: true, data: { leads: insertedLeads, skippedDuplicates, skippedRows, unassigned, duplicateReviewCaptureError: duplicateReviewCaptureError ?? undefined, assignmentBatchWarning: assignmentBatchWarning ?? undefined } };
  } catch (error) {
    const batchWarning = await reconcileImportedAssignmentBatch(supabase, assignmentBatchId, insertedLeads);
    return {
      success: false,
      error: `${getErrorMessage(error, "Unable to import leads.")}${batchWarning ? ` Assignment batch update also failed: ${batchWarning}` : ""}`,
    };
  }
}

async function reconcileImportedAssignmentBatch(
  supabase: LeadsSupabaseClient,
  batchId: string | null,
  inserted: Lead[],
): Promise<string | null> {
  if (!batchId) return null;
  try {
    const assigned = inserted.filter((lead) => lead.assignment_batch_id === batchId && lead.assigned_to && lead.assigned_to !== "-");
    const targetNames = [...new Set(assigned.map((lead) => lead.assigned_to).filter((name): name is string => Boolean(name)))];
    const { error } = await supabase.from("crm_assignment_batches")
      .update({ lead_count: assigned.length, target_names: targetNames })
      .eq("id", batchId);
    return error?.message ?? null;
  } catch (error) {
    return getErrorMessage(error, "Unable to update the assignment batch.");
  }
}

export async function updateLeadStatus(
  input: UpdateLeadStatusInput,
): Promise<ActionResult<Lead>> {
  if (!input || typeof input !== "object" || typeof input.id !== "string" || !input.id.trim()) {
    return { success: false, error: "Lead ID is required." };
  }
  if (typeof input.status !== "string" || (input.expectedStatus !== null && typeof input.expectedStatus !== "string")) {
    return { success: false, error: "Choose a valid lead status." };
  }
  const status = canonicalLeadStatus(input.status);
  if (!isLeadStatusOption(status)) return { success: false, error: "Choose one of the available lead statuses." };

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "Sign in before changing a lead status." };
    const { data, error } = await supabase.rpc("crm_change_lead_status", {
      p_lead: input.id,
      p_status: status,
      p_expected_status: input.expectedStatus,
    });
    if (error) return { success: false, error: error.message };
    if (!data) return { success: false, error: "The saved lead status could not be confirmed. Refresh and try again." };

    revalidatePath("/dashboard", "layout");
    return { success: true, data: data as Lead };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Unable to update lead status."),
    };
  }
}

/**
 * Saves ONE OPD/IPD appointment date.
 *
 * The column is passed as a narrow union rather than a free string on
 * purpose: a caller cannot name an arbitrary `leads` column, so this endpoint
 * can only ever write one of the three appointment dates. That is the whole
 * reason the date box is safe to render from a status.
 *
 * Empty is stored as SQL NULL (not "-"), so "no date yet" stays
 * distinguishable from "cleared" and the calendar can filter on `is not null`.
 */
export async function updateLeadAppointment(input: {
  id: string;
  column: "opd_booked_date" | "opd_done_date" | "ipd_done_date";
  value: string;
}): Promise<ActionResult<Lead>> {
  if (!input || typeof input !== "object") return { success: false, error: "Appointment details are required." };
  if (typeof input.id !== "string" || !input.id.trim()) return { success: false, error: "Lead ID is required." };
  if (!isAppointmentColumn(input.column)) return { success: false, error: "Choose a valid appointment date field." };
  if (typeof input.value !== "string") return { success: false, error: "Enter a valid appointment date." };

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "Sign in before changing an appointment date." };

    const rawValue = input.value.trim();
    const value = normaliseAppointmentDate(rawValue);
    if (rawValue && rawValue !== "-" && rawValue !== "--" && !value) {
      return { success: false, error: "Enter a real calendar date or clear the date field." };
    }
    const { data: previousLead, error: previousLeadError } = await supabase
      .from("leads")
      .select("updated_at")
      .eq("id", input.id)
      .single();
    if (previousLeadError || !previousLead) {
      return { success: false, error: previousLeadError?.message ?? "Lead not found." };
    }

    const { data, error } = await supabase.rpc("crm_update_lead_appointment", {
      p_lead_id: input.id,
      p_column: input.column,
      p_value: value || null,
      p_expected_updated_at: previousLead.updated_at,
    });

    if (error) {
      if (/crm_update_lead_appointment|column|42703|pgrst204/i.test(error.message)) {
        return {
          success: false,
          error: "Appointment date saving needs the latest Supabase migration. Ask an admin to apply it, then retry.",
        };
      }
      return { success: false, error: error.message };
    }

    // The calendar reads these columns directly, so it must re-render too.
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/calendar");
    return { success: true, data: data as Lead };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Unable to save the appointment date."),
    };
  }
}

export async function updateLeadFollowUpDate(
  leadId: string,
  followUpDate: string,
): Promise<ActionResult<Lead>> {
  if (typeof leadId !== "string" || !leadId.trim()) return { success: false, error: "Lead ID is required." };
  if (typeof followUpDate !== "string") return { success: false, error: "Enter a valid follow-up date." };

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "Sign in before changing a follow-up date." };
    const nextFollowUp = followUpDate.trim();
    const { data: previousLead, error: previousLeadError } = await supabase
      .from("leads")
      .select("updated_at")
      .eq("id", leadId)
      .single();
    if (previousLeadError || !previousLead) {
      return { success: false, error: previousLeadError?.message ?? "Lead not found." };
    }
    const { data, error } = await supabase.rpc("crm_update_lead_details", {
      p_lead_id: leadId,
      p_updates: { follow_up_date: nextFollowUp || "-" },
      p_expected_updated_at: previousLead.updated_at,
    });

    if (error) return { success: false, error: error.message };
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/follow-up-calendar");
    return { success: true, data: data as Lead };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to update follow-up date.") };
  }
}

// Deleting every lead is the one action that can empty the product, so it
// (a) requires the literal confirmation phrase from `lib/lead-deletion`, and
// (b) snapshots the doomed rows into `lead_deletion_backups` FIRST — free-tier
// Supabase has no automatic backups, so without this a mis-click was permanent.
const BACKUP_LEAD_LIMIT = 5000;
const BACKUP_ACTIVITY_LIMIT = 20000;


/**
 * The chainable subset of a Postgrest builder used by the backup + delete.
 * The builder methods mutate the instance and return `this`, so the helpers
 * below keep the caller's concrete builder type (an unconstrained generic) and
 * cast internally — constraining the generic against the Supabase builder types
 * triggers TS2589 (excessively deep instantiation).
 */
interface MutableScopedBuilder {
  eq(column: string, value: string): MutableScopedBuilder;
  or(expression: string): MutableScopedBuilder;
  in(column: string, values: readonly string[]): MutableScopedBuilder;
  ilike(column: string, pattern: string): MutableScopedBuilder;
  gte(column: string, value: string): MutableScopedBuilder;
  lt(column: string, value: string): MutableScopedBuilder;
  not(column: string, operator: string, value: null): MutableScopedBuilder;
}

interface DeleteScope {
  /** One employee's leads (admin drill-down). */
  assignedTo: string;
  /** Pre-built `and/or` search expression, if the search box was active. */
  searchFilter: string | null;
  /** The selected status filter for a select-all delete. */
  statusFilter?: string;
  /** Exact ticked ids — the only scope used by the "selected rows" delete. */
  ids?: readonly string[];
  /** Additional URL filters applied to the all-matching delete and its snapshot. */
  resolvedFilters?: ResolvedLeadFilters;
  /** Whole-table wipe: add an always-true filter so the delete is explicit. */
  unscoped: boolean;
}

function applyDeleteScope<Q>(query: Q, scope: DeleteScope): Q {
  let scoped = query as unknown as MutableScopedBuilder;
  if (scope.assignedTo) scoped = scoped.eq("assigned_to", scope.assignedTo);
  if (scope.searchFilter) scoped = scoped.or(scope.searchFilter);
  const statusFilter = scope.statusFilter?.trim() ?? "";
  if (statusFilter) {
    scoped = applyStatusChoice(scoped, statusFilter);
  }
  if (scope.ids?.length) scoped = scoped.in("id", scope.ids);
  else if (scope.unscoped) scoped = scoped.not("id", "is", null);
  if (scope.resolvedFilters) {
    scoped = applyLeadFilters(scoped, scope.resolvedFilters);
  }
  return scoped as unknown as Q;
}

/** Outcome of the pre-delete snapshot. `skipped` = undo is unavailable. */
type SnapshotOutcome = { ok: true; skipped: boolean } | { ok: false; error: string };

/**
 * Copies every lead (plus its cascading activities) that the upcoming delete
 * would remove into `lead_deletion_backups`.
 *
 * If the migration has not been applied yet the table simply does not exist:
 * that only costs the undo, so the delete still goes ahead and the caller warns
 * the user. Any OTHER failure (network, permissions, quota) blocks the delete,
 * because that is a real problem we must not hide.
 */
async function snapshotLeadsForDeletion(
  supabase: LeadsSupabaseClient,
  scope: DeleteScope,
  meta: { scopeLabel: string; search: string; deletedByName: string },
  userId: string,
): Promise<SnapshotOutcome> {
  const leadRows: Record<string, unknown>[] = [];
  for (let from = 0; from < BACKUP_LEAD_LIMIT; from += 500) {
    const { data, error } = await applyDeleteScope(supabase.from("leads").select("*"), scope)
      .order("created_at", { ascending: false })
      .range(from, from + 499);
    if (error) return { ok: false, error: `Backup failed before deleting: ${error.message}` };
    const chunk = (data ?? []) as Record<string, unknown>[];
    leadRows.push(...chunk);
    if (chunk.length < 500) break;
  }

  // Nothing matched → no snapshot needed (the delete is a no-op anyway).
  if (leadRows.length === 0) return { ok: true, skipped: false };

  const leadIds = leadRows.map((row) => String(row.id ?? "")).filter(Boolean);
  const activityRows: Record<string, unknown>[] = [];
  for (let index = 0; index < leadIds.length && activityRows.length < BACKUP_ACTIVITY_LIMIT; index += 200) {
    const { data, error } = await supabase
      .from("lead_activities")
      .select("*")
      .in("lead_id", leadIds.slice(index, index + 200));
    if (error) return { ok: false, error: `Backup failed before deleting: ${error.message}` };
    activityRows.push(...((data ?? []) as Record<string, unknown>[]));
  }

  const { error: backupError } = await supabase.from("lead_deletion_backups").insert({
    deleted_by: userId,
    deleted_by_name: meta.deletedByName,
    scope: meta.scopeLabel,
    search: meta.search,
    row_count: leadRows.length,
    activity_count: activityRows.length,
    lead_rows: leadRows,
    activity_rows: activityRows,
  });
  if (!backupError) return { ok: true, skipped: false };

  // Migration not applied yet → undo is off, but deleting must keep working.
  if (isMissingBackupTableError(backupError)) return { ok: true, skipped: true };

  return { ok: false, error: `Delete blocked — nothing was deleted. ${backupError.message}` };
}

export async function bulkDeleteLeads(
  leadIds: string[],
  deleteAll = false,
  search = "",
  assignedTo = "",
  confirmText = "",
  filters?: Partial<LeadListFilters>,
  statusFilter = "",
): Promise<ActionResult<{ deleted: number; snapshotSkipped: boolean }>> {
  if (!Array.isArray(leadIds)) return { success: false, error: "Selected lead IDs must be a list." };
  if (!deleteAll && leadIds.length === 0) return { success: false, error: "No leads selected." };

  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "You must be signed in." };

    const { data: profile } = await supabase.from("profiles").select("role, name").eq("id", user.id).single();
    if (profile?.role !== "admin" && profile?.role !== "manager") {
      return { success: false, error: "Deleting leads is restricted to admins and managers (403 Forbidden)." };
    }
    const deletedByName = profile?.name?.trim() || "-";

    if (deleteAll) {
      // "Select All" delete: wipe leads with ONE query instead of shipping a
      // 1k+ element ID array that overflows serverless payload limits
      // (HTTP 400). lead_activities rows are removed automatically via the
      // ON DELETE CASCADE foreign key. Note: leads.id is a uuid, so the
      // always-true filter uses `.not("id", "is", null)` rather than `.neq("id", 0)`.
      // When a server-side search is active, only leads matching that search
      // are wiped, so "Select All" never deletes more than what is visible.
      const searchFilter = buildLeadSearchFilter(search);
      const scopedToEmployee = assignedTo.trim();
      const resolvedFilters = await resolveLeadFilters(supabase, filters);
      if (resolvedFilters.empty) {
        return { success: true, data: { deleted: 0, snapshotSkipped: false } };
      }
      const hasUrlFilters = Object.values(filters ?? {}).some(
        (value) => typeof value === "string" && value.trim().length > 0,
      );
      const unscoped = !scopedToEmployee && !searchFilter && !hasUrlFilters;
      if (unscoped && confirmText.trim().toUpperCase() !== DELETE_ALL_CONFIRMATION) {
        return {
          success: false,
          error: `This deletes EVERY lead in the database. Type "${DELETE_ALL_CONFIRMATION}" to confirm.`,
        };
      }

      const scope: DeleteScope = {
        assignedTo: scopedToEmployee,
        searchFilter,
        statusFilter: statusFilter.trim() || filters?.status || "",
        resolvedFilters,
        unscoped,
      };
      const snapshot = await snapshotLeadsForDeletion(
        supabase,
        scope,
        {
          scopeLabel: unscoped
            ? "all"
            : resolvedFilters.assignmentStatus
              ? resolvedFilters.assignmentStatus
              : scopedToEmployee
                ? "employee"
                : "search",
          search,
          deletedByName,
        },
        user.id,
      );
      if (!snapshot.ok) return { success: false, error: snapshot.error };
      // FAIL CLOSED on the one unrecoverable operation: wiping EVERY lead when
      // no snapshot could be stored (the backup table migration is missing)
      // would leave the pipeline with no copy anywhere. Bounded deletes (one
      // employee, one search, ticked rows) still work, and they are always
      // accompanied by the browser's pre-delete CSV.
      if (unscoped && snapshot.skipped) {
        return {
          success: false,
          error: `Wiping EVERY lead is blocked: the deletion history table does not exist, so nothing could be saved for undo. ${LEAD_DELETION_BACKUP_SETUP_HINT}`,
        };
      }

      const countQuery = supabase.from("leads").select("id", { count: "exact", head: true });
      const { count: total, error: countError } = await applyDeleteScope(countQuery, scope);
      if (countError) return { success: false, error: countError.message };

      const { error } = await applyDeleteScope(supabase.from("leads").delete(), scope);
      if (error) return { success: false, error: error.message };

      revalidatePath("/dashboard");
      return { success: true, data: { deleted: total ?? 0, snapshotSkipped: snapshot.skipped } };
    }

    // Selected-rows delete still gets a snapshot (ids are chunked by the
    // helper), so even a small mistaken tick is restorable.
    const selectionSnapshot = await snapshotLeadsForDeletion(
      supabase,
      { assignedTo: "", searchFilter: "", unscoped: false, ids: leadIds },
      { scopeLabel: "selection", search: "", deletedByName },
      user.id,
    );
    if (!selectionSnapshot.ok) return { success: false, error: selectionSnapshot.error };

    const { data, error } = await supabase
      .from("leads")
      .delete()
      .in("id", leadIds)
      .select("id");
    if (error) return { success: false, error: error.message };

    revalidatePath("/dashboard");
    return { success: true, data: { deleted: data?.length ?? 0, snapshotSkipped: selectionSnapshot.skipped } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to delete leads.") };
  }
}

export interface LeadSourceBatch {
  id: string | null;
  source: string;
  label: string;
  count: number;
  createdAt: string | null;
  firstAddedAt: string | null;
  lastAddedAt: string | null;
  legacy: boolean;
}

export interface LeadSourceBatchRef {
  id: string | null;
  source: string;
}

const SOURCE_BATCH_LIMIT = 5000;

function sourceBatchMigrationError(error: { message: string }): string {
  if (/source_batch_(id|label|created_at)/i.test(error.message)) {
    return "Lead import batches are not set up in the database yet. Run supabase-lead-source-batches-migration.sql in the Supabase SQL Editor, then retry.";
  }
  return error.message;
}

function sourceBatchRefKey(batch: LeadSourceBatchRef): string {
  return batch.id ? `batch:${batch.id}` : `legacy:${batch.source}`;
}

function validateSourceBatchRefs(input: unknown): LeadSourceBatchRef[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > 100) return null;
  const refs: LeadSourceBatchRef[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== "object") return null;
    const value = item as Record<string, unknown>;
    const source = typeof value.source === "string" ? value.source.trim() : "";
    const id = value.id === null ? null : typeof value.id === "string" ? value.id.trim() : "";
    if (!source || (id !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
      return null;
    }
    const ref = { id, source };
    const key = sourceBatchRefKey(ref);
    if (!seen.has(key)) {
      refs.push(ref);
      seen.add(key);
    }
  }
  return refs.length > 0 ? refs : null;
}

async function getRowsForSourceBatches(
  supabase: Awaited<ReturnType<typeof createClient>>,
  batches: LeadSourceBatchRef[],
): Promise<ActionResult<Lead[]>> {
  const leads: Lead[] = [];
  for (const batch of batches) {
    let from = 0;
    let expectedBatchCount: number | null = null;
    for (;;) {
      let query = supabase
        .from("leads")
        .select("*", { count: "exact" })
        .order("created_at", { ascending: true });
      query = batch.id
        ? query.eq("source_batch_id", batch.id)
        : query.is("source_batch_id", null).eq("source", batch.source);
      const { data, error, count } = await query.range(from, from + 999);
      if (error) return { success: false, error: sourceBatchMigrationError(error) };
      if (expectedBatchCount === null) {
        expectedBatchCount = count ?? 0;
        if (expectedBatchCount + leads.length > SOURCE_BATCH_LIMIT) {
          return {
            success: false,
            error: `Selected import batches contain more than ${SOURCE_BATCH_LIMIT.toLocaleString()} leads. Select fewer batches so a complete safety copy can be made.`,
          };
        }
      }
      const rows = (data ?? []) as Lead[];
      leads.push(...rows);
      if (rows.length < 1000) break;
      from += rows.length;
    }
  }
  return { success: true, data: leads };
}

/** Admin-only list of exact import batches; older rows remain grouped as legacy by source. */
export async function getLeadSourceBatches(): Promise<ActionResult<LeadSourceBatch[]>> {
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Only admins and managers can view lead import batches (403 Forbidden)." };
    }

    const batches = new Map<string, LeadSourceBatch>();
    const chunkSize = 1000;
    for (let from = 0; ; from += chunkSize) {
      const { data, error } = await supabase
        .from("leads")
        .select("source, source_batch_id, source_batch_label, source_batch_created_at, created_at")
        .order("created_at", { ascending: false })
        .range(from, from + chunkSize - 1);
      if (error) return { success: false, error: sourceBatchMigrationError(error) };

      const rows = data ?? [];
      for (const row of rows) {
        const source = typeof row.source === "string" && row.source.trim() ? row.source.trim() : "Unknown source";
        const id = typeof row.source_batch_id === "string" ? row.source_batch_id : null;
        const legacy = id === null;
        const ref = { id, source };
        const key = sourceBatchRefKey(ref);
        const createdAt = typeof row.source_batch_created_at === "string"
          ? row.source_batch_created_at
          : typeof row.created_at === "string"
            ? row.created_at
            : null;
        const existing = batches.get(key);
        if (existing) {
          existing.count += 1;
          if (row.created_at && (!existing.firstAddedAt || row.created_at < existing.firstAddedAt)) {
            existing.firstAddedAt = row.created_at;
          }
          if (row.created_at && (!existing.lastAddedAt || row.created_at > existing.lastAddedAt)) {
            existing.lastAddedAt = row.created_at;
          }
          continue;
        }
        batches.set(key, {
          ...ref,
          label: legacy
            ? `Legacy / batch unknown · ${source}`
            : typeof row.source_batch_label === "string" && row.source_batch_label.trim()
              ? row.source_batch_label.trim()
              : `${source} import`,
          count: 1,
          createdAt,
          firstAddedAt: typeof row.created_at === "string" ? row.created_at : null,
          lastAddedAt: typeof row.created_at === "string" ? row.created_at : null,
          legacy,
        });
      }
      if (rows.length < chunkSize) break;
    }

    return {
      success: true,
      data: [...batches.values()].sort((a, b) =>
        (b.createdAt ?? b.lastAddedAt ?? "").localeCompare(a.createdAt ?? a.lastAddedAt ?? ""),
      ),
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load lead import batches.") };
  }
}

/** Admin-only rows for the selected source batches, used to save a CSV before deletion. */
export async function getLeadsForSourceBatches(
  input: unknown,
): Promise<ActionResult<Lead[]>> {
  const batches = validateSourceBatchRefs(input);
  if (!batches) return { success: false, error: "Select one or more valid import batches." };
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Only admins and managers can export source batches (403 Forbidden)." };
    }
    return await getRowsForSourceBatches(supabase, batches);
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to export selected import batches.") };
  }
}

/** Deletes selected exact batches only after saving a recovery snapshot of precisely those rows. */
export async function deleteLeadSourceBatches(
  input: unknown,
): Promise<ActionResult<{ deleted: number; batches: number }>> {
  const batches = validateSourceBatchRefs(input);
  if (!batches) return { success: false, error: "Select one or more valid import batches." };
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "You must be signed in." };
    const { data: profile } = await supabase.from("profiles").select("role, name").eq("id", user.id).single();
    if (profile?.role !== "admin" && profile?.role !== "manager") {
      return { success: false, error: "Only admins and managers can delete import batches (403 Forbidden)." };
    }

    const rowsResult = await getRowsForSourceBatches(supabase, batches);
    if (!rowsResult.success) return rowsResult;
    const leadIds = rowsResult.data.map((lead) => lead.id);
    if (leadIds.length === 0) return { success: false, error: "Those import batches no longer contain leads. Refresh the batch list." };

    const snapshot = await snapshotLeadsForDeletion(
      supabase,
      { assignedTo: "", searchFilter: "", unscoped: false, ids: leadIds },
      {
        scopeLabel: "source-batches",
        search: batches.map((batch) => batch.id ? batch.id : `legacy:${batch.source}`).join(", "),
        deletedByName: profile.name?.trim() || "-",
      },
      user.id,
    );
    if (!snapshot.ok) return { success: false, error: snapshot.error };
    if (snapshot.skipped) {
      return {
        success: false,
        error: `Batch deletion is blocked because no recovery snapshot could be saved. ${LEAD_DELETION_BACKUP_SETUP_HINT}`,
      };
    }

    let deleted = 0;
    for (let offset = 0; offset < leadIds.length; offset += 500) {
      const { data, error } = await supabase
        .from("leads")
        .delete()
        .in("id", leadIds.slice(offset, offset + 500))
        .select("id");
      if (error) {
        return {
          success: false,
          error: `Deleted ${deleted} leads before the remaining batches failed. Restore from Recent Deletions if needed. ${error.message}`,
        };
      }
      deleted += data?.length ?? 0;
    }

    revalidatePath("/dashboard");
    return { success: true, data: { deleted, batches: batches.length } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to delete selected import batches.") };
  }
}

/** Admin/manager list of past bulk deletions, newest first (payloads excluded). */
export async function getLeadDeletionBackups(): Promise<ActionResult<LeadDeletionBackup[]>> {
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Only admins and managers can view deletion history (403 Forbidden)." };
    }

    const { data, error } = await supabase
      .from("lead_deletion_backups")
      .select("id, scope, search, deleted_by_name, row_count, activity_count, restored_at, created_at")
      .order("created_at", { ascending: false })
      .limit(25);
    if (error) {
      return {
        success: false,
        error: isMissingBackupTableError(error)
          ? `Deletion history is not set up yet. ${LEAD_DELETION_BACKUP_SETUP_HINT}`
          : error.message,
      };
    }
    return { success: true, data: (data ?? []) as LeadDeletionBackup[] };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load deletion history.") };
  }
}

/** Returns the saved lead rows so an admin can download an automatic-deletion backup. */
export async function getLeadDeletionBackupForExport(backupId: string): Promise<ActionResult<Lead[]>> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(backupId ?? "")) {
    return { success: false, error: "Select a valid deletion backup." };
  }

  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Only admins and managers can download deletion backups (403 Forbidden)." };
    }

    const { data, error } = await supabase
      .from("lead_deletion_backups")
      .select("lead_rows")
      .eq("id", backupId)
      .single();
    if (error) {
      return {
        success: false,
        error: isMissingBackupTableError(error) ? LEAD_DELETION_BACKUP_SETUP_HINT : error.message,
      };
    }
    const rows = Array.isArray(data.lead_rows) ? data.lead_rows : [];
    if (!rows.length) return { success: false, error: "This deletion backup has no lead rows to export." };
    return { success: true, data: rows as Lead[] };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to prepare the deletion backup.") };
  }
}

/** Permanently removes one saved deletion snapshot without touching active leads. */
export async function permanentlyDeleteLeadDeletionBackup(
  backupId: string,
): Promise<ActionResult<{ deleted: true }>> {
  if (typeof backupId !== "string" || !backupId.trim()) {
    return { success: false, error: "No deletion selected." };
  }

  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Only admins and managers can delete deletion history (403 Forbidden)." };
    }

    const { data, error } = await supabase
      .from("lead_deletion_backups")
      .delete()
      .eq("id", backupId)
      .select("id");
    if (error) {
      return {
        success: false,
        error: isMissingBackupTableError(error)
          ? `Deletion history is not set up yet. ${LEAD_DELETION_BACKUP_SETUP_HINT}`
          : error.message,
      };
    }
    if (!data?.length) return { success: false, error: "That deletion no longer exists." };

    revalidatePath("/dashboard");
    return { success: true, data: { deleted: true } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to permanently delete the snapshot.") };
  }
}

/**
 * Re-inserts a snapshot. Ids are preserved and conflicts ignored, so restoring
 * twice — or restoring after some leads were re-imported — can never duplicate
 * a row.
 */
export async function restoreLeadDeletionBackup(
  backupId: string,
): Promise<ActionResult<{ restored: number }>> {
  if (!backupId) return { success: false, error: "No deletion selected." };

  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Only admins and managers can restore leads (403 Forbidden)." };
    }

    const { data: backup, error: backupError } = await supabase
      .from("lead_deletion_backups")
      .select("id, lead_rows, activity_rows")
      .eq("id", backupId)
      .single();
    if (backupError || !backup) {
      return {
        success: false,
        error: isMissingBackupTableError(backupError)
          ? `Deletion history is not set up yet. ${LEAD_DELETION_BACKUP_SETUP_HINT}`
          : backupError?.message ?? "That deletion no longer exists.",
      };
    }

    const leadRows = Array.isArray(backup.lead_rows) ? (backup.lead_rows as Record<string, unknown>[]) : [];
    if (leadRows.length === 0) return { success: false, error: "That deletion has no stored rows." };

    let restored = 0;
    function restoreFailure(error: string): ActionResult<{ restored: number }> {
      if (restored > 0) revalidatePath("/dashboard");
      return { success: false, error };
    }

    for (let index = 0; index < leadRows.length; index += 200) {
      const snapshots = leadRows.slice(index, index + 200);
      let sharedIds = new Set<string>();
      if (viewerRole === "admin") {
        const ids = snapshots.map((snapshot) => snapshot.id)
          .filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id));
        if (ids.length) {
          const { data: verified, error: verificationError } = await supabase.rpc("crm_restore_verified_shared_phone_rows", {
            p_backup_id: backupId,
            p_lead_ids: ids,
          });
          // Older installations without shared contacts retain ordinary restores.
          if (verificationError && verificationError.code !== "PGRST202") return restoreFailure(verificationError.message);
          const recovered = (verified ?? []) as Array<{ lead_id: string; inserted: boolean }>;
          sharedIds = new Set(recovered.map((row) => row.lead_id));
          restored += recovered.filter((row) => row.inserted).length;
        }
      }
      const chunk = snapshots.filter((snapshot) => !sharedIds.has(String(snapshot.id))).map((snapshot) => {
        // Stored generated columns must be recomputed by PostgreSQL on insert.
        const row = { ...snapshot };
        delete row.follow_up_day;
        delete row.lead_day;
        delete row.treatment_key;
        delete row.workflow_bucket;
        // Keep a stored permanent number, but let older snapshots get a new one.
        if (row.lead_sequence_id == null) delete row.lead_sequence_id;
        return row;
      });
      if (!chunk.length) continue;
      const { data: inserted, error: insertError } = await supabase
        .from("leads")
        .upsert(chunk, { onConflict: "id", ignoreDuplicates: true, defaultToNull: false })
        .select("id");
      if (insertError) return restoreFailure(insertError.message);
      restored += inserted?.length ?? 0;
    }

    const activityRows = Array.isArray(backup.activity_rows) ? (backup.activity_rows as Record<string, unknown>[]) : [];
    for (let index = 0; index < activityRows.length; index += 200) {
      const { error: activityError } = await supabase
        .from("lead_activities")
        .upsert(activityRows.slice(index, index + 200), { onConflict: "id", ignoreDuplicates: true });
      if (activityError) {
        return restoreFailure("Lead activity could not be fully restored. Retry this backup to complete the restore.");
      }
    }

    const { data: completed, error: completionError } = await supabase
      .from("lead_deletion_backups")
      .update({ restored_at: new Date().toISOString() })
      .eq("id", backupId)
      .select("id")
      .maybeSingle();
    if (completionError || !completed) {
      return restoreFailure("Restore completion could not be confirmed. Retry this backup to verify it.");
    }

    revalidatePath("/dashboard");
    return { success: true, data: { restored } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to restore leads.") };
  }
}


export async function randomAssignLeads(
  leadIds: string[],
): Promise<ActionResult<{ assigned: number }>> {
  if (!Array.isArray(leadIds) || leadIds.length === 0) return { success: false, error: "No leads selected." };
  if (leadIds.length > BULK_ASSIGNMENT_LIMIT || leadIds.some((id) => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
    return { success: false, error: `Select between 1 and ${BULK_ASSIGNMENT_LIMIT.toLocaleString()} valid leads.` };
  }
  const uniqueLeadIds = Array.from(new Set(leadIds));

  try {
    const supabase = await createClient();

    // Managers can assign to employees; only admins can assign to other team leads.
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) {
      return { success: false, error: "Only admins and managers can distribute leads (403 Forbidden)." };
    }

    const { data: profiles, error: employeeError } = await supabase
      .from("profiles")
      .select("name, role")
      .order("name", { ascending: true });
    if (employeeError) return { success: false, error: employeeError.message };

    const validUsers = (profiles ?? []).filter(
      (profile) =>
        profile.name &&
        profile.name !== "-" &&
        profile.name !== "Unassigned" &&
        (viewerRole === "admin" || profile.role === "employee"),
    );
    if (validUsers.length === 0) return { success: false, error: "No valid users are available for assignment." };

    const distribution = validUsers.map((user) => ({ name: user.name, leadIds: [] as string[] }));
    uniqueLeadIds.forEach((id, index) => distribution[index % distribution.length].leadIds.push(id));
    const assigned = await assignLeadGroupsAtomically(supabase, distribution, {});
    if (!assigned.success) return assigned;

    revalidatePath("/dashboard", "layout");
    return { success: true, data: { assigned: uniqueLeadIds.length } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to assign leads.") };
  }
}

export interface LeadAssignmentCriteria {
  search: string;
  treatment: string;
  city: string;
  status?: string;
  includeAssigned?: boolean;
  excludeBatchId?: string;
}

export interface LeadAssignmentSuggestion {
  id: string;
  name: string;
  phone: string | null;
  city: string;
  disease: string;
  source: string;
  status: string;
  assigned_to: string | null;
  had_previous_assignment?: boolean;
}

const ASSIGNMENT_SUGGESTION_PAGE_SIZE = 25;
const BULK_ASSIGNMENT_LIMIT = 10000;

/** Lists one employee's leads for the admin transfer picker; optionally returns all IDs. */
export async function getEmployeeLeadsForTransfer(
  employeeName: string,
  offset = 0,
  selectAll = false,
): Promise<ActionResult<{ leads: LeadAssignmentSuggestion[]; leadIds: string[]; total: number; hasMore: boolean }>> {
  const name = typeof employeeName === "string" ? employeeName.trim() : "";
  if (!name) return { success: false, error: "Choose an employee first." };
  const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) {
      return { success: false, error: "Only admins and managers can select leads for transfer (403 Forbidden)." };
    }
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("name, role")
      .eq("name", name)
      .maybeSingle();
    if (profileError) return { success: false, error: profileError.message };
    if (!profile || (viewerRole !== "admin" && profile.role !== "employee")) {
      return { success: false, error: "That employee is unavailable for transfer." };
    }

    if (selectAll) {
      const { count, error: countError } = await supabase
        .from("leads")
        .select("id", { count: "exact", head: true })
        .eq("assigned_to", profile.name);
      if (countError) return { success: false, error: countError.message };
      const total = count ?? 0;
      if (total > BULK_ASSIGNMENT_LIMIT) {
        return { success: false, error: `This employee has ${total.toLocaleString()} leads. Select a smaller group (up to ${BULK_ASSIGNMENT_LIMIT.toLocaleString()}) for one transfer.` };
      }
      const leadIds: string[] = [];
      for (let from = 0; from < total; from += 500) {
        const { data, error } = await supabase
          .from("leads")
          .select("id")
          .eq("assigned_to", profile.name)
          .range(from, Math.min(from + 499, total - 1));
        if (error) return { success: false, error: error.message };
        leadIds.push(...(data ?? []).map((lead) => lead.id));
      }
      return { success: true, data: { leads: [], leadIds, total, hasMore: false } };
    }

    const { data, count, error } = await supabase
      .from("leads")
      .select("id, name, phone, city, disease, source, status, assigned_to, had_previous_assignment", { count: "exact" })
      .eq("assigned_to", profile.name)
      .order("name", { ascending: true })
      .order("created_at", { ascending: false })
      .range(safeOffset, safeOffset + ASSIGNMENT_SUGGESTION_PAGE_SIZE - 1);
    if (error) return { success: false, error: error.message };
    const leads = (data ?? []).map((lead) => ({
      id: lead.id,
      name: lead.name ?? "",
      phone: lead.phone,
      city: lead.city ?? "",
      disease: lead.disease ?? "",
      source: lead.source ?? "",
      status: lead.status ?? "",
      assigned_to: lead.assigned_to ?? null,
      had_previous_assignment: lead.had_previous_assignment ?? false,
    }));
    const total = count ?? 0;
    return { success: true, data: { leads, leadIds: [], total, hasMore: safeOffset + leads.length < total } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load this employee's leads for transfer.") };
  }
}

export interface LeadAssignmentBatch {
  id: string;
  label: string;
  createdByName: string;
  targetNames: string[];
  leadCount: number;
  activeLeadCount: number;
  createdAt: string;
}

function assignmentBatchSetupError(message: string): string {
  return /crm_assignment_batches|crm_transfer_assignment_batch|crm_assign_leads_bulk|crm_add_leads_to_assignment_batch|crm_update_lead_details_admin|assignment_batch_id/i.test(message)
    ? "Assignment batches need a database update. Apply the latest Supabase migration, then retry."
    : message;
}

async function assignLeadGroupsAtomically(
  supabase: LeadsSupabaseClient,
  groups: { name: string; leadIds: string[] }[],
  options: { batchLabel?: string; asFresh?: boolean; onlyUnassigned?: boolean; excludeBatchId?: string | null },
): Promise<ActionResult<{ assigned: number }>> {
  const assignments = groups.flatMap(({ name, leadIds }) => leadIds.map((id) => ({ id, name })));
  if (assignments.length === 0 || assignments.length > BULK_ASSIGNMENT_LIMIT) {
    return { success: false, error: `Select between 1 and ${BULK_ASSIGNMENT_LIMIT.toLocaleString()} leads.` };
  }
  const { data, error } = await supabase.rpc("crm_assign_leads_bulk", {
    p_assignments: assignments,
    p_batch_label: options.batchLabel?.trim() || null,
    p_as_fresh: options.asFresh === true,
    p_only_unassigned: options.onlyUnassigned === true,
    p_exclude_batch_id: options.excludeBatchId ?? null,
  });
  if (error) return { success: false, error: assignmentBatchSetupError(error.message) };
  const result = data as { assigned?: number } | null;
  if (Number(result?.assigned) !== assignments.length) {
    return { success: false, error: "The assignment could not be confirmed. Refresh the leads list before retrying." };
  }
  return { success: true, data: { assigned: assignments.length } };
}

async function createLeadAssignmentBatch(
  supabase: LeadsSupabaseClient,
  targetNames: string[],
  leadCount: number,
  label?: string,
): Promise<ActionResult<{ id: string }>> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "You must be signed in." };
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("name")
    .eq("id", user.id)
    .single();
  if (profileError) return { success: false, error: profileError.message };
  const createdAt = new Date();
  const batchLabel = label?.trim() || `Assignment - ${createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} - ${targetNames.join(", ")}`;
  const { data, error } = await supabase
    .from("crm_assignment_batches")
    .insert({
      label: batchLabel.slice(0, 120),
      created_by: user.id,
      created_by_name: profile.name?.trim() || "Team member",
      target_names: targetNames,
      lead_count: leadCount,
    })
    .select("id")
    .single();
  if (error || !data) {
    return { success: false, error: assignmentBatchSetupError(error?.message ?? "Could not create the assignment batch.") };
  }
  return { success: true, data: { id: data.id } };
}

/** Recent assignment groups used for batch review, transfer, and deletion. */
export async function getLeadAssignmentBatches(): Promise<ActionResult<LeadAssignmentBatch[]>> {
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (viewerRole !== "admin" && viewerRole !== "manager") {
      return { success: false, error: "Only admins and managers can view assignment batches (403 Forbidden)." };
    }
    const { data, error } = await supabase
      .from("crm_assignment_batches")
      .select("id, label, created_by_name, target_names, lead_count, created_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return { success: false, error: assignmentBatchSetupError(error.message) };

    const batches = (data ?? []) as Array<Record<string, unknown>>;
    const batchIds = batches.map((batch) => String(batch.id));
    const activeCounts = new Map<string, number>();
    for (let offset = 0; offset < batchIds.length; offset += 100) {
      const ids = batchIds.slice(offset, offset + 100);
      for (let from = 0; ; from += 1000) {
        const { data: leads, error: leadsError } = await supabase
          .from("leads")
          .select("assignment_batch_id")
          .in("assignment_batch_id", ids)
          .range(from, from + 999);
        if (leadsError) return { success: false, error: assignmentBatchSetupError(leadsError.message) };
        for (const lead of leads ?? []) {
          const id = typeof lead.assignment_batch_id === "string" ? lead.assignment_batch_id : "";
          if (id) activeCounts.set(id, (activeCounts.get(id) ?? 0) + 1);
        }
        if (!leads || leads.length < 1000) break;
      }
    }
    return {
      success: true,
      data: batches.map((batch) => ({
        id: String(batch.id),
        label: String(batch.label ?? "Assignment batch"),
        createdByName: String(batch.created_by_name ?? "Team member"),
        targetNames: Array.isArray(batch.target_names) ? batch.target_names.filter((name): name is string => typeof name === "string") : [],
        leadCount: Number(batch.lead_count ?? 0),
        activeLeadCount: activeCounts.get(String(batch.id)) ?? 0,
        createdAt: String(batch.created_at ?? ""),
      })),
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load assignment batches.") };
  }
}

/** Admin-only Excel backup rows for an assignment-batch deletion. */
export async function getLeadsForAssignmentBatch(batchId: string): Promise<ActionResult<Lead[]>> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId ?? "")) {
    return { success: false, error: "Select a valid assignment batch." };
  }
  try {
    const supabase = await createClient();
    if (!canManageAssignments(await getViewerRole(supabase))) {
      return { success: false, error: "Only admins and managers can export assignment batches (403 Forbidden)." };
    }
    const { data, error } = await supabase.from("leads").select("*")
      .eq("assignment_batch_id", batchId)
      .order("created_at", { ascending: true })
      .range(0, 4999);
    if (error) return { success: false, error: assignmentBatchSetupError(error.message) };
    if ((data ?? []).length >= 5000) {
      return { success: false, error: "This batch is too large for one safe Excel backup. Delete a smaller selection instead." };
    }
    return { success: true, data: (data ?? []) as Lead[] };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to prepare the assignment-batch Excel backup.") };
  }
}

/** Transfers every still-active lead in a batch to one team member. */
export async function transferLeadAssignmentBatch(input: {
  batchId: string;
  employeeName: string;
  asFresh?: boolean;
}): Promise<ActionResult<{ transferred: number }>> {
  if (!input || typeof input !== "object" || typeof input.batchId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.batchId) || typeof input.employeeName !== "string" || !input.employeeName.trim()) {
    return { success: false, error: "Select a valid batch and team member." };
  }
  if (input.asFresh !== undefined && typeof input.asFresh !== "boolean") return { success: false, error: "Choose whether to keep the status or send these leads as fresh." };
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) return { success: false, error: "Only admins and managers can transfer assignment batches (403 Forbidden)." };
    const { data: profiles, error: profileError } = await supabase.from("profiles").select("name, role").eq("name", input.employeeName.trim());
    if (profileError) return { success: false, error: profileError.message };
    const target = profiles?.find((profile) => profile.role === "employee" || canManageAssignments(viewerRole));
    if (!target) return { success: false, error: "That team member is unavailable for assignment." };
    const { data, error: transferError } = await supabase.rpc("crm_transfer_assignment_batch", {
      p_batch_id: input.batchId,
      p_target_name: target.name,
      p_as_fresh: input.asFresh === true,
    });
    if (transferError) return { success: false, error: assignmentBatchSetupError(transferError.message) };
    const transferred = Number(data ?? 0);
    if (transferred === 0) return { success: false, error: "This batch has no leads that need transferring." };
    revalidatePath("/dashboard", "layout");
    return { success: true, data: { transferred } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to transfer this assignment batch.") };
  }
}

/** Adds selected leads to a batch and distributes them across its current owners. */
export async function addLeadsToAssignmentBatch(input: {
  batchId: string;
  leadIds: string[];
}): Promise<ActionResult<{ added: number; perEmployee: { name: string; count: number }[] }>> {
  if (!input || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.batchId ?? "") || !Array.isArray(input.leadIds)) {
    return { success: false, error: "Select a valid assignment batch and leads." };
  }
  const ids = [...new Set(input.leadIds.filter((id) => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))];
  if (ids.length === 0 || ids.length > BULK_ASSIGNMENT_LIMIT) return { success: false, error: `Select between 1 and ${BULK_ASSIGNMENT_LIMIT.toLocaleString()} valid leads.` };
  if (ids.length !== input.leadIds.length) return { success: false, error: "One or more selected leads are invalid. Refresh and try again." };
  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) return { success: false, error: "Only admins and managers can add leads to assignment batches (403 Forbidden)." };
    const { data: batch, error: batchError } = await supabase.from("crm_assignment_batches").select("target_names").eq("id", input.batchId).single();
    if (batchError || !batch) return { success: false, error: assignmentBatchSetupError(batchError?.message ?? "Assignment batch not found.") };
    const targetNames = Array.isArray(batch.target_names) ? batch.target_names.filter((name): name is string => typeof name === "string" && Boolean(name.trim())) : [];
    if (targetNames.length === 0) return { success: false, error: "This batch has no active team members. Transfer the batch first." };
    const { data: profiles, error: profilesError } = await supabase.from("profiles").select("name, role").in("name", targetNames);
    if (profilesError) return { success: false, error: profilesError.message };
    const validTargets = [...new Set((profiles ?? []).filter((profile) => canManageAssignments(viewerRole) || profile.role === "employee").map((profile) => profile.name.trim()).filter(Boolean))];
    if (validTargets.length === 0) return { success: false, error: "The batch team is no longer available. Transfer the batch to an active employee first." };
    const assignments = ids.map((id, index) => ({ id, name: validTargets[index % validTargets.length] }));
    const { data, error } = await supabase.rpc("crm_add_leads_to_assignment_batch", {
      p_batch_id: input.batchId,
      p_assignments: assignments,
    });
    if (error) return { success: false, error: assignmentBatchSetupError(error.message) };
    const result = data as { added?: number; perEmployee?: { name: string; count: number }[] } | null;
    const added = Number(result?.added);
    if (added !== ids.length || !Array.isArray(result?.perEmployee)) {
      return { success: false, error: "The batch update could not be confirmed. Refresh the batch before retrying." };
    }
    revalidatePath("/dashboard", "layout");
    return { success: true, data: { added, perEmployee: result.perEmployee } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to add leads to this assignment batch.") };
  }
}

/** Deletes the active leads in one assignment batch after saving a recovery copy. */
export async function deleteLeadAssignmentBatch(batchId: string): Promise<ActionResult<{ deleted: number; snapshotSkipped: boolean }>> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId ?? "")) {
    return { success: false, error: "Select a valid assignment batch." };
  }
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "You must be signed in." };
    const { data: profile } = await supabase.from("profiles").select("role, name").eq("id", user.id).single();
    if (profile?.role !== "admin" && profile?.role !== "manager") return { success: false, error: "Only admins and managers can delete assignment batches (403 Forbidden)." };
    const { data: batch, error: batchError } = await supabase.from("crm_assignment_batches").select("label").eq("id", batchId).single();
    if (batchError || !batch) return { success: false, error: assignmentBatchSetupError(batchError?.message ?? "Assignment batch not found.") };
    const leadIds: string[] = [];
    for (let offset = 0; offset <= 5000; offset += 500) {
      const { data, error: leadsError } = await supabase.from("leads").select("id").eq("assignment_batch_id", batchId).range(offset, offset + 499);
      if (leadsError) return { success: false, error: assignmentBatchSetupError(leadsError.message) };
      leadIds.push(...(data ?? []).map((lead) => lead.id));
      if (!data || data.length < 500) break;
      if (leadIds.length >= 5000) return { success: false, error: "This batch is too large for a single safe deletion. Open the batch and delete a smaller selection." };
    }
    if (leadIds.length === 0) return { success: false, error: "This assignment batch has no active leads." };
    if (leadIds.length > 5000) return { success: false, error: "This batch is too large for a single safe deletion. Open the batch and delete a smaller selection." };
    const snapshot = await snapshotLeadsForDeletion(
      supabase,
      { assignedTo: "", searchFilter: "", unscoped: false, ids: leadIds },
      { scopeLabel: "assignment-batch", search: `${batchId} · ${String(batch.label)}`, deletedByName: profile.name?.trim() || "-" },
      user.id,
    );
    if (!snapshot.ok) return { success: false, error: snapshot.error };
    if (snapshot.skipped) return { success: false, error: `Batch deletion is blocked because no recovery snapshot could be saved. ${LEAD_DELETION_BACKUP_SETUP_HINT}` };
    let deleted = 0;
    for (let offset = 0; offset < leadIds.length; offset += 500) {
      const { data, error } = await supabase.from("leads").delete().in("id", leadIds.slice(offset, offset + 500)).select("id");
      if (error) return { success: false, error: `Deleted ${deleted} leads before the remaining deletion failed. Restore from Recent Deletions if needed. ${error.message}` };
      deleted += data?.length ?? 0;
    }
    revalidatePath("/dashboard");
    return { success: true, data: { deleted, snapshotSkipped: false } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to delete this assignment batch.") };
  }
}

/** Searches leads live, using a name prefix and optional status/city/treatment filters. */
export async function getUnassignedLeadAssignmentSuggestions(
  criteria: LeadAssignmentCriteria,
  offset = 0,
): Promise<ActionResult<{
  leads: LeadAssignmentSuggestion[];
  total: number;
  hasMore: boolean;
}>> {
  if (!criteria || typeof criteria !== "object") {
    return { success: false, error: "Enter a lead name, treatment, or city to search." };
  }
  const normalized = {
    search: typeof criteria.search === "string" ? criteria.search.trim() : "",
    treatment: typeof criteria.treatment === "string" ? criteria.treatment.trim() : "",
    city: typeof criteria.city === "string" ? criteria.city.trim() : "",
    status: typeof criteria.status === "string" ? criteria.status.trim() : "",
    includeAssigned: criteria.includeAssigned === true,
    excludeBatchId: criteria.excludeBatchId,
  };
  const safeOffset = Number.isInteger(offset) && offset >= 0 && offset < BULK_ASSIGNMENT_LIMIT ? offset : 0;

  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) {
      return { success: false, error: "Only admins and managers can search leads for assignment (403 Forbidden)." };
    }

    let query = supabase
      .from("leads")
      .select("id, name, phone, city, disease, source, status, assigned_to", { count: "exact" })
      .order("name", { ascending: true })
      .order("created_at", { ascending: false });
    query = applyAssignmentCriteria(query, normalized);
    const { data, count, error } = await query.range(
      safeOffset,
      safeOffset + ASSIGNMENT_SUGGESTION_PAGE_SIZE - 1,
    );
    if (error) return { success: false, error: error.message };
    const leads = (data ?? []).map((lead) => ({
      id: lead.id,
      name: lead.name ?? "",
      phone: lead.phone,
      city: lead.city ?? "",
      disease: lead.disease ?? "",
      source: lead.source ?? "",
      status: lead.status ?? "",
      assigned_to: lead.assigned_to ?? null,
    }));
    const total = count ?? 0;
    return {
      success: true,
      data: {
        leads,
        total,
        hasMore: safeOffset + leads.length < total,
      },
    };
  } catch (error) {
      return { success: false, error: getErrorMessage(error, "Unable to search leads for assignment.") };
  }
}

interface AssignmentFilterQuery {
  or(expression: string): AssignmentFilterQuery;
  ilike(column: string, pattern: string): AssignmentFilterQuery;
  in(column: string, values: readonly string[]): AssignmentFilterQuery;
  eq(column: string, value: string): AssignmentFilterQuery;
}

function applyAssignmentCriteria<Q>(query: Q, criteria: LeadAssignmentCriteria): Q {
  let filtered = query as unknown as AssignmentFilterQuery;
  const search = criteria.search.trim();
  if (search) filtered = filtered.ilike("name", `%${escapeLikePattern(search)}%`);
  const treatment = criteria.treatment.trim();
  if (treatment) filtered = filtered.ilike("disease", `%${escapeLikePattern(treatment)}%`);
  const city = criteria.city.trim();
  if (city) filtered = filtered.ilike("city", `%${escapeLikePattern(city)}%`);
  const status = criteria.status?.trim() ?? "";
  if (status) {
    const values = leadStatusStorageValues(status);
    filtered = values.length === 1
      ? filtered.eq("status", values[0])
      : filtered.in("status", values);
  }
  const assignmentFilter = assignmentOrExpression(criteria.includeAssigned === true, criteria.excludeBatchId);
  if (assignmentFilter) filtered = filtered.or(assignmentFilter);
  return filtered as unknown as Q;
}

/** Assigns selected or filtered leads equally among explicitly selected team members. */
export async function assignLeadsToEmployees(input: {
  leadIds?: string[];
  criteria?: LeadAssignmentCriteria;
  employeeNames: string[];
  batchLabel?: string;
  asFresh?: boolean;
}): Promise<ActionResult<SmartAssignmentResult>> {
  if (!input || typeof input !== "object" || !Array.isArray(input.employeeNames)) {
    return { success: false, error: "Select employees and leads to assign." };
  }
  if (input.asFresh !== undefined && typeof input.asFresh !== "boolean") return { success: false, error: "Choose whether to keep the status or send these leads as fresh." };
  if (input.batchLabel !== undefined && typeof input.batchLabel !== "string") return { success: false, error: "Enter a valid assignment label." };
  const employeeNames = Array.from(
    new Set((input.employeeNames ?? []).map((name) => (typeof name === "string" ? name.trim() : "")).filter(Boolean)),
  );
  if (employeeNames.length === 0) {
    return { success: false, error: "Select at least one team member." };
  }

  if (input.leadIds !== undefined && !Array.isArray(input.leadIds)) {
    return { success: false, error: "Selected lead IDs must be a list." };
  }
  const leadIds = Array.from(new Set(
    (input.leadIds ?? []).filter((id): id is string =>
      typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
    ),
  ));
  if ((input.leadIds ?? []).some((id) => typeof id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
    return { success: false, error: "One or more selected leads are invalid. Refresh and try again." };
  }
  if (input.criteria !== undefined && (!input.criteria || typeof input.criteria !== "object")) {
    return { success: false, error: "Lead filters are invalid." };
  }
  const criteria = input.criteria
    ? {
        search: typeof input.criteria.search === "string" ? input.criteria.search.trim() : "",
        treatment: typeof input.criteria.treatment === "string" ? input.criteria.treatment.trim() : "",
        city: typeof input.criteria.city === "string" ? input.criteria.city.trim() : "",
        status: typeof input.criteria.status === "string" ? input.criteria.status.trim() : "",
        includeAssigned: input.criteria.includeAssigned === true,
        excludeBatchId: input.criteria.excludeBatchId,
      }
    : null;

  if (leadIds.length === 0 && (!criteria || (!criteria.search && !criteria.treatment && !criteria.city && !criteria.status))) {
    return { success: false, error: "Select leads or enter a name, status, treatment or city filter." };
  }
  if (leadIds.length > BULK_ASSIGNMENT_LIMIT) {
    return { success: false, error: `Select no more than ${BULK_ASSIGNMENT_LIMIT.toLocaleString()} leads at a time.` };
  }

  try {
    const supabase = await createClient();
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) {
      return { success: false, error: "Only admins and managers can assign leads (403 Forbidden)." };
    }

    const { data: profiles, error: profilesError } = await supabase
      .from("profiles")
      .select("name, role")
      .in("name", employeeNames);
    if (profilesError) return { success: false, error: profilesError.message };
    const validNames = new Set(
      (profiles ?? [])
        .filter((profile) =>
          typeof profile.name === "string" &&
          profile.name.trim() !== "" &&
          profile.name.trim() !== "-" &&
          profile.name.trim() !== "Unassigned" &&
          (canManageAssignments(viewerRole) || profile.role === "employee"),
        )
        .map((profile) => profile.name.trim()),
    );
    const targets = employeeNames.filter((name) => validNames.has(name));
    if (targets.length !== employeeNames.length) {
      return {
        success: false,
        error: canManageAssignments(viewerRole)
          ? "One or more selected team members are no longer available. Refresh and try again."
          : "Only employee accounts are available as assignees for managers. Refresh and try again.",
      };
    }

    let matchingIds = leadIds;
    const assignmentByFilter = matchingIds.length === 0 && criteria !== null;
    if (matchingIds.length === 0 && criteria) {
      const countQuery = applyAssignmentCriteria(
        supabase.from("leads").select("id", { count: "exact", head: true }),
        criteria,
      );
      const { count, error } = await countQuery;
      if (error) return { success: false, error: error.message };
      const total = count ?? 0;
      if (total === 0) return { success: false, error: "No leads match those filters." };
      if (total > BULK_ASSIGNMENT_LIMIT) {
        return {
          success: false,
          error: `${total.toLocaleString()} leads match. Narrow the filters to ${BULK_ASSIGNMENT_LIMIT.toLocaleString()} leads or fewer.`,
        };
      }

      matchingIds = [];
      const PAGE_SIZE = 500;
      for (let offset = 0; offset < total; offset += PAGE_SIZE) {
        const pageQuery = applyAssignmentCriteria(
          supabase.from("leads").select("id"),
          criteria,
        );
        const { data, error: fetchError } = await pageQuery
          .order("created_at", { ascending: true })
          .range(offset, Math.min(offset + PAGE_SIZE, total) - 1);
        if (fetchError) return { success: false, error: fetchError.message };
        matchingIds.push(...(data ?? []).map((row) => row.id));
      }
    }

    const base = Math.floor(matchingIds.length / targets.length);
    const remainder = matchingIds.length % targets.length;
    const perEmployee: { name: string; count: number; leadIds: string[] }[] = [];
    let cursor = 0;
    targets.forEach((name, index) => {
      const share = base + (index < remainder ? 1 : 0);
      const ids = matchingIds.slice(cursor, cursor + share);
      cursor += share;
      perEmployee.push({ name, count: ids.length, leadIds: ids });
    });

    const assignment = await assignLeadGroupsAtomically(supabase, perEmployee, {
      batchLabel: input.batchLabel,
      asFresh: input.asFresh === true,
      onlyUnassigned: assignmentByFilter && criteria?.includeAssigned !== true,
      excludeBatchId: assignmentByFilter && criteria?.excludeBatchId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(criteria.excludeBatchId)
        ? criteria.excludeBatchId
        : null,
    });
    if (!assignment.success) {
      if (/database update|crm_assign_leads_bulk/i.test(assignment.error)) return assignment;
      if (assignmentByFilter) {
        return {
          success: false,
          error: "No leads were assigned. Some matching leads changed while you were assigning; refresh the list and retry.",
        };
      }
      return assignment;
    }
    const assigned = assignment.data.assigned;
    for (const entry of perEmployee) {
      entry.count = entry.leadIds.length;
    }

    if (assigned === 0) {
      return {
        success: false,
        error: "No leads were assigned. They may already have changed or moved; refresh the list and try again.",
      };
    }

    revalidatePath("/dashboard", "layout");
    return {
      success: true,
      data: {
        assigned,
        perEmployee: perEmployee
          .filter((entry) => entry.count > 0)
          .map(({ name, count }) => ({ name, count })),
      },
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to assign leads.") };
  }
}

export interface SmartAssignmentResult {
  assigned: number;
  perEmployee: { name: string; count: number }[];
}

// Smart Bulk Assignment: assigns up to `count` unassigned leads, split EQUALLY
// among the selected employees (any remainder is handed out 1-by-1 to the
// first employees in the selection). Admin/Manager only.
export async function assignUnassignedLeads(
  count: number,
  employeeNames: string[],
): Promise<ActionResult<SmartAssignmentResult>> {
  if (!Array.isArray(employeeNames)) return { success: false, error: "Select at least one employee to assign leads to." };
  const targetCount = Math.floor(Number(count) || 0);
  const selectedNames = Array.from(
    new Set(
      (employeeNames ?? [])
        .map((name) => (typeof name === "string" ? name.trim() : ""))
        .filter(Boolean),
    ),
  );
  if (targetCount < 1) {
    return { success: false, error: "Specify how many leads to assign (at least 1)." };
  }
  if (selectedNames.length === 0) {
    return { success: false, error: "Select at least one employee to assign leads to." };
  }

  try {
    const supabase = await createClient();

    // Managers can distribute new leads to employees.
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) {
      return { success: false, error: "Only admins and managers can assign leads (403 Forbidden)." };
    }

    // Validate the selected employees against the profiles table.
    const { data: profiles, error: profilesError } = await supabase.from("profiles").select("name, role");
    if (profilesError) return { success: false, error: profilesError.message };
    const validNames = new Set(
      (profiles ?? [])
        .filter((profile) => canManageAssignments(viewerRole) || profile.role === "employee")
        .map((profile) => (typeof profile.name === "string" ? profile.name.trim() : ""))
        .filter(Boolean),
    );
    const targets = selectedNames.filter((name) => validNames.has(name));
    if (targets.length === 0) {
      return { success: false, error: "None of the selected employees exist. Refresh and try again." };
    }

    // Fetch the requested number of unassigned leads (oldest first).
    const { data: unassignedLeads, error: fetchError } = await supabase
      .from("leads")
      .select("id")
      .eq("assigned_to", "-")
      .order("created_at", { ascending: true })
      .limit(targetCount);
    if (fetchError) return { success: false, error: fetchError.message };
    const leadIds = (unassignedLeads ?? []).map((row) => String(row.id)).filter(Boolean);
    if (leadIds.length === 0) {
      return { success: false, error: "No unassigned leads are available to assign." };
    }

    // Equal split: everyone gets `base`, the first `remainder` get one extra.
    const base = Math.floor(leadIds.length / targets.length);
    const remainder = leadIds.length % targets.length;
    const perEmployee: { name: string; count: number; leadIds: string[] }[] = [];
    let cursor = 0;
    targets.forEach((name, index) => {
      const share = base + (index < remainder ? 1 : 0);
      const ids = leadIds.slice(cursor, cursor + share);
      cursor += share;
      perEmployee.push({ name, count: ids.length, leadIds: ids });
    });

    const assignment = await assignLeadGroupsAtomically(supabase, perEmployee, { onlyUnassigned: true });
    if (!assignment.success) return assignment;
    const assigned = assignment.data.assigned;

    revalidatePath("/dashboard", "layout");
    return {
      success: true,
      data: {
        assigned,
        perEmployee: perEmployee
          .filter((entry) => entry.count > 0)
          .map(({ name, count: employeeCount }) => ({ name, count: employeeCount })),
      },
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to assign leads.") };
  }
}

export async function updateLeadAssignment(
  leadId: string,
  employeeName: string,
  asFresh = false,
): Promise<ActionResult<Lead>> {
  if (typeof leadId !== "string" || !leadId.trim()) return { success: false, error: "A lead is required." };
  if (typeof employeeName !== "string") return { success: false, error: "Choose a valid team member." };
  if (typeof asFresh !== "boolean") return { success: false, error: "Choose whether to keep the status or send this lead as fresh." };

  try {
    const supabase = await createClient();

    // Managers can assign and reassign leads to employees.
    const viewerRole = await getViewerRole(supabase);
    if (!canManageAssignments(viewerRole)) {
      return { success: false, error: "Only admins and managers can reassign leads (403 Forbidden)." };
    }

    const targetName = ["", "-", "unassigned"].includes(employeeName.trim().toLowerCase()) ? "-" : employeeName.trim();
    if (targetName === "-") {
      const { data, error } = await supabase.rpc("crm_update_lead_details_admin", {
        p_lead_id: leadId,
        p_updates: { assigned_to: "-" },
        p_expected_updated_at: null,
        p_send_as_fresh: asFresh,
      });
      if (error) return { success: false, error: assignmentBatchSetupError(error.message) };
      if (!data) return { success: false, error: "The assignment could not be confirmed. Refresh the leads list before retrying." };
      revalidatePath("/dashboard", "layout");
      return { success: true, data: data as Lead };
    }

    const { data: targets, error: targetError } = await supabase.from("profiles").select("name, role").eq("name", targetName);
    if (targetError) return { success: false, error: targetError.message };
    const target = targets?.find((profile) => canManageAssignments(viewerRole) || profile.role === "employee");
    if (!target) return { success: false, error: "That team member is unavailable for assignment." };
    const { data, error } = await supabase.rpc("crm_update_lead_details_admin", {
      p_lead_id: leadId,
      p_updates: { assigned_to: target.name },
      p_expected_updated_at: null,
      p_send_as_fresh: asFresh,
    });
    if (error) return { success: false, error: assignmentBatchSetupError(error.message) };
    if (!data) return { success: false, error: "The assignment could not be confirmed. Refresh the leads list before retrying." };
    revalidatePath("/dashboard", "layout");
    return { success: true, data: data as Lead };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to update lead assignment.") };
  }
}

export interface UpdateLeadDetailsInput {
  id: string;
  expectedUpdatedAt: string;
  name?: string;
  phone?: string;
  email?: string;
  gender?: string;
  city?: string;
  disease?: string;
  insurance_status?: string;
  remarks?: string;
  status?: string;
  assigned_to?: string;
  lead_date?: string;
  follow_up_date?: string;
  source?: string;
  transfer_as_fresh?: boolean;
}

// Full editability: lets admins edit every field of a lead directly from the
// dashboard UI (employees can edit their own leads per RLS). Only fields that
// are present in the input are updated.
export async function updateLeadDetails(
  input: UpdateLeadDetailsInput,
): Promise<ActionResult<Lead>> {
  if (!input || typeof input !== "object" || typeof input.id !== "string" || !input.id.trim()) {
    return { success: false, error: "Lead ID is required." };
  }
  const textFields = ["name", "phone", "email", "gender", "city", "disease", "insurance_status", "remarks", "status", "assigned_to", "lead_date", "follow_up_date", "source"] as const;
  if (textFields.some((field) => input[field] !== undefined && typeof input[field] !== "string")) {
    return { success: false, error: "Lead details must be valid text." };
  }
  if (typeof input.expectedUpdatedAt !== "string" || !input.expectedUpdatedAt.trim()) {
    return { success: false, error: "Reopen the lead before saving changes." };
  }
  if (input.transfer_as_fresh !== undefined && typeof input.transfer_as_fresh !== "boolean") {
    return { success: false, error: "Choose whether to keep the status or send this lead as fresh." };
  }
  const status = input.status?.trim() ? canonicalLeadStatus(input.status) : undefined;
  if (status && !isLeadStatusOption(status)) return { success: false, error: "Choose one of the available lead statuses." };

  const updates: Record<string, string | null> = {};
  if (input.name !== undefined) updates.name = input.name.trim() || "-";
  if (input.phone !== undefined) updates.phone = sanitizePhone(input.phone);
  if (input.email !== undefined) updates.email = input.email.trim() || "-";
  if (input.gender !== undefined) updates.gender = input.gender.trim() || "-";
  if (input.city !== undefined) updates.city = input.city.trim() || "-";
  if (input.disease !== undefined) updates.disease = input.disease.trim() || "-";
  if (input.insurance_status !== undefined) updates.insurance_status = input.insurance_status.trim() || "-";
  if (input.remarks !== undefined) updates.remarks = input.remarks.trim();
  if (status) updates.status = status;
  if (input.assigned_to !== undefined) updates.assigned_to = input.assigned_to.trim() || "-";
  if (input.lead_date !== undefined) updates.lead_date = input.lead_date.trim() || "-";
  if (input.follow_up_date !== undefined) updates.follow_up_date = input.follow_up_date.trim() || "-";
  // Source changes are admin-only and are checked again by the RPC and DB trigger.
  if (input.source !== undefined) updates.source = input.source.trim() || "Manual";

  if (Object.keys(updates).length === 0) {
    return { success: false, error: "No changes were provided." };
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return { success: false, error: "You must be signed in to edit leads." };
    }

    const { data: previousLead, error: previousLeadError } = await supabase
      .from("leads")
      .select("name, phone, email, gender, city, disease, insurance_status, remarks, status, assigned_to, lead_date, follow_up_date, source, updated_at")
      .eq("id", input.id)
      .single();
    if (previousLeadError || !previousLead) {
      return { success: false, error: previousLeadError?.message ?? "Lead not found." };
    }
    if (previousLead.updated_at !== input.expectedUpdatedAt) {
      return { success: false, error: "This lead changed while you were editing. Reopen it and try again." };
    }

    // Employees can edit patient details on rows RLS scopes to their own
    // assignments. Keep assignment and source metadata under team-lead control.
    const { data: viewerProfile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (input.source !== undefined && viewerProfile?.role !== "admin") {
      return { success: false, error: "Only admins can update lead sources." };
    }
    if (viewerProfile?.role === "employee") {
      delete updates.assigned_to;
      if (Object.keys(updates).length === 0) {
        return { success: false, error: "No editable lead details were provided." };
      }
    }

    if (typeof updates.assigned_to === "string" && viewerProfile?.role === "manager") {
      const targetName = updates.assigned_to.trim();
      if (targetName !== (previousLead.assigned_to ?? "").trim()) {
        if (targetName && targetName !== "-") {
          const { data: targets, error: targetError } = await supabase
            .from("profiles")
            .select("name, role")
            .eq("name", targetName);
          if (targetError) return { success: false, error: targetError.message };
          const target = targets?.find((profile) => profile.role === "employee");
          if (!target) return { success: false, error: "Managers can assign leads to employee accounts only." };
          updates.assigned_to = target.name;
        }
      } else {
        delete updates.assigned_to;
      }
    }

    if (typeof updates.assigned_to === "string" && (viewerProfile?.role === "admin" || viewerProfile?.role === "manager")) {
      const targetName = updates.assigned_to.trim();
      if (targetName !== (previousLead.assigned_to ?? "").trim()) {
        if (targetName && targetName !== "-") {
          const { data: targets, error: targetError } = await supabase
            .from("profiles")
            .select("name, role")
            .eq("name", targetName);
          if (targetError) return { success: false, error: targetError.message };
          const target = targets?.find((profile) => viewerProfile.role === "admin" || viewerProfile.role === "manager" || profile.role === "employee");
          if (!target) return { success: false, error: "That team member is unavailable for assignment." };
          updates.assigned_to = target.name;
        }
      }
    }

    // Editing an already saved shared contact must not recheck unchanged numbers.
    if (updates.phone && normalizePhoneDigits(updates.phone) !== normalizePhoneDigits(previousLead.phone ?? "")) {
      const { data: duplicate, error: duplicateError } = await supabase
        .from("leads")
        .select("id")
        .eq("phone", updates.phone)
        .neq("id", input.id)
        .limit(1);
      if (duplicateError) return { success: false, error: duplicateError.message };
      if (duplicate && duplicate.length > 0) {
        return { success: false, error: "Phone already exists." };
      }
    }

    const assignmentChanged = (viewerProfile?.role === "admin" || viewerProfile?.role === "manager")
      && typeof updates.assigned_to === "string"
      && updates.assigned_to.trim() !== (previousLead.assigned_to ?? "").trim();
    // Fresh is an explicit workflow reset to New; don't send a conflicting
    // form status that would create a second status receipt in the timeline.
    if (assignmentChanged && input.transfer_as_fresh === true) delete updates.status;
    let data: Lead | null = null;
    let error: { message: string } | null = null;
    if (assignmentChanged) {
      const { data: updated, error: updateError } = await supabase.rpc("crm_update_lead_details_admin", {
        p_lead_id: input.id,
        p_updates: updates,
        p_expected_updated_at: input.expectedUpdatedAt ?? null,
        p_send_as_fresh: input.transfer_as_fresh === true,
      });
      data = (updated as Lead | null) ?? null;
      error = updateError;
      if (error) error = { message: assignmentBatchSetupError(error.message) };
    } else {
      const { data: updated, error: updateError } = await supabase.rpc("crm_update_lead_details", {
        p_lead_id: input.id,
        p_updates: updates,
        p_expected_updated_at: input.expectedUpdatedAt,
      });
      data = (updated as Lead | null) ?? null;
      error = updateError;
    }

    if (error) return { success: false, error: error.message };
    if (!data) return { success: false, error: "This lead changed or is no longer available. Reopen it and try again." };
    revalidatePath("/dashboard", "layout");
    return { success: true, data: data as Lead };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Unable to update lead details."),
    };
  }
}

export async function addLeadActivity(
  input: AddLeadActivityInput,
): Promise<ActionResult<LeadActivity | null>> {
  if (!input || typeof input !== "object" || typeof input.lead_id !== "string" || !input.lead_id.trim() || typeof input.action_type !== "string" || !input.action_type.trim()) {
    return { success: false, error: "Lead and activity type are required." };
  }
  if (input.description !== undefined && input.description !== null && typeof input.description !== "string") {
    return { success: false, error: "Activity description must be text." };
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return { success: false, error: "You must be signed in to add activity." };
    }

    if (input.action_type.trim().toLowerCase() === "note") {
      const note = input.description?.trim() ?? "";
      if (!note) return { success: false, error: "Enter a note before saving." };
      const { error } = await supabase.rpc("crm_add_lead_note", {
        p_lead_id: input.lead_id,
        p_note: note,
      });
      if (error) return { success: false, error: error.message };
      revalidatePath("/dashboard");
      return { success: true, data: null };
    }

    const { data, error } = await supabase
      .from("lead_activities")
      .insert({
        lead_id: input.lead_id,
        user_id: user.id,
        action_type: input.action_type.trim(),
        description: input.description?.trim() || null,
      })
      .select()
      .single();

    if (error) {
      return { success: false, error: error.message };
    }

    revalidatePath("/dashboard");
    return { success: true, data: data as LeadActivity };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Unable to add lead activity."),
    };
  }
}


export interface PipelineInsights {
  total: number;
  open: number;
  won: number;
  lost: number;
  conversionRate: number;
  overdueFollowUps: number;
  dueToday: number;
  unassigned: number;
  bySource: Array<{ label: string; count: number }>;
  byStatus: Array<{ label: string; count: number }>;
}

function parseStoredDateKey(value: string | null | undefined): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw === "-") return "";
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  }
  const dmy = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function todayDateKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export async function completeFollowUp(
  leadId: string,
  note = "",
): Promise<ActionResult<void>> {
  if (typeof leadId !== "string" || !leadId.trim()) return { success: false, error: "Lead ID is required." };
  if (typeof note !== "string" || note.length > 2000) return { success: false, error: "Follow-up note is invalid." };

  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("crm_update_task_follow_up", {
      p_lead: leadId.trim(),
      p_action: "complete",
      p_follow_up: null,
      p_note: note.trim(),
    });
    if (error) return { success: false, error: error.message };

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard/follow-up-calendar");
    return { success: true, data: undefined };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to complete follow-up.") };
  }
}

export async function rescheduleFollowUp(
  leadId: string,
  followUpDate: string,
): Promise<ActionResult<void>> {
  if (typeof leadId !== "string" || !leadId.trim() || typeof followUpDate !== "string" || !followUpDate) {
    return { success: false, error: "Lead and follow-up date are required." };
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) return { success: false, error: "You must be signed in." };

    const normalized = parseStoredDateKey(followUpDate);
    if (!normalized || !isWorkDate(normalized)) return { success: false, error: "Please provide a valid follow-up date." };

    const { error } = await supabase.rpc("crm_update_task_follow_up", {
      p_lead: leadId.trim(),
      p_action: "reschedule",
      p_follow_up: normalized,
      p_note: "",
    });
    if (error) return { success: false, error: error.message };

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard/follow-up-calendar");
    return { success: true, data: undefined };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to reschedule follow-up.") };
  }
}

export async function logLeadCall(
  input: { lead_id: string; outcome: string; notes?: string | null; next_follow_up_date?: string | null; next_follow_up_time?: string | null },
): Promise<ActionResult<LeadActivity>> {
  if (!input || typeof input !== "object" || typeof input.lead_id !== "string" || !input.lead_id.trim() || typeof input.outcome !== "string") {
    return { success: false, error: "Choose a valid call outcome." };
  }
  if ([input.notes, input.next_follow_up_date, input.next_follow_up_time].some((value) => value !== undefined && value !== null && typeof value !== "string")) {
    return { success: false, error: "Call notes and callback details must be text." };
  }

  try {
    const outcome = normaliseCallOutcome(input.outcome);
    if (!outcome) return { success: false, error: "Choose a valid call outcome." };
    const date = input.next_follow_up_date ? parseStoredDateKey(input.next_follow_up_date) : null;
    if (date && !isWorkDate(date)) return { success: false, error: "Choose a valid callback date." };
    const time = input.next_follow_up_time?.trim() || null;
    if (time && (!date || !isCallTime(time))) return { success: false, error: "Choose a callback date and time." };

    const supabase = await createClient();
    const { data, error } = await supabase.rpc("crm_log_call", {
      p_lead: input.lead_id,
      p_outcome: outcome,
      p_notes: input.notes?.trim() || "",
      p_next: date,
      p_time: time,
    });
    if (error) return { success: false, error: error.message };
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard/follow-up-calendar");
    return { success: true, data: data as LeadActivity };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to log call.") };
  }
}

export async function getPipelineInsights(): Promise<ActionResult<PipelineInsights>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) return { success: false, error: "Sign in to view pipeline insights." };

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("name, role")
      .eq("id", user.id)
      .single();
    if (profileError || !profile) return { success: false, error: "Your team profile could not be loaded. Please try again." };
    if (profile.role === "employee" && !profile.name?.trim()) {
      return { success: false, error: "Your team profile needs a name. Please contact an admin." };
    }

    const { data, error } = await supabase.rpc("crm_pipeline_insights", { p_today: todayDateKey() });
    if (error || !data || typeof data !== "object") {
      return { success: false, error: error?.message ?? "Pipeline insights could not be loaded. Please retry." };
    }

    const aggregate = data as {
      total?: unknown;
      unassigned?: unknown;
      overdueFollowUps?: unknown;
      dueToday?: unknown;
      bySource?: unknown;
      byStatus?: unknown;
    };
    const toCount = (value: unknown): number | null => {
      const count = Number(value);
      return Number.isSafeInteger(count) && count >= 0 ? count : null;
    };
    const toRows = (value: unknown): Array<{ label: string; count: number }> => {
      if (!Array.isArray(value)) return [];
      return value.flatMap((row) => {
        if (!row || typeof row !== "object") return [];
        const item = row as { label?: unknown; count?: unknown };
        const count = toCount(item.count);
        if (typeof item.label !== "string" || count === null) return [];
        return [{ label: item.label, count }];
      });
    };
    const total = toCount(aggregate.total);
    const unassigned = toCount(aggregate.unassigned);
    const overdueFollowUps = toCount(aggregate.overdueFollowUps);
    const dueToday = toCount(aggregate.dueToday);
    const byStatus = toRows(aggregate.byStatus);
    const bySource = toRows(aggregate.bySource);
    if (
      total === null || unassigned === null || overdueFollowUps === null || dueToday === null ||
      !Array.isArray(aggregate.byStatus) || byStatus.length !== aggregate.byStatus.length ||
      !Array.isArray(aggregate.bySource) || bySource.length !== aggregate.bySource.length
    ) {
      return { success: false, error: "Pipeline insights returned invalid data. Please retry." };
    }

    let won = 0;
    let lost = 0;
    for (const row of byStatus) {
      if (isWonStatus(row.label)) won += row.count;
      if (stageForStatus(row.label) === "lost") lost += row.count;
    }
    const closed = won + lost;
    const conversionRate = closed > 0 ? Math.round((won / closed) * 100) : 0;

    return {
      success: true,
      data: {
        total,
        open: Math.max(0, total - won - lost),
        won,
        lost,
        conversionRate,
        overdueFollowUps,
        dueToday,
        unassigned,
        bySource,
        byStatus: byStatus.slice(0, 10),
      },
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Unable to load pipeline insights.") };
  }
}
