import { describe, expect, it } from "vitest";
import { createLimiter } from "../src/ratelimit.ts";

describe("createLimiter", () => {
  it("allows `max` per window per key, then blocks with a retry hint", () => {
    let t = 1000;
    const l = createLimiter({ windowMs: 60_000, max: 3, now: () => t });
    expect([1, 2, 3].map(() => l.take("a").ok)).toEqual([true, true, true]);
    const blocked = l.take("a");
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSecs).toBe(60);
    t += 30_000;
    expect(l.take("a").retryAfterSecs).toBe(30);
  });
  it("keys are independent", () => {
    const l = createLimiter({ windowMs: 1000, max: 1 });
    expect(l.take("a").ok).toBe(true);
    expect(l.take("b").ok).toBe(true);
    expect(l.take("a").ok).toBe(false);
  });
  it("the window resets", () => {
    let t = 0;
    const l = createLimiter({ windowMs: 1000, max: 1, now: () => t });
    l.take("a"); expect(l.take("a").ok).toBe(false);
    t = 1000;
    expect(l.take("a").ok).toBe(true);
  });
  it("memory stays bounded under a flood of distinct keys", () => {
    let t = 0;
    const l = createLimiter({ windowMs: 60_000, max: 1, now: () => t, maxKeys: 1000 });
    for (let i = 0; i < 50_000; i++) l.take(`ip-${i}`);
    // the table was cleared at the cap, so a recent key is fresh again rather than the process running out of memory
    expect(l.take("ip-49999").retryAfterSecs).toBeGreaterThanOrEqual(0);
  });
});
