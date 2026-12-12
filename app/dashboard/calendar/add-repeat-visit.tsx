"use client";

import { useRef, useState } from "react";
import { AppointmentDatePicker } from "./appointment-date-picker";
import { bookRepeatVisit } from "./entry-actions";

export function AddRepeatVisit({ leadId, kind, disabled = false }: {
  leadId: string;
  kind: "opdBooked" | "ipdDone";
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const request = useRef<string | null>(null);
  const lock = useRef(false);
  const visitType = kind === "ipdDone" ? "IPD" : "OPD";

  async function save() {
    if (!date || disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await bookRepeatVisit({ leadId, kind, date, requestId: (request.current ??= crypto.randomUUID()) });
      if (!result.success) { setError(result.error); return; }
      setSaved(`${visitType} saved for ${date.split("-").reverse().join("/")}. See Calendar for both dates.`);
      request.current = null;
      setDate("");
      setOpen(false);
    } catch {
      setError("Could not confirm the save. Please try again.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mt-1 space-y-1" onClick={(event) => event.stopPropagation()}>
      {open ? (
        <>
          <AppointmentDatePicker value={date} label={`Additional ${visitType} date`}
            disabled={busy || disabled} onChange={(value) => {
              if (value !== date) request.current = null;
              setDate(value);
              setError("");
            }} />
          <div className="flex flex-wrap gap-2 text-xs">
            <button type="button" disabled={busy || disabled || !date} onClick={() => void save()}
              className="rounded-md bg-blue-700 px-2 py-1 text-white disabled:opacity-50">
              {busy ? "Saving…" : "Save date"}
            </button>
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setError(""); }}
              className="rounded-md px-1.5 py-1 text-slate-600">Cancel</button>
          </div>
        </>
      ) : (
        <button type="button" disabled={disabled} onClick={() => { setOpen(true); setSaved(""); }}
          className="rounded px-1 py-0.5 text-xs font-medium text-blue-700 hover:underline disabled:opacity-50">
          + Add another {visitType} date
        </button>
      )}
      {error && <p role="alert" className="whitespace-normal text-xs text-red-700">{error}</p>}
      {saved && <p role="status" className="whitespace-normal text-xs text-emerald-700">{saved}</p>}
    </div>
  );
}
