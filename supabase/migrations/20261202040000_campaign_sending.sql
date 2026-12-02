-- #13: campaign sending through message_queue (from #11).

-- Scheduled campaigns queue now and send from this time on.
ALTER TABLE public.message_queue
  ADD COLUMN IF NOT EXISTS send_after TIMESTAMPTZ NOT NULL DEFAULT now();
DROP INDEX IF EXISTS public.idx_message_queue_queued;
CREATE INDEX IF NOT EXISTS idx_message_queue_queued ON public.message_queue (send_after, created_at) WHERE status = 'queued';

-- Per-campaign delivery stats for the Campaigns page. SECURITY INVOKER, so
-- RLS limits it to the caller's practice.
CREATE OR REPLACE FUNCTION public.campaign_stats(_organisation_id UUID)
RETURNS TABLE (campaign_id UUID, queued BIGINT, sent BIGINT, delivered BIGINT, failed BIGINT, skipped BIGINT)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT q.source_id,
         count(*) FILTER (WHERE q.status IN ('queued', 'sending')),
         count(*) FILTER (WHERE q.status = 'sent'),
         count(*) FILTER (WHERE q.status = 'sent' AND l.status IN ('delivered', 'opened')),
         count(*) FILTER (WHERE q.status = 'failed' OR l.status = 'failed'),
         count(*) FILTER (WHERE q.status = 'skipped')
  FROM public.message_queue q
  LEFT JOIN public.communication_logs l ON l.id = q.communication_log_id
  WHERE q.organisation_id = _organisation_id AND q.source = 'campaign'
  GROUP BY q.source_id;
$$;
GRANT EXECUTE ON FUNCTION public.campaign_stats(UUID) TO authenticated;

-- Daily: a scheduled campaign whose date has come is now "sent".
CREATE OR REPLACE FUNCTION public.mark_due_campaigns_sent()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  changed INTEGER;
BEGIN
  UPDATE public.campaigns c
  SET status = 'sent', sent_date = now()
  WHERE c.status = 'scheduled'
    AND c.scheduled_date <= now()
    AND EXISTS (SELECT 1 FROM public.message_queue q WHERE q.source = 'campaign' AND q.source_id = c.id);
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_due_campaigns_sent() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_due_campaigns_sent() TO service_role;
