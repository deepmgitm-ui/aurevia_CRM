"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getViewer } from "@/app/actions/leads";
import { enableAureviaMetaLeads } from "@/lib/meta-integration";

export async function connectAureviaMeta() {
  const viewer = await getViewer();
  if (!viewer.success || viewer.data?.role !== "admin") redirect("/dashboard/marketing");
  let result = "connected";
  try {
    await enableAureviaMetaLeads();
  } catch {
    result = "error";
  }
  revalidatePath("/dashboard/marketing");
  redirect(`/dashboard/marketing?meta=${result}`);
}
