import { assignmentDayWindow, isWorkDate } from "./daily-work.ts";
import { metaCsvCampaign, metaCsvCell, metaCsvToday } from "./meta-daily-csv.ts";

export const META_AGENT_PERIODS = ["day", "week", "month"] as const;
export type MetaAgentPeriod = typeof META_AGENT_PERIODS[number];

export interface MetaAgentFilters {
  campaign: string | null;
  date: string;
  period: MetaAgentPeriod;
  startDate: string;
  endDate: string;
}

export function metaAgentFilters(params: URLSearchParams, now = new Date()): MetaAgentFilters | null {
  const today = metaCsvToday(now);
  const date = params.get("date") ?? today;
  const period = params.get("period") ?? "day";
  const campaignParam = params.get("campaign");
  const campaign = metaCsvCampaign(campaignParam);
  if (!isWorkDate(date) || date < "0001-01-01" || date > today ||
      !META_AGENT_PERIODS.some((value) => value === period) ||
      (campaignParam !== null && campaignParam !== "" && campaign === null)) return null;

  // Dates here are plain calendar keys. UTC math avoids any server-local offset.
  const start = new Date(date + "T00:00:00.000Z");
  if (period === "week") start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  if (period === "month") start.setUTCDate(1);
  const end = new Date(start);
  if (period === "week") end.setUTCDate(end.getUTCDate() + 6);
  if (period === "month") end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return {
    campaign, date, period: period as MetaAgentPeriod,
    startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10),
  };
}

export interface MetaAgentRow {
  key: string;
  owner: string;
  inPeriod: number;
  allTime: number;
}

export interface MetaAgentInput {
  assigned_to: string | null;
  created_at: string;
  meta_campaign_id: string | null;
  meta_campaign_name: string | null;
}

export interface MetaAgentCampaignOption {
  id: string;
  name: string;
}

export interface MetaAgentReport {
  campaignLabel: string;
  campaigns: MetaAgentCampaignOption[];
  rows: MetaAgentRow[];
  total: Pick<MetaAgentRow, "inPeriod" | "allTime">;
}

const UNASSIGNED = "";
const label = (id: string) => "Campaign " + id;
const normalName = (name: string | null) => (name ?? "").trim().replace(/\s+/g, " ");

export function buildMetaAgentRollup(filters: MetaAgentFilters, configuredOwners: string[], options: MetaAgentCampaignOption[]) {
  const since = Date.parse(assignmentDayWindow(filters.startDate).from);
  const before = Date.parse(assignmentDayWindow(filters.endDate).to);
  const campaigns = new Map(options.map(({ id, name }) => [id, name || label(id)]));
  const rows = new Map<string, MetaAgentRow>();
  const total = { inPeriod: 0, allTime: 0 };
  const getOwnerRow = (name: string | null) => {
    const clean = normalName(name);
    const normalized = clean.toLowerCase();
    const key = normalized === "-" || normalized === "--" || normalized === "unassigned" ? UNASSIGNED : normalized;
    let row = rows.get(key);
    if (!row) {
      row = { key, owner: key ? clean : "Unassigned", inPeriod: 0, allTime: 0 };
      rows.set(key, row);
    }
    return row;
  };
  for (const owner of configuredOwners) if (normalName(owner)) getOwnerRow(owner);
  getOwnerRow(null);
  return {
    add(lead: MetaAgentInput) {
      const id = lead.meta_campaign_id;
      const name = lead.meta_campaign_name?.trim();
      if (id && /^\d{5,32}$/.test(id) && (!campaigns.has(id) || campaigns.get(id) === label(id))) {
        campaigns.set(id, name && name !== "-" ? name : label(id));
      }
      if (filters.campaign === "unmatched" ? id !== null : filters.campaign !== null && filters.campaign !== id) return;
      const row = getOwnerRow(lead.assigned_to);
      row.allTime++;
      total.allTime++;
      const receipt = Date.parse(lead.created_at);
      if (receipt >= since && receipt < before) {
        row.inPeriod++;
        total.inPeriod++;
      }
    },
    finish(): MetaAgentReport {
      const id = filters.campaign;
      if (id && id !== "unmatched" && !campaigns.has(id)) campaigns.set(id, label(id));
      return {
        campaignLabel: id === "unmatched" ? "Unmatched" : id ? campaigns.get(id) ?? label(id) : "All campaigns",
        campaigns: [...campaigns].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
        rows: [...rows.values()].sort((a, b) => Number(!a.key) - Number(!b.key) ||
          b.inPeriod - a.inPeriod || b.allTime - a.allTime || a.owner.localeCompare(b.owner)),
        total,
      };
    },
  };
}

export function renderMetaAgentCsv(filters: MetaAgentFilters, report: MetaAgentReport) {
  const rowCells = (owner: string, a: number, b: number) => [
    report.campaignLabel, filters.period, filters.startDate, filters.endDate, owner, a, b,
  ].map(metaCsvCell).join(",");
  return "\uFEFF" + [
    ["Campaign", "Period", "Start Date (IST)", "End Date (IST)", "Current Owner",
      "Leads Received in Period", "All-Time Current Leads"].map(metaCsvCell).join(","),
    ...report.rows.map((row) => rowCells(row.owner, row.inPeriod, row.allTime)),
    rowCells("Total", report.total.inPeriod, report.total.allTime),
  ].join("\r\n") + "\r\n";
}
