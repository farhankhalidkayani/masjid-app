import { createServer } from "node:http";
import { Readable } from "node:stream";

/** Minimal Node http <-> Fetch adapter (replaces @hono/node-server; ADR 0001). */
export function serve(
  app: { fetch: (r: Request) => Response | Promise<Response> },
  opts: { port: number; hostname?: string; trustProxy?: boolean },
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    const fail = (status: number, code: string) => {
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code, message: code } }));
    };
    let url: URL;
    try { url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`); } catch { return fail(400, "bad_request"); }
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, x);
      // The client address comes from the socket (or, behind our own reverse proxy, the last X-Forwarded-For hop),
      // never from a header the client sent: anything claiming to be x-client-ip is discarded.
      const forwarded = opts.trustProxy ? headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() : undefined;
      headers.set("x-client-ip", forwarded || req.socket.remoteAddress || "unknown");
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const response = await app.fetch(new Request(url, {
        method: req.method, headers, ...(hasBody && { body: Readable.toWeb(req) as ReadableStream, duplex: "half" }),
      } as RequestInit));
      // Answered without reading the whole request body (e.g. 413): leftover bytes would poison the next request on a
      // keep-alive connection, so close it once this response is out.
      const headersOut = Object.fromEntries(response.headers);
      if (!req.readableEnded) {
        headersOut.connection = "close";
        res.once("finish", () => req.destroy());
      }
      res.writeHead(response.status, headersOut);
      if (response.body && req.method !== "HEAD") Readable.fromWeb(response.body as never).pipe(res); else res.end();
    } catch {
      fail(500, "internal");
    }
  });
  server.headersTimeout = 15_000;   // slowloris protection
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  return new Promise((resolve) => {
    server.listen(opts.port, opts.hostname ?? "0.0.0.0", () => {
      const addr = server.address();
      resolve({
        port: typeof addr === "object" && addr ? addr.port : opts.port,
        close: () => new Promise<void>((done) => { server.close(() => done()); server.closeIdleConnections(); }),
      });
    });
  });
}
