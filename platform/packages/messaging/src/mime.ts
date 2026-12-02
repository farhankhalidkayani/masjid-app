import { randomUUID } from "node:crypto";

/** Thrown for anything that could be used to inject headers or commands (CR, LF, NUL in addresses or subjects). */
export class MailInputError extends Error {}

/** One bare address, no display name, no angle brackets. Strict on purpose: this is the SMTP envelope. */
export function assertAddress(a: string): string {
  if (typeof a !== "string" || a.length > 254 || !/^[^\s<>()[\]\\,;:@"\x00-\x1f]+@[^\s<>()[\]\\,;:@"\x00-\x1f]+\.[^\s<>()[\]\\,;:@"\x00-\x1f]+$/.test(a)) throw new MailInputError("invalid address");
  return a;
}

/** Subject or other header text: any line break would let a caller add headers (or a whole second message). */
export function assertHeaderText(s: string): string {
  if (/[\r\n\x00]/.test(s)) throw new MailInputError("line breaks are not allowed in headers");
  return s;
}

/** RFC 2047 encoded-word (UTF-8, base64), split so each word stays under 75 characters. ASCII passes through unchanged. */
export function encodeHeader(s: string): string {
  assertHeaderText(s);
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words: string[] = [];
  let cur = "";
  for (const ch of s) { // never split inside a character
    if (Buffer.byteLength(cur + ch) > 36) { words.push(cur); cur = ""; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join("\r\n ");
}

const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, "$&\r\n").trimEnd();

export interface Message { from: string; to: string; subject: string; text: string; date?: Date; domain?: string }

/** A complete RFC 5322 message: UTF-8 text body as base64 so no byte in it can be mistaken for protocol syntax. */
export function buildMessage(m: Message): string {
  assertAddress(m.from); assertAddress(m.to);
  const domain = (m.domain ?? m.from.split("@")[1]!).replace(/[^a-z0-9.-]/gi, "");
  return [
    `From: ${m.from}`, `To: ${m.to}`, `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${(m.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${domain}>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64", "Auto-Submitted: auto-generated", "", wrap76(Buffer.from(m.text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64")),
  ].join("\r\n");
}

/** SMTP transparency: a line starting with "." gets another ".", and the body ends with CRLF.CRLF. */
export const dotStuff = (data: string) => data.replace(/^\./gm, "..").replace(/\r?\n/g, "\r\n");
