import { leadWorkflowLabel, type LeadWorkflowFields } from "./daily-work.ts";

const INDIA_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const INDIA_TIME = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function metaCsvToday(now = new Date()): string {
  return INDIA_DATE.format(now);
}

export function metaCsvCampaign(value: string | null): string | null {
  return value && (value === "unmatched" || /^\d{5,32}$/.test(value)) ? value : null;
}

export interface MetaCsvLead extends LeadWorkflowFields {
  id: string;
  lead_sequence_id: number | null;
  name: string | null;
  phone: string | null;
  city: string | null;
  disease: string | null;
  remarks: string | null;
  follow_up_date: string | null;
  created_at: string;
  meta_campaign_id: string | null;
  meta_campaign_name: string | null;
}

export function metaCsvCell(value: string | number | null | undefined): string {
  let text = String(value ?? "");
  // Quote every value; prevent spreadsheet formula evaluation even with leading whitespace.
  if (typeof value === "string" && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

const HEADERS = [
  "Lead ID", "Name", "Phone", "City", "Treatment", "Campaign", "Assigned To", "Current CRM Status", "Follow-up Date", "Latest Note", "Received At (IST)",
];

export function renderMetaDailyCsv(rows: MetaCsvLead[], now: Date): string {
  const sorted = [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  const lines = [HEADERS.map(metaCsvCell).join(",")];
  for (const row of sorted) {
    const received = new Date(row.created_at);
    lines.push([
      row.lead_sequence_id,
      row.name,
      row.phone,
      row.city,
      row.disease,
      row.meta_campaign_name || row.meta_campaign_id || "Unmatched",
      row.assigned_to && row.assigned_to !== "-" ? row.assigned_to : "Unassigned",
      leadWorkflowLabel(row, now),
      row.follow_up_date && row.follow_up_date !== "-" ? row.follow_up_date : "Not set",
      row.remarks && row.remarks !== "-" ? row.remarks : "",
      Number.isFinite(received.getTime()) ? metaCsvToday(received) + " " + INDIA_TIME.format(received) : "",
    ].map(metaCsvCell).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
