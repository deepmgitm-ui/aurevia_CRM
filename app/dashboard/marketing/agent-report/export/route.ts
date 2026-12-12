import { getViewer } from "@/app/actions/leads";
import { metaAgentFilters, renderMetaAgentCsv } from "@/lib/meta-agent-report";
import { loadMetaAgentReport } from "@/lib/meta-agent-report-server";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  const viewer = await getViewer();
  if (!viewer.success || !viewer.data) {
    return new Response("Sign in to download the campaign agent report.", { status: 401, headers });
  }
  if (viewer.data.role !== "admin" && viewer.data.role !== "manager") {
    return new Response("You do not have access to this export.", { status: 403, headers });
  }
  const filters = metaAgentFilters(new URL(request.url).searchParams);
  if (!filters) return new Response("Choose a valid date, period, and campaign.", { status: 400, headers });
  try {
    const report = await loadMetaAgentReport(filters);
    return new Response(renderMetaAgentCsv(filters, report), {
      headers: {
        ...headers,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="meta-agent-report-' + filters.period + "-" + filters.date + '.csv"',
      },
    });
  } catch {
    return new Response("Campaign agent report is unavailable. Please try again.", { status: 503, headers });
  }
}
