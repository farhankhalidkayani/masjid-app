import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { isRole, type Role } from "./permissions.ts";

export interface Org { id: string; name: string; parentOrgId: string | null; role: Role | null }
export interface Member { userId: string; email: string; role: Role }

const org = (r: { id: string; name: string; parent_org_id: string | null; role?: string | null }): Org => ({ id: r.id, name: r.name, parentOrgId: r.parent_org_id, role: isRole(r.role) ? r.role : null });

export async function createOrg(pool: Pool, userId: string, name: string, parentOrgId?: string): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("select create_organization($1,$2) as id", [name, parentOrgId ?? null])).rows[0].id);
}

export async function listMyOrgs(pool: Pool, userId: string): Promise<Org[]> {
  return withUser(pool, userId, async (c) => (await c.query("select id, name, parent_org_id, role_in_org(id) as role from organizations order by name")).rows.map(org));
}

/** The caller's effective role in `orgId` (null = no access; callers should answer 404 to avoid leaking existence). */
export async function roleIn(pool: Pool, userId: string, orgId: string): Promise<Role | null> {
  const r = await withUser(pool, userId, async (c) => (await c.query("select role_in_org($1) as r", [orgId])).rows[0].r);
  return isRole(r) ? r : null;
}

export async function addMember(pool: Pool, actorId: string, orgId: string, email: string, role: Role): Promise<string> {
  return withUser(pool, actorId, async (c) => (await c.query("select add_member_by_email($1,$2,$3) as id", [orgId, email, role])).rows[0].id);
}

export async function setMemberRole(pool: Pool, actorId: string, orgId: string, userId: string, role: Role): Promise<void> {
  await withUser(pool, actorId, (c) => c.query("select set_member_role($1,$2,$3)", [orgId, userId, role]));
}

export async function removeMember(pool: Pool, actorId: string, orgId: string, userId: string): Promise<void> {
  await withUser(pool, actorId, (c) => c.query("select remove_member($1,$2)", [orgId, userId]));
}

export async function listMembers(pool: Pool, userId: string, orgId: string): Promise<Member[]> {
  return withUser(pool, userId, async (c) =>
    (await c.query(
      "select m.user_id, u.email, m.role from memberships m join users u on u.id = m.user_id where m.org_id = $1 order by u.email", [orgId],
    )).rows.map((r) => ({ userId: r.user_id, email: r.email, role: r.role })));
}

// ---- email invitations (migration 0012) -------------------------------------------------------------------------

export interface Invite { id: string; email: string; role: Role; expiresAt: string; createdAt: string }
const INVITE_TTL_SECS = 7 * 24 * 3600;
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

/** Records an invitation and returns the one-time token to email. Only its hash is stored. */
export async function inviteMember(pool: Pool, actorId: string, orgId: string, email: string, role: Role): Promise<{ id: string; token: string; orgName: string }> {
  const token = randomBytes(32).toString("base64url");
  return withUser(pool, actorId, async (c) => {
    const id = (await c.query("select create_org_invite($1,$2,$3,$4,$5) as id", [orgId, email, role, hashToken(token), INVITE_TTL_SECS])).rows[0].id as string;
    const orgName = (await c.query("select name from organizations where id = $1", [orgId])).rows[0].name as string;
    return { id, token, orgName };
  });
}

export async function listInvites(pool: Pool, userId: string, orgId: string): Promise<Invite[]> {
  return withUser(pool, userId, async (c) =>
    (await c.query("select id, email, role, expires_at, created_at from org_invites where org_id = $1 and accepted_at is null and expires_at > now() order by created_at desc", [orgId]))
      .rows.map((r: { id: string; email: string; role: Role; expires_at: Date; created_at: Date }) => ({ id: r.id, email: r.email, role: r.role, expiresAt: r.expires_at.toISOString(), createdAt: r.created_at.toISOString() })));
}

export async function revokeInvite(pool: Pool, actorId: string, orgId: string, inviteId: string): Promise<void> {
  await withUser(pool, actorId, (c) => c.query("select revoke_org_invite($1,$2)", [orgId, inviteId]));
}

/** Redeems an emailed token for the signed-in user (their verified email must be the invited one). Returns the org id. */
export async function acceptInvite(pool: Pool, userId: string, token: string): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("select accept_org_invite($1) as org", [hashToken(token)])).rows[0].org as string);
}
