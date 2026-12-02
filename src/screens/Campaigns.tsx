"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Megaphone, Plus, Send, Clock, FileText, CheckCircle } from "lucide-react";
import { AddCampaignDialog } from "@/components/AddCampaignDialog";
import { SendCampaignDialog } from "@/components/SendCampaignDialog";
import { FeatureGate } from "@/components/FeatureGate";
import { formatDate } from "@/lib/utils";
import { usePracticeData, usePracticeMutations } from "@/lib/practice-data";
import { supabase } from "@/integrations/supabase/client";
import type { Campaign } from "@/lib/types";

const statusConfig: Record<string, { icon: React.ReactNode; color: string }> = {
  draft: { icon: <FileText className="h-3.5 w-3.5" />, color: "bg-muted text-muted-foreground" },
  scheduled: { icon: <Clock className="h-3.5 w-3.5" />, color: "bg-warning/10 text-warning" },
  sent: { icon: <CheckCircle className="h-3.5 w-3.5" />, color: "bg-success/10 text-success" },
  active: { icon: <Send className="h-3.5 w-3.5" />, color: "bg-info/10 text-info" },
};

type Stats = { queued: number; sent: number; delivered: number; failed: number; skipped: number };

export default function Campaigns() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sending, setSending] = useState<Campaign | null>(null);
  const { data, organisationId } = usePracticeData();
  const { addCampaign } = usePracticeMutations();
  const queryClient = useQueryClient();
  const { campaigns: campaignsList, messageTemplates, patientSegments, patients } = data;

  // Delivery stats from the message queue + communication logs.
  const { data: stats } = useQuery({
    queryKey: ["campaign-stats", organisationId],
    enabled: Boolean(organisationId),
    queryFn: async () => {
      const { data: rows, error } = await supabase.rpc("campaign_stats", { _organisation_id: organisationId! });
      if (error) throw error;
      return new Map<string, Stats>((rows ?? []).map((r) => [r.campaign_id, r]));
    },
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["campaign-stats", organisationId] });
    queryClient.invalidateQueries({ queryKey: ["practice-data", organisationId] });
  };

  return (
    <FeatureGate feature="campaigns">
      <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="page-header">Campaigns</h1>
          <p className="page-subtitle">Send targeted messages to patient segments</p>
        </div>
        <Button onClick={() => setDialogOpen(true)}><Plus className="h-4 w-4 mr-1.5" /> New Campaign</Button>
      </div>
      <AddCampaignDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onAdd={(c) => addCampaign.mutate(c)}
        messageTemplates={messageTemplates}
        patientSegments={patientSegments}
        patients={patients}
      />
      <SendCampaignDialog
        campaign={sending}
        onOpenChange={(open) => !open && setSending(null)}
        onSent={refresh}
        patients={patients}
        segments={patientSegments}
        templates={messageTemplates}
      />

      <div className="grid gap-4">
        {campaignsList.map((c) => {
          const st = statusConfig[c.status];
          const s = stats?.get(c.id);
          return (
            <Card key={c.id} className="hover:shadow-md transition-shadow">
              <CardContent className="pt-5">
                <div className="flex items-start justify-between">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                      <Megaphone className="h-5 w-5 text-primary" />
                    </div>
                    <div>
                      <h3 className="font-medium text-sm">{c.name}</h3>
                      <p className="text-xs text-muted-foreground mt-0.5">{c.segment}</p>
                      <div className="flex flex-wrap gap-3 mt-3 text-xs text-muted-foreground">
                        <span>{c.recipientCount} recipients</span>
                        {s ? (
                          <>
                            <span>{s.sent} sent</span>
                            <span>{s.delivered} delivered</span>
                            {s.failed > 0 && <span className="text-destructive">{s.failed} failed</span>}
                            {s.skipped > 0 && <span>{s.skipped} skipped</span>}
                            {s.queued > 0 && <span>{s.queued} waiting</span>}
                          </>
                        ) : (
                          c.sentCount > 0 && <span>{c.sentCount} sent</span>
                        )}
                        {c.scheduledDate && <span>Scheduled: {formatDate(c.scheduledDate)}</span>}
                        {c.sentDate && <span>Sent: {formatDate(c.sentDate)}</span>}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <Badge variant="secondary" className={`gap-1 ${st.color}`}>
                      {st.icon} {c.status}
                    </Badge>
                    {!s && c.status !== "sent" && (
                      <Button size="sm" variant="outline" onClick={() => setSending(c)}>
                        <Send className="h-3.5 w-3.5 mr-1" /> Send…
                      </Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      </div>
    </FeatureGate>
  );
}
