import type { InviteWhoCanInvite, UserPrincipal, WorkspaceInvitePolicy } from "@memonix/shared";
import { z } from "zod";
import type { DbClient } from "../db/client.js";
import { normalizeEmail } from "../lib/auth.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { AccessError, resolveWorkspaceId } from "./scope.js";
import { requireAdministeredWorkspace } from "./workspaces.js";

const DOMAIN_REGEX =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const EMAIL_SCHEMA = z.string().email();

export const DEFAULT_INVITE_POLICY: WorkspaceInvitePolicy = {
  allowedDomains: [],
  allowedEmails: [],
  whoCanInvite: "admins_only",
  requireApproval: false,
  autoJoinVerifiedDomains: false,
};

interface WorkspacePolicyRow {
  id: string;
  org_id: string;
  allowed_domains: string[] | null;
  allowed_emails: string[] | null;
  who_can_invite: InviteWhoCanInvite | null;
  require_invite_approval: boolean | null;
  auto_join_verified_domains: boolean | null;
}

function toPolicy(row: WorkspacePolicyRow): WorkspaceInvitePolicy {
  return {
    allowedDomains: Array.isArray(row.allowed_domains) ? row.allowed_domains : [],
    allowedEmails: Array.isArray(row.allowed_emails) ? row.allowed_emails : [],
    whoCanInvite: row.who_can_invite === "members" ? "members" : "admins_only",
    requireApproval: Boolean(row.require_invite_approval),
    autoJoinVerifiedDomains: Boolean(row.auto_join_verified_domains),
  };
}

export function normalizeAllowedDomain(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/^@+/, "");
  if (!cleaned || cleaned.length > 253 || !DOMAIN_REGEX.test(cleaned)) {
    throw new AccessError(`Invalid email domain: "${raw}"`, 400);
  }
  return cleaned;
}

export function normalizeAllowedEmail(raw: string): string {
  const cleaned = normalizeEmail(raw);
  if (!EMAIL_SCHEMA.safeParse(cleaned).success) {
    throw new AccessError(`Invalid email address: "${raw}"`, 400);
  }
  return cleaned;
}

export function extractEmailDomain(email: string): string {
  const normalized = normalizeEmail(email);
  const atIdx = normalized.lastIndexOf("@");
  if (atIdx === -1) return "";
  return normalized.slice(atIdx + 1);
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/**
 * Evaluates whether an email address is permitted by a workspace's invite policy.
 * - If both allowedDomains and allowedEmails are empty, any address is allowed.
 * - Otherwise, the email must match either an allowed domain or an allowed email.
 */
export function checkEmailAgainstInvitePolicy(
  policy: WorkspaceInvitePolicy,
  email: string,
): { allowed: true } | { allowed: false; reason: string } {
  const normalized = normalizeEmail(email);
  const domain = extractEmailDomain(normalized);

  if (policy.allowedDomains.length === 0 && policy.allowedEmails.length === 0) {
    return { allowed: true };
  }

  if (policy.allowedDomains.includes(domain)) {
    return { allowed: true };
  }

  if (policy.allowedEmails.includes(normalized)) {
    return { allowed: true };
  }

  if (policy.allowedDomains.length > 0 && policy.allowedEmails.length > 0) {
    return {
      allowed: false,
      reason: `Email "${normalized}" is not allowed by this workspace's invite policy. Allowed domains: ${policy.allowedDomains.join(", ")} (or explicitly allowed emails).`,
    };
  }
  if (policy.allowedDomains.length > 0) {
    return {
      allowed: false,
      reason: `Email "${normalized}" is not allowed by this workspace's invite policy. Allowed domains: ${policy.allowedDomains.join(", ")}.`,
    };
  }
  return {
    allowed: false,
    reason: `Email "${normalized}" is not on this workspace's allowed emails list.`,
  };
}

export async function loadWorkspaceInvitePolicyById(
  db: DbClient,
  workspaceId: string,
): Promise<{ orgId: string; policy: WorkspaceInvitePolicy } | null> {
  const res = await db.query<WorkspacePolicyRow>(
    `SELECT id, org_id, allowed_domains, allowed_emails, who_can_invite,
            require_invite_approval, auto_join_verified_domains
     FROM workspaces
     WHERE id = $1
     LIMIT 1`,
    [workspaceId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { orgId: row.org_id, policy: toPolicy(row) };
}

/**
 * Resolves the workspace that governs a group (team). Uses the team's explicit workspace_id
 * when set, falling back to the organization's earliest workspace for legacy teams.
 */
export async function findTeamGoverningWorkspaceId(
  db: DbClient,
  teamWorkspaceId: string | null | undefined,
  teamOrgId: string,
): Promise<string | null> {
  if (teamWorkspaceId) return teamWorkspaceId;
  const res = await db.query<{ id: string }>(
    `SELECT id FROM workspaces WHERE org_id = $1 ORDER BY created_at ASC, id ASC LIMIT 1`,
    [teamOrgId],
  );
  return res.rows[0]?.id ?? null;
}

/**
 * Reads a workspace's invite policy. Accessible to any member of the workspace.
 */
export async function getWorkspaceInvitePolicy(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
): Promise<WorkspaceInvitePolicy> {
  const workspaceId = await resolveWorkspaceId(
    db,
    principal.orgId,
    workspaceRef,
    principal.workspaceIds,
  );
  if (!workspaceId || !principal.workspaceIds.includes(workspaceId)) {
    throw new AccessError("Workspace not found", 404);
  }
  const loaded = await loadWorkspaceInvitePolicyById(db, workspaceId);
  if (!loaded) throw new AccessError("Workspace not found", 404);
  return loaded.policy;
}

export interface UpdateInvitePolicyInput {
  allowedDomains?: string[];
  allowedEmails?: string[];
  whoCanInvite?: InviteWhoCanInvite;
  requireApproval?: boolean;
  autoJoinVerifiedDomains?: boolean;
}

/**
 * Updates a workspace's invite policy. Restricted to workspace owners and admins,
 * and recorded in the workspace audit log.
 */
export async function updateWorkspaceInvitePolicy(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  input: UpdateInvitePolicyInput,
  audit?: AuditContext,
): Promise<WorkspaceInvitePolicy> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const loaded = await loadWorkspaceInvitePolicyById(db, workspaceId);
  if (!loaded) throw new AccessError("Workspace not found", 404);

  const before = loaded.policy;

  const allowedDomains =
    input.allowedDomains !== undefined
      ? dedupe(input.allowedDomains.map(normalizeAllowedDomain))
      : before.allowedDomains;

  const allowedEmails =
    input.allowedEmails !== undefined
      ? dedupe(input.allowedEmails.map(normalizeAllowedEmail))
      : before.allowedEmails;

  const whoCanInvite: InviteWhoCanInvite =
    input.whoCanInvite !== undefined ? input.whoCanInvite : before.whoCanInvite;

  const requireApproval =
    input.requireApproval !== undefined ? input.requireApproval : before.requireApproval;

  const autoJoinVerifiedDomains =
    input.autoJoinVerifiedDomains !== undefined
      ? input.autoJoinVerifiedDomains
      : before.autoJoinVerifiedDomains;

  if (autoJoinVerifiedDomains && allowedDomains.length === 0) {
    throw new AccessError(
      "Cannot enable verified-domain auto-join without at least one allowed email domain",
      400,
    );
  }

  const res = await db.query<WorkspacePolicyRow>(
    `UPDATE workspaces
     SET allowed_domains = $2::text[],
         allowed_emails = $3::text[],
         who_can_invite = $4,
         require_invite_approval = $5,
         auto_join_verified_domains = $6
     WHERE id = $1
     RETURNING id, org_id, allowed_domains, allowed_emails, who_can_invite,
               require_invite_approval, auto_join_verified_domains`,
    [
      workspaceId,
      allowedDomains,
      allowedEmails,
      whoCanInvite,
      requireApproval,
      autoJoinVerifiedDomains,
    ],
  );

  const after = toPolicy(res.rows[0]!);

  const changedFields: string[] = [];
  if (JSON.stringify(before.allowedDomains) !== JSON.stringify(after.allowedDomains)) {
    changedFields.push("allowedDomains");
  }
  if (JSON.stringify(before.allowedEmails) !== JSON.stringify(after.allowedEmails)) {
    changedFields.push("allowedEmails");
  }
  if (before.whoCanInvite !== after.whoCanInvite) {
    changedFields.push("whoCanInvite");
  }
  if (before.requireApproval !== after.requireApproval) {
    changedFields.push("requireApproval");
  }
  if (before.autoJoinVerifiedDomains !== after.autoJoinVerifiedDomains) {
    changedFields.push("autoJoinVerifiedDomains");
  }

  await recordAuditEvent(db, {
    orgId: loaded.orgId,
    workspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "workspace.invite_policy_updated",
    targetType: "workspace",
    targetId: workspaceId,
    ip: audit?.ip,
    metadata: {
      changedFields,
      before,
      after,
    },
  });

  return after;
}
