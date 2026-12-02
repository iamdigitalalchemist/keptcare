import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { verifyUnsubscribeToken } from "@/lib/opt-out";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = { title: "KeptCare — Unsubscribe", robots: { index: false } };
export const dynamic = "force-dynamic";

// Public page linked from every patient email (#14). Opening the link changes
// nothing (mail scanners follow links); the patient confirms with the button.
async function unsubscribe(formData: FormData) {
  "use server";
  const token = String(formData.get("token") ?? "");
  const patientId = verifyUnsubscribeToken(token);
  if (!patientId) redirect("/unsubscribe");

  const { error } = await supabaseAdmin
    .from("patients")
    .update({ consent_email: false, email_opted_out_at: new Date().toISOString() })
    .eq("id", patientId);
  if (error) {
    console.error("[unsubscribe] update failed", { error });
    redirect(`/unsubscribe?token=${encodeURIComponent(token)}&error=1`);
  }
  redirect(`/unsubscribe?token=${encodeURIComponent(token)}&done=1`);
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; done?: string; error?: string }>;
}) {
  const { token, done, error } = await searchParams;
  const patientId = verifyUnsubscribeToken(token);

  let practiceName = "";
  if (patientId) {
    const { data } = await supabaseAdmin
      .from("patients")
      .select("organisations(name)")
      .eq("id", patientId)
      .maybeSingle();
    practiceName = (data as { organisations?: { name?: string } } | null)?.organisations?.name ?? "";
  }

  let title = "Unsubscribe";
  let body = "";
  if (!patientId || !practiceName) {
    title = "This link isn't valid";
    body = "The unsubscribe link is incomplete or has expired. Contact the practice directly to stop emails.";
  } else if (done) {
    title = "You're unsubscribed";
    body = `${practiceName} won't send you any more emails through KeptCare.`;
  } else {
    body = `Stop receiving emails from ${practiceName}?`;
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{body}</p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              Something went wrong. Please try again.
            </p>
          )}
          {patientId && practiceName && !done && (
            <form action={unsubscribe}>
              <input type="hidden" name="token" value={token} />
              <Button type="submit">Unsubscribe</Button>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
