import crypto from "crypto";

/** True when the request carries `Authorization: Bearer $CRON_SECRET`. Fails closed if the secret isn't set. */
export function validCronRequest(req: Request, secret = process.env.CRON_SECRET): boolean {
  if (!secret) return false;
  const a = Buffer.from(req.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
