import Link from "next/link";

import { leadSourceBadgeClass } from "@/lib/lead-source";
import { leadsHref, type LeadListFilters } from "../lead-filters";

export interface LeadSourceCount {
  source: string;
  label: string;
  count: number;
}

export function LeadsBySource({
  rows,
  filters,
}: {
  rows: LeadSourceCount[];
  filters: LeadListFilters;
}) {
  return (
    <section aria-labelledby="leads-by-source-title" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="leads-by-source-title" className="text-sm font-semibold text-slate-900">Leads by source</h2>
          <p className="mt-1 text-xs text-slate-500">Choose a source to see its leads: Meta Ads, Excel/CSV, Copy/Paste, Manual and more.</p>
        </div>
        <span className="text-xs text-slate-500">{rows.length} sources</span>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No source data is available yet.</p>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {rows.map((row) => (
            <Link
              key={row.source}
              href={`${leadsHref({ ...filters, source: row.source })}#lead-list`}
              aria-label={`${row.label}: ${row.count.toLocaleString()} leads. Show these leads.`}
              aria-current={filters.source === row.source ? "true" : undefined}
              className={`group rounded-xl border px-3 py-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${filters.source === row.source ? "border-blue-300 bg-blue-50/60 ring-1 ring-blue-200" : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"}`}
            >
              <span className={`inline-flex max-w-full rounded-full border px-2 py-0.5 text-[11px] font-semibold ${leadSourceBadgeClass(row.source)}`}>
                <span className="truncate">{row.label}</span>
              </span>
              <span className="mt-2 block text-xl font-semibold tabular-nums text-slate-900">{row.count.toLocaleString()}</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">View leads →</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
