-- Memo compare-and-set writes use (id, updated_at) as their version.
-- now() is constant within a transaction and may move backwards across
-- concurrent transactions. Advance the version for every successful update.
CREATE OR REPLACE FUNCTION public.handle_memos_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.updated_at IS NULL OR NOT pg_catalog.isfinite(OLD.updated_at) THEN
    NEW.updated_at = pg_catalog.clock_timestamp();
  ELSE
    NEW.updated_at = greatest(pg_catalog.clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.handle_memos_updated_at() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_memos_updated_at
  BEFORE UPDATE ON public.memos
  FOR EACH ROW EXECUTE FUNCTION public.handle_memos_updated_at();

-- Rollback: replace trg_memos_updated_at with the original trigger calling
-- public.handle_updated_at(), then drop public.handle_memos_updated_at().
-- No columns, existing rows, RLS policies or table privileges are changed.
