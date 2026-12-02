/** Thrown when the server is too busy to start another expensive operation; the API answers 503 + Retry-After. */
export class BusyError extends Error { constructor() { super("busy"); } }

/**
 * Runs at most `max` tasks at once and queues up to `maxQueue` more; beyond that it rejects immediately.
 * scrypt uses ~134 MB per hash, so unbounded concurrent logins could exhaust memory (ADR 0003).
 */
export function createGate(max: number, maxQueue: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= max) {
      if (waiting.length >= maxQueue) throw new BusyError();
      await new Promise<void>((resolve) => waiting.push(resolve)); // slot is handed over directly, so `active` stays counted
    } else active++;
    try { return await fn(); }
    finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}
