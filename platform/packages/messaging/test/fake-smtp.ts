// A small SMTP server for tests: records the whole conversation and can behave badly on purpose.
import net from "node:net";
import tls from "node:tls";

export interface FakeOptions {
  auth?: { user: string; pass: string; methods?: ("PLAIN" | "LOGIN")[] };
  startTls?: { key: string; cert: string };
  implicitTls?: { key: string; cert: string };
  rejectRcpt?: string;          // reply 550 to RCPT TO containing this text
  greeting?: string;            // replace the 220 greeting (e.g. "554 no service")
  silent?: boolean;             // accept the connection and never speak
  dropAfterData?: boolean;      // close the connection instead of answering the message
}

export interface Mail { from: string; to: string[]; data: string }

export async function startFakeSmtp(o: FakeOptions = {}) {
  const transcript: string[] = [];
  const mails: Mail[] = [];
  const open = new Set<net.Socket>();

  const handle = (raw: net.Socket) => {
    let sock: net.Socket = raw;
    open.add(raw); raw.on("close", () => open.delete(raw));
    let buf = "", inData = false, data = "", authed = !o.auth, from = "", to: string[] = [], authStep: "user" | "pass" | null = null, authUser = "";
    const say = (l: string) => sock.write(l + "\r\n");
    const caps = () => {
      const c = ["250-fake.example", "250-8BITMIME"];
      if (o.startTls && !(sock instanceof tls.TLSSocket)) c.push("250-STARTTLS");
      if (o.auth) c.push(`250-AUTH ${(o.auth.methods ?? ["PLAIN", "LOGIN"]).join(" ")}`);
      c.push("250 SIZE 10485760");
      return c;
    };
    const onLine = (line: string) => {
      if (inData) {
        if (line === ".") { inData = false; mails.push({ from, to, data }); if (o.dropAfterData) return sock.destroy(); return say("250 queued"); }
        data += (line.startsWith("..") ? line.slice(1) : line) + "\r\n"; // undo dot-stuffing
        return;
      }
      transcript.push(authStep ? "<auth-secret>" : line);
      if (authStep === "user") { authUser = Buffer.from(line, "base64").toString(); authStep = "pass"; return say("334 UGFzc3dvcmQ6"); }
      if (authStep === "pass") { authStep = null; const ok = authUser === o.auth!.user && Buffer.from(line, "base64").toString() === o.auth!.pass; authed = ok; return say(ok ? "235 ok" : "535 bad credentials"); }
      const [verb = ""] = line.split(" ");
      switch (verb.toUpperCase()) {
        case "EHLO": return caps().forEach(say);
        case "STARTTLS": {
          say("220 go ahead");
          const upgraded = new tls.TLSSocket(raw, { isServer: true, key: o.startTls!.key, cert: o.startTls!.cert });
          sock = upgraded; upgraded.setEncoding("utf8"); upgraded.on("data", feed); return;
        }
        case "AUTH": {
          const [, method, arg] = line.split(" ");
          if (method?.toUpperCase() === "PLAIN" && arg) { const [, u, p] = Buffer.from(arg, "base64").toString().split("\0"); authed = u === o.auth!.user && p === o.auth!.pass; return say(authed ? "235 ok" : "535 bad credentials"); }
          if (method?.toUpperCase() === "LOGIN") { authStep = "user"; return say("334 VXNlcm5hbWU6"); }
          return say("504 unsupported");
        }
        case "MAIL": if (!authed) return say("530 authentication required"); from = /<(.*)>/.exec(line)?.[1] ?? ""; to = []; return say("250 ok");
        case "RCPT": { const r = /<(.*)>/.exec(line)?.[1] ?? ""; if (o.rejectRcpt && r.includes(o.rejectRcpt)) return say("550 no such user"); to.push(r); return say("250 ok"); }
        case "DATA": inData = true; data = ""; return say("354 end with <CRLF>.<CRLF>");
        case "QUIT": say("221 bye"); return sock.end();
        default: return say("500 what?");
      }
    };
    const feed = (d: string | Buffer) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); onLine(l); }
    };
    if (o.silent) return;
    raw.setEncoding("utf8");
    raw.on("data", (d) => { if (sock === raw) feed(d); });
    raw.on("error", () => {});
    say(o.greeting ?? "220 fake.example ESMTP ready");
  };

  const server: net.Server = o.implicitTls
    ? tls.createServer({ key: o.implicitTls.key, cert: o.implicitTls.cert }, handle)
    : net.createServer(handle);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port, transcript, mails,
    close: () => new Promise<void>((r) => { for (const s of open) s.destroy(); server.close(() => r()); }),
  };
}
