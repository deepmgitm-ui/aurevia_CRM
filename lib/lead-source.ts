export function leadSourceBadgeClass(source: string): string {
  const value = source.trim().toLowerCase();
  if (value.includes("meta")) return "border-blue-200 bg-blue-50 text-blue-800";
  if (value.includes("excel") || value.includes("csv")) return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (value.includes("online") || value.includes("site")) return "border-cyan-200 bg-cyan-50 text-cyan-800";
  if (value.includes("referral")) return "border-violet-200 bg-violet-50 text-violet-800";
  if (value.includes("walk")) return "border-amber-200 bg-amber-50 text-amber-800";
  return "border-slate-200 bg-slate-100 text-slate-700";
}
