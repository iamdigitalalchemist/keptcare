-- #14: patient opt-out (POPIA direct marketing). Records when a patient
-- opted themself out, separately from consent flags staff can edit.

ALTER TABLE public.patients
  ADD COLUMN IF NOT EXISTS sms_opted_out_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS whatsapp_opted_out_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_opted_out_at TIMESTAMPTZ;

-- Same rules as normalizePhone() in src/lib/twilio.ts: strip spaces and
-- punctuation, 00 -> +, leading 0 -> +27, otherwise assume the + was dropped.
CREATE OR REPLACE FUNCTION public.normalize_phone(_raw TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  WITH c AS (SELECT regexp_replace(COALESCE(_raw, ''), '[\s\-().]', '', 'g') AS v)
  SELECT CASE
    WHEN v = '' THEN NULL
    WHEN v LIKE '+%' THEN v
    WHEN v LIKE '00%' THEN '+' || substr(v, 3)
    WHEN v LIKE '0%' THEN '+27' || substr(v, 2)
    ELSE '+' || v
  END
  FROM c;
$$;

-- A STOP reply comes from a phone number to KeptCare's shared sender, so it
-- opts that number out of SMS and WhatsApp at every practice. Returns the
-- number of patient rows changed.
CREATE OR REPLACE FUNCTION public.opt_out_phone(_e164 TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  changed INTEGER;
BEGIN
  UPDATE public.patients
  SET consent_sms = false,
      consent_whatsapp = false,
      sms_opted_out_at = COALESCE(sms_opted_out_at, now()),
      whatsapp_opted_out_at = COALESCE(whatsapp_opted_out_at, now())
  WHERE public.normalize_phone(phone) = _e164;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;

REVOKE ALL ON FUNCTION public.opt_out_phone(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.opt_out_phone(TEXT) TO service_role;
