import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { chromium } from '@playwright/test';
import WebSocket from 'ws';
import { runMemoSecurityChecks, runMemoTimestampSecurityChecks } from '../security/memo-checks.mjs';
import { createLegacyMemo, runMemoRpcChecks } from '../security/memo-rpc-checks.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const workdir = fileURLToPath(new URL('./', import.meta.url));
const cli = fileURLToPath(new URL('../../../node_modules/supabase/dist/supabase.js', import.meta.url));
const project = 'worky-security-e2e';
const container = `supabase_db_${project}`;
const apiUrl = 'http://127.0.0.1:55321';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
let started = false;
const args = process.argv.slice(2);
const memoCI = args[0] === '--memo-ci';
const securityOnly = args[0] === '--memo-security';
const memoOnly = args[0] === '--memo' || memoCI;
const memoGrep = args[0] === '--memo' && args.length === 3 && args[1] === '--grep' ? args[2] : undefined;
if (args.length && (!(memoOnly || securityOnly) || (args.length !== 1 && !memoGrep))) {
  throw new Error('Use --memo-ci, --memo-security, --memo or --memo --grep <pattern>.');
}
const tempRoot = realpathSync(tmpdir());
let memoOutput;

function command(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root, windowsHide: true,
      env: process.env, ...options, stdio: ['pipe','pipe','pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
    child.stdin.end();
  });
}
function checked(result, label) {
  if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status})`);
  return result.stdout;
}
function verifyMemoOutput(result, output, credentials) {
  const containsCredential = value => credentials.some(secret => secret && value.includes(secret)) ||
    /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/.test(value) ||
    /authorization\s*:\s*Bearer\s+[A-Za-z0-9._-]{20,}/i.test(value) ||
    /sb-[A-Za-z0-9-]+-auth-token(?:\.\d+)?=base64-[A-Za-z0-9_-]{20,}/.test(value);
  if (containsCredential(result.stdout) || containsCredential(result.stderr)) {
    throw new Error('Memo test output contained a credential pattern (contents suppressed)');
  }
  let files = 0;
  const inspect = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) inspect(path);
      else if (entry.isFile()) {
        files++;
        // The isolated config disables traces, recordings and screenshots.
        // Reject unexpected binary archives rather than overlooking them.
        if (/\.(zip|webm|png|jpe?g)$/i.test(entry.name) || containsCredential(readFileSync(path, 'utf8'))) {
          throw new Error('Memo test artifact contained credential material or an unexpected recording (contents suppressed)');
        }
      }
    }
  };
  if (existsSync(output)) inspect(output);
  console.log(`PASS memo credential output scan: stdout, stderr, ${files} artifact file(s); no traces or recordings.`);
}
const supabase = args => command(process.execPath, [cli, ...args, '--workdir', workdir]);
function sql(source, label) {
  const result = spawnSync('docker', ['exec','-i',container,'psql','-X','-qAt',
    '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-U','postgres','-d','postgres'],
    { input: source, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const code = result.stderr?.match(/ERROR:\s+([0-9A-Z]{5}):/)?.[1];
  const object = result.stderr?.match(/permission denied for (?:schema|table|function) (?:auth|public|memos|uid|save_memo_field)\b/)?.[0];
  if (code) throw new Error(`${label} failed (SQLSTATE ${code}${object ? `, ${object}` : ''})`);
  return checked(result, label).trim();
}
async function requireFreePort(port) {
  const server = createServer();
  await new Promise((resolve,reject) => {
    server.once('error', () => reject(new Error(`Local port ${port} is already occupied`)));
    server.listen(port, '127.0.0.1', resolve);
  });
  await new Promise(resolve => server.close(resolve));
}
try {
  if (!securityOnly && !existsSync(chromium.executablePath())) throw new Error('Chromium is not installed');
  for (const port of securityOnly ? [55321,55322] : [3000,55321,55322]) await requireFreePort(port);
  const containers = checked(await command('docker',['ps','-a','--format','{{.Names}}']), 'Docker check');
  const volumes = checked(await command('docker',['volume','ls','--format','{{.Name}}']), 'volume check');
  if ([containers,volumes].some(text => text.split(/\r?\n/).some(name => name.endsWith(`_${project}`)))) {
    throw new Error('Existing fixture resources found; refusing to overwrite them');
  }
  console.log('Starting separate local Supabase Auth/API stack on port 55321.');
  started = true;
  const start = await supabase(['start','--exclude','storage-api,imgproxy,studio,postgres-meta,edge-runtime,logflare,vector,mailpit,supavisor']);
  checked(start, 'local Supabase start');
  console.log('Local Auth/API stack started (CLI credentials suppressed).');
  const status = JSON.parse(checked(await supabase(['status','--output','json']), 'local status'));
  if (status.API_URL !== apiUrl || !status.ANON_KEY || !status.SERVICE_ROLE_KEY) {
    throw new Error('Unexpected local API address or missing local credentials');
  }
  // Supabase initializes Realtime even for admin Auth calls. Supply the
  // documented transport for the pinned SDK on Node 20 in this runner only.
  const admin = createClient(apiUrl, status.SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: WebSocket } });
  const migrations = readdirSync(new URL('../../migrations/', import.meta.url)).filter(x=>x.endsWith('.sql')).sort();
  const applied = new Set();
  const apply = file => {
    sql(`BEGIN; ${read(`../../migrations/${file}`)} COMMIT;`, `migration ${file}`);
    applied.add(file);
  };
  const pass = label => console.log(`PASS memo SQL: ${label}`);
  let legacyUser;
  for (const file of migrations) {
    if (file >= '20261226000000_save_memo_field.sql') break;
    if (file === '20261221000000_memo_monotonic_updated_at.sql' && (memoOnly || securityOnly)) {
      legacyUser = createLegacyMemo(sql, pass);
    }
    apply(file);
  }
  // Reuse the public demo login contract without printing its credentials or
  // copying the historical production-specific Auth ID.
  const login = read('../../../src/app/login/page.tsx');
  const match = login.match(/signInWithPassword\(\{\s*email:\s*"([^"]+)",\s*password:\s*"([^"]+)"/);
  if (!match) throw new Error('Demo login contract changed; update local fixture');
  const email = `local-calendar-${randomUUID()}@example.test`;
  const password = randomUUID();
  const actors = [];
  for (const [accountEmail,accountPassword] of [[match[1],match[2]],[email,password]]) {
    const result = await admin.auth.admin.createUser({ email: accountEmail,
      password: accountPassword, email_confirm: true });
    if (result.error || !result.data.user) throw new Error('Local synthetic Auth account creation failed');
    actors.push(result.data.user.id);
    const { error } = await admin.from('user_settings').insert({ user_id: result.data.user.id });
    if (error) throw new Error('Local account settings seed failed');
  }
  console.log('Two local Auth accounts and minimal settings created; no production rows imported.');
  if (memoOnly || securityOnly) {
    const checks = { run: sql, pass, actorA: actors[0], actorB: actors[1] };
    runMemoTimestampSecurityChecks(checks);
    runMemoSecurityChecks(checks);
    const guestId = read('../../migrations/20260806000000_seed_guest_demo_data.sql')
      .match(/auth\.users WHERE id = '([0-9a-f-]{36})'/)?.[1];
    if (!guestId || !legacyUser) throw new Error('Missing memo upgrade fixture');
    runMemoRpcChecks({ ...checks, apply, legacyUser, guestId });
    console.log('All isolated memo SQL security checks passed.');
  }
  for (const file of migrations) if (!applied.has(file)) apply(file);
  sql("NOTIFY pgrst, 'reload schema';", 'reload API schema');
  console.log(`${applied.size} migrations applied without exclusions to the local fixture.`);
  if (!securityOnly) {
    const env = { ...process.env };
    // Override every dotenv name before Next loads .env.local, without logging or
    // passing any of its values to child processes. Real integrations are mocked.
    for (const file of readdirSync(root).filter(name => /^\.env(?:\.|$)/.test(name))) {
      for (const line of readFileSync(`${root}/${file}`,'utf8').split(/\r?\n/)) {
        const key = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];
        if (key) env[key] = '';
      }
    }
    Object.assign(env, {
      NEXT_PUBLIC_SUPABASE_URL: apiUrl, NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: '', E2E_TEST_EMAIL: email, E2E_TEST_PASSWORD: password,
      WORKY_LOCAL_SECURITY_E2E: '1', NEXT_TELEMETRY_DISABLED: '1',
    });
    const testArgs = ['test', '--config=playwright.local-security.config.ts'];
    if (memoOnly) {
      memoOutput = mkdtempSync(join(tempRoot, 'worky-memo-e2e-'));
      testArgs.push('tests/e2e/memo-crud.spec.ts', '--output', memoOutput);
      if (!memoCI) {
        env.WORKY_LOCAL_MEMO_E2E = '1';
        testArgs.push('tests/e2e/workspace-ui.spec.ts', 'tests/e2e/guest-smoke.spec.ts', '--grep', memoGrep ?? 'memo-crud|메모|초기화|재로그인|로그아웃|다른 탭의 저장 실패|게스트가 대시보드');
      }
    }
    console.log(memoOnly ? 'Running memo CRUD against the isolated local API.' : 'Running guest smoke and CRUD scenarios against the local API.');
    const result = await command(process.execPath, ['node_modules/@playwright/test/cli.js',
      ...testArgs], { env });
    if (memoOnly) verifyMemoOutput(result, memoOutput, [status.ANON_KEY, status.SERVICE_ROLE_KEY, password]);
    // Only forward controlled reporter lines; never raw application/Playwright logs.
    for (const line of result.stdout.split(/\r?\n/)) {
      if (/^(PASSED|FAILED|TIMEDOUT|SKIPPED|INTERRUPTED) [a-z-]+\.spec\.ts:\d+$/.test(line) ||
          /^(Browser suite:|Failure category:|Failure HTTP:|Failure source:|Runner error)/.test(line)) console.log(line);
    }
    checked(result, 'local browser E2E');
    if (memoOnly && (/^SKIPPED /m.test(result.stdout) || !/^PASSED memo-crud\.spec\.ts:/m.test(result.stdout) && !memoGrep)) {
      throw new Error('Isolated memo suite must execute its tests without skips.');
    }
    if (memoOnly && !memoCI && !memoGrep) {
      // Exercise all non-memo shared CRUD tests against the same local fixture.
      // Never forward the unrestricted ordinary reporter output.
      const ordinaryArgs = ['node_modules/@playwright/test/cli.js', 'test', '--config=playwright.crud.config.ts',
        '--workers=1', '--output', join(memoOutput, 'ordinary-crud')];
      const ordinary = await command(process.execPath, ordinaryArgs, { env: { ...env, CI: '1' } });
      verifyMemoOutput(ordinary, memoOutput, [status.ANON_KEY, status.SERVICE_ROLE_KEY, password]);
      const summary = ordinary.stdout.replace(/\x1b\[[0-9;]*m/g, '').match(/\b\d+ (?:passed|failed|skipped|flaky)\b/g) ?? [];
      console.log(`Ordinary CRUD suite: ${summary.join(', ') || 'no summary'} (exit ${ordinary.status}).`);
      checked(ordinary, 'ordinary CRUD E2E against isolated API');
    }
    const counts = sql(
      "SELECT (SELECT count(*) FROM public.calendar_events) || ',' || (SELECT count(*) FROM public.clients);",
      'local cleanup verification',
    );
    if (counts !== '0,0') throw new Error('CRUD tests left synthetic rows behind');
    console.log('PASS local CRUD cleanup: 0 calendar and client rows remain.');
  }
} finally {
  try {
    if (started) {
      checked(await supabase(['stop','--project-id',project,'--no-backup']), 'local fixture cleanup');
      console.log('Removed the isolated local Supabase stack and its disposable volumes.');
    }
  } finally {
    if (memoOutput && existsSync(memoOutput)) {
      const resolved = realpathSync(memoOutput);
      if (dirname(resolved) !== tempRoot || !basename(resolved).startsWith('worky-memo-e2e-')) throw new Error('Unexpected memo test output path');
      rmSync(resolved, { recursive: true });
    }
  }
}
