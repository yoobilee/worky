-- Cutover only after the RPC is available and the RPC client is ready.
-- Pause memo writes during the switch. Roll back to an RPC-compatible client
-- or keep writes paused. Never restore unconditional client writes.
DO $$
DECLARE
  columns text;
BEGIN
  IF NOT pg_catalog.has_function_privilege('authenticated',
      'public.save_memo_field(text,text,uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Memo RPC is not ready';
  END IF;
  REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.memos
    FROM PUBLIC, anon, authenticated;
  -- Table REVOKE alone cannot be relied on to remove explicit column grants.
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(attname), ',')
    INTO columns FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.memos'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE pg_catalog.format(
    'REVOKE INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON public.memos FROM PUBLIC, anon, authenticated',
    columns);
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname IN ('authenticated','anon')
      AND (pg_catalog.has_any_column_privilege(oid,'public.memos','INSERT,UPDATE,REFERENCES')
        OR pg_catalog.has_table_privilege(oid,'public.memos','DELETE,TRUNCATE,TRIGGER'))) THEN
    RAISE EXCEPTION 'Inherited direct memo privileges remain';
  END IF;
END $$;
NOTIFY pgrst, 'reload schema';
