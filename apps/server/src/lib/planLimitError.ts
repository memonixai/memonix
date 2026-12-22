// Plan-limit error shared by core and the hosted cloud (MNX-083). Core code catches it; only the
// cloud plan-limit checks throw it (see edition.ts).
import type { PlanId, PlanLimitErrorPayload, PlanLimitResource } from "@memonix/shared";
import { config } from "../config.js";

export interface PlanLimitErrorDetails {
  resource: PlanLimitResource;
  planId: PlanId;
  planName: string;
  limit: number;
  used: number;
  upgradeUrl?: string;
  message?: string;
}

const RESOURCE_LABELS: Record<PlanLimitResource, { singular: string; plural: string; unit?: string }> = {
  groups_created: { singular: "group", plural: "groups" },
  members_per_group: { singular: "member per group", plural: "members per group" },
  projects: { singular: "project", plural: "projects" },
  skills: { singular: "skill", plural: "skills" },
  memories: { singular: "memory", plural: "memories" },
  rag_docs: { singular: "RAG document", plural: "RAG documents" },
  rag_storage_bytes: { singular: "RAG storage", plural: "RAG storage", unit: "bytes" },
  script_tools: { singular: "registered tool", plural: "registered tools" },
  agent_tokens: { singular: "agent token", plural: "agent tokens" },
  workspaces: { singular: "workspace", plural: "workspaces" },
  workspace_seats: { singular: "workspace seat", plural: "workspace seats" },
  mcp_calls_per_month: { singular: "monthly MCP call", plural: "monthly MCP calls" },
  script_runs_per_month: { singular: "monthly script tool run", plural: "monthly script tool runs" },
};

export function getUpgradeUrl(): string {
  const origin = config.appOrigin.replace(/\/+$/, "");
  return `${origin}/#pricing`;
}

/** In-app Workspace billing card (seat stepper), for seat-limit errors. */
export function getWorkspaceBillingUrl(): string {
  const origin = config.appOrigin.replace(/\/+$/, "");
  return `${origin}/app?tab=workspace#workspace-billing`;
}

function formatLimitNumber(resource: PlanLimitResource, value: number): string {
  if (resource === "rag_storage_bytes") {
    const mb = value / (1024 * 1024);
    if (mb >= 1024) {
      return `${(mb / 1024).toFixed(1)} GB`;
    }
    return `${Math.round(mb)} MB`;
  }
  return value.toLocaleString("en-US");
}

function buildDefaultMessage(details: PlanLimitErrorDetails, upgradeUrl: string): string {
  const label = RESOURCE_LABELS[details.resource];
  const limitStr = formatLimitNumber(details.resource, details.limit);
  const usedStr = formatLimitNumber(details.resource, details.used);

  if (details.resource === "rag_storage_bytes") {
    return `${details.planName} plan limit reached: ${label.plural} is capped at ${limitStr} (${usedStr} used). Upgrade your plan at ${upgradeUrl} to add more.`;
  }
  if (details.resource === "members_per_group") {
    return `Group limit reached: the group creator's ${details.planName} plan allows up to ${limitStr} ${label.plural} (${usedStr} used). Upgrade at ${upgradeUrl} to add more members.`;
  }
  if (details.resource === "workspace_seats") {
    return `${details.planName} plan limit reached: this workspace allows up to ${limitStr} ${details.limit === 1 ? label.singular : label.plural} (${usedStr} used). Upgrade or add seats at ${upgradeUrl}.`;
  }
  if (details.resource === "mcp_calls_per_month") {
    return `${details.planName} plan limit reached: ${limitStr} ${label.plural} per month (${usedStr} used this month). Upgrade your plan at ${upgradeUrl} to continue writing.`;
  }
  if (details.resource === "script_runs_per_month") {
    return `${details.planName} plan limit reached: ${limitStr} ${label.plural} per month (${usedStr} used this month). Upgrade your plan at ${upgradeUrl} to run more script tools.`;
  }

  return `${details.planName} plan limit reached: up to ${limitStr} ${details.limit === 1 ? label.singular : label.plural} allowed (${usedStr} used). Upgrade your plan at ${upgradeUrl} to create more.`;
}

export class PlanLimitError extends Error {
  readonly status = 402 as const;
  readonly code = "PLAN_LIMIT_EXCEEDED" as const;
  readonly resource: PlanLimitResource;
  readonly planId: PlanId;
  readonly planName: string;
  readonly limit: number;
  readonly used: number;
  readonly upgradeUrl: string;

  constructor(details: PlanLimitErrorDetails) {
    const upgradeUrl = details.upgradeUrl ?? getUpgradeUrl();
    const message = details.message ?? buildDefaultMessage(details, upgradeUrl);
    super(message);
    this.name = "PlanLimitError";
    this.resource = details.resource;
    this.planId = details.planId;
    this.planName = details.planName;
    this.limit = details.limit;
    this.used = details.used;
    this.upgradeUrl = upgradeUrl;
  }

  toRestBody(): PlanLimitErrorPayload {
    return {
      error: this.message,
      code: this.code,
      resource: this.resource,
      plan: this.planId,
      limit: this.limit,
      used: this.used,
      upgradeUrl: this.upgradeUrl,
    };
  }

  /**
   * Plain-text error returned to MCP coding agents when a write hits a plan limit.
   * Tells the agent clearly that the user must upgrade while reassuring that reads still work.
   */
  toMcpMessage(): string {
    return [
      `Plan limit exceeded (${this.planName} plan): ${this.message}`,
      `Please let the user know they need to upgrade their Memonix AI plan at ${this.upgradeUrl} to continue creating or writing data. Existing data and all read/search tools continue to work normally.`,
    ].join(" ");
  }
}
