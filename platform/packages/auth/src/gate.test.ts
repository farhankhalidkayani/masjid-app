import { describe, expect, it } from "vitest";
import { BusyError, createGate } from "./gate.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("createGate", () => {
  it("never runs more than `max` at once, and runs everything that fits in the queue", async () => {
    const run = createGate(3, 100);
    let active = 0, peak = 0, done = 0;
    await Promise.all(Array.from({ length: 30 }, () => run(async () => { active++; peak = Math.max(peak, active); await sleep(5); active--; done++; })));
    expect([peak, done]).toEqual([3, 30]);
  });
  it("rejects with BusyError once the queue is full, and recovers afterwards", async () => {
    const run = createGate(1, 2);
    let release!: () => void;
    const hold = run(() => new Promise<void>((r) => { release = r; }));
    const q1 = run(async () => 1), q2 = run(async () => 2);
    await expect(run(async () => 3)).rejects.toBeInstanceOf(BusyError);
    release();
    expect(await Promise.all([hold, q1, q2])).toEqual([undefined, 1, 2]);
    expect(await run(async () => "ok")).toBe("ok");
  });
  it("a failing task releases its slot", async () => {
    const run = createGate(1, 5);
    await expect(run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await run(async () => "next")).toBe("next");
  });
  it("preserves order for queued tasks", async () => {
    const run = createGate(1, 10);
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4].map((n) => run(async () => { await sleep(2); order.push(n); })));
    expect(order).toEqual([1, 2, 3, 4]);
  });
});
