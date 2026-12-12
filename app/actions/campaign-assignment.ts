"use server";

import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { fetchConnectedMetaCampaigns } from "@/lib/meta-integration";

type AssignmentMode = "round_robin" | "manual";

export type CampaignOption = { id: string | null; name: string; status?: string | null };
export type CampaignRoute = {
  id: string;
  campaignId: string | null;
  campaignName: string;
  formId: string | null;
  targetProfileIds: string[];
  targetNames: string[];
  assignmentMode: AssignmentMode;
  isActive: boolean;
  updatedAt: string;
};

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanText(value: unknown, limit: number): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, limit) : "";
}

async function getTeamViewer() {
  const supabase = await createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) return { supabase, user: null, role: null, error: "Sign in to manage campaign routing." };
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (profileError || !profile || !["admin", "manager"].includes(profile.role)) {
    return { supabase, user: null, role: null, error: "Campaign routing is available to admins and managers." };
  }
  return { supabase, user, role: profile.role, error: null };
}

export async function getCampaignAssignmentSetup(includeLiveCampaigns = true): Promise<ActionResult<{
  role: "admin" | "manager";
  employees: { id: string; name: string }[];
  campaigns: CampaignOption[];
  routes: CampaignRoute[];
  metaConnected: boolean;
  metaCampaignError: string | null;
}>> {
  try {
    const viewer = await getTeamViewer();
    if (viewer.error || !viewer.user || !viewer.role) return { success: false, error: viewer.error ?? "Sign in to continue." };

    const [employeeResult, routeResult] = await Promise.all([
      viewer.supabase.from("profiles").select("id, name").eq("role", "employee").order("name"),
      viewer.supabase
        .from("crm_campaign_assignment_rules")
        .select("id, campaign_id, campaign_name, form_id, target_profile_ids, assignment_mode, is_active, updated_at")
        .order("updated_at", { ascending: false }),
    ]);
    if (employeeResult.error || routeResult.error) {
      return { success: false, error: "Campaign routing could not be loaded. Refresh to try again." };
    }

    const liveCampaigns = includeLiveCampaigns
      ? await fetchConnectedMetaCampaigns()
      : { campaigns: [], connected: false, error: null };
    const metaCampaignError = liveCampaigns.error;

    const employees = (employeeResult.data ?? []).map((row) => ({ id: row.id, name: row.name }));
    const employeeNames = new Map(employees.map((employee) => [employee.id, employee.name]));
    const routes = (routeResult.data ?? []).map((row) => {
      const targetProfileIds = Array.isArray(row.target_profile_ids)
        ? row.target_profile_ids.filter((id): id is string => typeof id === "string")
        : [];
      return {
        id: row.id,
        campaignId: row.campaign_id,
        campaignName: row.campaign_name,
        formId: row.form_id,
        targetProfileIds,
        targetNames: targetProfileIds.map((id) => employeeNames.get(id) ?? "Team member unavailable"),
        assignmentMode: row.assignment_mode as AssignmentMode,
        isActive: row.is_active,
        updatedAt: row.updated_at,
      };
    });

    const campaignsByKey = new Map<string, CampaignOption>();
    for (const campaign of liveCampaigns.campaigns) {
      campaignsByKey.set(`id:${campaign.id}`, { id: campaign.id, name: campaign.name, status: campaign.status });
    }

    return {
      success: true,
      data: {
        role: viewer.role as "admin" | "manager",
        employees,
        campaigns: [...campaignsByKey.values()].sort((a, b) => a.name.localeCompare(b.name)),
        routes,
        metaConnected: liveCampaigns.connected,
        metaCampaignError,
      },
    };
  } catch {
    return { success: false, error: "Campaign routing could not be loaded. Refresh to try again." };
  }
}

export async function saveCampaignAssignmentRule(input: {
  id?: string;
  campaignId?: string;
  campaignName: string;
  formId?: string;
  targetProfileIds: string[];
  assignmentMode: AssignmentMode;
}): Promise<ActionResult<{ id: string }>> {
  const campaignName = cleanText(input?.campaignName, 160);
  const campaignId = cleanText(input?.campaignId, 200) || null;
  const formId = cleanText(input?.formId, 200) || null;
  const targetProfileIds = Array.isArray(input?.targetProfileIds)
    ? [...new Set(input.targetProfileIds.filter((id) => typeof id === "string" && UUID_PATTERN.test(id)))]
    : [];
  const assignmentMode = input?.assignmentMode;
  if (!campaignName || (input.id && !UUID_PATTERN.test(input.id))) {
    return { success: false, error: "Choose a campaign and try again." };
  }
  if (input.campaignId && !campaignId) return { success: false, error: "Campaign ID must be 200 characters or fewer." };
  if (input.formId && !formId) return { success: false, error: "Form ID must be 200 characters or fewer." };
  if (targetProfileIds.length < 1 || targetProfileIds.length > 20 || !["round_robin", "manual"].includes(assignmentMode)) {
    return { success: false, error: "Choose 1–20 agents and a valid assignment method." };
  }

  try {
    const viewer = await getTeamViewer();
    if (viewer.error || !viewer.user || !["admin", "manager"].includes(viewer.role ?? "")) {
      return { success: false, error: "Only admins and managers can change campaign routing." };
    }

    const { data: targets, error: targetError } = await viewer.supabase
      .from("profiles")
      .select("id")
      .eq("role", "employee")
      .in("id", targetProfileIds);
    if (targetError || (targets ?? []).length !== targetProfileIds.length) {
      return { success: false, error: "One or more selected agents are no longer available." };
    }

    const nameKey = campaignName.toLowerCase();
    if (input.id) {
      const { data: previous, error: previousError } = await viewer.supabase
        .from("crm_campaign_assignment_rules")
        .select("target_profile_ids")
        .eq("id", input.id)
        .single();
      if (previousError || !previous) return { success: false, error: "This campaign route no longer exists. Refresh and try again." };
      const previousIds = Array.isArray(previous.target_profile_ids) ? previous.target_profile_ids : [];
      const membershipChanged = previousIds.length !== targetProfileIds.length ||
        previousIds.some((id) => !targetProfileIds.includes(id));
      // An arriving lead can advance the turn after our read. A routine save
      // must not overwrite that turn, or undo a concurrent pause/resume.
      const { error } = await viewer.supabase
        .from("crm_campaign_assignment_rules")
        .update({
          campaign_id: campaignId,
          campaign_name: campaignName,
          campaign_name_key: nameKey,
          form_id: formId,
          ...(membershipChanged ? { target_profile_ids: targetProfileIds, next_target_index: 0 } : {}),
          assignment_mode: assignmentMode,
          updated_at: new Date().toISOString(),
        })
        .eq("id", input.id);
      if (error) return { success: false, error: /unique/i.test(error.message) ? "A route already exists for this campaign." : "Campaign routing could not be saved." };
      revalidatePath("/dashboard/marketing");
      return { success: true, data: { id: input.id } };
    }

    const { data: created, error } = await viewer.supabase
      .from("crm_campaign_assignment_rules")
      .insert({
        campaign_id: campaignId,
        campaign_name: campaignName,
        campaign_name_key: nameKey,
        form_id: formId,
        target_profile_ids: targetProfileIds,
        assignment_mode: assignmentMode,
        created_by: viewer.user.id,
      })
      .select("id")
      .single();
    if (error || !created) return { success: false, error: /unique/i.test(error?.message ?? "") ? "A route already exists for this campaign." : "Campaign routing could not be saved." };
    revalidatePath("/dashboard/marketing");
    return { success: true, data: { id: created.id } };
  } catch {
    return { success: false, error: "Campaign routing could not be saved." };
  }
}

export async function setCampaignAssignmentRuleActive(id: string, isActive: boolean): Promise<ActionResult<null>> {
  if (!UUID_PATTERN.test(id) || typeof isActive !== "boolean") {
    return { success: false, error: "Choose a valid campaign route." };
  }
  try {
    const viewer = await getTeamViewer();
    if (viewer.error || !viewer.user || !["admin", "manager"].includes(viewer.role ?? "")) {
      return { success: false, error: "Only admins and managers can change campaign routing." };
    }
    const { error } = await viewer.supabase
      .from("crm_campaign_assignment_rules")
      .update({ is_active: isActive, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) return { success: false, error: "Campaign routing could not be updated." };
    revalidatePath("/dashboard/marketing");
    return { success: true, data: null };
  } catch {
    return { success: false, error: "Campaign routing could not be updated." };
  }
}

export async function clearCampaignAssignmentRule(id: string, campaignId: string): Promise<ActionResult<null>> {
  if (!UUID_PATTERN.test(id) || typeof campaignId !== "string" || !/^\d{5,32}$/.test(campaignId)) {
    return { success: false, error: "Choose a valid campaign assignment." };
  }

  try {
    const viewer = await getTeamViewer();
    if (viewer.error || !viewer.user || viewer.role !== "admin") {
      return { success: false, error: "Only admins can clear campaign assignments." };
    }

    const { data: rule, error: ruleError } = await viewer.supabase
      .from("crm_campaign_assignment_rules")
      .select("campaign_name_key")
      .eq("id", id)
      .eq("campaign_id", campaignId)
      .is("form_id", null)
      .maybeSingle();
    if (ruleError || !rule) return { success: false, error: "This campaign assignment has changed. Refresh and try again." };

    const { data: fallback, error: fallbackError } = await viewer.supabase
      .from("crm_campaign_assignment_rules")
      .select("id")
      .is("campaign_id", null)
      .eq("campaign_name_key", rule.campaign_name_key)
      .eq("is_active", true)
      .limit(1);
    if (fallbackError) return { success: false, error: "Could not check for another campaign rule. Try again." };
    if (fallback?.length) {
      return { success: false, error: "An older rule also matches this campaign name. Pause or remove it before clearing this assignment." };
    }

    const { data: removed, error } = await viewer.supabase
      .from("crm_campaign_assignment_rules")
      .delete()
      .eq("id", id)
      .eq("campaign_id", campaignId)
      .is("form_id", null)
      .select("id")
      .maybeSingle();
    if (error || !removed) return { success: false, error: "Campaign assignment could not be cleared. Refresh and try again." };

    revalidatePath("/dashboard/marketing");
    return { success: true, data: null };
  } catch {
    return { success: false, error: "Campaign assignment could not be cleared. Try again." };
  }
}
