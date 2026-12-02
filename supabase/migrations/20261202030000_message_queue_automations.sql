-- #11: automation engine. Rules are matched in SQL into message_queue; the
-- worker in src/lib/message-queue.ts sends them (run by /api/cron/daily).
-- Campaigns (#13) use the same queue.

CREATE TABLE IF NOT EXISTS public.message_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id UUID NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'email', 'whatsapp')),
  template_id UUID REFERENCES public.message_templates(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('automation', 'campaign')),
  source_id UUID NOT NULL,
  -- Same key = same message: a patient is never sent the same thing twice.
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'skipped')),
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at TIMESTAMPTZ,
  communication_log_id UUID REFERENCES public.communication_logs(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_message_queue_queued ON public.message_queue (created_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_message_queue_source ON public.message_queue (source, source_id);
CREATE INDEX IF NOT EXISTS idx_message_queue_org ON public.message_queue (organisation_id);

ALTER TABLE public.message_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.message_queue FROM anon, authenticated;
GRANT SELECT ON public.message_queue TO authenticated;
DROP POLICY IF EXISTS "Members can view their organisation's queue" ON public.message_queue;
CREATE POLICY "Members can view their organisation's queue"
  ON public.message_queue FOR SELECT TO authenticated
  USING (public.is_org_member(organisation_id));

CREATE OR REPLACE FUNCTION public.rule_interval(_value INTEGER, _unit TEXT)
RETURNS INTERVAL
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE _unit
    WHEN 'days' THEN make_interval(days => _value)
    WHEN 'weeks' THEN make_interval(weeks => _value)
    ELSE make_interval(months => _value)
  END;
$$;

-- Trigger meanings (N = trigger_value + trigger_unit):
--   no_visit            last visit is N or more ago. Once per last-visit date.
--   checkup_due         recall date (last visit + recall interval) is N away or less,
--                       and not more than 7 days past. Once per last-visit date.
--   missed_appointment  N after a missed appointment (7-day window). Once per appointment.
--   follow_up_due       N after a completed appointment (7-day window). Once per appointment.
-- Patients with an upcoming scheduled appointment are left out, except for
-- follow-ups. Only practices with paid or trial access, active rules with a
-- template, and patients who consented to the rule's channel are queued.
CREATE OR REPLACE FUNCTION public.enqueue_automation_messages()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
  matched INTEGER;
  added INTEGER;
  total INTEGER := 0;
BEGIN
  FOR r IN
    SELECT ar.id, ar.organisation_id, ar.trigger_type, ar.trigger_value, ar.trigger_unit,
           ar.action_type, ar.template_id, o.recall_interval_months,
           public.rule_interval(ar.trigger_value, ar.trigger_unit) AS iv
    FROM public.automation_rules ar
    JOIN public.organisations o ON o.id = ar.organisation_id
    WHERE ar.active
      AND ar.template_id IS NOT NULL
      AND o.status = 'active'
      AND (
        (o.subscription_active AND o.subscription_period_end + INTERVAL '3 days' > now())
        OR o.trial_ends_at > now()
      )
  LOOP
    WITH matches AS (
      SELECT p.id AS patient_id, r.id::text || ':' || p.id::text || ':' || p.last_visit::text AS key
      FROM public.patients p
      WHERE r.trigger_type = 'no_visit'
        AND p.organisation_id = r.organisation_id
        AND p.last_visit <= current_date - r.iv
      UNION ALL
      SELECT p.id, r.id::text || ':' || p.id::text || ':' || p.last_visit::text
      FROM public.patients p
      WHERE r.trigger_type = 'checkup_due'
        AND p.organisation_id = r.organisation_id
        AND p.last_visit + make_interval(months => r.recall_interval_months) - r.iv <= current_date
        AND p.last_visit + make_interval(months => r.recall_interval_months) >= current_date - INTERVAL '7 days'
      UNION ALL
      SELECT a.patient_id, r.id::text || ':' || a.id::text
      FROM public.appointments a
      WHERE r.trigger_type IN ('missed_appointment', 'follow_up_due')
        AND a.organisation_id = r.organisation_id
        AND a.status = (CASE r.trigger_type WHEN 'missed_appointment' THEN 'missed' ELSE 'completed' END)::public.appointment_status
        AND a.appointment_date <= current_date - r.iv
        AND a.appointment_date > current_date - r.iv - INTERVAL '7 days'
    ),
    eligible AS (
      SELECT DISTINCT ON (m.key) m.patient_id, m.key
      FROM matches m
      JOIN public.patients p ON p.id = m.patient_id
      WHERE CASE r.action_type
              WHEN 'sms' THEN COALESCE(p.consent_sms, false)
              WHEN 'email' THEN COALESCE(p.consent_email, false)
              ELSE COALESCE(p.consent_whatsapp, false)
            END
        AND (
          r.trigger_type = 'follow_up_due'
          OR NOT EXISTS (
            SELECT 1 FROM public.appointments f
            WHERE f.patient_id = p.id AND f.status = 'scheduled' AND f.appointment_date >= current_date
          )
        )
    ),
    ins AS (
      INSERT INTO public.message_queue (organisation_id, patient_id, channel, template_id, source, source_id, idempotency_key)
      SELECT r.organisation_id, e.patient_id, r.action_type, r.template_id, 'automation', r.id, 'automation:' || e.key
      FROM eligible e
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING 1
    )
    SELECT (SELECT count(DISTINCT patient_id) FROM eligible), (SELECT count(*) FROM ins)
    INTO matched, added;

    UPDATE public.automation_rules
    SET patients_affected = matched,
        last_triggered = CASE WHEN added > 0 THEN now() ELSE last_triggered END
    WHERE id = r.id;

    total := total + added;
  END LOOP;

  RETURN total;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_automation_messages() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_automation_messages() TO service_role;
