import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { mapSendexaStatus, validSendexaSignature } from "@/lib/sendexa";
import { normalizePhone } from "@/lib/twilio";
import { isStopReply } from "@/lib/opt-out";

export const runtime = "nodejs";

// POST /api/sendexa/webhook — Sendexa delivery events for SMS / WhatsApp / email,
// plus inbound replies (a STOP reply opts the number out).
// Add this URL in Sendexa (Dashboard → Settings → Webhooks), generate a secret
// and set it as SENDEXA_WEBHOOK_SECRET. Updates communication_logs by messageId.
export async function POST(req: Request) {
  const secret = process.env.SENDEXA_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Webhook not configured" }, { status: 500 });
  }

  const raw = await req.text();
  // Sendexa's general webhook docs use X-Signature; the email and WhatsApp pages use X-Sendexa-Signature.
  const signature = req.headers.get("x-signature") ?? req.headers.get("x-sendexa-signature");
  if (!validSendexaSignature(secret, raw, signature)) {
    console.error("[sendexa] webhook rejected: bad signature", {
      webhookId: req.headers.get("x-webhook-id"),
    });
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }

  type Fields = {
    messageId?: string;
    status?: string;
    error?: string | { message?: string; code?: string };
    from?: string;
    text?: string | { body?: string };
    message?: string;
  };
  let payload: Fields & { event?: string; data?: Fields };
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  // shortcut: Sendexa documents one flat sample ({ messageId, status }) and
  // examples using { event, data }; we accept both. Confirm with a live event.
  const fields = payload.data ?? payload;

  // Inbound reply (#14). WhatsApp documents "message.inbound" with data.from and
  // data.text.body; SMS inbound isn't documented, so any "*.inbound" event is accepted.
  if (payload.event?.toLowerCase().endsWith(".inbound")) {
    const text = typeof fields.text === "string" ? fields.text : fields.text?.body ?? fields.message;
    const phone = normalizePhone(fields.from ?? "");
    if (phone && isStopReply(text)) {
      const { data: changed, error } = await supabaseAdmin.rpc("opt_out_phone", { _e164: phone });
      if (error) {
        console.error("[sendexa] opt-out failed", { error });
        return NextResponse.json({ error: "Opt-out failed" }, { status: 500 });
      }
      console.info("[sendexa] STOP received", { patientsOptedOut: changed });
    }
    return new NextResponse(null, { status: 204 });
  }
  const id = fields.messageId;
  const status = mapSendexaStatus(payload.event ?? "") ?? mapSendexaStatus(fields.status ?? "");
  if (!id || !status) {
    // Intermediate (queued/sent) and unrelated events are acknowledged and ignored.
    return new NextResponse(null, { status: 204 });
  }

  const err = fields.error;
  const errorMessage =
    status === "failed"
      ? (typeof err === "string" ? err : err?.message ?? err?.code) ?? `Delivery ${fields.status ?? "failed"}`
      : "";

  const { error } = await supabaseAdmin
    .from("communication_logs")
    .update({ status, error_message: errorMessage, updated_at: new Date().toISOString() })
    .eq("provider_message_sid", id);

  if (error) {
    console.error("[sendexa] failed to update communication log", { id, error });
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }

  return new NextResponse(null, { status: 204 });
}
