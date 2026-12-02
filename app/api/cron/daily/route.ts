import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { validCronRequest } from "@/lib/cron";
import { runDailyBillingEmails } from "@/lib/billing-emails";

export const runtime = "nodejs";

// GET /api/cron/daily — run by Vercel Cron (vercel.json). Vercel sends
// `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set in the project.
export async function GET(req: Request) {
  if (!validCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: patientsRegraded, error } = await supabaseAdmin.rpc("refresh_patient_statuses");
  if (error) {
    console.error("[cron] refresh_patient_statuses failed", error);
    return NextResponse.json({ error: "Patient status refresh failed" }, { status: 500 });
  }

  const billingEmails = await runDailyBillingEmails();

  return NextResponse.json({ patientsRegraded, billingEmails });
}
