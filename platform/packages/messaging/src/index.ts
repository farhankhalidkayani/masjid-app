export { createSmtpMailer, SmtpError, type SmtpConfig } from "./smtp.ts";
export { createResendMailer, ResendError, type ResendConfig } from "./resend.ts";
export { assertAddress, assertHeaderText, buildMessage, dotStuff, encodeHeader, MailInputError } from "./mime.ts";
export { isLocale, pickLocale, renderEmail, type EmailKind, type EmailVars, type Locale } from "./templates.ts";

/** The shape auth (and everything else) needs: send one plain-text email. */
export interface Mailer { send(m: { to: string; subject: string; text: string }): Promise<void> }

/** Development: print instead of sending. */
export const consoleMailer: Mailer = { send: async (m) => console.log(JSON.stringify({ level: "info", msg: "email (dev, not sent)", to: m.to, subject: m.subject, text: m.text })) };

/** Tests: collect what would have been sent. */
export function memoryMailer() {
  const sent: { to: string; subject: string; text: string }[] = [];
  return { sent, send: async (m: { to: string; subject: string; text: string }) => void sent.push(m) } satisfies Mailer & { sent: unknown[] };
}
