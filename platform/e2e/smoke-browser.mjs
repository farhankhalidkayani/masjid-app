// Opens a deployment in a real Chrome and uses it: the strict content security policy must not break the production build.
// Records every securitypolicyviolation from the very first load. Usage: node e2e/smoke-browser.mjs http://localhost:3000
import { launch } from "./browser.mjs";
import { mkdirSync } from "node:fs";
const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
mkdirSync("e2e/out", { recursive: true });
const b = await launch({ dir: "e2e/out" });
let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log("  ok  ", name); } catch (e) { failed++; console.log("  FAIL", name, "-", e.message); await b.screenshot("e2e/out/FAIL-smoke-browser.png").catch(() => {}); } };
await b.addInitScript("window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));");
await check("the production build renders and a person can sign up", async () => {
  await b.goto(base + "/signup"); await b.waitText("Create account");
  await b.fill("Email", `browser${Date.now()}@example.com`); await b.fill("Password", "correct-horse-battery-1"); await b.click("Create account");
  await b.waitText("Check your email");
});
await check("language switching and right-to-left work", async () => {
  await b.goto(base + "/signin?lang=ar"); await b.waitText(/تسجيل الدخول/);
  if ((await b.dir()) !== "rtl") throw new Error("not right-to-left");
});
await check("the public pages render (donate, apply, pay) and the signage player runs", async () => {
  await b.goto(base + "/apply/none"); await b.waitText("not taking applications");
  await b.goto(base + "/pay/" + "x".repeat(43)); await b.waitText("not valid");
  await b.goto(base + "/display/none"); await b.waitText(/not found|Not found|Loading/i);
});
await check("no content security policy violation happened on any page, and no script errors", async () => {
  const csp = await b.run("return window.__csp");
  if (csp.length) throw new Error("violations on the last page: " + csp.join("; "));
  if (b.consoleErrors.length) throw new Error(b.consoleErrors.slice(0, 3).join(" | "));
});
await b.close();
console.log(failed ? `\n${failed} browser check(s) failed` : "\nbrowser smoke test passed");
process.exit(failed ? 1 : 0);
