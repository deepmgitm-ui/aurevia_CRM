import {
  ClipboardCopy,
  FileSpreadsheet,
  Globe2,
  MapPin,
  Megaphone,
  Tag,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

function sourceStyle(source: string): { Icon: LucideIcon; className: string } {
  const value = source.trim().toLowerCase();
  if (value.includes("meta")) return { Icon: Megaphone, className: "border-blue-300 bg-blue-100 text-blue-950" };
  if (value.includes("excel") || value.includes("csv")) return { Icon: FileSpreadsheet, className: "border-emerald-300 bg-emerald-100 text-emerald-950" };
  if (value.includes("copy") || value.includes("paste")) return { Icon: ClipboardCopy, className: "border-indigo-300 bg-indigo-100 text-indigo-950" };
  if (value.includes("online") || value.includes("site")) return { Icon: Globe2, className: "border-cyan-300 bg-cyan-100 text-cyan-950" };
  if (value.includes("referral")) return { Icon: UsersRound, className: "border-violet-300 bg-violet-100 text-violet-950" };
  if (value.includes("walk")) return { Icon: MapPin, className: "border-amber-300 bg-amber-100 text-amber-950" };
  if (value === "manual") return { Icon: UserRound, className: "border-slate-300 bg-slate-200 text-slate-900" };
  return { Icon: Tag, className: "border-slate-300 bg-slate-100 text-slate-900" };
}

export function LeadSourceBadge({ source, compact = false }: { source: string; compact?: boolean }) {
  const label = source.trim() || "Unknown source";
  const { Icon, className } = sourceStyle(label);
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full border font-semibold leading-tight ${compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"} ${className}`} title={`Lead source: ${label}`}>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </span>
  );
}
