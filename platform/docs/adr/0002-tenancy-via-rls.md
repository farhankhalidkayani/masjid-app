# 0002 Tenant isolation with Postgres RLS and a per-transaction user

**Status:** accepted 2026-11-19

**Context:** One database serves many masajid and schools. A missing `where org_id = ...` in app code must not be able to leak data.

**Decision:** Every public table has RLS enabled and forced. The API connects as `platform_app` (not superuser, no BYPASSRLS) and wraps each request in `withUser()`, which sets `app.user_id` with `set_config(..., true)` so it is transaction-scoped. Policies derive access from `memberships` through SECURITY DEFINER helpers (`member_orgs()`, `admin_orgs()`). A parent org's members also reach its direct children. Org creation goes through `create_organization()` so the creator becomes owner atomically. `audit_log` has no update/delete grant.

**Consequences:**
- `packages/db/test/rls.test.ts` is a CI gate: a table without RLS or a policy, an unindexed `org_id`, or a cross-tenant read/write fails the build. Verified by mutation (permissive policy and RLS-off table both fail it).
- All app queries must go through `withUser()`. Running queries as a superuser silently bypasses RLS.
- Public reads (widgets by masjid slug) and sign-up need explicit SECURITY DEFINER paths, added with the features that need them.
- Role granularity is coarse for now: only owner/admin write masjids and schools.
- Dependency: `pg` (Postgres driver, foundation).

## Update: membership writes (migration 0005)

The original `memberships_write` policy let any admin rewrite any membership directly, including demoting an owner or removing the last one. It is gone, and `platform_app` has no INSERT/UPDATE/DELETE on `memberships`. Changes go through SECURITY DEFINER functions only: `add_member_by_email`, `set_member_role`, `remove_member`, `create_organization`. Rules enforced in the database: only owners create, change or remove owners; an organisation always keeps at least one owner (`55006`, API 409 `last_owner`); only direct memberships are editable (a region's inherited roles are not); every change writes an audit row (`from`/`to`). Mutation-verified: removing the last-owner check, re-granting direct writes, or unlocking owner rows in the UI each fails a test.

Known limits: members cannot leave an organisation themselves yet; there are no email invitations, so people must already have an account.
