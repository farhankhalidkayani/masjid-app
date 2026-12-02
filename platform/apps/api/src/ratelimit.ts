// In-memory fixed-window rate limiter. ponytail: per process; with several API instances use a shared store (Postgres) so limits are global.
export interface Limiter { take: (key: string) => { ok: boolean; retryAfterSecs: number } }

export function createLimiter(o: { windowMs: number; max: number; now?: () => number; maxKeys?: number }): Limiter {
  const hits = new Map<string, { n: number; reset: number }>();
  const now = o.now ?? Date.now, maxKeys = o.maxKeys ?? 50_000;
  let nextSweep = 0;
  return {
    take(key) {
      const t = now();
      if (t >= nextSweep || hits.size > maxKeys) { // amortised cleanup so an attacker cannot grow memory without bound
        for (const [k, v] of hits) if (v.reset <= t) hits.delete(k);
        nextSweep = t + o.windowMs;
        if (hits.size > maxKeys) hits.clear(); // under a key-flood, forgetting is safer than running out of memory
      }
      const h = hits.get(key);
      if (!h || h.reset <= t) { hits.set(key, { n: 1, reset: t + o.windowMs }); return { ok: true, retryAfterSecs: 0 }; }
      h.n++;
      return h.n <= o.max ? { ok: true, retryAfterSecs: 0 } : { ok: false, retryAfterSecs: Math.max(1, Math.ceil((h.reset - t) / 1000)) };
    },
  };
}
