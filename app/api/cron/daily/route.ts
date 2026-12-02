import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { validCronRequest } from "@/lib/cron";
import { runDailyBillingEmails } from "@/lib/billing-emails";
import { processMessageQueue } from "@/lib/message-queue";

export const runtime = "nodejs";
export const maxDuration = 60;

// GET /api/cron/daily — run by Vercel Cron (vercel.json) at 08:00 SAST, the
// start of the automated sending window. Vercel sends
// `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set in the project.
export async function GET(req: Request) {
  if (!validCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Statuses first: automation rules read last_visit / status.
  const { data: patientsRegraded, error } = await supabaseAdmin.rpc("refresh_patient_statuses");
  if (error) {
    console.error("[cron] refresh_patient_statuses failed", error);
    return NextResponse.json({ error: "Patient status refresh failed" }, { status: 500 });
  }

  const billingEmails = await runDailyBillingEmails();

  const { data: automationsQueued, error: enqueueErr } = await supabaseAdmin.rpc("enqueue_automation_messages");
  if (enqueueErr) console.error("[cron] enqueue_automation_messages failed", enqueueErr);

  const { error: campaignErr } = await supabaseAdmin.rpc("mark_due_campaigns_sent");
  if (campaignErr) console.error("[cron] mark_due_campaigns_sent failed", campaignErr);

  // Sends automations plus scheduled or leftover campaign messages.
  const queue = await processMessageQueue({ timeBudgetMs: 40_000 }).catch((err) => {
    console.error("[cron] message queue failed", err);
    return null;
  });

  return NextResponse.json({ patientsRegraded, billingEmails, automationsQueued: automationsQueued ?? 0, queue });
}
