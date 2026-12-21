-- Field revisions keep unrelated edits independent. A NULL revision on a newly
-- inserted row denotes an untouched field. Existing row IDs distinguish
-- deletion/recreation. The server owns revisions; client mutation UUIDs only
-- identify committed writes if their HTTP responses are lost.
ALTER TABLE public.memos
  ADD COLUMN IF NOT EXISTS work_memo_version uuid,
  ADD COLUMN IF NOT EXISTS meeting_memo_version uuid,
  ADD COLUMN IF NOT EXISTS personal_memo_version uuid,
  ADD COLUMN IF NOT EXISTS work_memo_mutation uuid,
  ADD COLUMN IF NOT EXISTS meeting_memo_mutation uuid,
  ADD COLUMN IF NOT EXISTS personal_memo_mutation uuid;

CREATE OR REPLACE FUNCTION public.handle_memos_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Legacy inserts omit the mutation UUID. A populated field or an explicit
    -- new-client write (including to an empty value) claims its revision.
    NEW.work_memo_version = CASE WHEN NEW.work_memo_mutation IS NOT NULL OR NEW.work_memo IS DISTINCT FROM ''
      THEN pg_catalog.gen_random_uuid() ELSE NULL END;
    NEW.meeting_memo_version = CASE WHEN NEW.meeting_memo_mutation IS NOT NULL OR NEW.meeting_memo IS DISTINCT FROM ''
      THEN pg_catalog.gen_random_uuid() ELSE NULL END;
    NEW.personal_memo_version = CASE WHEN NEW.personal_memo_mutation IS NOT NULL OR NEW.personal_memo IS DISTINCT FROM ''
      THEN pg_catalog.gen_random_uuid() ELSE NULL END;
    RETURN NEW;
  END IF;

  IF OLD.updated_at IS NULL OR NOT pg_catalog.isfinite(OLD.updated_at) THEN
    NEW.updated_at = pg_catalog.clock_timestamp();
  ELSE
    NEW.updated_at = greatest(pg_catalog.clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  END IF;

  -- Ignore client-supplied revisions. A changed value or a new mutation UUID
  -- gets a fresh server revision. Legacy writes clear an old mutation marker
  -- when changing its value, so an ABA cannot falsely confirm an earlier write.
  IF NEW.work_memo IS DISTINCT FROM OLD.work_memo OR NEW.work_memo_mutation IS DISTINCT FROM OLD.work_memo_mutation THEN
    NEW.work_memo_version = pg_catalog.gen_random_uuid();
    IF NEW.work_memo_mutation IS NOT DISTINCT FROM OLD.work_memo_mutation THEN NEW.work_memo_mutation = NULL; END IF;
  ELSE
    NEW.work_memo_version = OLD.work_memo_version;
  END IF;
  IF NEW.meeting_memo IS DISTINCT FROM OLD.meeting_memo OR NEW.meeting_memo_mutation IS DISTINCT FROM OLD.meeting_memo_mutation THEN
    NEW.meeting_memo_version = pg_catalog.gen_random_uuid();
    IF NEW.meeting_memo_mutation IS NOT DISTINCT FROM OLD.meeting_memo_mutation THEN NEW.meeting_memo_mutation = NULL; END IF;
  ELSE
    NEW.meeting_memo_version = OLD.meeting_memo_version;
  END IF;
  IF NEW.personal_memo IS DISTINCT FROM OLD.personal_memo OR NEW.personal_memo_mutation IS DISTINCT FROM OLD.personal_memo_mutation THEN
    NEW.personal_memo_version = pg_catalog.gen_random_uuid();
    IF NEW.personal_memo_mutation IS NOT DISTINCT FROM OLD.personal_memo_mutation THEN NEW.personal_memo_mutation = NULL; END IF;
  ELSE
    NEW.personal_memo_version = OLD.personal_memo_version;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.handle_memos_updated_at() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER trg_memos_updated_at
  BEFORE INSERT OR UPDATE ON public.memos
  FOR EACH ROW EXECUTE FUNCTION public.handle_memos_updated_at();

-- Deploy both memo migrations before the new client. Roll back the client
-- first, restore the preceding trigger function, then drop the six metadata
-- columns only after no field-version clients remain. Legacy unconditional
-- writers can still overwrite a value; mixed-version deployment needs a write gate.
