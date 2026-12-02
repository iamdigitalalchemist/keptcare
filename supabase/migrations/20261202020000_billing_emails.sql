-- #16: billing lifecycle emails. One row per email sent, so a retried ITN or
-- cron run never sends the same email twice. Server (service role) only.
CREATE TABLE IF NOT EXISTS public.billing_emails (
  organisation_id UUID NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('trial_ending', 'receipt', 'payment_failed', 'cancelled', 'plan_changed')),
  ref TEXT NOT NULL,
  sent_to TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, kind, ref)
);

ALTER TABLE public.billing_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_emails FROM anon, authenticated;
