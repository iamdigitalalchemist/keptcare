-- #12: patient status (active / overdue / inactive) is worked out from
-- last_visit instead of being set by hand.
--
--   active   = last visit within the practice's recall interval
--   overdue  = past the recall interval, but within 12 months
--              (or within the recall interval, if that's longer)
--   inactive = older than that, or no visit on record
--
-- A trigger keeps it right on every patient write, a completed appointment
-- bumps last_visit / visit_count, and refresh_patient_statuses() (run daily
-- by /api/cron/daily) catches patients whose status changed as time passed.

ALTER TABLE public.organisations
  ADD COLUMN IF NOT EXISTS recall_interval_months INTEGER NOT NULL DEFAULT 6
  CHECK (recall_interval_months BETWEEN 1 AND 36);

-- Practice managers may change it (see 20261023020000 for the column grants).
GRANT UPDATE (recall_interval_months) ON public.organisations TO authenticated;

CREATE OR REPLACE FUNCTION public.patient_status_for(_last_visit DATE, _recall_months INTEGER)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN _last_visit IS NULL THEN 'inactive'
    WHEN _last_visit >= current_date - make_interval(months => _recall_months) THEN 'active'
    WHEN _last_visit >= current_date - make_interval(months => GREATEST(_recall_months, 12)) THEN 'overdue'
    ELSE 'inactive'
  END;
$$;

-- Status is derived: whatever the client sends is replaced.
CREATE OR REPLACE FUNCTION public.set_patient_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.status := public.patient_status_for(
    NEW.last_visit,
    COALESCE((SELECT recall_interval_months FROM public.organisations WHERE id = NEW.organisation_id), 6)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_patient_status ON public.patients;
CREATE TRIGGER set_patient_status
  BEFORE INSERT OR UPDATE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.set_patient_status();

-- Completing an appointment counts as a visit; un-completing it takes the
-- visit back off the count. last_visit is left alone on un-complete because
-- it may have come from a CSV import rather than an appointment.
CREATE OR REPLACE FUNCTION public.record_completed_visit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  was_completed BOOLEAN := TG_OP = 'UPDATE' AND OLD.status = 'completed';
  is_completed BOOLEAN := NEW.status = 'completed';
BEGIN
  IF is_completed AND NOT was_completed THEN
    UPDATE public.patients
    SET visit_count = visit_count + 1,
        last_visit = GREATEST(COALESCE(last_visit, NEW.appointment_date), NEW.appointment_date)
    WHERE id = NEW.patient_id;
  ELSIF was_completed AND NOT is_completed THEN
    UPDATE public.patients
    SET visit_count = GREATEST(visit_count - 1, 0)
    WHERE id = NEW.patient_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS record_completed_visit ON public.appointments;
CREATE TRIGGER record_completed_visit
  AFTER INSERT OR UPDATE OF status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.record_completed_visit();

-- Daily refresh. Only touches rows whose status actually changes.
CREATE OR REPLACE FUNCTION public.refresh_patient_statuses()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  changed INTEGER;
BEGIN
  UPDATE public.patients p
  SET status = public.patient_status_for(p.last_visit, o.recall_interval_months)
  FROM public.organisations o
  WHERE o.id = p.organisation_id
    AND p.status IS DISTINCT FROM public.patient_status_for(p.last_visit, o.recall_interval_months);
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_patient_statuses() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_patient_statuses() TO service_role;
REVOKE ALL ON FUNCTION public.record_completed_visit() FROM PUBLIC, anon, authenticated;

-- Changing the recall interval re-grades that practice straight away.
CREATE OR REPLACE FUNCTION public.regrade_patients_on_recall_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.patients
  SET status = public.patient_status_for(last_visit, NEW.recall_interval_months)
  WHERE organisation_id = NEW.id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS regrade_patients_on_recall_change ON public.organisations;
CREATE TRIGGER regrade_patients_on_recall_change
  AFTER UPDATE OF recall_interval_months ON public.organisations
  FOR EACH ROW
  WHEN (OLD.recall_interval_months IS DISTINCT FROM NEW.recall_interval_months)
  EXECUTE FUNCTION public.regrade_patients_on_recall_change();
REVOKE ALL ON FUNCTION public.regrade_patients_on_recall_change() FROM PUBLIC, anon, authenticated;

-- Grade existing patients once.
SELECT public.refresh_patient_statuses();
