"use server";

import { revalidatePath } from "next/cache";
import { getLeadsPage, getViewer } from "@/app/actions/leads";
import { clinicDate } from "@/lib/attendance";
import { isWorkDate } from "@/lib/daily-work";
import { createClient } from "@/lib/supabase/server";
import { REPEAT_VISIT_TYPES, shouldSyncLeadStatus, validateCalendarEntry, type CalendarEntryInput, type RepeatVisitType } from "@/lib/calendar-entry";
import type { CalendarResult } from "./actions";

export interface CalendarEditorLead {
  id: string; name: string; phone: string | null; city: string; remarks: string;
  status: string; assigned_to: string | null; updated_at: string;
  opd_booked_date?: string | null; opd_done_date?: string | null; ipd_done_date?: string | null;
}

async function calendarAdmin() {
  const result = await getViewer();
  return result.success && ["admin", "manager"].includes(result.data?.role ?? "") ? result.data : null;
}

export async function getCalendarEditorSetup(): Promise<{ canEdit: boolean; agents: string[] }> {
  if (!await calendarAdmin()) return { canEdit: false, agents: [] };
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("name").order("name");
  return { canEdit: true, agents: (data ?? []).map((row) => row.name?.trim()).filter((name): name is string => Boolean(name)) };
}

export async function searchCalendarLeads(search: string): Promise<CalendarResult<CalendarEditorLead[]>> {
  if (!await calendarAdmin()) return { success: false, error: "Only admins and managers can edit calendar appointments." };
  if (typeof search !== "string" || search.trim().length < 2) return { success: false, error: "Enter at least two characters to search." };
  const result = await getLeadsPage(1, 20, search.trim().slice(0, 120));
  if (!result.success) return { success: false, error: result.error };
  return { success: true, data: result.data.leads.map(({ id, name, phone, city, remarks, status, assigned_to, updated_at, opd_booked_date, opd_done_date, ipd_done_date }) => ({ id, name, phone, city, remarks, status, assigned_to, updated_at, opd_booked_date, opd_done_date, ipd_done_date })) };
}

export async function getCalendarEditorLead(id: string): Promise<CalendarResult<CalendarEditorLead>> {
  if (!await calendarAdmin()) return { success: false, error: "Only admins and managers can edit calendar appointments." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("leads")
    .select("id,name,phone,city,remarks,status,assigned_to,updated_at,opd_booked_date,opd_done_date,ipd_done_date").eq("id", id).single();
  return error || !data ? { success: false, error: "Patient could not be loaded. Please search again." } : { success: true, data: data as CalendarEditorLead };
}

export async function saveCalendarEntry(input: CalendarEntryInput): Promise<CalendarResult<{id:string;appointmentId:string;warning?:string}>> {
 try {
  if(!await calendarAdmin()) return {success:false,error:"Only admins and managers can edit calendar appointments."};
  const validation=validateCalendarEntry(input);if(validation)return {success:false,error:validation};
  const supabase = await createClient();
  const { data, error } = input.additionalVisit
    ? await supabase.rpc("crm_save_additional_appointment", { p: {
        leadId: input.leadId, appointmentId: input.appointmentId, requestId: input.requestId,
        expectedAppointmentUpdatedAt: input.expectedAppointmentUpdatedAt,
        kind: input.kind, date: input.date, appointmentStatus: input.appointmentStatus,
        time: input.time, appointmentNotes: input.appointmentNotes,
      } })
    : await supabase.rpc("crm_save_calendar_entry", { p: {
        ...input, updateStatus: input.mode === "existing" ? shouldSyncLeadStatus(input.appointmentStatus) : input.updateStatus,
      } });
  if(error)return {success:false,error:error.message};
  revalidatePath("/dashboard","layout");return {success:true,data};
 }catch{return {success:false,error:"Appointment could not be saved. Please retry."};}
}


export async function bookRepeatVisit(input: {
  leadId: string; visitType: RepeatVisitType; date: string; requestId: string;
}): Promise<CalendarResult<null>> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!input || !uuid.test(input.leadId) || !uuid.test(input.requestId) ||
      !isWorkDate(input.date)) {
    return { success: false, error: "Choose a valid appointment date." };
  }
  if (typeof input.visitType !== "string" || !Object.hasOwn(REPEAT_VISIT_TYPES, input.visitType)) {
    return { success: false, error: "Choose an appointment type." };
  }
  const visit = REPEAT_VISIT_TYPES[input.visitType];
  const futureCompletion = "An appointment marked Done must be today or earlier (IST).";
  if (visit.status === "completed" && input.date > clinicDate()) {
    return { success: false, error: futureCompletion };
  }
  try {
    const supabase = await createClient();
    // The invoker RPC checks the signed-in role and assigned lead, including
    // when this action is called directly rather than through the Leads UI.
    const { error } = await supabase.rpc("crm_save_additional_appointment", { p: {
      leadId: input.leadId, requestId: input.requestId, kind: visit.kind,
      date: input.date, appointmentStatus: visit.status,
    } });
    if (error) {
      if (/future appointment cannot be completed/i.test(error.message)) return { success: false, error: futureCompletion };
      return { success: false, error: /patient unavailable/i.test(error.message)
        ? "This lead is no longer available to you."
        : "Could not save the date. Check your access and try again." };
    }
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard");
    return { success: true, data: null };
  } catch { return { success: false, error: "Could not confirm the save. Please try again." }; }
}
