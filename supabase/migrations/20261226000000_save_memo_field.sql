-- Additive stage. Run in one transaction after memo_field_versions.
-- The API role must eventually lose direct writes. A dedicated NOLOGIN
-- definer retains only the columns needed by this function and remains
-- subject to the existing auth.uid() RLS policies.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'worky_memo_writer') THEN
    CREATE ROLE worky_memo_writer NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'worky_memo_writer'
      AND (rolcanlogin OR rolinherit OR rolbypassrls OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members
      WHERE member = 'worky_memo_writer'::regrole
        OR (roleid = 'worky_memo_writer'::regrole AND member <> CURRENT_USER::regrole))
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
      WHERE oid = 'public.memos'::regclass AND relrowsecurity AND relowner <> 'worky_memo_writer'::regrole) THEN
    RAISE EXCEPTION 'Unsafe memo writer role';
  END IF;
END $$;

GRANT worky_memo_writer TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO worky_memo_writer;
-- Supabase's migration role cannot grant USAGE on auth. Bind auth.uid()
-- at definition time, without giving the writer any auth schema privileges.
CREATE OR REPLACE FUNCTION public.memo_caller_uid()
RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN auth.uid();
REVOKE ALL ON FUNCTION public.memo_caller_uid() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.memo_caller_uid() TO worky_memo_writer;
GRANT SELECT (id, user_id, work_memo, meeting_memo, personal_memo,
  work_memo_version, meeting_memo_version, personal_memo_version,
  work_memo_mutation, meeting_memo_mutation, personal_memo_mutation),
  INSERT (user_id, work_memo, meeting_memo, personal_memo,
    work_memo_mutation, meeting_memo_mutation, personal_memo_mutation),
  UPDATE (work_memo, meeting_memo, personal_memo,
    work_memo_mutation, meeting_memo_mutation, personal_memo_mutation)
  ON public.memos TO worky_memo_writer;

CREATE OR REPLACE FUNCTION public.save_memo_field(
  p_field text, p_value text, p_id uuid, p_version uuid, p_mutation uuid
)
RETURNS TABLE(status text, id uuid, revision uuid, mutation uuid, value text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  owner_id uuid := public.memo_caller_uid();
  version_col text := p_field || '_version';
  mutation_col text := p_field || '_mutation';
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Memo authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_field IS NULL OR p_field NOT IN ('work_memo','meeting_memo','personal_memo')
    OR p_value IS NULL OR p_mutation IS NULL OR (p_id IS NULL AND p_version IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid memo save' USING ERRCODE = '22023';
  END IF;

  IF p_id IS NULL THEN
    EXECUTE pg_catalog.format(
      'INSERT INTO public.memos (user_id,%1$I,%2$I) VALUES ($1,$2,$3)
       ON CONFLICT (user_id) DO NOTHING RETURNING id,%3$I,%2$I,%1$I',
      p_field, mutation_col, version_col)
      INTO id, revision, mutation, value USING owner_id, p_value, p_mutation;
  ELSE
    EXECUTE pg_catalog.format(
      'UPDATE public.memos SET %1$I=$1,%2$I=$2
       WHERE user_id=$3 AND id=$4 AND %3$I IS NOT DISTINCT FROM $5
         AND %2$I IS DISTINCT FROM $2
       RETURNING id,%3$I,%2$I,%1$I', p_field, mutation_col, version_col)
      INTO id, revision, mutation, value USING p_value, p_mutation, owner_id, p_id, p_version;
  END IF;

  IF id IS NOT NULL THEN
    status := 'saved';
  ELSE
    -- A retry can acknowledge only the current matching mutation. A later
    -- edit or row replacement invalidates the receipt. Never replay a write.
    EXECUTE pg_catalog.format(
      'SELECT id,%3$I,%2$I,%1$I FROM public.memos
       WHERE user_id=$1 AND ($2 IS NULL OR id=$2) AND %2$I=$3 AND %1$I=$4',
      p_field, mutation_col, version_col)
      INTO id, revision, mutation, value USING owner_id, p_id, p_mutation, p_value;
    status := CASE WHEN id IS NULL THEN 'conflict' ELSE 'duplicate' END;
  END IF;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.save_memo_field(text,text,uuid,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_memo_field(text,text,uuid,uuid,uuid) TO authenticated;
-- Ownership transfer requires CREATE on the schema. Keep it transaction-local.
GRANT CREATE ON SCHEMA public TO worky_memo_writer;
ALTER FUNCTION public.save_memo_field(text,text,uuid,uuid,uuid) OWNER TO worky_memo_writer;
REVOKE CREATE ON SCHEMA public FROM worky_memo_writer;
NOTIFY pgrst, 'reload schema';
