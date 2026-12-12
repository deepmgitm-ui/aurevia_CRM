"use server";

import { createClient } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getSharedContactCounts(leadIds: string[]): Promise<Record<string, number> | null> {
  if (!Array.isArray(leadIds) || leadIds.length > 75 || leadIds.some((id) => typeof id !== "string" || !UUID.test(id))) return null;
  if (!leadIds.length) return {};
  const supabase = await createClient();
  // Both RPCs use the caller's session and check team role and lead visibility in SQL.
  const { data, error } = await supabase.rpc("crm_shared_contact_counts", { p_lead_ids: leadIds });
  if (error || !Array.isArray(data)) return null;
  return Object.fromEntries(data.map((row) => [row.lead_id, Number(row.patient_count)]));
}

export type SharedContactPatient = { lead_id: string; lead_number: number | null; patient_name: string };
export async function getSharedContactPatients(leadId: string): Promise<{ patients: SharedContactPatient[]; total: number } | null> {
  if (typeof leadId !== "string" || !UUID.test(leadId)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("crm_shared_contact_patients", { p_lead_id: leadId });
  if (error || !Array.isArray(data) || !data.length) return null;
  return { patients: data as SharedContactPatient[], total: Number(data[0].patient_count) };
}
