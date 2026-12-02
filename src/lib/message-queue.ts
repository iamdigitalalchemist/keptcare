import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { canSendOn, type BillingState } from "@/lib/access";
import { DAILY_MESSAGE_CAP } from "@/lib/limits";
import { deliverMessage } from "@/lib/deliver-message";
import { missingSendexaEnv, type Channel } from "@/lib/sendexa";
import { withinSendingHours } from "@/lib/sending-hours";

const MAX_ATTEMPTS = 3;
const CONSENT_COLUMN = { sms: "consent_sms", whatsapp: "consent_whatsapp", email: "consent_email" } as const;

type Org = BillingState & { id: string; name: string; email: string | null };

export interface QueueRunResult {
  sent: number;
  failed: number;
  skipped: number;
  /** Left queued: outside sending hours, daily cap reached, or out of time. */
  deferred: boolean;
}

/**
 * Send queued messages, oldest first. Re-checks plan, consent and the daily
 * cap for each message, since the queue can be hours old. Stops at the time
 * budget so a serverless function doesn't time out mid-batch; the rest stays
 * queued for the next run.
 */
export async function processMessageQueue(opts: {
  source?: "automation" | "campaign";
  sourceId?: string;
  limit?: number;
  timeBudgetMs?: number;
} = {}): Promise<QueueRunResult> {
  const out: QueueRunResult = { sent: 0, failed: 0, skipped: 0, deferred: false };
  if (!withinSendingHours()) return { ...out, deferred: true };

  // A run that died mid-send leaves rows in "sending"; give them back after 15 minutes.
  // shortcut: if it died after Sendexa accepted but before we recorded it, that message is sent again; acceptable at this volume.
  await supabaseAdmin
    .from("message_queue")
    .update({ status: "queued" })
    .eq("status", "sending")
    .lt("claimed_at", new Date(Date.now() - 15 * 60 * 1000).toISOString());

  const deadline = Date.now() + (opts.timeBudgetMs ?? 45_000);
  let query = supabaseAdmin
    .from("message_queue")
    .select("id, organisation_id, patient_id, channel, template_id, attempts")
    .eq("status", "queued")
    .lte("send_after", new Date().toISOString())
    .order("created_at")
    .limit(opts.limit ?? 300);
  if (opts.source) query = query.eq("source", opts.source);
  if (opts.sourceId) query = query.eq("source_id", opts.sourceId);
  const { data: items, error } = await query;
  if (error) throw error;

  const orgs = new Map<string, Org | null>();
  const sentToday = new Map<string, number>();
  const capped = new Set<string>();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const finish = (id: string, status: "sent" | "failed" | "skipped" | "queued", fields: { error?: string; communication_log_id?: string | null } = {}) =>
    supabaseAdmin
      .from("message_queue")
      .update({ status, processed_at: status === "queued" ? null : new Date().toISOString(), ...fields })
      .eq("id", id);

  for (const item of items ?? []) {
    if (Date.now() > deadline) {
      out.deferred = true;
      break;
    }
    if (capped.has(item.organisation_id)) continue;
    const channel = item.channel as Channel;

    // Claim it, so an overlapping run can't send it too.
    const { data: claimed } = await supabaseAdmin
      .from("message_queue")
      .update({ status: "sending", attempts: item.attempts + 1, claimed_at: new Date().toISOString() })
      .eq("id", item.id)
      .eq("status", "queued")
      .select("id");
    if (!claimed?.length) continue;

    if (!orgs.has(item.organisation_id)) {
      const { data } = await supabaseAdmin
        .from("organisations")
        .select("id, name, email, subscription_tier, subscription_active, subscription_period_end, trial_ends_at, status")
        .eq("id", item.organisation_id)
        .maybeSingle();
      orgs.set(item.organisation_id, (data as Org) ?? null);
    }
    const org = orgs.get(item.organisation_id);
    if (!org || !canSendOn(org, channel)) {
      await finish(item.id, "skipped", { error: "Channel not available on the practice's plan" });
      out.skipped++;
      continue;
    }
    if (missingSendexaEnv(channel).length) {
      await finish(item.id, "queued");
      out.deferred = true;
      continue;
    }

    if (!sentToday.has(org.id)) {
      const { count } = await supabaseAdmin
        .from("communication_logs")
        .select("id", { count: "exact", head: true })
        .eq("organisation_id", org.id)
        .gte("sent_at", since);
      sentToday.set(org.id, count ?? 0);
    }
    if (sentToday.get(org.id)! >= DAILY_MESSAGE_CAP) {
      await finish(item.id, "queued");
      capped.add(org.id);
      out.deferred = true;
      continue;
    }

    const [{ data: patient }, { data: template }] = await Promise.all([
      supabaseAdmin
        .from("patients")
        .select("id, first_name, last_name, phone, email, consent_sms, consent_whatsapp, consent_email")
        .eq("id", item.patient_id)
        .maybeSingle(),
      item.template_id
        ? supabaseAdmin.from("message_templates").select("name, channel, subject, body, variables").eq("id", item.template_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    if (!patient || !patient[CONSENT_COLUMN[channel]]) {
      await finish(item.id, "skipped", { error: "Patient has not consented (or was removed)" });
      out.skipped++;
      continue;
    }
    if (!template) {
      await finish(item.id, "failed", { error: "Template was deleted" });
      out.failed++;
      continue;
    }

    const outcome = await deliverMessage({
      organisationId: org.id,
      practiceName: org.name,
      practiceEmail: org.email,
      channel,
      patient,
      template,
      marketing: true,
    });
    if ("error" in outcome) {
      const retry = outcome.retryable && item.attempts + 1 < MAX_ATTEMPTS;
      await finish(item.id, retry ? "queued" : "failed", { error: outcome.error });
      if (!retry) out.failed++;
      continue;
    }
    sentToday.set(org.id, sentToday.get(org.id)! + 1);
    await finish(item.id, "sent", { communication_log_id: outcome.logId, error: null });
    out.sent++;
  }

  return out;
}
