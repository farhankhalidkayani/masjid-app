import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createResendMailer, ResendError } from "../src/index.ts";

const KEY = "re_test_SECRET123456";
let server: ReturnType<typeof createServer>, baseUrl: string;
let seen: { headers: IncomingMessage["headers"]; url: string; body: any }[] = [];
let reply: { status: number; body: unknown; delayMs?: number } = { status: 200, body: { id: "1" } };

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ headers: req.headers, url: req.url!, body: JSON.parse(raw) });
      setTimeout(() => { res.writeHead(reply.status, { "content-type": "application/json" }); res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body)); }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
const mk = (o: Partial<Parameters<typeof createResendMailer>[0]> = {}) => createResendMailer({ apiKey: KEY, from: "noreply@mosque.org", baseUrl, ...o });
const reset = (r = { status: 200, body: {} as unknown, delayMs: 0 }) => { seen = []; reply = r; };

describe("Resend mailer over real HTTP", () => {
  it("POSTs the documented JSON with a bearer key, and Arabic text survives", async () => {
    reset();
    await mk().send({ to: "sara@example.com", subject: "تحقق من بريدك الإلكتروني", text: "رابط: https://app.example.com/verify-email?token=abc\nسطر ثان" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("/emails");
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.headers["content-type"]).toBe("application/json");
    expect(seen[0]!.body).toEqual({ from: "noreply@mosque.org", to: ["sara@example.com"], subject: "تحقق من بريدك الإلكتروني", text: "رابط: https://app.example.com/verify-email?token=abc\nسطر ثان" });
  });
  it("refuses bad recipients and header injection before any request is made", async () => {
    reset();
    for (const to of ["a@b.co, evil@x.co", "a b@c.co", "x", "a@b.co\r\nBcc: z@z.co", ""]) await expect(mk().send({ to, subject: "s", text: "t" })).rejects.toThrow();
    await expect(mk().send({ to: "a@b.co", subject: "s\r\nBcc: z@z.co", text: "t" })).rejects.toThrow(/line breaks/);
    expect(seen).toHaveLength(0);
  });
  it("API errors become ResendError with the status; the key never appears in the message", async () => {
    reset({ status: 422, body: { name: "validation_error", message: `The from domain is not verified (key ${KEY})` }, delayMs: 0 });
    const e = await mk().send({ to: "a@b.co", subject: "s", text: "t" }).catch((x) => x);
    expect(e).toBeInstanceOf(ResendError);
    expect(e.status).toBe(422);
    expect(e.message).toContain("not verified");
    expect(e.message).not.toContain(KEY);
    expect(e.message).not.toContain("a@b.co");
  });
  it("429, 500 and a non-JSON error body are all reported without crashing", async () => {
    for (const r of [{ status: 429, body: { message: "rate" } }, { status: 500, body: "<html>oops</html>" }, { status: 401, body: "" }]) {
      reset({ ...r, delayMs: 0 });
      await expect(mk().send({ to: "a@b.co", subject: "s", text: "t" })).rejects.toMatchObject({ status: r.status });
    }
  });
  it("a slow server times out, and an unreachable one is a network error (neither leaks the key)", async () => {
    reset({ status: 200, body: {}, delayMs: 300 });
    const slow = await mk({ timeoutMs: 50 }).send({ to: "a@b.co", subject: "s", text: "t" }).catch((x) => x);
    expect(slow.message).toBe("Resend request timed out");
    const down = await mk({ baseUrl: "http://127.0.0.1:1" }).send({ to: "a@b.co", subject: "s", text: "t" }).catch((x) => x);
    expect(down).toBeInstanceOf(ResendError);
    expect(down.message).not.toContain(KEY);
  });
  it("misconfiguration fails at startup: bad key shape, bad sender", () => {
    expect(() => createResendMailer({ apiKey: "nope", from: "a@b.co" })).toThrow(/re_/);
    expect(() => createResendMailer({ apiKey: KEY, from: "Mosque <a@b.co>" })).toThrow();
  });
});
