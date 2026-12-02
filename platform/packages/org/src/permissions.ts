export const ROLES = ["owner", "admin", "finance", "content", "volunteer", "teacher"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "org.update", "members.manage", "audit.read",
  "masjid.read", "masjid.write", "masjid.times.write", "announcements.write",
  "finance.read", "finance.write",
  "membership.read", "membership.write", "membership.payments",
  "donations.read", "donations.write", "campaigns.write",
  "school.read", "school.write", "attendance.take",
  "fees.read", "fees.write",
  "grades.write",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = PERMISSIONS;
/**
 * Role -> permissions. This is the app-level mirror of the RLS policies (packages/db); org.test.ts proves they agree.
 * finance.* has no database counterpart yet (no finance tables).
 */
const GRANTS: Record<Role, readonly Permission[]> = {
  owner: ALL,
  admin: ALL,
  finance: ["masjid.read", "finance.read", "finance.write", "membership.read", "membership.payments", "donations.read", "donations.write"],
  content: ["masjid.read", "masjid.times.write", "announcements.write"],
  volunteer: ["masjid.read"],
  // Teachers see only the classes they are assigned to (row-level security); school.read means "may open the school screens".
  teacher: ["masjid.read", "school.read", "attendance.take", "grades.write"],
};

export const permissionsFor = (role: unknown): Permission[] => PERMISSIONS.filter((p) => can(role, p));
export const isRole = (x: unknown): x is Role => ROLES.includes(x as Role);
export const can = (role: unknown, p: Permission): boolean => isRole(role) && GRANTS[role].includes(p);

/** Roles that can move money or change who has access must use a second factor (ARCHITECTURE.md section 6). */
export const mfaRequired = (role: Role): boolean => role === "owner" || role === "admin" || role === "finance";
