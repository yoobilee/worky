import { randomUUID } from 'node:crypto';

const rpc = 'public.save_memo_field(text,text,uuid,uuid,uuid)';
const asUser = id => `SET LOCAL ROLE authenticated; SET LOCAL "request.jwt.claim.sub" = '${id}';`;

// The fixture is disposable. Keep a legacy row across migration boundaries,
// separate from the two actors used by the existing pre-cutover SQL checks.
export function createLegacyMemo(run, pass) {
  const user = randomUUID();
  run(`BEGIN; INSERT INTO auth.users(id) VALUES ('${user}'); ${asUser(user)}
    INSERT INTO public.memos(user_id,work_memo,personal_memo) VALUES ('${user}','legacy','keep');
    UPDATE public.memos SET work_memo='before versions' WHERE user_id='${user}';
    COMMIT;`, 'A legacy client before field versions');
  pass('A legacy insert and update before field versions');
  return user;
}

export function runMemoRpcChecks({ run, pass, apply, legacyUser, actorA, actorB, guestId }) {
  const user = legacyUser;
  const check = (label, source) => {
    run(`BEGIN; ${source} ROLLBACK;`, label);
    pass(label);
  };
  const assert = (condition, message) => `IF (${condition}) IS DISTINCT FROM true THEN RAISE EXCEPTION '${message}'; END IF;`;
  check('B pre-existing data and legacy writes after field versions', `${asUser(user)}
    DO $$ BEGIN
      ${assert("EXISTS (SELECT 1 FROM public.memos WHERE work_memo='before versions' AND personal_memo='keep' AND work_memo_version IS NULL)", 'legacy row lost')}
      UPDATE public.memos SET work_memo='after versions';
      ${assert("EXISTS (SELECT 1 FROM public.memos WHERE work_memo_version IS NOT NULL AND personal_memo='keep')", 'legacy version missing')}
    END $$;`);
  apply('20261226000000_save_memo_field.sql');
  check('C coexistence allows a legacy overwrite before cutover', `${asUser(user)}
    DO $$ DECLARE result record; BEGIN
      SELECT * INTO result FROM public.save_memo_field('work_memo','new client',
        (SELECT id FROM public.memos),NULL,gen_random_uuid());
      ${assert("result.status='saved'", 'RPC unavailable during coexistence')}
      INSERT INTO public.memos(user_id,work_memo) VALUES ('${user}','legacy overwrite')
        ON CONFLICT(user_id) DO UPDATE SET work_memo=EXCLUDED.work_memo;
      ${assert("EXISTS (SELECT 1 FROM public.memos WHERE work_memo='legacy overwrite' AND work_memo_mutation IS NULL AND work_memo_version<>result.revision)", 'coexistence risk not reproduced')}
    END $$;`);
  // Exercise explicit column grants, which table-level REVOKE alone misses.
  run('GRANT UPDATE (work_memo), INSERT (personal_memo) ON public.memos TO authenticated;', 'column ACL fixture');
  apply('20261226010000_revoke_direct_memo_writes.sql');
  check('D RPC owner, execution ACL, RLS and effective grants', `DO $$ BEGIN
    ${assert("EXISTS (SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid='"+rpc+"'::regprocedure AND p.prosecdef AND p.proconfig=ARRAY['search_path=\"\"'] AND r.rolname='worky_memo_writer' AND NOT r.rolcanlogin AND NOT r.rolbypassrls AND NOT r.rolsuper)", 'unsafe function owner')}
    ${assert("has_function_privilege('authenticated','"+rpc+"','EXECUTE') AND NOT has_function_privilege('anon','"+rpc+"','EXECUTE') AND NOT has_function_privilege('service_role','"+rpc+"','EXECUTE')", 'RPC grants')}
    ${assert("NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl WHERE p.oid IN ('"+rpc+"'::regprocedure,'public.memo_caller_uid()'::regprocedure) AND acl.grantee=0 AND acl.privilege_type='EXECUTE')", 'PUBLIC execution')}
    ${assert("NOT has_function_privilege('authenticated','public.memo_caller_uid()','EXECUTE') AND NOT has_function_privilege('anon','public.memo_caller_uid()','EXECUTE') AND has_function_privilege('worky_memo_writer','public.memo_caller_uid()','EXECUTE')", 'identity helper grants')}
    ${assert("NOT EXISTS (SELECT 1 FROM pg_class c, LATERAL aclexplode(c.relacl) acl WHERE c.oid='public.memos'::regclass AND acl.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE') AND acl.grantee NOT IN (c.relowner,'service_role'::regrole))", 'unexpected direct table writer')}
    ${assert("NOT EXISTS (SELECT 1 FROM pg_attribute a, LATERAL aclexplode(a.attacl) acl WHERE a.attrelid='public.memos'::regclass AND acl.privilege_type IN ('INSERT','UPDATE') AND acl.grantee NOT IN ('worky_memo_writer'::regrole,'service_role'::regrole))", 'unexpected direct column writer')}
    ${assert("NOT has_schema_privilege('worky_memo_writer','public','CREATE') AND NOT has_table_privilege('worky_memo_writer','public.memos','DELETE,TRUNCATE') AND NOT has_column_privilege('worky_memo_writer','public.memos','user_id','UPDATE') AND NOT has_column_privilege('worky_memo_writer','public.memos','work_memo_version','UPDATE')", 'excess writer privileges')}
    ${assert("has_table_privilege('authenticated','public.memos','SELECT') AND NOT has_any_column_privilege('authenticated','public.memos','INSERT,UPDATE') AND NOT has_table_privilege('authenticated','public.memos','DELETE,TRUNCATE') AND NOT has_any_column_privilege('anon','public.memos','SELECT,INSERT,UPDATE') AND NOT has_table_privilege('anon','public.memos','DELETE,TRUNCATE')", 'direct access')}
    ${assert("NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.oid<>'"+rpc+"'::regprocedure AND p.prosrc ILIKE '%memos%' AND (has_function_privilege('authenticated',p.oid,'EXECUTE') OR has_function_privilege('anon',p.oid,'EXECUTE')))", 'other public memo entry point')}
    ${assert("NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('authenticated','anon','authenticator') AND pg_has_role(oid,'worky_memo_writer','MEMBER'))", 'writer role inherited')}
  END $$;`);
  check('E old tab and cross-owner direct writes denied', `${asUser(user)}
    DO $$ BEGIN
      ${[
        "INSERT INTO public.memos(user_id) VALUES ('"+actorA+"')",
        "UPDATE public.memos SET work_memo='legacy'",
        "INSERT INTO public.memos(user_id,work_memo) VALUES ('"+user+"','legacy') ON CONFLICT(user_id) DO UPDATE SET work_memo=EXCLUDED.work_memo",
        "DELETE FROM public.memos WHERE user_id='"+user+"'",
        "DELETE FROM public.memos WHERE user_id='"+actorA+"'",
        "TRUNCATE public.memos",
        "PERFORM public.reset_guest_demo_data()",
      ].map(stmt => `BEGIN ${stmt}; RAISE EXCEPTION 'direct operation allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;`).join('\n')}
      ${assert("EXISTS (SELECT 1 FROM public.memos WHERE work_memo='before versions' AND personal_memo='keep')", 'legacy data changed')}
    END $$;`);
  check('RPC identity, field restrictions and duplicate receipt', `${asUser(actorA)}
    DO $$ DECLARE first_write record; duplicate record; token uuid := gen_random_uuid(); BEGIN
      SELECT * INTO first_write FROM public.save_memo_field('personal_memo','first',NULL,NULL,token);
      ${assert("first_write.status='saved' AND first_write.mutation=token AND first_write.revision IS NOT NULL", 'first write')}
      SELECT * INTO duplicate FROM public.save_memo_field('personal_memo','first',NULL,NULL,token);
      ${assert("duplicate.status='duplicate' AND duplicate.revision=first_write.revision", 'duplicate first insert')}
      ${assert("(SELECT status FROM public.save_memo_field('personal_memo','changed',first_write.id,first_write.revision,token))='conflict'", 'mutation reused')}
      BEGIN PERFORM public.save_memo_field('user_id','bad',NULL,NULL,token);
        RAISE EXCEPTION 'invalid field accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
      BEGIN PERFORM public.save_memo_field('work_memo','bad',NULL,gen_random_uuid(),token);
        RAISE EXCEPTION 'invalid base accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
      PERFORM set_config('request.jwt.claim.sub','${actorB}',true);
      ${assert("NOT EXISTS (SELECT 1 FROM public.memos WHERE id=first_write.id)", 'foreign read')}
      ${assert("(SELECT status='conflict' AND id IS NULL AND value IS NULL FROM public.save_memo_field('personal_memo','bad',first_write.id,first_write.revision,gen_random_uuid()))", 'foreign write')}
      PERFORM set_config('request.jwt.claim.sub','',true);
      BEGIN PERFORM public.save_memo_field('work_memo','bad',NULL,NULL,token);
        RAISE EXCEPTION 'missing identity accepted'; EXCEPTION WHEN invalid_authorization_specification THEN NULL; END;
    END $$; RESET ROLE; SET LOCAL ROLE anon;
    DO $$ BEGIN
      BEGIN PERFORM public.save_memo_field('work_memo','bad',NULL,NULL,gen_random_uuid());
        RAISE EXCEPTION 'anon RPC allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END $$;`);
  check('Guest reset and service writes preserve other accounts', `
    INSERT INTO auth.users(id) VALUES ('${guestId}');
    SET LOCAL ROLE service_role;
    INSERT INTO public.memos(user_id,work_memo) VALUES ('${guestId}','reset me');
    SELECT public.reset_guest_demo_data();
    DO $$ BEGIN
      ${assert("EXISTS (SELECT 1 FROM public.memos WHERE user_id='"+guestId+"' AND work_memo<>'reset me') AND EXISTS (SELECT 1 FROM public.memos WHERE user_id='"+user+"' AND personal_memo='keep')", 'guest reset')}
      UPDATE public.memos SET work_memo='service' WHERE user_id='${user}';
      ${assert("EXISTS (SELECT 1 FROM public.memos WHERE user_id='"+user+"' AND work_memo='service')", 'service update')}
    END $$; DELETE FROM public.memos WHERE user_id='${guestId}';`);
  run(`BEGIN; ${asUser(user)}
    DO $$ BEGIN
      ${assert("(SELECT status FROM public.save_memo_field('work_memo','after cutover',(SELECT id FROM public.memos),NULL,gen_random_uuid()))='saved'", 'cutover save')}
    END $$; COMMIT;`, 'D save after cutover');
  check('F rollback keeps direct access blocked', `REVOKE EXECUTE ON FUNCTION ${rpc} FROM authenticated;
    ${asUser(user)} DO $$ BEGIN
      BEGIN PERFORM public.save_memo_field('work_memo','bad',NULL,NULL,gen_random_uuid());
        RAISE EXCEPTION 'RPC still allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      BEGIN UPDATE public.memos SET work_memo='fallback';
        RAISE EXCEPTION 'fallback allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END $$;`);
  apply('20261226000000_save_memo_field.sql');
  apply('20261226010000_revoke_direct_memo_writes.sql');
  check('G redeployment keeps data, revisions and write gate', `${asUser(user)}
    DO $$ DECLARE row_before record; BEGIN
      SELECT * INTO row_before FROM public.memos;
      ${assert("row_before.work_memo='after cutover' AND row_before.personal_memo='keep' AND row_before.work_memo_version IS NOT NULL AND row_before.work_memo_mutation IS NOT NULL", 'redeploy changed data')}
      ${assert("(SELECT status FROM public.save_memo_field('work_memo','after cutover',row_before.id,NULL,row_before.work_memo_mutation))='duplicate'", 'receipt lost')}
      ${assert("NOT has_any_column_privilege('authenticated','public.memos','INSERT,UPDATE')", 'write gate lost')}
    END $$;`);
  run(`DELETE FROM auth.users WHERE id='${user}';`, 'legacy fixture cleanup');
}
