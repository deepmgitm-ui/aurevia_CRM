"use client";

import Link from "next/link";
import { useState } from "react";
import { Search, UserPlus, Users } from "lucide-react";

import type { TeamStats } from "@/app/actions/leads";
import { Card, CardContent } from "@/components/ui/card";

import { SmartAssignmentBanner } from "./smart-assignment";
import { TeamOverview } from "./team-overview";

type AssignmentTab = "unassigned" | "assigned";

export function LeadAssignmentTabs({ team }: { team: TeamStats }) {
  const [activeTab, setActiveTab] = useState<AssignmentTab>(
    "assigned",
  );
  const [agentQuery, setAgentQuery] = useState("");
  const assigned = Math.max(0, team.total - team.unassigned);
  const agentSearch = agentQuery.trim().toLocaleLowerCase();
  const visibleAgents = agentSearch
    ? team.employees.filter((employee) => employee.name.toLocaleLowerCase().includes(agentSearch))
    : team.employees;

  return (
    <section className="space-y-4" aria-label="Lead assignment overview">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-slate-950">Lead assignments</h2>
        <p className="text-sm text-slate-500">
          Check how many leads are still unassigned and how many each team member owns.
        </p>
      </div>

      <div
        className="crm-glass-segmented"
        data-segment={activeTab === "unassigned" ? "first" : "last"}
        role="tablist"
        aria-label="Lead assignment status"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "unassigned" : event.key === "End" ? "assigned" :
            activeTab === "assigned" ? "unassigned" : "assigned";
          setActiveTab(next);
          event.currentTarget.querySelector<HTMLButtonElement>(`#${next}-leads-tab`)?.focus();
        }}
      >
        <button
          id="unassigned-leads-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === "unassigned"}
          aria-controls="unassigned-leads-panel"
          onClick={() => setActiveTab("unassigned")}
          tabIndex={activeTab === "unassigned" ? 0 : -1}
          className={`crm-press crm-glass-segment flex min-h-11 flex-wrap items-center justify-center gap-1 rounded-full px-1.5 py-2 text-sm font-semibold transition-colors sm:gap-2 sm:px-3 ${
            activeTab === "unassigned"
              ? "text-amber-900"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          <UserPlus className="size-4" aria-hidden="true" />
          Unassigned
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs tabular-nums text-amber-900">
            {team.unassigned.toLocaleString()}
          </span>
        </button>
        <button
          id="assigned-leads-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === "assigned"}
          aria-controls="assigned-leads-panel"
          onClick={() => setActiveTab("assigned")}
          tabIndex={activeTab === "assigned" ? 0 : -1}
          className={`crm-press crm-glass-segment flex min-h-11 flex-wrap items-center justify-center gap-1 rounded-full px-1.5 py-2 text-sm font-semibold transition-colors sm:gap-2 sm:px-3 ${
            activeTab === "assigned"
              ? "text-blue-900"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          <Users className="size-4" aria-hidden="true" />
          Assigned
          <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs tabular-nums text-blue-900">
            {assigned.toLocaleString()}
          </span>
        </button>
      </div>

      <div
        id="unassigned-leads-panel"
        role="tabpanel"
        aria-labelledby="unassigned-leads-tab"
        hidden={activeTab !== "unassigned"}
        className="space-y-3"
      >
        <Card className="border-amber-200 bg-amber-50/70 shadow-sm">
          <CardContent className="flex flex-col gap-1 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-medium text-amber-900">Leads left to assign</p>
              <Link href="/dashboard/leads?assignmentStatus=unassigned#lead-list" aria-label={`View ${team.unassigned.toLocaleString()} unassigned leads`} className="block rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-800">
              <p className="text-3xl font-semibold tracking-tight text-amber-950 tabular-nums">
                {team.unassigned.toLocaleString()}
              </p>
              </Link>
            </div>
            <p className="max-w-md text-xs text-amber-800">
              Includes leads without a matching team member assignment. Assign them to make follow-up ownership clear.
            </p>
          </CardContent>
        </Card>
        {team.unassigned > 0 ? (
          <SmartAssignmentBanner
            unassigned={team.unassigned}
            employees={team.employees.map(({ id, name }) => ({ id, name }))}
          />
        ) : (
          <p className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
            All leads are assigned.
          </p>
        )}
      </div>
      <div
        id="assigned-leads-panel"
        role="tabpanel"
        aria-labelledby="assigned-leads-tab"
        hidden={activeTab !== "assigned"}
        className="space-y-4"
      >
        <Card className="border-blue-200 bg-blue-50/70 shadow-sm">
          <CardContent className="flex items-center justify-between gap-3 p-4">
            <div>
              <p className="text-sm font-medium text-blue-900">Assigned leads</p>
              <Link href="/dashboard/leads?assignmentStatus=assigned#lead-list" aria-label={`View ${assigned.toLocaleString()} assigned leads`} className="block rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-800">
              <p className="text-3xl font-semibold tracking-tight text-blue-950 tabular-nums">
                {assigned.toLocaleString()}
              </p>
              </Link>
            </div>
            <p className="text-right text-xs text-blue-800">
              Across {team.employees.length.toLocaleString()} team member
              {team.employees.length === 1 ? "" : "s"}
            </p>
          </CardContent>
        </Card>
        {team.employees.length > 1 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label className="relative block w-full sm:max-w-xs">
              <span className="sr-only">Find an agent by name</span>
              <Search className="pointer-events-none absolute left-3 top-3 size-4 text-slate-500" aria-hidden="true" />
              <input
                type="search"
                value={agentQuery}
                onChange={(event) => setAgentQuery(event.target.value)}
                placeholder="Find an agent…"
                className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-950 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </label>
            {agentSearch && (
              <span role="status" className="text-xs text-slate-600">
                {visibleAgents.length} of {team.employees.length} agents
              </span>
            )}
          </div>
        )}
        {agentSearch && visibleAgents.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
            No agents match this name. Try a different search.
          </p>
        ) : (
          <TeamOverview team={agentSearch ? { ...team, employees: visibleAgents } : team} />
        )}
      </div>
    </section>
  );
}
