import crypto from "crypto";

// Standard carrier opt-out keywords. Matched on the whole reply, so "stop by
// tomorrow?" doesn't opt anyone out.
const STOP_WORDS = new Set(["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "optout", "opt out"]);

export function isStopReply(text: string | null | undefined): boolean {
  const word = (text ?? "").trim().toLowerCase().replace(/[.!]+$/, "");
  return STOP_WORDS.has(word);
}

export const SMS_OPT_OUT_TEXT = "Reply STOP to opt out";

/** Appends the opt-out line to marketing SMS (campaigns, automations), once. */
export function withSmsOptOut(text: string): string {
  return text.includes(SMS_OPT_OUT_TEXT) ? text : `${text.trimEnd()}\n${SMS_OPT_OUT_TEXT}`;
}

// Unsubscribe links carry the patient id plus an HMAC, so no token table is
// needed. The key is derived from the service-role key with a fixed label.
// shortcut: rotating SUPABASE_SERVICE_ROLE_KEY invalidates old unsubscribe links; move to a dedicated secret if keys are rotated often.
function unsubscribeKey(secret = process.env.SUPABASE_SERVICE_ROLE_KEY): Buffer {
  if (!secret) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return crypto.createHmac("sha256", secret).update("keptcare:unsubscribe:v1").digest();
}

function sign(patientId: string, secret?: string): string {
  return crypto.createHmac("sha256", unsubscribeKey(secret)).update(patientId).digest("base64url");
}

export function unsubscribeToken(patientId: string, secret?: string): string {
  return `${patientId}.${sign(patientId, secret)}`;
}

/** Returns the patient id if the token is genuine, else null. */
export function verifyUnsubscribeToken(token: string | null | undefined, secret?: string): string | null {
  const [patientId, mac] = (token ?? "").split(".");
  if (!patientId || !mac || !/^[0-9a-f-]{36}$/i.test(patientId)) return null;
  const a = Buffer.from(mac);
  const b = Buffer.from(sign(patientId, secret));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? patientId : null;
}

/** Footer for every patient email: who sent it and a one-click unsubscribe link. */
export function emailUnsubscribeFooter(patientId: string, practiceName: string, appUrl?: string) {
  const url = unsubscribeUrl(patientId, appUrl);
  const safeName = practiceName.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return {
    html: `<hr style="border:none;border-top:1px solid #ddd;margin:24px 0 12px"><p style="font-size:12px;color:#777">You're receiving this because you're a patient of ${safeName}. <a href="${url}">Unsubscribe from these emails</a>.</p>`,
    text: `\n\n--\nYou're receiving this because you're a patient of ${practiceName}.\nUnsubscribe: ${url}`,
  };
}

export function unsubscribeUrl(patientId: string, appUrl = process.env.NEXT_PUBLIC_APP_URL ?? ""): string {
  return `${appUrl.replace(/\/$/, "")}/unsubscribe?token=${encodeURIComponent(unsubscribeToken(patientId))}`;
}
