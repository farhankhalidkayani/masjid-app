import type { Pool } from "pg";
import { claimFeeReminders, releaseFeeReminders } from "@platform/school-domain";
import { renderEmail, type Mailer } from "@platform/messaging";

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200); // names go into a subject line: no line breaks
const money = (cents: number, currency: string) => { try { return new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(cents / 100); } catch { return `${(cents / 100).toFixed(2)} ${currency}`; } };

export interface ReminderDeps { pool: Pool; mailer: Mailer; publicOrigin: string; log: (l: Record<string, unknown>) => void }

/**
 * Emails guardians about overdue fees. `orgId` + `userId`: staff pressing "send now" for one organisation (ignores the school's opt-in).
 * Neither: the scheduled job, for every school that opted in. Each charge is reminded at most once a week; a failed send is released so
 * the next run retries it; one failing recipient never stops the others. Returns how many emails were sent and failed.
 */
export async function sendFeeReminders(d: ReminderDeps, o: { orgId?: string; userId?: string } = {}): Promise<{ charges: number; sent: number; failed: number }> {
  const res = { charges: 0, sent: 0, failed: 0 };
  const retryLater: string[] = [];   // released only after the run: releasing inside the loop would let the next round claim (and email) them again at once
  for (let round = 0; round < 5; round++) {
    const batch = await claimFeeReminders(d.pool, o.userId ?? null, o.orgId ?? null, 100);
    if (!batch.length) break;
    for (const r of batch) {
      res.charges++;
      let ok = true;
      for (const to of r.emails) {
        try {
          await d.mailer.send({ to, ...renderEmail("fee_reminder", r.lang, { student: oneLine(r.studentName), school: oneLine(r.schoolName), item: oneLine(r.description), amount: money(r.balanceCents, r.currency), date: r.dueOn, link: `${d.publicOrigin}/pay/${r.token}` }) });
          res.sent++;
        } catch (e) { ok = false; res.failed++; d.log({ level: "error", msg: "fee reminder email failed", error: String((e as Error)?.message) }); }
      }
      if (!ok) retryLater.push(r.chargeId);
    }
  }
  if (retryLater.length) await releaseFeeReminders(d.pool, o.userId ?? null, retryLater).catch(() => undefined);
  return res;
}

/** Runs the scheduled reminder job now and then. Safe with several instances: claiming is atomic in the database. */
export function startReminderJob(d: ReminderDeps, o: { everyMs?: number; firstAfterMs?: number } = {}): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { const r = await sendFeeReminders(d); if (r.charges) d.log({ level: "info", msg: "fee reminders", ...r }); }
    catch (e) { d.log({ level: "error", msg: "fee reminder job failed", error: String((e as Error)?.message) }); }
    finally { running = false; }
  };
  const first = setTimeout(() => void tick(), o.firstAfterMs ?? 60_000);
  const every = setInterval(() => void tick(), o.everyMs ?? 6 * 3600_000);
  first.unref(); every.unref();
  return () => { clearTimeout(first); clearInterval(every); };
}
