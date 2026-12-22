// Run against a disposable database with the relevant memo migrations and two synthetic Auth users.
// Each check rolls back its rows and any experimental RPC/ACL changes.
import { randomUUID } from 'node:crypto';

export function runMemoTimestampSecurityChecks({ run, pass, actorA, actorB }) {
  const asA = `SET LOCAL ROLE authenticated; SET LOCAL "request.jwt.claim.sub" = '${actorA}';`;
  function assertSQL(expression, label) {
    run(`BEGIN; DO $$ BEGIN IF (${expression}) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'assertion failed'; END IF; END $$; ROLLBACK;`, label);
    pass(label);
  }
  assertSQL("NOT has_function_privilege('anon','public.handle_memos_updated_at()','EXECUTE') AND NOT has_function_privilege('authenticated','public.handle_memos_updated_at()','EXECUTE')", 'memo trigger function inaccessible to API roles');
  run(`BEGIN;
    INSERT INTO public.memos(user_id,work_memo,meeting_memo) VALUES ('${actorA}','original','kept'), ('${actorB}','other','kept');
    ${asA}
    DO $$ DECLARE memo_id uuid; old_version timestamptz; new_version timestamptz; affected integer;
    BEGIN
      SELECT id,updated_at INTO memo_id,old_version FROM public.memos WHERE user_id='${actorA}';
      UPDATE public.memos SET work_memo='latest' WHERE user_id='${actorA}' AND id=memo_id AND updated_at=old_version
        RETURNING updated_at INTO new_version;
      IF new_version IS NULL OR new_version <= old_version THEN RAISE EXCEPTION 'memo version did not advance'; END IF;
      UPDATE public.memos SET work_memo='stale' WHERE user_id='${actorA}' AND id=memo_id AND updated_at=old_version;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 0 OR (SELECT work_memo FROM public.memos WHERE id=memo_id) <> 'latest' THEN RAISE EXCEPTION 'stale memo write applied'; END IF;
      INSERT INTO public.memos(user_id,work_memo) VALUES ('${actorA}','stale first insert') ON CONFLICT (user_id) DO NOTHING;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 0 OR (SELECT work_memo FROM public.memos WHERE id=memo_id) <> 'latest' THEN RAISE EXCEPTION 'stale memo insert applied'; END IF;
      UPDATE public.memos SET work_memo='forbidden' WHERE user_id='${actorB}';
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 0 THEN RAISE EXCEPTION 'cross-owner memo write applied'; END IF;
      INSERT INTO public.memos(user_id,work_memo) VALUES ('${actorA}','legacy writer')
        ON CONFLICT (user_id) DO UPDATE SET work_memo=EXCLUDED.work_memo RETURNING updated_at INTO old_version;
      IF old_version <= new_version OR (SELECT meeting_memo FROM public.memos WHERE id=memo_id) <> 'kept' THEN RAISE EXCEPTION 'legacy writer failed'; END IF;
    END $$;
    ROLLBACK;`, 'memo version ordering, stale write rejection and owner isolation');
  pass('memo version advances even within one transaction and legacy upsert still works');
  run(`BEGIN; ${asA}
    INSERT INTO public.memos(user_id,updated_at) VALUES ('${actorA}',NULL);
    UPDATE public.memos SET work_memo='first write' WHERE user_id='${actorA}' AND updated_at IS NULL;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM public.memos WHERE work_memo='first write' AND updated_at IS NOT NULL) THEN
      RAISE EXCEPTION 'nullable legacy memo version not updated'; END IF; END $$;
    ROLLBACK;`, 'legacy NULL memo timestamp');
  pass('legacy NULL memo timestamp supports conditional update');
}

export function runMemoSecurityChecks({ run, pass, actorA, actorB }) {
  const asA = `SET LOCAL ROLE authenticated; SET LOCAL "request.jwt.claim.sub" = '${actorA}';`;
  function assertSQL(expression, label) {
    run(`BEGIN; DO $$ BEGIN IF (${expression}) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'assertion failed'; END IF; END $$; ROLLBACK;`, label);
    pass(label);
  }
  assertSQL("NOT has_function_privilege('anon','public.handle_memos_updated_at()','EXECUTE') AND NOT has_function_privilege('authenticated','public.handle_memos_updated_at()','EXECUTE')", 'field version trigger function inaccessible to API roles');
  assertSQL("(SELECT relrowsecurity FROM pg_class WHERE oid='public.memos'::regclass) AND NOT has_table_privilege('anon','public.memos','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AND has_table_privilege('authenticated','public.memos','SELECT') AND has_table_privilege('authenticated','public.memos','INSERT') AND has_table_privilege('authenticated','public.memos','UPDATE') AND NOT has_table_privilege('authenticated','public.memos','DELETE,TRUNCATE')", 'memo RLS and API grants');
  run(`BEGIN;
    INSERT INTO public.memos(user_id,work_memo,work_memo_mutation) VALUES ('${actorA}','original','${randomUUID()}'), ('${actorB}','other','${randomUUID()}');
    ${asA}
    DO $$ DECLARE memo_id uuid; original uuid; next_work uuid; next_mutation uuid := gen_random_uuid(); legacy_version uuid; affected integer;
    BEGIN
      IF (SELECT count(*) FROM public.memos WHERE user_id='${actorB}') <> 0 THEN RAISE EXCEPTION 'cross-owner memo read allowed'; END IF;
      BEGIN
        INSERT INTO public.memos(user_id,work_memo) VALUES ('${actorB}','forbidden') ON CONFLICT(user_id) DO UPDATE SET work_memo=EXCLUDED.work_memo;
        RAISE EXCEPTION 'cross-owner memo upsert allowed';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      SELECT id,work_memo_version INTO memo_id,original FROM public.memos WHERE user_id='${actorA}';
      UPDATE public.memos SET work_memo='latest',work_memo_mutation=next_mutation WHERE id=memo_id AND work_memo_version=original
        RETURNING work_memo_version INTO next_work;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 1 OR next_work IS NULL OR next_work=original OR next_work=next_mutation OR
        (SELECT work_memo_mutation FROM public.memos WHERE id=memo_id) <> next_mutation THEN RAISE EXCEPTION 'first field write failed'; END IF;
      UPDATE public.memos SET work_memo='stale',work_memo_mutation=gen_random_uuid() WHERE id=memo_id AND work_memo_version=original;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 0 THEN RAISE EXCEPTION 'stale field write applied'; END IF;
      UPDATE public.memos SET meeting_memo='independent',meeting_memo_mutation=gen_random_uuid() WHERE id=memo_id AND meeting_memo_version IS NULL;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 1 OR (SELECT work_memo_version FROM public.memos WHERE id=memo_id) <> next_work THEN RAISE EXCEPTION 'independent field write failed'; END IF;
      UPDATE public.memos SET work_memo='original',work_memo_version=original WHERE id=memo_id RETURNING work_memo_version INTO legacy_version;
      IF legacy_version IS NULL OR legacy_version IN (original,next_work) OR (SELECT work_memo_mutation FROM public.memos WHERE id=memo_id) IS NOT NULL THEN
        RAISE EXCEPTION 'legacy ABA failed to advance revision and clear mutation'; END IF;
      UPDATE public.memos SET work_memo_version=original WHERE id=memo_id;
      IF (SELECT work_memo_version FROM public.memos WHERE id=memo_id) <> legacy_version THEN RAISE EXCEPTION 'client reset server version'; END IF;
      UPDATE public.memos SET work_memo='forbidden',work_memo_mutation=gen_random_uuid() WHERE user_id='${actorB}';
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 0 THEN RAISE EXCEPTION 'cross-owner field write applied'; END IF;
      INSERT INTO public.memos(user_id,work_memo,work_memo_mutation) VALUES ('${actorA}','duplicate',gen_random_uuid()) ON CONFLICT (user_id) DO NOTHING;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 0 THEN RAISE EXCEPTION 'competing first insert overwrote a row'; END IF;
    END $$;
    RESET ROLE; SET LOCAL ROLE service_role;
    DO $$ BEGIN
      IF (SELECT work_memo FROM public.memos WHERE user_id='${actorB}') IS DISTINCT FROM 'other' THEN
        RAISE EXCEPTION 'foreign memo changed'; END IF;
      UPDATE public.memos SET work_memo='trusted service write' WHERE user_id='${actorB}';
      IF (SELECT work_memo FROM public.memos WHERE user_id='${actorB}') IS DISTINCT FROM 'trusted service write' THEN
        RAISE EXCEPTION 'service role cannot update memo'; END IF;
    END $$;
    ROLLBACK;`, 'field revisions, stale and duplicate writes, independent fields, legacy ABA and RLS');
  pass('field revision compare-and-set and legacy ABA safety');
  run(`BEGIN; ${asA}
    DO $$ BEGIN
      BEGIN
        INSERT INTO public.memos(user_id,work_memo) VALUES ('${actorB}','foreign first insert');
        RAISE EXCEPTION 'cross-owner first insert allowed';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END $$;
    ROLLBACK;`, 'cross-owner first memo insert');
  pass('cross-owner first memo insert denied');
  run(`BEGIN; ${asA}
    INSERT INTO public.memos(user_id,work_memo,work_memo_mutation) VALUES ('${actorA}','','${randomUUID()}');
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.memos WHERE work_memo_version IS NOT NULL AND meeting_memo_version IS NULL AND personal_memo_version IS NULL) THEN
        RAISE EXCEPTION 'blank first field write must still claim a revision'; END IF;
    END $$; ROLLBACK;`, 'blank first insert');
  pass('blank first write claims its field while leaving other fields untouched');
  // Deployment design probe only. The RPC and privilege change are rolled
  // back together; the current app still uses direct conditional writes.
  run(`BEGIN;
    INSERT INTO public.memos(user_id,work_memo) VALUES ('${actorA}','newest');
    CREATE FUNCTION public.test_save_memo_field(p_field text, p_value text, p_id uuid, p_version uuid, p_mutation uuid)
    RETURNS SETOF public.memos LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE owner_id uuid := auth.uid();
    BEGIN
      IF owner_id IS NULL OR p_field IS NULL OR p_field NOT IN ('work_memo','meeting_memo','personal_memo')
        OR p_value IS NULL OR p_mutation IS NULL OR (p_id IS NULL AND p_version IS NOT NULL) THEN
        RAISE EXCEPTION 'invalid memo save' USING ERRCODE = '22023';
      END IF;
      IF p_id IS NULL THEN
        RETURN QUERY EXECUTE pg_catalog.format('INSERT INTO public.memos(user_id,%I,%I) VALUES ($1,$2,$3) ON CONFLICT(user_id) DO NOTHING RETURNING *',p_field,p_field || '_mutation')
          USING owner_id,p_value,p_mutation;
      ELSE
        RETURN QUERY EXECUTE pg_catalog.format('UPDATE public.memos SET %I=$1,%I=$2 WHERE user_id=$3 AND id=$4 AND %I IS NOT DISTINCT FROM $5 RETURNING *',p_field,p_field || '_mutation',p_field || '_version')
          USING p_value,p_mutation,owner_id,p_id,p_version;
      END IF;
    END $$;
    REVOKE ALL ON FUNCTION public.test_save_memo_field(text,text,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.test_save_memo_field(text,text,uuid,uuid,uuid) TO authenticated;
    REVOKE INSERT, UPDATE ON TABLE public.memos FROM authenticated;
    ${asA}
    DO $$ DECLARE current_id uuid; current_version uuid; saved_version uuid; mutation uuid := gen_random_uuid();
    BEGIN
      IF has_any_column_privilege('authenticated','public.memos','INSERT') OR has_any_column_privilege('authenticated','public.memos','UPDATE') THEN
        RAISE EXCEPTION 'direct memo write privileges remain'; END IF;
      IF has_function_privilege('anon','public.test_save_memo_field(text,text,uuid,uuid,uuid)','EXECUTE') THEN
        RAISE EXCEPTION 'anonymous RPC access'; END IF;
      BEGIN
        INSERT INTO public.memos(user_id,work_memo) VALUES ('${actorA}','legacy') ON CONFLICT(user_id) DO UPDATE SET work_memo=EXCLUDED.work_memo;
        RAISE EXCEPTION 'legacy upsert unexpectedly allowed';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      BEGIN
        UPDATE public.memos SET work_memo='legacy' WHERE user_id='${actorA}';
        RAISE EXCEPTION 'legacy update unexpectedly allowed';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      IF (SELECT work_memo FROM public.memos WHERE user_id='${actorA}') IS DISTINCT FROM 'newest' THEN
        RAISE EXCEPTION 'blocked writer changed memo or read access was lost'; END IF;
      SELECT id,work_memo_version INTO current_id,current_version FROM public.memos;
      SELECT work_memo_version INTO saved_version FROM public.test_save_memo_field('work_memo','via RPC',current_id,current_version,mutation);
      IF saved_version IS NULL OR saved_version IS NOT DISTINCT FROM current_version THEN RAISE EXCEPTION 'RPC did not advance revision'; END IF;
      IF EXISTS (SELECT 1 FROM public.test_save_memo_field('work_memo','stale',current_id,current_version,gen_random_uuid())) THEN
        RAISE EXCEPTION 'RPC allowed stale version'; END IF;
      SELECT work_memo_version INTO current_version FROM public.test_save_memo_field('work_memo','',current_id,saved_version,gen_random_uuid()) WHERE work_memo='';
      IF current_version IS NULL OR current_version IS NOT DISTINCT FROM saved_version THEN RAISE EXCEPTION 'RPC clear failed'; END IF;
      BEGIN
        PERFORM public.test_save_memo_field('user_id','invalid',current_id,NULL,gen_random_uuid());
        RAISE EXCEPTION 'RPC accepted arbitrary field';
      EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
      PERFORM set_config('request.jwt.claim.sub','${actorB}',true);
      IF EXISTS (SELECT 1 FROM public.test_save_memo_field('work_memo','cross owner',current_id,current_version,gen_random_uuid())) THEN
        RAISE EXCEPTION 'RPC allowed cross owner'; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.test_save_memo_field('meeting_memo','first',NULL,NULL,gen_random_uuid()) WHERE user_id='${actorB}' AND work_memo_version IS NULL) THEN
        RAISE EXCEPTION 'RPC first insert failed'; END IF;
      IF EXISTS (SELECT 1 FROM public.test_save_memo_field('meeting_memo','duplicate',NULL,NULL,gen_random_uuid())) THEN
        RAISE EXCEPTION 'RPC allowed duplicate insert'; END IF;
      PERFORM set_config('request.jwt.claim.sub','',true);
      BEGIN
        PERFORM public.test_save_memo_field('work_memo','no owner',NULL,NULL,gen_random_uuid());
        RAISE EXCEPTION 'RPC accepted missing Auth identity';
      EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
    END $$;
    RESET ROLE; SET LOCAL ROLE service_role;
    UPDATE public.memos SET work_memo='trusted' WHERE user_id='${actorA}';
    DO $$ BEGIN IF (SELECT work_memo FROM public.memos WHERE user_id='${actorA}') IS DISTINCT FROM 'trusted' THEN
      RAISE EXCEPTION 'trusted service write failed'; END IF; END $$;
    ROLLBACK;`, 'transactional legacy memo write gate probe');
  pass('transactional write gate blocks legacy writes; conditional RPC allows owner insert/update/clear and denies stale, foreign and invalid fields; service writes remain available');
}
