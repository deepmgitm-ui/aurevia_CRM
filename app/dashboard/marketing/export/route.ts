import { getViewer } from "@/app/actions/leads";
import { assignmentDayWindow, isWorkDate } from "@/lib/daily-work";
import { metaCsvCampaign, metaCsvToday, renderMetaDailyCsv, type MetaCsvLead } from "@/lib/meta-daily-csv";
import { createClient } from "@/lib/supabase/server";

const PAGE_SIZE = 500;
const noCache = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request) {
  const viewer = await getViewer();
  if (!viewer.success || !viewer.data) {
    return new Response("Sign in to download Meta leads.", { status: 401, headers: noCache });
  }
  if (viewer.data.role !== "admin" && viewer.data.role !== "manager") {
    return new Response("You do not have access to this export.", { status: 403, headers: noCache });
  }

  const now = new Date();
  const today = metaCsvToday(now);
  const { searchParams } = new URL(request.url);
  const singleDate = searchParams.get("date");
  const dateFrom = searchParams.get("from") ?? singleDate ?? today;
  const dateTo = searchParams.get("to") ?? singleDate ?? today;
  const campaignParam = searchParams.get("campaign");
  const campaign = metaCsvCampaign(campaignParam);
  if (!isWorkDate(dateFrom) || !isWorkDate(dateTo) || dateFrom > dateTo || dateTo > today || (campaignParam !== null && campaign === null)) {
    return new Response("Choose a valid past or current India date range and campaign.", { status: 400, headers: noCache });
  }

  const rangeStart = assignmentDayWindow(dateFrom).from;
  const rangeEnd = assignmentDayWindow(dateTo).to;
  const rows: MetaCsvLead[] = [];
  try {
    // Match Marketing's exact source and use the signed-in user's existing row permissions.
    const supabase = await createClient();
    let lastId: string | undefined;
    while (true) {
      let query = supabase.from("leads")
        .select("id,lead_sequence_id,name,phone,city,disease,remarks,follow_up_date,assigned_to,status,created_at,workflow_bucket,fresh_pending_since,assigned_fresh_since,meta_campaign_id,meta_campaign_name")
        .eq("source", "Meta Ads")
        .gte("created_at", rangeStart)
        .lt("created_at", rangeEnd);
      if (campaign === "unmatched") query = query.is("meta_campaign_id", null);
      else if (campaign) query = query.eq("meta_campaign_id", campaign);
      if (lastId) query = query.gt("id", lastId);
      const { data, error } = await query.order("id", { ascending: true }).limit(PAGE_SIZE);
      if (error || !data) throw new Error("Meta lead query failed");
      if (data.length === 0) break;
      rows.push(...data);
      lastId = data[data.length - 1].id;
      if (data.length < PAGE_SIZE) break;
    }
  } catch {
    return new Response("Could not download Meta leads. Please try again.", { status: 503, headers: noCache });
  }
  return new Response(renderMetaDailyCsv(rows, now), {
    headers: {
      ...noCache,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="meta-leads-' + dateFrom + '-to-' + dateTo + '.csv"',
    },
  });
}
