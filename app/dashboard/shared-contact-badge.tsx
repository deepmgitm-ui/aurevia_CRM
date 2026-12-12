"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import { getSharedContactCounts, getSharedContactPatients } from "@/app/actions/shared-contacts";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function useSharedContactCounts(leads: readonly { id: string }[], enabled: boolean) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!enabled || !leads.length) return;
    let current = true;
    const timeout = window.setTimeout(() => {
      void getSharedContactCounts(leads.map((lead) => lead.id)).then((result) => {
        if (current) setCounts(result ?? {});
      }).catch(() => { if (current) setCounts({}); });
    }, 120);
    return () => { current = false; window.clearTimeout(timeout); };
  }, [enabled, leads]);
  return enabled ? counts : {};
}

export function SharedContactBadge({ leadId, count }: { leadId: string; count: number }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof getSharedContactPatients>>>(null);

  async function viewPatients() {
    setOpen(true);
    setLoading(true);
    try { setResult(await getSharedContactPatients(leadId)); }
    catch { setResult(null); }
    finally { setLoading(false); }
  }

  return (
    <>
      <button type="button" className="mt-1 inline-flex max-w-full items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-left text-[11px] font-medium text-blue-800 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700"
        onClick={() => void viewPatients()}>
        <Users className="size-3 shrink-0" aria-hidden="true" />
        {count} patients share this number
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Patients sharing this number</DialogTitle>
            <DialogDescription>Each patient has a separate lead, visit dates, and history.</DialogDescription>
          </DialogHeader>
          {loading ? <p role="status" className="text-sm text-slate-600">Loading related patients…</p>
            : !result ? <p role="alert" className="text-sm text-slate-600">Couldn’t load related patients. Close and try again.</p>
            : <div>
                <p className="mb-2 text-sm font-medium">{result.total} saved {result.total === 1 ? "patient" : "patients"}</p>
                <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
                  {result.patients.map((patient) => (
                    <li key={patient.lead_id} className="px-3 py-2">
                      <Link prefetch={false} onClick={() => setOpen(false)} href={`/dashboard/leads?month=all&openLead=${patient.lead_id}#lead-list`}
                        className="block break-words text-sm font-medium text-blue-800 hover:underline">
                        {patient.patient_name}{patient.lead_number != null ? ` · #${patient.lead_number}` : ""}
                        {patient.lead_id === leadId ? " · Current patient" : ""}
                      </Link>
                    </li>
                  ))}
                </ul>
                {result.total > result.patients.length && <p className="mt-2 text-xs text-slate-600">Showing the first {result.patients.length} patients.</p>}
              </div>}
        </DialogContent>
      </Dialog>
    </>
  );
}
