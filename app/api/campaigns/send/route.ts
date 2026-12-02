import { NextResponse } from "next/server";
import { getAuthedOrg } from "@/lib/api-auth";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { canSendOn } from "@/lib/access";
import { CHANNEL_LABEL } from "@/lib/deliver-message";
import { processMessageQueue } from "@/lib/message-queue";
import type { Channel } from "@/lib/sendexa";

export const runtime = "nodejs";
export const maxDuration = 60;

const CONSENT_COLUMN = { sms: "consent_sms", whatsapp: "consent_whatsapp", email: "consent_email" } as const;
// Mirrors TIER_FEATURES in SubscriptionContext: campaigns are Growth and Pro only.
const CAMPAIGN_TIERS = ["growth", "pro"];
const MAX_RECIPIENTS = 20_000;

// POST /api/campaigns/send  { campaignId, patientIds, sendOn? }
// Queues a campaign for the patients the Campaigns page resolved from its
// segment (#13). Every id is re-checked here: same practice, consented to the
// channel. With sendOn (YYYY-MM-DD, in the future) it is scheduled for 08:00
// SAST that day; otherwise sending starts now (within sending hours) and the
// daily cron finishes anything left.
export async function POST(req: Request) {
  const authed = await getAuthedOrg(req);
  if (!authed) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as { campaignId?: string; patientIds?: string[]; sendOn?: string };
  const patientIds = Array.isArray(body.patientIds) ? [...new Set(body.patientIds.filter((id) => typeof id === "string"))] : [];
  if (!body.campaignId || !patientIds.length) {
    return NextResponse.json({ error: "campaignId and at least one patient are required" }, { status: 400 });
  }
  if (patientIds.length > MAX_RECIPIENTS) {
    return NextResponse.json({ error: `A campaign can go to at most ${MAX_RECIPIENTS.toLocaleString("en-ZA")} patients` }, { status: 400 });
  }

  let sendAfter = new Date();
  if (body.sendOn) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.sendOn)) return NextResponse.json({ error: "sendOn must be YYYY-MM-DD" }, { status: 400 });
    sendAfter = new Date(`${body.sendOn}T06:00:00Z`); // 08:00 SAST
    if (Number.isNaN(sendAfter.getTime())) return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  }
  const scheduled = sendAfter.getTime() > Date.now();

  const [permissionRes, orgRes, campaignRes] = await Promise.all([
    supabaseAdmin.rpc("has_org_permission", {
      _organisation_id: authed.organisationId,
      _permission_key: "communications.write",
      _user_id: authed.userId,
    }),
    supabaseAdmin
      .from("organisations")
      .select("subscription_tier, subscription_active, subscription_period_end, trial_ends_at, status")
      .eq("id", authed.organisationId)
      .maybeSingle(),
    supabaseAdmin
      .from("campaigns")
      .select("id, status, channel, template_id")
      .eq("id", body.campaignId)
      .eq("organisation_id", authed.organisationId)
      .maybeSingle(),
  ]);
  if (permissionRes.error || permissionRes.data !== true) {
    return NextResponse.json({ error: "You don't have permission to send messages" }, { status: 403 });
  }
  const org = orgRes.data;
  const campaign = campaignRes.data;
  if (!org) return NextResponse.json({ error: "Organisation not found" }, { status: 404 });
  if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  if (!CAMPAIGN_TIERS.includes(org.subscription_tier)) {
    return NextResponse.json({ error: "Campaigns need the Growth or Pro plan" }, { status: 403 });
  }
  const channel = campaign.channel as Channel;
  if (!canSendOn(org, channel)) {
    return NextResponse.json({ error: `${CHANNEL_LABEL[channel]} isn't available on your plan right now` }, { status: 403 });
  }
  if (!campaign.template_id) {
    return NextResponse.json({ error: "Choose a template for this campaign first" }, { status: 400 });
  }
  const { data: template } = await supabaseAdmin
    .from("message_templates")
    .select("channel")
    .eq("id", campaign.template_id)
    .eq("organisation_id", authed.organisationId)
    .maybeSingle();
  if (!template || template.channel !== channel) {
    return NextResponse.json({ error: `The campaign's template must be a ${CHANNEL_LABEL[channel]} template` }, { status: 400 });
  }
  const { count: alreadyQueued } = await supabaseAdmin
    .from("message_queue")
    .select("id", { count: "exact", head: true })
    .eq("source", "campaign")
    .eq("source_id", campaign.id);
  if (alreadyQueued) {
    return NextResponse.json({ error: "This campaign has already been sent" }, { status: 409 });
  }

  // Keep only this practice's patients who consented to the channel.
  const recipients: string[] = [];
  for (let i = 0; i < patientIds.length; i += 500) {
    const { data, error } = await supabaseAdmin
      .from("patients")
      .select("id")
      .eq("organisation_id", authed.organisationId)
      .eq(CONSENT_COLUMN[channel], true)
      .in("id", patientIds.slice(i, i + 500));
    if (error) return NextResponse.json({ error: "Could not check recipients" }, { status: 500 });
    recipients.push(...(data ?? []).map((p) => p.id));
  }
  if (!recipients.length) {
    return NextResponse.json({ error: `None of these patients have consented to ${CHANNEL_LABEL[channel]}` }, { status: 409 });
  }

  for (let i = 0; i < recipients.length; i += 500) {
    const { error } = await supabaseAdmin.from("message_queue").upsert(
      recipients.slice(i, i + 500).map((patientId) => ({
        organisation_id: authed.organisationId,
        patient_id: patientId,
        channel,
        template_id: campaign.template_id,
        source: "campaign",
        source_id: campaign.id,
        idempotency_key: `campaign:${campaign.id}:${patientId}`,
        send_after: sendAfter.toISOString(),
      })),
      { onConflict: "idempotency_key", ignoreDuplicates: true },
    );
    if (error) {
      console.error("[campaigns] enqueue failed", error);
      return NextResponse.json({ error: "Could not queue the campaign" }, { status: 500 });
    }
  }

  await supabaseAdmin
    .from("campaigns")
    .update(
      scheduled
        ? { status: "scheduled", scheduled_date: body.sendOn, recipient_count: recipients.length }
        : { status: "sent", sent_date: new Date().toISOString(), recipient_count: recipients.length },
    )
    .eq("id", campaign.id);

  const run = scheduled
    ? null
    : await processMessageQueue({ source: "campaign", sourceId: campaign.id, timeBudgetMs: 45_000 }).catch((err) => {
        console.error("[campaigns] send failed", err);
        return null;
      });

  return NextResponse.json({
    queued: recipients.length,
    excluded: patientIds.length - recipients.length,
    scheduledFor: scheduled ? sendAfter.toISOString() : null,
    run,
  });
}
