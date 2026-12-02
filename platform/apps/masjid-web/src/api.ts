// Typed client for apps/api. The browser bundle must not import server packages, so the contract is restated here;
// test/journey.test.tsx runs this client against the real API, so any drift fails the build.
export interface Me { sessionId: string; userId: string; mfaEnabled: boolean; mfaVerified: boolean; emailVerified: boolean }
export type Role = "owner" | "admin" | "finance" | "content" | "volunteer" | "teacher";
export type Permission = "org.update" | "members.manage" | "audit.read" | "masjid.read" | "masjid.write" | "masjid.times.write" | "announcements.write" | "membership.read" | "membership.write" | "membership.payments" | "donations.read" | "donations.write" | "campaigns.write" | "finance.read" | "finance.write" | "school.read" | "school.write" | "attendance.take" | "fees.read" | "fees.write" | "grades.write";
export interface Org { id: string; name: string; parentOrgId: string | null; role: Role | null; permissions: Permission[]; mfaRequired: boolean }
export interface Member { userId: string; email: string; role: Role }
export interface Invite { id: string; email: string; role: Role; expiresAt: string }
export type Prayer = "fajr" | "sunrise" | "dhuhr" | "asr" | "maghrib" | "isha";
export const PRAYERS: readonly Prayer[] = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
export const ROLES: readonly Role[] = ["owner", "admin", "finance", "content", "volunteer", "teacher"];
export const METHODS = ["MuslimWorldLeague", "Egyptian", "Karachi", "UmmAlQura", "Dubai", "MoonsightingCommittee", "NorthAmerica", "Kuwait", "Qatar", "Singapore", "Tehran", "Turkey"] as const;
export type Method = (typeof METHODS)[number];
export interface Masjid { id: string; orgId: string; name: string; slug: string; latitude: number; longitude: number; timeZone: string; method: Method; asr: "standard" | "hanafi" }
export type MasjidInput = Omit<Masjid, "id" | "orgId">;
export interface DayTime { adhan: string; iqamah?: string; iqamahAfter?: number; source: "calculated" | "admin"; approximated?: boolean }
export interface DayView { date: string; timeZone: string; times: Record<Prayer, DayTime>; jumuah?: JumuahSlot[]; special?: { kind: SpecialKind; title: string; time: string; note?: string }[] }
export interface Announcement { id: string; title: string; body: string; priority: "normal" | "urgent"; startsAt: string; endsAt: string | null; active: boolean }
export const SPECIAL_KINDS = ["eid_fitr", "eid_adha", "taraweeh", "tahajjud", "other"] as const;
export type SpecialKind = (typeof SPECIAL_KINDS)[number];
export interface SpecialEvent { kind: SpecialKind; title: string; startsOn: string; endsOn: string; time: string; note?: string }
export type MemberStatus = "pending" | "active" | "expired" | "cancelled";
export type CategoryKind = "individual" | "family" | "group";
export type Period = "year" | "month" | "once" | "none";
export type PayMethod = "cash" | "check" | "bank" | "other";
export const CATEGORY_KINDS: readonly CategoryKind[] = ["individual", "family", "group"];
export const PERIODS: readonly Period[] = ["year", "month", "once", "none"];
export const PAY_METHODS: readonly PayMethod[] = ["cash", "check", "bank", "other"];
export interface Category { id: string; name: string; kind: CategoryKind; feeCents: number; currency: string; period: Period; active: boolean }
export interface PublicCampaign { id: string; name: string; goalCents: number | null; raisedCents: number; percent: number | null; endsOn: string | null }
export type AttendanceStatus = "present" | "absent" | "late" | "excused";
export const ATTENDANCE_STATUSES: readonly AttendanceStatus[] = ["present", "late", "absent", "excused"];
export interface School { id: string; name: string; notifyAbsent: boolean; notifyLang: "en" | "ar" | "ur"; remindOverdue: boolean; slug: string | null; acceptingApplications: boolean }
export interface Student { id: string; schoolId: string; fullName: string; dateOfBirth: string | null; grade: string | null; status: "active" | "withdrawn" }
export interface Guardian { id: string; fullName: string; relationship: string | null; phone: string | null; email: string | null; isPrimary: boolean; portal: "none" | "invited" | "linked" }
export interface Klass { id: string; schoolId: string; name: string; active: boolean; students: number }
export interface RosterEntry { studentId: string; fullName: string; grade: string | null; status: AttendanceStatus | null; note: string | null }
export interface SummaryRow { studentId: string; fullName: string; present: number; absent: number; late: number; excused: number; marked: number; ratePercent: number | null }
export interface ImportReport { total: number; toCreate: number; duplicates: { line: number; name: string }[]; errors: { line: number; message: string }[]; ignoredColumns: string[]; committed: boolean; created: number }
export type ChargeStatus = "open" | "overdue" | "paid" | "void";
export const FEE_METHODS = ["cash", "check", "bank", "card", "other"] as const;
export type FeeMethod = (typeof FEE_METHODS)[number];
export interface Charge { id: string; studentId: string; studentName: string; description: string; amountCents: number; currency: string; dueOn: string; paidCents: number; balanceCents: number; status: ChargeStatus }
export interface PublicCharge { schoolName: string; studentName: string; description: string; amountCents: number; currency: string; dueOn: string; balanceCents: number; paid: boolean; online: boolean }
export type ApplicationStatus = "new" | "contacted" | "accepted" | "rejected" | "enrolled";
export const APPLICATION_STATUSES: readonly ApplicationStatus[] = ["new", "contacted", "accepted", "rejected", "enrolled"];
export interface Application { id: string; childName: string; dateOfBirth: string | null; grade: string | null; guardianName: string; guardianEmail: string; guardianPhone: string | null; notes: string | null; status: ApplicationStatus; studentId: string | null; createdAt: string }
export interface ApplyInput { childName: string; dateOfBirth?: string; grade?: string; guardianName: string; guardianEmail: string; guardianPhone?: string; notes?: string; website?: string }
export interface Assessment { id: string; classId: string; title: string; maxPoints: number; heldOn: string; graded: number; enrolled: number; averagePercent: number | null }
export interface GradeRow { studentId: string; fullName: string; score: number | null; note: string | null }
export interface StudentAverage { studentId: string; fullName: string; gradedCount: number; earned: number; possible: number; percent: number | null }
export interface PortalChild { studentId: string; fullName: string; grade: string | null; status: string; schoolName: string; classes: string[] }
export interface PortalOverview {
  attendance: { date: string; status: AttendanceStatus; class: string; note: string | null }[];
  grades: { title: string; class: string; heldOn: string; score: number; max: number }[];
  fees: { id: string; description: string; amountCents: number; currency: string; dueOn: string; paidCents: number; status: ChargeStatus }[];
}
export interface ReportPeriod { id: string; schoolId: string; name: string; startsOn: string; endsOn: string; published: boolean; cards: number }
export interface ReportCardSnapshot {
  student: { name: string; grade: string | null }; school: string; period: { name: string; startsOn: string; endsOn: string };
  classes: { name: string; attendance: { present: number; late: number; absent: number; excused: number }; grades: { title: string; heldOn: string; score: number; max: number }[]; averagePercent: number | null; comment: string | null }[];
}
export type PublicCategory = Omit<Category, "active">;
export interface MemberRow {
  id: string; categoryId: string; categoryName: string; fullName: string; email: string | null; phone: string | null; householdSize: number;
  status: MemberStatus; storedStatus: MemberStatus; startedOn: string | null; renewsOn: string | null; notes: string; source: "admin" | "online"; paidCents: number; lastPaidOn: string | null; createdAt: string;
}
export interface Payment { id: string; amountCents: number; currency: string; paidOn: string; method: PayMethod; reference: string | null; createdAt: string }
export interface MemberFilter { status?: MemberStatus; q?: string; expiring?: number }
export const FUNDS = ["general", "zakat", "sadaqah", "ramadan", "construction", "emergency", "other"] as const;
export type Fund = (typeof FUNDS)[number];
export const DONATION_METHODS = ["cash", "check", "bank", "card", "other"] as const;
export type DonationMethod = (typeof DONATION_METHODS)[number];
export interface Campaign { id: string; name: string; goalCents: number | null; fund: Fund; startsOn: string | null; endsOn: string | null; active: boolean; raisedCents: number; donations: number }
export interface Donation { id: string; campaignId: string | null; campaignName: string | null; fund: Fund; amountCents: number; currency: string; donatedOn: string; method: DonationMethod; donorName: string | null; donorEmail: string | null; anonymous: boolean; note: string | null; receiptNo: string; createdAt: string }
export interface DonationSummary { year: number; totalCents: number; gifts: number; donors: number; averageGiftCents: number; byFund: { fund: Fund; totalCents: number; gifts: number }[]; byMonth: { month: number; totalCents: number }[] }
export interface DonationFilter { fund?: Fund; year?: number; q?: string }
export interface JumuahSlot { khutbah: string; iqamah?: string; khateeb?: string; language?: string }
export type TimesBody = Partial<Record<Prayer, { adhan?: string | null; iqamah?: string | null; iqamahAfter?: number | null }>>;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: string[];
  constructor(status: number, code: string, message: string, details: string[] = []) { super(message); this.status = status; this.code = code; this.details = details; }
}

export interface ApiOptions {
  baseUrl?: string;
  /** Called when the server says we are not signed in (expired/revoked session) so the app can show sign-in. */
  onUnauthorized: () => void;
  /** Injected in tests (Node has no cookie jar). */
  fetch?: typeof fetch;
}

export function createApi(o: ApiOptions) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      // The session is an HttpOnly cookie the browser attaches itself; this script never sees the token.
      // x-requested-with is the CSRF proof: a cross-site page cannot send it (see ADR 0006).
      res = await (o.fetch ?? fetch)((o.baseUrl ?? "") + path, {
        method,
        credentials: "same-origin",
        headers: { "x-requested-with": "web", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ApiError(0, "network", "Could not reach the server.");
    }
    const json = res.status === 204 ? null : await res.json().catch(() => undefined);
    // A 200 that is not JSON means something other than our API answered (a misconfigured proxy returning index.html, a captive portal).
    if (res.ok && json === undefined) throw new ApiError(502, "bad_response", "Unexpected response from the server.");
    if (!res.ok) {
      const e = json?.error ?? {};
      if (res.status === 401 && e.code === "unauthenticated") o.onUnauthorized();
      throw new ApiError(res.status, e.code ?? "unknown", e.message ?? res.statusText, Array.isArray(e.details) ? e.details : []);
    }
    return json as T;
  }
  const get = <T>(p: string) => call<T>("GET", p);
  const post = <T>(p: string, b?: unknown) => call<T>("POST", p, b ?? {});

  return {
    signUp: (email: string, password: string, lang?: string) => post<{ ok: true }>("/v1/auth/signup", { email, password, ...(lang && { lang }) }),
    verifyEmail: (token: string) => post<{ ok: true }>("/v1/auth/verify-email", { token }),
    login: (email: string, password: string) => post<{ mfaRequired: boolean }>("/v1/auth/login", { email, password }),
    logout: () => post<null>("/v1/auth/logout"),
    forgotPassword: (email: string, lang?: string) => post<{ ok: true }>("/v1/auth/password/forgot", { email, ...(lang && { lang }) }),
    resetPassword: (token: string, password: string) => post<{ ok: true }>("/v1/auth/password/reset", { token, password }),
    me: () => get<Me>("/v1/me"),
    mfaEnroll: () => post<{ secret: string; uri: string }>("/v1/auth/mfa/enroll"),
    mfaConfirm: (code: string) => post<{ recoveryCodes: string[] }>("/v1/auth/mfa/confirm", { code }),
    mfaVerify: (code: string) => post<{ ok: true }>("/v1/auth/mfa/verify", { code }),
    listOrgs: async () => (await get<{ orgs: Org[] }>("/v1/orgs")).orgs,
    createOrg: (name: string) => post<{ id: string }>("/v1/orgs", { name }),
    listMembers: async (orgId: string) => (await get<{ members: Member[] }>(`/v1/orgs/${orgId}/members`)).members,
    setMemberRole: (orgId: string, userId: string, role: Role) => call<{ ok: true }>("PATCH", `/v1/orgs/${orgId}/members/${userId}`, { role }),
    listInvites: async (orgId: string) => (await get<{ invites: Invite[] }>(`/v1/orgs/${orgId}/invites`)).invites,
    invite: (orgId: string, email: string, role: Role) => post<{ id: string; emailed: boolean }>(`/v1/orgs/${orgId}/invites`, { email, role }),
    revokeInvite: (orgId: string, inviteId: string) => call<null>("DELETE", `/v1/orgs/${orgId}/invites/${inviteId}`),
    acceptInvite: (token: string) => post<{ orgId: string }>("/v1/invites/accept", { token }),
    listSchools: async (orgId: string) => (await get<{ schools: School[] }>(`/v1/orgs/${orgId}/school/schools`)).schools,
    createSchool: (orgId: string, name: string) => post<{ id: string }>(`/v1/orgs/${orgId}/school/schools`, { name }),
    listStudents: async (orgId: string, q = "") => (await get<{ students: Student[] }>(`/v1/orgs/${orgId}/school/students${q ? `?q=${encodeURIComponent(q)}` : ""}`)).students,
    createStudent: (orgId: string, s: { schoolId: string; fullName: string; grade?: string }) => post<{ id: string }>(`/v1/orgs/${orgId}/school/students`, s),
    importStudents: (orgId: string, schoolId: string, csv: string, dryRun: boolean) => post<ImportReport>(`/v1/orgs/${orgId}/school/students/import`, { schoolId, csv, dryRun }),
    listFees: async (orgId: string) => (await get<{ charges: Charge[] }>(`/v1/orgs/${orgId}/school/fees`)).charges,
    createFees: (orgId: string, b: { studentIds?: string[]; classId?: string; description: string; amountCents: number; dueOn: string }) => post<{ created: number }>(`/v1/orgs/${orgId}/school/fees`, b),
    recordFeePayment: (orgId: string, chargeId: string, b: { amountCents: number; method: FeeMethod; note?: string }) => post<{ receiptNo: string }>(`/v1/orgs/${orgId}/school/fees/${chargeId}/payments`, b),
    voidFee: (orgId: string, chargeId: string) => post<{ ok: true }>(`/v1/orgs/${orgId}/school/fees/${chargeId}/void`),
    sendReminders: (orgId: string) => post<{ charges: number; sent: number; failed: number }>(`/v1/orgs/${orgId}/school/fees/reminders`),
    sendInvoice: (orgId: string, chargeId: string) => post<{ sent: number; failed: number }>(`/v1/orgs/${orgId}/school/fees/${chargeId}/send`),
    publicCharge: (token: string) => get<PublicCharge>(`/v1/public/pay/${encodeURIComponent(token)}`),
    payStart: (token: string) => post<{ url: string }>(`/v1/public/pay/${encodeURIComponent(token)}/checkout`),
    listApplications: async (orgId: string, status?: ApplicationStatus) => (await get<{ applications: Application[] }>(`/v1/orgs/${orgId}/school/applications${status ? `?status=${status}` : ""}`)).applications,
    setApplicationStatus: (orgId: string, id: string, status: Exclude<ApplicationStatus, "enrolled">) => call<{ ok: true }>("PATCH", `/v1/orgs/${orgId}/school/applications/${id}`, { status }),
    enrollApplication: (orgId: string, id: string, classId?: string) => post<{ studentId: string }>(`/v1/orgs/${orgId}/school/applications/${id}/enroll`, classId ? { classId } : {}),
    publicAdmissions: (slug: string) => get<{ schoolName: string; lang: "en" | "ar" | "ur" }>(`/v1/public/schools/${encodeURIComponent(slug)}/admissions`),
    apply: (slug: string, a: ApplyInput) => post<{ ok: true }>(`/v1/public/schools/${encodeURIComponent(slug)}/apply`, a),
    listAssessments: async (orgId: string, classId: string) => (await get<{ assessments: Assessment[] }>(`/v1/orgs/${orgId}/school/classes/${classId}/assessments`)).assessments,
    createAssessment: (orgId: string, classId: string, a: { title: string; maxPoints: number; heldOn: string }) => post<{ id: string }>(`/v1/orgs/${orgId}/school/classes/${classId}/assessments`, a),
    getGradebook: (orgId: string, assessmentId: string) => get<{ assessment: { id: string; classId: string; title: string; maxPoints: number; heldOn: string }; rows: GradeRow[] }>(`/v1/orgs/${orgId}/school/assessments/${assessmentId}`),
    saveGrades: (orgId: string, assessmentId: string, marks: { studentId: string; score: number | null }[]) => call<{ saved: number }>("PUT", `/v1/orgs/${orgId}/school/assessments/${assessmentId}/grades`, { marks }),
    deleteAssessment: (orgId: string, assessmentId: string) => call<null>("DELETE", `/v1/orgs/${orgId}/school/assessments/${assessmentId}`),
    gradeSummary: (orgId: string, classId: string) => get<{ students: StudentAverage[]; classAveragePercent: number | null }>(`/v1/orgs/${orgId}/school/classes/${classId}/grades/summary`),
    invitePortal: (orgId: string, studentId: string, guardianId: string) => post<{ emailed: boolean }>(`/v1/orgs/${orgId}/school/students/${studentId}/guardians/${guardianId}/portal-invite`),
    revokePortal: (orgId: string, studentId: string, guardianId: string) => call<null>("DELETE", `/v1/orgs/${orgId}/school/students/${studentId}/guardians/${guardianId}/portal`),
    portalAccept: (token: string) => post<{ children: number }>("/v1/portal/accept", { token }),
    portalChildren: async () => (await get<{ children: PortalChild[] }>("/v1/portal/children")).children,
    portalOverview: (studentId: string) => get<PortalOverview>(`/v1/portal/children/${studentId}`),
    portalPay: (chargeId: string) => post<{ url: string }>(`/v1/portal/charges/${chargeId}/checkout`),
    listReportPeriods: async (orgId: string) => (await get<{ periods: ReportPeriod[] }>(`/v1/orgs/${orgId}/school/report-periods`)).periods,
    createReportPeriod: (orgId: string, b: { schoolId: string; name: string; startsOn: string; endsOn: string }) => post<{ id: string }>(`/v1/orgs/${orgId}/school/report-periods`, b),
    listReportComments: async (orgId: string, periodId: string, classId: string) => (await get<{ rows: { studentId: string; fullName: string; comment: string | null }[] }>(`/v1/orgs/${orgId}/school/report-periods/${periodId}/comments?classId=${classId}`)).rows,
    saveReportComment: (orgId: string, periodId: string, classId: string, studentId: string, comment: string) => call<{ ok: true }>("PUT", `/v1/orgs/${orgId}/school/report-periods/${periodId}/comments`, { classId, studentId, comment }),
    publishReportPeriod: (orgId: string, periodId: string) => post<{ published: number }>(`/v1/orgs/${orgId}/school/report-periods/${periodId}/publish`),
    listReportCards: async (orgId: string, periodId: string) => (await get<{ cards: { studentId: string; fullName: string }[] }>(`/v1/orgs/${orgId}/school/report-periods/${periodId}/cards`)).cards,
    getReportCard: (orgId: string, periodId: string, studentId: string) => get<ReportCardSnapshot>(`/v1/orgs/${orgId}/school/report-periods/${periodId}/cards/${studentId}`),
    portalReports: async (studentId: string) => (await get<{ reports: { periodName: string; publishedAt: string; snapshot: ReportCardSnapshot }[] }>(`/v1/portal/children/${studentId}/reports`)).reports,
    getStudent: (orgId: string, id: string) => get<{ student: Student; guardians: Guardian[]; classes: { id: string; name: string }[] }>(`/v1/orgs/${orgId}/school/students/${id}`),
    setStudentStatus: (orgId: string, id: string, status: "active" | "withdrawn") => call<{ ok: true }>("PATCH", `/v1/orgs/${orgId}/school/students/${id}`, { status }),
    addGuardian: (orgId: string, studentId: string, g: { fullName: string; relationship?: string; phone?: string; email?: string; isPrimary?: boolean }) => post<{ id: string }>(`/v1/orgs/${orgId}/school/students/${studentId}/guardians`, g),
    removeGuardian: (orgId: string, studentId: string, id: string) => call<null>("DELETE", `/v1/orgs/${orgId}/school/students/${studentId}/guardians/${id}`),
    listClasses: async (orgId: string) => (await get<{ classes: Klass[] }>(`/v1/orgs/${orgId}/school/classes`)).classes,
    createClass: (orgId: string, schoolId: string, name: string) => post<{ id: string }>(`/v1/orgs/${orgId}/school/classes`, { schoolId, name }),
    getClass: (orgId: string, id: string) => get<{ class: Klass; teachers: { userId: string; email: string }[]; students: Student[] }>(`/v1/orgs/${orgId}/school/classes/${id}`),
    enrol: (orgId: string, classId: string, studentId: string) => post<{ ok: true }>(`/v1/orgs/${orgId}/school/classes/${classId}/students`, { studentId }),
    unenrol: (orgId: string, classId: string, studentId: string) => call<null>("DELETE", `/v1/orgs/${orgId}/school/classes/${classId}/students/${studentId}`),
    assignTeacher: (orgId: string, classId: string, userId: string) => post<{ ok: true }>(`/v1/orgs/${orgId}/school/classes/${classId}/teachers`, { userId }),
    removeTeacher: (orgId: string, classId: string, userId: string) => call<null>("DELETE", `/v1/orgs/${orgId}/school/classes/${classId}/teachers/${userId}`),
    roster: async (orgId: string, classId: string, date: string) => (await get<{ roster: RosterEntry[] }>(`/v1/orgs/${orgId}/school/classes/${classId}/attendance?date=${date}`)).roster,
    setSchoolNotify: (orgId: string, schoolId: string, p: { notifyAbsent?: boolean; notifyLang?: "en" | "ar" | "ur"; remindOverdue?: boolean; acceptingApplications?: boolean; slug?: string }) => call<{ ok: true }>("PATCH", `/v1/orgs/${orgId}/school/schools/${schoolId}`, p),
    saveAttendance: (orgId: string, classId: string, date: string, marks: { studentId: string; status: AttendanceStatus }[]) => call<{ saved: number; notified: number }>("PUT", `/v1/orgs/${orgId}/school/classes/${classId}/attendance`, { date, marks }),
    attendanceSummary: async (orgId: string, classId: string, from: string, to: string) => (await get<{ rows: SummaryRow[] }>(`/v1/orgs/${orgId}/school/classes/${classId}/attendance/summary?from=${from}&to=${to}`)).rows,
    removeMember: (orgId: string, userId: string) => call<null>("DELETE", `/v1/orgs/${orgId}/members/${userId}`),
    changePassword: (oldPassword: string, newPassword: string) => post<{ ok: true }>("/v1/auth/password/change", { oldPassword, newPassword }),
    addMember: (orgId: string, email: string, role: Role) => post<{ id: string }>(`/v1/orgs/${orgId}/members`, { email, role }),
    listMasjids: async (orgId: string) => (await get<{ masjids: Masjid[] }>(`/v1/orgs/${orgId}/masjids`)).masjids,
    createMasjid: (orgId: string, m: MasjidInput) => post<{ id: string }>(`/v1/orgs/${orgId}/masjids`, m),
    getMasjid: (id: string) => get<Masjid>(`/v1/masjids/${id}`),
    updateMasjid: (id: string, patch: Partial<Omit<MasjidInput, "slug">>) => call<{ ok: true }>("PATCH", `/v1/masjids/${id}`, patch),
    setTimes: (id: string, times: TimesBody) => call<{ ok: true }>("PUT", `/v1/masjids/${id}/times`, times),
    listAnnouncements: async (masjidId: string) => (await get<{ announcements: Announcement[] }>(`/v1/masjids/${masjidId}/announcements`)).announcements,
    addAnnouncement: (masjidId: string, a: { title: string; body?: string; priority?: "normal" | "urgent"; endsAt?: string }) => post<{ id: string }>(`/v1/masjids/${masjidId}/announcements`, a),
    deleteAnnouncement: (masjidId: string, id: string) => call<null>("DELETE", `/v1/masjids/${masjidId}/announcements/${id}`),
    getJumuah: async (masjidId: string) => (await get<{ slots: JumuahSlot[] }>(`/v1/masjids/${masjidId}/jumuah`)).slots,
    setJumuah: (masjidId: string, slots: JumuahSlot[]) => call<{ ok: true }>("PUT", `/v1/masjids/${masjidId}/jumuah`, { slots }),
    getSpecial: async (masjidId: string) => (await get<{ events: SpecialEvent[] }>(`/v1/masjids/${masjidId}/special`)).events,
    setSpecial: (masjidId: string, events: SpecialEvent[]) => call<{ ok: true }>("PUT", `/v1/masjids/${masjidId}/special`, { events }),
    listCategories: async (orgId: string) => (await get<{ categories: Category[] }>(`/v1/orgs/${orgId}/membership/categories`)).categories,
    createCategory: (orgId: string, c: Omit<Category, "id">) => post<{ id: string }>(`/v1/orgs/${orgId}/membership/categories`, c),
    updateCategory: (orgId: string, id: string, patch: Partial<Omit<Category, "id">>) => call<{ ok: true }>("PATCH", `/v1/orgs/${orgId}/membership/categories/${id}`, patch),
    listMemberRecords: async (orgId: string, f: MemberFilter = {}) => {
      const q = new URLSearchParams(); if (f.status) q.set("status", f.status); if (f.q) q.set("q", f.q); if (f.expiring) q.set("expiring", String(f.expiring));
      return (await get<{ members: MemberRow[] }>(`/v1/orgs/${orgId}/membership/members${q.size ? `?${q}` : ""}`)).members;
    },
    createMemberRecord: (orgId: string, m: { categoryId: string; fullName: string; email?: string; phone?: string; householdSize?: number; renewsOn?: string }) => post<{ id: string }>(`/v1/orgs/${orgId}/membership/members`, m),
    approveMemberRecord: (orgId: string, id: string, renewsOn?: string) => post<{ ok: true }>(`/v1/orgs/${orgId}/membership/members/${id}/approve`, renewsOn ? { renewsOn } : {}),
    renewMemberRecord: (orgId: string, id: string, renewsOn: string) => post<{ ok: true }>(`/v1/orgs/${orgId}/membership/members/${id}/renew`, { renewsOn }),
    cancelMemberRecord: (orgId: string, id: string) => post<{ ok: true }>(`/v1/orgs/${orgId}/membership/members/${id}/cancel`),
    listPayments: async (orgId: string, id: string) => (await get<{ payments: Payment[] }>(`/v1/orgs/${orgId}/membership/members/${id}/payments`)).payments,
    addPayment: (orgId: string, id: string, p: { amountCents: number; method: PayMethod; paidOn?: string; reference?: string }) => post<{ id: string }>(`/v1/orgs/${orgId}/membership/members/${id}/payments`, p),
    publicCampaigns: (slug: string) => get<{ campaigns: PublicCampaign[]; currency: string; online: boolean }>(`/v1/public/masjids/${encodeURIComponent(slug)}/campaigns`),
    donate: (slug: string, campaignId: string, amountCents: number) => post<{ url: string }>(`/v1/public/masjids/${encodeURIComponent(slug)}/campaigns/${campaignId}/donate`, { amountCents }),
    publicCategories: async (slug: string) => (await get<{ categories: PublicCategory[] }>(`/v1/public/masjids/${encodeURIComponent(slug)}/membership`)).categories,
    publicSignup: (slug: string, a: { categoryId: string; fullName: string; email?: string; phone?: string; householdSize?: number; website?: string }) => post<{ ok: true }>(`/v1/public/masjids/${encodeURIComponent(slug)}/membership/signup`, a),
    listCampaigns: async (orgId: string) => (await get<{ campaigns: Campaign[] }>(`/v1/orgs/${orgId}/donations/campaigns`)).campaigns,
    createCampaign: (orgId: string, c: { name: string; goalCents?: number; fund?: Fund }) => post<{ id: string }>(`/v1/orgs/${orgId}/donations/campaigns`, c),
    updateCampaign: (orgId: string, id: string, patch: { active?: boolean; goalCents?: number | null }) => call<{ ok: true }>("PATCH", `/v1/orgs/${orgId}/donations/campaigns/${id}`, patch),
    listDonations: async (orgId: string, f: DonationFilter = {}) => {
      const q = new URLSearchParams(); if (f.fund) q.set("fund", f.fund); if (f.year) q.set("year", String(f.year)); if (f.q) q.set("q", f.q);
      return (await get<{ donations: Donation[] }>(`/v1/orgs/${orgId}/donations${q.size ? `?${q}` : ""}`)).donations;
    },
    recordDonation: (orgId: string, d: { amountCents: number; method: DonationMethod; fund?: Fund; campaignId?: string; donatedOn?: string; donorName?: string; donorEmail?: string; note?: string }) => post<{ id: string; receiptNo: string }>(`/v1/orgs/${orgId}/donations`, d),
    donationSummary: (orgId: string, year: number) => get<DonationSummary>(`/v1/orgs/${orgId}/donations/summary?year=${year}`),
    getTimes: (id: string, date?: string) => get<DayView>(`/v1/masjids/${id}/times${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  };
}
export type Api = ReturnType<typeof createApi>;
export const donationsExportUrl = (orgId: string, year: number) => `/v1/orgs/${orgId}/donations/export.csv?year=${year}`;
export const statementsUrl = (orgId: string, year: number) => `/v1/orgs/${orgId}/donations/statements.csv?year=${year}`;
export const attendanceCsvUrl = (orgId: string, classId: string, from: string, to: string) => `/v1/orgs/${orgId}/school/classes/${classId}/attendance/export.csv?from=${from}&to=${to}`;
export const feesCsvUrl = (orgId: string) => `/v1/orgs/${orgId}/school/fees/export.csv`;
export const gradesCsvUrl = (orgId: string, classId: string) => `/v1/orgs/${orgId}/school/classes/${classId}/grades/export.csv`;
export const exportUrl = (orgId: string) => `/v1/orgs/${orgId}/membership/export.csv`;
