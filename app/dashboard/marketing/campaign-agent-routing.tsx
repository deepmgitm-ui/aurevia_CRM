"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  saveCampaignAssignmentRule,
  setCampaignAssignmentRuleActive,
  type CampaignRoute,
} from "@/app/actions/campaign-assignment";

type Agent = { id: string; name: string };

export function CampaignAgentRouting({ campaign, agents, route, canEdit }: {
  campaign: { id: string; name: string };
  agents: Agent[];
  route: CampaignRoute | undefined;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState(route?.targetProfileIds.filter((id) => agents.some((agent) => agent.id === id)) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const hasSavedAgents = Boolean(route?.targetProfileIds.length);
  const automatic = route?.isActive && route.assignmentMode === "round_robin";
  const summary = automatic
    ? (route.targetNames.length > 1 ? "Active · Round-robin" : "Active · Single agent")
    : route?.isActive ? "Manual assignment" : route ? "Paused" : "Not configured";
  const label = "campaign-agent-routing";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || busy || selected.length === 0 || selected.length > 20) return;
    setBusy(true);
    setError("");
    try {
      const result = await saveCampaignAssignmentRule({
        id: route?.id,
        campaignId: campaign.id,
        campaignName: campaign.name,
        targetProfileIds: selected,
        assignmentMode: "round_robin",
      });
      if (!result.success) setError(result.error);
      else router.refresh();
    } catch {
      setError("Could not save campaign assignment. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle() {
    if (!canEdit || !route || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await setCampaignAssignmentRuleActive(route.id, !route.isActive);
      if (!result.success) setError(result.error);
      else router.refresh();
    } catch {
      setError("Could not update campaign assignment. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={label} className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={label} className="font-semibold">Campaign assignment</h2>
        <span role="status" className="rounded-full border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700">{summary}</span>
      </div>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
        {hasSavedAgents ? `Saved agents: ${route?.targetNames.join(", ")}` : "No agents have been assigned to this campaign yet."}
      </p>
      {canEdit && (
        <form onSubmit={save} className="mt-4 space-y-4">
          <p id="campaign-agent-help" className="text-sm text-slate-600 dark:text-slate-300">
            One agent gets every new lead from this campaign. Select more than one and agents take turns, one owner per lead. Existing leads stay unchanged.
          </p>
          <fieldset disabled={busy} aria-describedby="campaign-agent-help" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <legend className="mb-2 text-sm font-medium">Agents for this campaign</legend>
            {agents.length === 0 && <p className="text-sm">No eligible agents found.</p>}
            {agents.map((agent) => (
              <label key={agent.id} className="flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                <input type="checkbox" checked={selected.includes(agent.id)}
                  onChange={() => setSelected((current) => current.includes(agent.id)
                    ? current.filter((id) => id !== agent.id)
                    : current.length < 20 ? [...current, agent.id] : current)}
                  disabled={!selected.includes(agent.id) && selected.length >= 20} />
                {agent.name}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button disabled={busy || selected.length === 0} type="submit" className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
              {busy ? "Working…" : "Save assignment"}
            </button>
            {route?.assignmentMode === "round_robin" && <button type="button" disabled={busy}
              onClick={() => void toggle()} className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700">
              {route.isActive ? "Pause auto-assignment" : "Resume auto-assignment"}
            </button>}
          </div>
          {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        </form>
      )}
    </section>
  );
}
