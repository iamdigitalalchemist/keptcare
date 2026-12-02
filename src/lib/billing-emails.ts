import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { billingEmailContent, type BillingEmail } from "@/lib/billing-email-content";
import { missingSendexaEnv, sendSendexaEmail, textToHtml } from "@/lib/sendexa";
import { PERIOD_END_GRACE_MS } from "@/lib/access";

/**
 * Send a billing email to the practice (its Settings email, else the account
 * creator). `ref` makes it idempotent: the same (org, kind, ref) is sent once.
 * Never throws; billing must not fail because an email didn't go out.
 */
export async function sendBillingEmail(organisationId: string, ref: string, email: BillingEmail): Promise<void> {
  try {
    if (missingSendexaEnv("email").length) return;

    const { data: org } = await supabaseAdmin
      .from("organisations")
      .select("name, email, created_by")
      .eq("id", organisationId)
      .maybeSingle();
    if (!org) return;

    let to = org.email?.trim() || null;
    if (!to && org.created_by) {
      const { data } = await supabaseAdmin.auth.admin.getUserById(org.created_by);
      to = data.user?.email ?? null;
    }
    if (!to) {
      console.warn("[billing-email] no recipient", { organisationId, kind: email.kind });
      return;
    }

    // Claim first; a duplicate key means it was already sent.
    const { error: claimErr } = await supabaseAdmin
      .from("billing_emails")
      .insert({ organisation_id: organisationId, kind: email.kind, ref, sent_to: to });
    if (claimErr) {
      if (claimErr.code !== "23505") console.error("[billing-email] claim failed", claimErr);
      return;
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
    const { subject, text } = billingEmailContent(email, org.name, appUrl);
    try {
      await sendSendexaEmail({ to, subject, text, html: textToHtml(text) });
    } catch (err) {
      // Release the claim so the next run (or ITN retry) can try again.
      await supabaseAdmin.from("billing_emails").delete().match({ organisation_id: organisationId, kind: email.kind, ref });
      throw err;
    }
  } catch (err) {
    console.error("[billing-email] send failed", { organisationId, kind: email.kind, err });
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const sastDate = (d: Date) => new Date(d.getTime() + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** Daily: trial ending in 3 days / tomorrow, and renewals that didn't arrive. Returns emails attempted. */
export async function runDailyBillingEmails(now = new Date()): Promise<number> {
  let attempted = 0;

  // Trial reminders: Starter orgs that haven't paid past the trial.
  const in1 = sastDate(new Date(now.getTime() + DAY_MS));
  const in3 = sastDate(new Date(now.getTime() + 3 * DAY_MS));
  const { data: trials, error: trialErr } = await supabaseAdmin
    .from("organisations")
    .select("id, trial_ends_at, payfast_token, subscription_period_end")
    .eq("subscription_tier", "starter")
    .eq("status", "active")
    .gte("trial_ends_at", now.toISOString())
    .lte("trial_ends_at", new Date(now.getTime() + 4 * DAY_MS).toISOString());
  if (trialErr) console.error("[billing-email] trial query failed", trialErr);
  for (const org of trials ?? []) {
    const ends = sastDate(new Date(org.trial_ends_at));
    const paidPastTrial = org.subscription_period_end && new Date(org.subscription_period_end) > new Date(org.trial_ends_at);
    if (paidPastTrial || (ends !== in1 && ends !== in3)) continue;
    const daysLeft = ends === in1 ? 1 : 3;
    attempted++;
    await sendBillingEmail(org.id, `${ends}:${daysLeft}d`, {
      kind: "trial_ending",
      trialEndsAt: org.trial_ends_at,
      daysLeft,
      hasCard: !!org.payfast_token,
    });
  }

  // Renewal overdue: still subscribed, period ended, inside the 3-day grace.
  const { data: lapsing, error: lapseErr } = await supabaseAdmin
    .from("organisations")
    .select("id, subscription_tier, subscription_period_end")
    .eq("subscription_active", true)
    .not("payfast_token", "is", null)
    .lt("subscription_period_end", now.toISOString())
    .gt("subscription_period_end", new Date(now.getTime() - PERIOD_END_GRACE_MS).toISOString());
  if (lapseErr) console.error("[billing-email] lapsing query failed", lapseErr);
  for (const org of lapsing ?? []) {
    attempted++;
    await sendBillingEmail(org.id, org.subscription_period_end!, {
      kind: "payment_failed",
      tier: org.subscription_tier,
      accessEndsAt: new Date(new Date(org.subscription_period_end!).getTime() + PERIOD_END_GRACE_MS).toISOString(),
    });
  }

  return attempted;
}
