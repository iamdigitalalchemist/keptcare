"use client";

import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getMatchingPatients } from "@/components/AddSegmentDialog";
import { DAILY_MESSAGE_CAP, SMS_PART_COST_ZAR } from "@/lib/limits";
import { smsParts } from "@/lib/sms-parts";
import type { Campaign, MessageTemplate, Patient, PatientSegment } from "@/lib/types";

const CONSENT = { sms: "consentSms", email: "consentEmail", whatsapp: "consentWhatsapp" } as const;
const LABEL = { sms: "SMS", email: "email", whatsapp: "WhatsApp" } as const;
// Same line withSmsOptOut() (src/lib/opt-out.ts, server-only) adds to marketing SMS.
const SMS_OPT_OUT_LINE = "\nReply STOP to opt out";

interface Props {
  campaign: Campaign | null;
  onOpenChange: (open: boolean) => void;
  onSent: () => void;
  patients: Patient[];
  segments: PatientSegment[];
  templates: MessageTemplate[];
}

/** Confirm recipients and cost, then queue the campaign (#13). */
export function SendCampaignDialog({ campaign, onOpenChange, onSent, patients, segments, templates }: Props) {
  const today = new Date().toISOString().slice(0, 10);
  const [sendOn, setSendOn] = useState("");
  const [sending, setSending] = useState(false);

  const plan = useMemo(() => {
    if (!campaign) return null;
    const segment = segments.find((s) => s.name === campaign.segment);
    const inSegment = segment ? getMatchingPatients(patients, segment) : patients;
    const recipients = inSegment.filter((p) => p[CONSENT[campaign.channel]]);
    const template = templates.find((t) => t.id === campaign.templateId) ?? null;
    const parts = campaign.channel === "sms" && template ? smsParts(template.body + SMS_OPT_OUT_LINE) : 0;
    return { segmentFound: !!segment, inSegment: inSegment.length, recipients, template, parts };
  }, [campaign, segments, patients, templates]);

  if (!campaign || !plan) return null;
  const { recipients, template, parts } = plan;
  const totalParts = parts * recipients.length;
  const days = Math.ceil(recipients.length / DAILY_MESSAGE_CAP);

  const send = async () => {
    setSending(true);
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch("/api/campaigns/send", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token ?? ""}` },
      body: JSON.stringify({ campaignId: campaign.id, patientIds: recipients.map((p) => p.id), sendOn: sendOn || undefined }),
    }).catch(() => null);
    const json = (await res?.json().catch(() => ({}))) ?? {};
    setSending(false);
    if (!res?.ok) {
      toast.error(json.error ?? "Couldn't send the campaign");
      return;
    }
    toast.success(
      json.scheduledFor
        ? `Scheduled for ${json.queued} patients on ${sendOn} at 08:00.`
        : json.run?.deferred
          ? `Queued for ${json.queued} patients. ${json.run.sent} sent now; the rest go out from 08:00 tomorrow.`
          : `Sent to ${json.run?.sent ?? 0} of ${json.queued} patients.`,
    );
    onSent();
    onOpenChange(false);
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send “{campaign.name}”</DialogTitle>
          <DialogDescription>Check who will receive it before it goes out. This can't be undone.</DialogDescription>
        </DialogHeader>

        <dl className="grid grid-cols-2 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Segment</dt>
          <dd>{plan.segmentFound ? campaign.segment : "All patients"}</dd>
          <dt className="text-muted-foreground">Recipients</dt>
          <dd>
            <strong>{recipients.length}</strong> of {plan.inSegment} (only those who consented to {LABEL[campaign.channel]})
          </dd>
          <dt className="text-muted-foreground">Template</dt>
          <dd>{template?.name ?? <span className="text-destructive">None. Edit the campaign first.</span>}</dd>
          {campaign.channel === "sms" && template && (
            <>
              <dt className="text-muted-foreground">SMS</dt>
              <dd>
                {parts} part{parts === 1 ? "" : "s"} each, {totalParts.toLocaleString("en-ZA")} in total
                {SMS_PART_COST_ZAR != null && <> (about R{(totalParts * SMS_PART_COST_ZAR).toFixed(2)})</>}
              </dd>
            </>
          )}
        </dl>

        {days > 1 && (
          <p className="text-sm text-warning">
            The limit is {DAILY_MESSAGE_CAP} messages a day, so this will go out over about {days} days.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Messages go out between 08:00 and 19:00. Marketing SMS end with “Reply STOP to opt out”, and emails include an unsubscribe link.
        </p>

        <div className="space-y-1.5">
          <Label htmlFor="sendOn">Send on a later date (optional)</Label>
          <Input id="sendOn" type="date" min={today} value={sendOn} onChange={(e) => setSendOn(e.target.value)} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={send} disabled={sending || !template || !recipients.length}>
            {sending ? "Sending…" : sendOn && sendOn > today ? `Schedule for ${recipients.length}` : `Send to ${recipients.length} now`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
