import net from "node:net";
import tls from "node:tls";
import { assertAddress, buildMessage, dotStuff, MailInputError } from "./mime.ts";

export class SmtpError extends Error {
  readonly code: number | null;
  constructor(message: string, code: number | null = null) { super(message); this.code = code; }
}

export interface SmtpConfig {
  host: string;
  port: number;
  /** true = TLS from the first byte (port 465). false = plain, then STARTTLS when the server offers it (port 587). */
  secure?: boolean;
  user?: string;
  pass?: string;
  from: string;
  /** Name announced in EHLO. */
  hello?: string;
  timeoutMs?: number;
  /** Refuse to send credentials over an unencrypted connection (default true). Only tests turn this off. */
  requireTls?: boolean;
  /** Extra TLS options (e.g. a private CA in tests). */
  tlsOptions?: tls.ConnectionOptions;
}

type Reply = { code: number; lines: string[] };

/** A line-oriented reader over a socket that can be swapped for its TLS version after STARTTLS. */
class Conn {
  private buf = "";
  private waiters: ((r: Reply) => void)[] = [];
  private fail: ((e: Error) => void)[] = [];
  private pending: string[] = [];
  private queue: Reply[] = [];
  sock: net.Socket;
  private timeoutMs: number;
  constructor(sock: net.Socket, timeoutMs: number) { this.sock = sock; this.timeoutMs = timeoutMs; this.attach(sock); }

  private attach(s: net.Socket) {
    s.setEncoding("utf8");
    s.on("data", (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf("\r\n")) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2);
        this.pending.push(line);
        if (/^\d{3} |^\d{3}$/.test(line)) { // final line of a (possibly multi-line) reply
          const r = { code: Number(line.slice(0, 3)), lines: this.pending.map((l) => l.slice(4)) };
          this.pending = [];
          const w = this.waiters.shift(); if (w) w(r); else this.queue.push(r);
        }
      }
    });
    const die = (e: Error) => { for (const f of this.fail.splice(0)) f(e); this.waiters.length = 0; };
    s.on("error", die);
    s.on("close", () => die(new SmtpError("connection closed by the server")));
  }

  reply(): Promise<Reply> {
    const q = this.queue.shift();
    if (q) return Promise.resolve(q);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.sock.destroy(); reject(new SmtpError("timed out waiting for the server")); }, this.timeoutMs);
      this.waiters.push((r) => { clearTimeout(t); resolve(r); });
      this.fail.push((e) => { clearTimeout(t); reject(e); });
    });
  }
  write(s: string) { this.sock.write(s); }
  async cmd(line: string, ok: number[]): Promise<Reply> {
    this.write(line + "\r\n");
    return this.expect(ok);
  }
  async expect(ok: number[]): Promise<Reply> {
    const r = await this.reply();
    if (!ok.includes(r.code)) throw new SmtpError(`server replied ${r.code} ${r.lines.join(" ")}`.slice(0, 300), r.code);
    return r;
  }
  upgrade(host: string, opts: tls.ConnectionOptions): Promise<void> {
    this.sock.removeAllListeners("data"); this.sock.removeAllListeners("error"); this.sock.removeAllListeners("close");
    return new Promise((resolve, reject) => {
      const t = tls.connect({ socket: this.sock, servername: host, ...opts }, () => { this.sock = t; this.attach(t); resolve(); });
      t.once("error", reject);
    });
  }
}

/** Plain SMTP client (RFC 5321 + STARTTLS RFC 3207 + AUTH PLAIN/LOGIN). Works with any relay; the provider is just configuration. */
export function createSmtpMailer(cfg: SmtpConfig) {
  assertAddress(cfg.from);
  const timeout = cfg.timeoutMs ?? 15_000, hello = cfg.hello ?? "localhost";

  async function send(m: { to: string; subject: string; text: string }): Promise<void> {
    const data = buildMessage({ from: cfg.from, to: m.to, subject: m.subject, text: m.text }); // validates addresses and headers first
    const sock = await new Promise<net.Socket>((resolve, reject) => {
      const t = setTimeout(() => { s.destroy(); reject(new SmtpError("connection timed out")); }, timeout);
      const done = (x: net.Socket) => { clearTimeout(t); resolve(x); };
      const s: net.Socket = cfg.secure ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, ...cfg.tlsOptions }, () => done(s)) : net.connect({ host: cfg.host, port: cfg.port }, () => done(s));
      s.once("error", (e) => { clearTimeout(t); reject(new SmtpError(`cannot connect: ${e.message}`)); });
    });
    const c = new Conn(sock, timeout);
    try {
      await c.expect([220]);
      let caps = (await c.cmd(`EHLO ${hello}`, [250])).lines.map((l) => l.toUpperCase());
      let encrypted = !!cfg.secure;
      if (!encrypted && caps.some((l) => l === "STARTTLS")) {
        await c.cmd("STARTTLS", [220]);
        await c.upgrade(cfg.host, cfg.tlsOptions ?? {});
        encrypted = true;
        caps = (await c.cmd(`EHLO ${hello}`, [250])).lines.map((l) => l.toUpperCase());
      }
      if (cfg.user) {
        if (!encrypted && cfg.requireTls !== false) throw new SmtpError("refusing to send credentials over an unencrypted connection");
        const auth = caps.find((l) => l.startsWith("AUTH")) ?? "";
        if (auth.includes("PLAIN")) await c.cmd(`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.pass ?? ""}`).toString("base64")}`, [235]);
        else if (auth.includes("LOGIN")) {
          await c.cmd("AUTH LOGIN", [334]);
          await c.cmd(Buffer.from(cfg.user).toString("base64"), [334]);
          await c.cmd(Buffer.from(cfg.pass ?? "").toString("base64"), [235]);
        } else throw new SmtpError("the server offers no supported login method");
      }
      await c.cmd(`MAIL FROM:<${cfg.from}>`, [250]);
      await c.cmd(`RCPT TO:<${m.to}>`, [250, 251]);
      await c.cmd("DATA", [354]);
      c.write(dotStuff(data) + "\r\n.\r\n");
      await c.expect([250]);
      c.write("QUIT\r\n");
      await c.expect([221]).catch(() => undefined); // be polite: wait for the goodbye (the message is already accepted)
    } finally {
      c.sock.destroy();
    }
  }
  return { send };
}

export { MailInputError };
