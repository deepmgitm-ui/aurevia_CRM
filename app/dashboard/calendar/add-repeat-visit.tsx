"use client";

import { useRef, useState } from "react";
import { REPEAT_VISIT_TYPES, type RepeatVisitType } from "@/lib/calendar-entry";
import { AppointmentDatePicker } from "./appointment-date-picker";
import { bookRepeatVisit } from "./entry-actions";

export function AddRepeatVisit({ leadId, initialType, disabled = false }: {
  leadId: string;
  initialType: RepeatVisitType;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [visitType, setVisitType] = useState<RepeatVisitType>(initialType);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const request = useRef<string | null>(null);
  const lock = useRef(false);
  const visit = REPEAT_VISIT_TYPES[visitType];

  async function save() {
    if (!date || disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await bookRepeatVisit({ leadId, visitType, date, requestId: (request.current ??= crypto.randomUUID()) });
      if (!result.success) { setError(result.error); return; }
      setSaved(`${visit.label} saved for ${date.split("-").reverse().join("/")}. See Calendar for both dates.`);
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
          <label className="block text-xs font-medium text-slate-700">
            Appointment type
            <select value={visitType} disabled={busy || disabled}
              onChange={(event) => {
                request.current = null;
                setVisitType(event.target.value as RepeatVisitType);
                setError("");
              }}
              className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600">
              {Object.entries(REPEAT_VISIT_TYPES).map(([value, option]) =>
                <option key={value} value={value}>{option.label}</option>
              )}
            </select>
          </label>
          <AppointmentDatePicker value={date} label="Additional appointment date"
            hint={visit.status === "completed" ? "Done appointments must be today or earlier (IST)." : undefined}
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
          + Add another date
        </button>
      )}
      {error && <p role="alert" className="whitespace-normal text-xs text-red-700">{error}</p>}
      {saved && <p role="status" className="whitespace-normal text-xs text-emerald-700">{saved}</p>}
    </div>
  );
}
