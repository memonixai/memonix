import { createHash, randomBytes } from "node:crypto";
import type {
  InvitePreview,
  InviteStatus,
  InviteTargetType,
  UserPrincipal,
  WorkspaceInviteRecord,
  WorkspaceRole,
} from "@memonix/shared";
import { config } from "../config.js";
import type { DbClient } from "../db/client.js";
import { newId, normalizeEmail } from "../lib/auth.js";
import { sendEmail } from "../lib/email.js";
import { workspaceInviteEmail } from "../lib/emailTemplates.js";
import { AccessError, isWorkspaceAdmin, isWorkspaceOwner, isWorkspaceViewer, resolveWorkspaceId } from "./scope.js";
import { requireAdministeredWorkspace } from "./workspaces.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { assertCanAddGroupMember, assertCanAddWorkspaceMember, recordActivationEvent } from "../edition.js";
import { PlanLimitError } from "../lib/planLimitError.js";
import {
  checkEmailAgainstInvitePolicy,
  DEFAULT_INVITE_POLICY,
  extractEmailDomain,
  findTeamGoverningWorkspaceId,
  loadWorkspaceInvitePolicyById,
} from "./invitePolicy.js";

const INVITE_TTL_DAYS = 7;
const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;

export class InviteError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 402 | 403 | 404 | 409 | 410 = 400,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "InviteError";
  }
}

// ── Seat consumption hook (MNX-023 billing integration point) ───────────────

export interface WorkspaceSeatContext {
  workspaceId: string;
  orgId: string;
  userId: string;
  inviteId: string;
}

export interface WorkspaceSeatResult {
  allowed: boolean;
  seatsUsed: number;
  seatLimit: number | null;
  upgradeUrl?: string;
  message?: string;
}

export type WorkspaceSeatHook = (
  db: DbClient,
  ctx: WorkspaceSeatContext,
) => Promise<WorkspaceSeatResult>;

let seatHookOverride: WorkspaceSeatHook | null = null;

/**
 * Allows billing enforcement (MNX-023) or tests to override workspace seat consumption
 * when an invitee accepts a workspace invitation.
 */
export function setWorkspaceSeatHook(hook: WorkspaceSeatHook | null): void {
  seatHookOverride = hook;
}

export async function consumeWorkspaceSeat(
  db: DbClient,
  ctx: WorkspaceSeatContext,
): Promise<WorkspaceSeatResult> {
  if (seatHookOverride) {
    return seatHookOverride(db, ctx);
  }
  const res = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM workspace_members WHERE workspace_id = $1`,
    [ctx.workspaceId],
  );
  const currentSeats = Number(res.rows[0]?.n ?? 0);
  try {
    const plan = await assertCanAddWorkspaceMember(db, ctx.workspaceId);
    return {
      allowed: true,
      seatsUsed: currentSeats + 1,
      seatLimit: plan.limits.maxUsers,
    };
  } catch (err) {
    if (err instanceof PlanLimitError) {
      return {
        allowed: false,
        seatsUsed: err.used,
        seatLimit: err.limit,
        message: err.message,
        upgradeUrl: err.upgradeUrl,
      };
    }
    throw err;
  }
}

// ── Token helpers ───────────────────────────────────────────────────────────

export function hashInviteToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function generateInviteToken(): { rawToken: string; tokenHash: string } {
  const rawToken = `inv_${randomBytes(24).toString("base64url")}`;
  return { rawToken, tokenHash: hashInviteToken(rawToken) };
}

function buildAcceptUrl(rawToken: string): string {
  const origin = config.appOrigin.replace(/\/+$/, "");
  return `${origin}/invite/${encodeURIComponent(rawToken)}`;
}

// ── Row mapping ─────────────────────────────────────────────────────────────

interface InviteJoinRow {
  id: string;
  org_id: string;
  target_type: InviteTargetType;
  workspace_id: string | null;
  team_id: string | null;
  team_workspace_id: string | null;
  workspace_name: string | null;
  team_name: string | null;
  email: string;
  role: WorkspaceRole;
  status: InviteStatus;
  invited_by: string | null;
  inviter_name: string | null;
  inviter_email: string | null;
  approved_by: string | null;
  approved_at: string | null;
  rejected_by: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  expires_at: string;
  accepted_by: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

function effectiveStatus(status: InviteStatus, expiresAt: string): InviteStatus {
  if (status === "pending" && new Date(expiresAt).getTime() <= Date.now()) {
    return "expired";
  }
  return status;
}

function toInviteRecord(row: InviteJoinRow): WorkspaceInviteRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    targetType: row.target_type,
    workspaceId: row.workspace_id,
    teamId: row.team_id,
    targetName: row.workspace_name ?? row.team_name ?? "Workspace",
    email: row.email,
    role: row.role,
    status: effectiveStatus(row.status, row.expires_at),
    invitedBy: row.invited_by,
    inviterName: row.inviter_name,
    inviterEmail: row.inviter_email,
    approvedBy: row.approved_by ?? null,
    approvedAt: row.approved_at ? new Date(row.approved_at).toISOString() : null,
    rejectedBy: row.rejected_by ?? null,
    rejectedAt: row.rejected_at ? new Date(row.rejected_at).toISOString() : null,
    rejectionReason: row.rejection_reason ?? null,
    expiresAt: new Date(row.expires_at).toISOString(),
    acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const INVITE_SELECT_SQL = `
  SELECT i.id, i.org_id, i.target_type, i.workspace_id, i.team_id,
         t.workspace_id AS team_workspace_id,
         w.name AS workspace_name, t.name AS team_name,
         i.email, i.role, i.status, i.invited_by,
         u.name AS inviter_name, u.email AS inviter_email,
         i.approved_by, i.approved_at, i.rejected_by, i.rejected_at, i.rejection_reason,
         i.expires_at, i.accepted_by, i.accepted_at, i.revoked_at, i.created_at
  FROM workspace_invites i
  LEFT JOIN workspaces w ON w.id = i.workspace_id
  LEFT JOIN teams t ON t.id = i.team_id
  LEFT JOIN users u ON u.id = i.invited_by
`;

async function expireStaleInvites(db: DbClient): Promise<void> {
  await db.query(
    `UPDATE workspace_invites
     SET status = 'expired', updated_at = NOW()
     WHERE status = 'pending' AND expires_at <= NOW()`,
  );
}

async function requireAuthorizedTeam(
  db: DbClient,
  principal: UserPrincipal,
  teamId: string,
): Promise<{ id: string; org_id: string; workspace_id: string | null; name: string }> {
  const teamRes = await db.query<{
    id: string;
    org_id: string;
    workspace_id: string | null;
    name: string;
  }>(`SELECT id, org_id, workspace_id, name FROM teams WHERE id = $1 LIMIT 1`, [teamId]);
  const team = teamRes.rows[0];
  if (!team) {
    throw new AccessError("Group not found", 404);
  }
  const isMember = principal.teamIds.includes(team.id);
  const isOrgAdmin = principal.role === "admin" && team.org_id === principal.orgId;
  if (!isMember && !isOrgAdmin) {
    throw new AccessError("Forbidden", 403);
  }
  return team;
}

async function resolveInviteGoverningWorkspaceId(
  db: DbClient,
  invite: InviteJoinRow,
): Promise<string | null> {
  if (invite.workspace_id) return invite.workspace_id;
  if (invite.target_type === "team") {
    return findTeamGoverningWorkspaceId(db, invite.team_workspace_id, invite.org_id);
  }
  return null;
}

async function assertCanManageInvite(
  db: DbClient,
  principal: UserPrincipal,
  invite: InviteJoinRow,
): Promise<void> {
  if (invite.target_type === "workspace" && invite.workspace_id) {
    await requireAdministeredWorkspace(db, principal, invite.workspace_id);
    return;
  }
  if (invite.target_type === "team" && invite.team_id) {
    await requireAuthorizedTeam(db, principal, invite.team_id);
    return;
  }
  throw new AccessError("Invite target not found", 404);
}

async function sendInviteEmail(opts: {
  to: string;
  inviterName: string;
  targetName: string;
  targetType: InviteTargetType;
  role: WorkspaceRole;
  rawToken: string;
}): Promise<boolean> {
  const rendered = workspaceInviteEmail({
    inviterName: opts.inviterName,
    workspaceName: opts.targetName,
    role: opts.role,
    acceptUrl: buildAcceptUrl(opts.rawToken),
    expiresDays: INVITE_TTL_DAYS,
    targetType: opts.targetType === "team" ? "group" : "workspace",
  });
  const delivery = await sendEmail({
    to: opts.to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    tags: rendered.tags,
  });
  return delivery.sent;
}

// ── Public API ──────────────────────────────────────────────────────────────

export async function createWorkspaceInvite(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  input: { email: string; role: WorkspaceRole },
  audit?: AuditContext,
): Promise<{ invite: WorkspaceInviteRecord; emailSent: boolean; requiresApproval?: boolean }> {
  const workspaceId = await resolveWorkspaceId(
    db,
    principal.orgId,
    workspaceRef,
    principal.workspaceIds,
  );
  if (!workspaceId || !principal.workspaceIds.includes(workspaceId)) {
    throw new AccessError("Workspace not found", 404);
  }

  const callerIsAdmin = isWorkspaceAdmin(principal, workspaceId);
  if (isWorkspaceViewer(principal, workspaceId)) {
    throw new AccessError(
      "Workspace viewers have read-only access and cannot send invitations",
      403,
    );
  }

  const loadedPolicy = await loadWorkspaceInvitePolicyById(db, workspaceId);
  const policy = loadedPolicy?.policy ?? DEFAULT_INVITE_POLICY;

  if (!callerIsAdmin) {
    if (policy.whoCanInvite !== "members") {
      throw new AccessError("Only workspace admins can invite members", 403);
    }
    if (input.role === "owner" || input.role === "admin") {
      throw new AccessError(
        "Workspace members can only invite others with the member or viewer role",
        403,
      );
    }
  } else if (input.role === "owner" && !isWorkspaceOwner(principal, workspaceId)) {
    throw new AccessError("Only workspace owners can invite an owner", 403);
  }

  const email = normalizeEmail(input.email);

  const policyCheck = checkEmailAgainstInvitePolicy(policy, email);
  if (!policyCheck.allowed) {
    throw new InviteError(policyCheck.reason, 403, { code: "INVITE_POLICY_EMAIL_DISALLOWED" });
  }

  const wsRes = await db.query<{ id: string; org_id: string; name: string }>(
    `SELECT id, org_id, name FROM workspaces WHERE id = $1 LIMIT 1`,
    [workspaceId],
  );
  const ws = wsRes.rows[0];
  if (!ws) throw new AccessError("Workspace not found", 404);

  // Reject if already a member
  const memberCheck = await db.query<{ user_id: string }>(
    `SELECT wm.user_id
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = $1 AND lower(u.email) = $2
     LIMIT 1`,
    [workspaceId, email],
  );
  if (memberCheck.rows[0]) {
    throw new InviteError("This user is already a member of the workspace", 409);
  }

  await expireStaleInvites(db);

  const dup = await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM workspace_invites
     WHERE workspace_id = $1 AND lower(email) = $2 AND status IN ('pending', 'pending_approval')
     LIMIT 1`,
    [workspaceId, email],
  );
  if (dup.rows[0]) {
    const msg =
      dup.rows[0].status === "pending_approval"
        ? "An invitation for this email is already awaiting admin approval."
        : "A pending invitation already exists for this email. Use resend or revoke instead.";
    throw new InviteError(msg, 409);
  }

  await assertCanAddWorkspaceMember(db, workspaceId, { includePendingInvites: true });

  const needsApproval = !callerIsAdmin && policy.requireApproval;
  const initialStatus: InviteStatus = needsApproval ? "pending_approval" : "pending";

  const id = newId("inv");
  const { rawToken, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

  await db.query(
    `INSERT INTO workspace_invites (
       id, org_id, target_type, workspace_id, team_id, email, role, token_hash, invited_by, status, expires_at
     ) VALUES ($1, $2, 'workspace', $3, NULL, $4, $5, $6, $7, $8, $9)`,
    [id, ws.org_id, workspaceId, email, input.role, tokenHash, principal.userId, initialStatus, expiresAt],
  );
  await recordActivationEvent(db, principal.userId, "invited_member", { targetType: "workspace" });

  let emailSent = false;
  if (!needsApproval) {
    emailSent = await sendInviteEmail({
      to: email,
      inviterName: principal.name || principal.email,
      targetName: ws.name,
      targetType: "workspace",
      role: input.role,
      rawToken,
    });
  }

  const row = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1`, [id]);
  const invite = toInviteRecord(row.rows[0]);
  await recordAuditEvent(db, {
    orgId: ws.org_id,
    workspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "invite.created",
    targetType: "invite",
    targetId: invite.id,
    ip: audit?.ip,
    metadata: {
      email,
      role: input.role,
      targetType: "workspace",
      status: initialStatus,
      ...(needsApproval ? { requiresApproval: true } : {}),
    },
  });
  return needsApproval ? { invite, emailSent: false, requiresApproval: true } : { invite, emailSent };
}

export async function createTeamInvite(
  db: DbClient,
  principal: UserPrincipal,
  teamId: string,
  input: { email: string; role: WorkspaceRole },
  audit?: AuditContext,
): Promise<{ invite: WorkspaceInviteRecord; emailSent: boolean; requiresApproval?: boolean }> {
  const team = await requireAuthorizedTeam(db, principal, teamId);
  if (input.role !== "admin" && input.role !== "member") {
    throw new AccessError("Group invite role must be admin or member", 400);
  }
  const email = normalizeEmail(input.email);

  const governingWorkspaceId = await findTeamGoverningWorkspaceId(db, team.workspace_id, team.org_id);
  const loadedPolicy = governingWorkspaceId
    ? await loadWorkspaceInvitePolicyById(db, governingWorkspaceId)
    : null;
  const policy = loadedPolicy?.policy ?? DEFAULT_INVITE_POLICY;

  const callerIsWsAdmin = governingWorkspaceId
    ? isWorkspaceAdmin(principal, governingWorkspaceId)
    : principal.role === "admin" && team.org_id === principal.orgId;

  if (governingWorkspaceId && isWorkspaceViewer(principal, governingWorkspaceId)) {
    throw new AccessError(
      "Workspace viewers have read-only access and cannot send invitations",
      403,
    );
  }

  if (governingWorkspaceId && !callerIsWsAdmin && policy.whoCanInvite !== "members") {
    throw new AccessError("Only workspace admins can invite members", 403);
  }

  const policyCheck = checkEmailAgainstInvitePolicy(policy, email);
  if (!policyCheck.allowed) {
    throw new InviteError(policyCheck.reason, 403, { code: "INVITE_POLICY_EMAIL_DISALLOWED" });
  }

  const memberCheck = await db.query<{ user_id: string }>(
    `SELECT tm.user_id
     FROM team_members tm
     JOIN users u ON u.id = tm.user_id
     WHERE tm.team_id = $1 AND lower(u.email) = $2
     LIMIT 1`,
    [team.id, email],
  );
  if (memberCheck.rows[0]) {
    throw new InviteError("This user is already a member of this group", 409);
  }

  await expireStaleInvites(db);

  const dup = await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM workspace_invites
     WHERE team_id = $1 AND lower(email) = $2 AND status IN ('pending', 'pending_approval')
     LIMIT 1`,
    [team.id, email],
  );
  if (dup.rows[0]) {
    const msg =
      dup.rows[0].status === "pending_approval"
        ? "An invitation for this email is already awaiting admin approval."
        : "A pending invitation already exists for this email. Use resend or revoke instead.";
    throw new InviteError(msg, 409);
  }

  await assertCanAddGroupMember(db, team.id, {
    includePendingInvites: true,
    fallbackUserId: principal.userId,
  });

  const needsApproval = Boolean(governingWorkspaceId) && !callerIsWsAdmin && policy.requireApproval;
  const initialStatus: InviteStatus = needsApproval ? "pending_approval" : "pending";

  const id = newId("inv");
  const { rawToken, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

  await db.query(
    `INSERT INTO workspace_invites (
       id, org_id, target_type, workspace_id, team_id, email, role, token_hash, invited_by, status, expires_at
     ) VALUES ($1, $2, 'team', NULL, $3, $4, $5, $6, $7, $8, $9)`,
    [id, team.org_id, team.id, email, input.role, tokenHash, principal.userId, initialStatus, expiresAt],
  );
  await recordActivationEvent(db, principal.userId, "invited_member", { targetType: "team" });

  let emailSent = false;
  if (!needsApproval) {
    emailSent = await sendInviteEmail({
      to: email,
      inviterName: principal.name || principal.email,
      targetName: team.name,
      targetType: "team",
      role: input.role,
      rawToken,
    });
  }

  const row = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1`, [id]);
  const invite = toInviteRecord(row.rows[0]);
  await recordAuditEvent(db, {
    orgId: team.org_id,
    workspaceId: governingWorkspaceId ?? principal.defaultWorkspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "invite.created",
    targetType: "invite",
    targetId: invite.id,
    ip: audit?.ip,
    metadata: {
      email,
      role: input.role,
      targetType: "team",
      teamId: team.id,
      status: initialStatus,
      ...(needsApproval ? { requiresApproval: true } : {}),
    },
  });
  return needsApproval ? { invite, emailSent: false, requiresApproval: true } : { invite, emailSent };
}

export async function listWorkspaceInvites(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  options?: { status?: InviteStatus },
): Promise<WorkspaceInviteRecord[]> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  await expireStaleInvites(db);

  if (options?.status === "pending_approval") {
    const res = await db.query<InviteJoinRow>(
      `${INVITE_SELECT_SQL}
       WHERE i.status = 'pending_approval'
         AND (
           i.workspace_id = $1
           OR (i.target_type = 'team' AND t.workspace_id = $1)
         )
       ORDER BY i.created_at DESC`,
      [workspaceId],
    );
    return res.rows.map(toInviteRecord);
  }

  if (options?.status) {
    const res = await db.query<InviteJoinRow>(
      `${INVITE_SELECT_SQL}
       WHERE i.workspace_id = $1 AND i.status = $2
       ORDER BY i.created_at DESC`,
      [workspaceId, options.status],
    );
    return res.rows.map(toInviteRecord);
  }

  const res = await db.query<InviteJoinRow>(
    `${INVITE_SELECT_SQL} WHERE i.workspace_id = $1 ORDER BY i.created_at DESC`,
    [workspaceId],
  );
  return res.rows.map(toInviteRecord);
}

export async function listTeamInvites(
  db: DbClient,
  principal: UserPrincipal,
  teamId: string,
): Promise<WorkspaceInviteRecord[]> {
  const team = await requireAuthorizedTeam(db, principal, teamId);
  await expireStaleInvites(db);
  const res = await db.query<InviteJoinRow>(
    `${INVITE_SELECT_SQL} WHERE i.team_id = $1 ORDER BY i.created_at DESC`,
    [team.id],
  );
  return res.rows.map(toInviteRecord);
}

export async function revokeInvite(
  db: DbClient,
  principal: UserPrincipal,
  inviteId: string,
  audit?: AuditContext,
): Promise<WorkspaceInviteRecord> {
  const res = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1 LIMIT 1`, [inviteId]);
  const invite = res.rows[0];
  if (!invite) throw new InviteError("Invitation not found", 404);

  await assertCanManageInvite(db, principal, invite);

  const currentStatus = effectiveStatus(invite.status, invite.expires_at);
  if (currentStatus !== "pending" && currentStatus !== "pending_approval") {
    throw new InviteError(`Cannot revoke an invitation with status '${currentStatus}'`, 400);
  }

  await db.query(
    `UPDATE workspace_invites
     SET status = 'revoked', revoked_at = NOW(), updated_at = NOW()
     WHERE id = $1`,
    [invite.id],
  );

  const updated = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1`, [invite.id]);
  const record = toInviteRecord(updated.rows[0]);
  await recordAuditEvent(db, {
    orgId: invite.org_id,
    workspaceId: invite.workspace_id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "invite.revoked",
    targetType: "invite",
    targetId: invite.id,
    ip: audit?.ip,
    metadata: {
      email: invite.email,
      targetType: invite.target_type,
      ...(invite.team_id ? { teamId: invite.team_id } : {}),
    },
  });
  return record;
}

export async function resendInvite(
  db: DbClient,
  principal: UserPrincipal,
  inviteId: string,
  audit?: AuditContext,
): Promise<{ invite: WorkspaceInviteRecord; emailSent: boolean }> {
  const res = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1 LIMIT 1`, [inviteId]);
  const invite = res.rows[0];
  if (!invite) throw new InviteError("Invitation not found", 404);

  await assertCanManageInvite(db, principal, invite);

  const currentStatus = effectiveStatus(invite.status, invite.expires_at);
  if (currentStatus !== "pending" && currentStatus !== "expired") {
    throw new InviteError(`Cannot resend an invitation with status '${currentStatus}'`, 400);
  }

  const { rawToken, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

  await db.query(
    `UPDATE workspace_invites
     SET token_hash = $2, status = 'pending', expires_at = $3, updated_at = NOW()
     WHERE id = $1`,
    [invite.id, tokenHash, expiresAt],
  );

  const targetName = invite.workspace_name ?? invite.team_name ?? "Workspace";
  const emailSent = await sendInviteEmail({
    to: invite.email,
    inviterName: principal.name || principal.email,
    targetName,
    targetType: invite.target_type,
    role: invite.role,
    rawToken,
  });

  const updated = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1`, [invite.id]);
  const record = toInviteRecord(updated.rows[0]);
  await recordAuditEvent(db, {
    orgId: invite.org_id,
    workspaceId: invite.workspace_id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "invite.resent",
    targetType: "invite",
    targetId: invite.id,
    ip: audit?.ip,
    metadata: {
      email: invite.email,
      targetType: invite.target_type,
      ...(invite.team_id ? { teamId: invite.team_id } : {}),
    },
  });
  return { invite: record, emailSent };
}

export async function getInvitePreviewByToken(
  db: DbClient,
  rawToken: string,
): Promise<InvitePreview> {
  const trimmed = rawToken.trim();
  if (!trimmed) throw new InviteError("Invalid invitation link", 404);
  const tokenHash = hashInviteToken(trimmed);
  const res = await db.query<InviteJoinRow>(
    `${INVITE_SELECT_SQL} WHERE i.token_hash = $1 LIMIT 1`,
    [tokenHash],
  );
  const invite = res.rows[0];
  if (!invite) throw new InviteError("Invitation not found", 404);

  const status = effectiveStatus(invite.status, invite.expires_at);
  if (status === "expired" && invite.status === "pending") {
    await db.query(
      `UPDATE workspace_invites SET status = 'expired', updated_at = NOW() WHERE id = $1`,
      [invite.id],
    );
  }

  const userRes = await db.query<{ id: string }>(
    `SELECT id FROM users WHERE lower(email) = $1 LIMIT 1`,
    [normalizeEmail(invite.email)],
  );

  return {
    id: invite.id,
    targetType: invite.target_type,
    workspaceId: invite.workspace_id,
    teamId: invite.team_id,
    targetName: invite.workspace_name ?? invite.team_name ?? "Workspace",
    email: invite.email,
    role: invite.role,
    inviterName: invite.inviter_name || invite.inviter_email || "A teammate",
    status,
    expiresAt: new Date(invite.expires_at).toISOString(),
    accountExists: userRes.rows.length > 0,
  };
}

export async function acceptInviteByToken(
  db: DbClient,
  principal: UserPrincipal,
  rawToken: string,
  audit?: AuditContext,
): Promise<{
  ok: true;
  alreadyAccepted?: boolean;
  targetType: InviteTargetType;
  workspaceId: string | null;
  teamId: string | null;
  targetName: string;
  role: WorkspaceRole;
  seatsUsed?: number;
}> {
  const trimmed = rawToken.trim();
  if (!trimmed) throw new InviteError("Invalid invitation link", 404);
  const tokenHash = hashInviteToken(trimmed);
  const res = await db.query<InviteJoinRow>(
    `${INVITE_SELECT_SQL} WHERE i.token_hash = $1 LIMIT 1`,
    [tokenHash],
  );
  const invite = res.rows[0];
  if (!invite) throw new InviteError("Invitation not found", 404);

  const targetName = invite.workspace_name ?? invite.team_name ?? "Workspace";

  if (invite.status === "revoked") {
    throw new InviteError("This invitation has been revoked", 410);
  }
  if (invite.status === "rejected") {
    throw new InviteError("This invitation was rejected by a workspace admin", 410);
  }
  if (invite.status === "pending_approval") {
    throw new InviteError("This invitation is still awaiting admin approval", 403);
  }
  if (invite.status === "accepted") {
    if (invite.accepted_by === principal.userId) {
      return {
        ok: true,
        alreadyAccepted: true,
        targetType: invite.target_type,
        workspaceId: invite.workspace_id,
        teamId: invite.team_id,
        targetName,
        role: invite.role,
      };
    }
    throw new InviteError("This invitation has already been accepted", 410);
  }

  const status = effectiveStatus(invite.status, invite.expires_at);
  if (status === "expired") {
    await db.query(
      `UPDATE workspace_invites SET status = 'expired', updated_at = NOW() WHERE id = $1`,
      [invite.id],
    );
    throw new InviteError("This invitation has expired. Ask an admin to resend it.", 410);
  }

  if (normalizeEmail(principal.email) !== normalizeEmail(invite.email)) {
    throw new InviteError(
      `This invitation was sent to ${invite.email}. Sign in with that email address to accept it.`,
      403,
    );
  }

  let seatsUsed: number | undefined;

  if (invite.target_type === "workspace" && invite.workspace_id) {
    // Check if already a member so we don't double-consume a seat
    const alreadyMember = await db.query<{ user_id: string }>(
      `SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 LIMIT 1`,
      [invite.workspace_id, principal.userId],
    );
    if (!alreadyMember.rows[0]) {
      const seatResult = await consumeWorkspaceSeat(db, {
        workspaceId: invite.workspace_id,
        orgId: invite.org_id,
        userId: principal.userId,
        inviteId: invite.id,
      });
      if (!seatResult.allowed) {
        throw new InviteError(
          seatResult.message ?? "This workspace has no free Team plan seats. Ask your admin to add seats.",
          402,
          {
            limit: seatResult.seatLimit,
            used: seatResult.seatsUsed,
            upgradeUrl: seatResult.upgradeUrl ?? "/app",
          },
        );
      }
      seatsUsed = seatResult.seatsUsed;
    }

    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [invite.workspace_id, principal.userId, invite.role],
    );
  } else if (invite.target_type === "team" && invite.team_id) {
    const alreadyTeamMember = await db.query<{ user_id: string }>(
      `SELECT user_id FROM team_members WHERE team_id = $1 AND user_id = $2 LIMIT 1`,
      [invite.team_id, principal.userId],
    );
    if (!alreadyTeamMember.rows[0]) {
      await assertCanAddGroupMember(db, invite.team_id);
    }
    await db.query(
      `INSERT INTO team_members (team_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [invite.team_id, principal.userId, invite.role],
    );
  } else {
    throw new InviteError("Invitation target no longer exists", 404);
  }

  await db.query(
    `UPDATE workspace_invites
     SET status = 'accepted', accepted_by = $2, accepted_at = NOW(), updated_at = NOW()
     WHERE id = $1`,
    [invite.id, principal.userId],
  );

  await recordAuditEvent(db, {
    orgId: invite.org_id,
    workspaceId: invite.workspace_id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "invite.accepted",
    targetType: "invite",
    targetId: invite.id,
    ip: audit?.ip,
    metadata: {
      email: invite.email,
      role: invite.role,
      targetType: invite.target_type,
      ...(invite.team_id ? { teamId: invite.team_id } : {}),
    },
  });

  return {
    ok: true,
    targetType: invite.target_type,
    workspaceId: invite.workspace_id,
    teamId: invite.team_id,
    targetName,
    role: invite.role,
    seatsUsed,
  };
}

/**
 * Approves a queued (`pending_approval`) workspace or group invite.
 * Restricted to admins/owners of the governing workspace.
 * Generates a fresh invite token, sends the invitation email, and audits the approval.
 */
export async function approveInvite(
  db: DbClient,
  principal: UserPrincipal,
  inviteId: string,
  audit?: AuditContext,
): Promise<{ invite: WorkspaceInviteRecord; emailSent: boolean }> {
  const res = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1 LIMIT 1`, [inviteId]);
  const invite = res.rows[0];
  if (!invite) throw new InviteError("Invitation not found", 404);

  const governingWorkspaceId = await resolveInviteGoverningWorkspaceId(db, invite);
  if (!governingWorkspaceId) {
    throw new AccessError("Invite target workspace not found", 404);
  }
  await requireAdministeredWorkspace(db, principal, governingWorkspaceId);

  if (invite.status !== "pending_approval") {
    throw new InviteError(
      `Only invitations awaiting approval can be approved (current status: '${invite.status}')`,
      400,
    );
  }

  // Re-validate against the current workspace invite policy
  const loadedPolicy = await loadWorkspaceInvitePolicyById(db, governingWorkspaceId);
  const policy = loadedPolicy?.policy ?? DEFAULT_INVITE_POLICY;
  const policyCheck = checkEmailAgainstInvitePolicy(policy, invite.email);
  if (!policyCheck.allowed) {
    throw new InviteError(policyCheck.reason, 403, { code: "INVITE_POLICY_EMAIL_DISALLOWED" });
  }

  // Re-check membership so we don't approve an invite for someone who already joined
  if (invite.target_type === "workspace" && invite.workspace_id) {
    const memberCheck = await db.query<{ user_id: string }>(
      `SELECT wm.user_id
       FROM workspace_members wm
       JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1 AND lower(u.email) = $2
       LIMIT 1`,
      [invite.workspace_id, normalizeEmail(invite.email)],
    );
    if (memberCheck.rows[0]) {
      throw new InviteError("This user is already a member of the workspace", 409);
    }
  } else if (invite.target_type === "team" && invite.team_id) {
    const memberCheck = await db.query<{ user_id: string }>(
      `SELECT tm.user_id
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.team_id = $1 AND lower(u.email) = $2
       LIMIT 1`,
      [invite.team_id, normalizeEmail(invite.email)],
    );
    if (memberCheck.rows[0]) {
      throw new InviteError("This user is already a member of this group", 409);
    }
  }

  const { rawToken, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

  await db.query(
    `UPDATE workspace_invites
     SET status = 'pending',
         token_hash = $2,
         expires_at = $3,
         approved_by = $4,
         approved_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [invite.id, tokenHash, expiresAt, principal.userId],
  );

  const targetName = invite.workspace_name ?? invite.team_name ?? "Workspace";
  const emailSent = await sendInviteEmail({
    to: invite.email,
    inviterName: invite.inviter_name || invite.inviter_email || principal.name || principal.email,
    targetName,
    targetType: invite.target_type,
    role: invite.role,
    rawToken,
  });

  const updated = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1`, [invite.id]);
  const record = toInviteRecord(updated.rows[0]);

  await recordAuditEvent(db, {
    orgId: invite.org_id,
    workspaceId: governingWorkspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "invite.approved",
    targetType: "invite",
    targetId: invite.id,
    ip: audit?.ip,
    metadata: {
      email: invite.email,
      role: invite.role,
      targetType: invite.target_type,
      invitedBy: invite.invited_by,
      ...(invite.team_id ? { teamId: invite.team_id } : {}),
    },
  });

  return { invite: record, emailSent };
}

/**
 * Rejects a queued (`pending_approval`) workspace or group invite.
 * Restricted to admins/owners of the governing workspace.
 */
export async function rejectInvite(
  db: DbClient,
  principal: UserPrincipal,
  inviteId: string,
  input?: { reason?: string | null },
  audit?: AuditContext,
): Promise<WorkspaceInviteRecord> {
  const res = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1 LIMIT 1`, [inviteId]);
  const invite = res.rows[0];
  if (!invite) throw new InviteError("Invitation not found", 404);

  const governingWorkspaceId = await resolveInviteGoverningWorkspaceId(db, invite);
  if (!governingWorkspaceId) {
    throw new AccessError("Invite target workspace not found", 404);
  }
  await requireAdministeredWorkspace(db, principal, governingWorkspaceId);

  if (invite.status !== "pending_approval") {
    throw new InviteError(
      `Only invitations awaiting approval can be rejected (current status: '${invite.status}')`,
      400,
    );
  }

  const reason = input?.reason?.trim() ? input.reason.trim().slice(0, 400) : null;

  await db.query(
    `UPDATE workspace_invites
     SET status = 'rejected',
         rejected_by = $2,
         rejected_at = NOW(),
         rejection_reason = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [invite.id, principal.userId, reason],
  );

  const updated = await db.query<InviteJoinRow>(`${INVITE_SELECT_SQL} WHERE i.id = $1`, [invite.id]);
  const record = toInviteRecord(updated.rows[0]);

  await recordAuditEvent(db, {
    orgId: invite.org_id,
    workspaceId: governingWorkspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "invite.rejected",
    targetType: "invite",
    targetId: invite.id,
    ip: audit?.ip,
    metadata: {
      email: invite.email,
      role: invite.role,
      targetType: invite.target_type,
      invitedBy: invite.invited_by,
      ...(reason ? { reason } : {}),
      ...(invite.team_id ? { teamId: invite.team_id } : {}),
    },
  });

  return record;
}

/**
 * Auto-joins a user with a verified email into any workspace that has
 * `auto_join_verified_domains = TRUE` and includes the user's email domain
 * in `allowed_domains`. Idempotent; respects workspace seat limits.
 */
export async function applyVerifiedDomainAutoJoin(
  db: DbClient,
  userId: string,
  email: string,
  audit?: AuditContext,
): Promise<string[]> {
  const normalized = normalizeEmail(email);
  const domain = extractEmailDomain(normalized);
  if (!domain) return [];

  const matching = await db.query<{ id: string; org_id: string; name: string; default_role: string | null }>(
    `SELECT id, org_id, name, default_role
     FROM workspaces
     WHERE auto_join_verified_domains = TRUE
       AND $1 = ANY(allowed_domains)`,
    [domain],
  );

  const joinedWorkspaceIds: string[] = [];

  for (const ws of matching.rows) {
    const existing = await db.query<{ user_id: string }>(
      `SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 LIMIT 1`,
      [ws.id, userId],
    );
    if (existing.rows[0]) continue;

    const seatResult = await consumeWorkspaceSeat(db, {
      workspaceId: ws.id,
      orgId: ws.org_id,
      userId,
      inviteId: "auto_join",
    });
    if (!seatResult.allowed) continue;

    const assignedRole = ws.default_role === "viewer" ? "viewer" : "member";

    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [ws.id, userId, assignedRole],
    );

    await recordAuditEvent(db, {
      orgId: ws.org_id,
      workspaceId: ws.id,
      actorUserId: userId,
      actorEmail: normalized,
      action: "member.auto_joined",
      targetType: "member",
      targetId: userId,
      ip: audit?.ip,
      metadata: {
        email: normalized,
        domain,
        role: assignedRole,
        source: "verified_domain_auto_join",
      },
    });

    joinedWorkspaceIds.push(ws.id);
  }

  return joinedWorkspaceIds;
}
