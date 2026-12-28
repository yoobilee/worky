// 병합, 브랜치 삭제, 릴리스는 사용자의 명시적 승인으로만 수행한다(AGENTS.md 11절).
// 워크플로우에 승인 없는 병합·삭제 경로가 다시 들어오면 필수 검사 build를 실패시킨다.
// 실행: node .github/tests/validate-explicit-merge-approval.mjs [워크플로우 디렉터리]
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const workflowsDir = process.argv[2] ??
  fileURLToPath(new URL("../workflows", import.meta.url));

// 주석 줄은 실행되지 않으므로 제외하고, 줄 이음(\)은 한 줄로 합쳐서 검사한다.
const executable = (source) => source
  .replace(/\r\n/g, "\n")
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .join("\n")
  .replace(/\\\n\s*/g, " ");

const workflows = new Map(
  readdirSync(workflowsDir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, executable(readFileSync(join(workflowsDir, name), "utf8"))]),
);
assert.ok(workflows.size > 0, "검사할 워크플로우가 없습니다");

const forbidden = [
  ["gh pr merge", /\bpr\s+merge\b/],
  ["병합 시 브랜치 삭제 옵션", /--delete-branch\b/],
  ["병합 REST API", /\/pulls\/[^\s"'/]+\/merge\b|\/merges\b|\bpulls\.merge\b|\brepos\.merge\b/],
  ["병합 GraphQL mutation", /\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/],
  ["ref 삭제 API", /\bdeleteRef\b|(-X|--method)[\s=]*["']?DELETE\b/i],
  ["git push로 ref 삭제", /\bgit\s+push\b[^\n]*(\s--delete\b|\s-d\b|\s--mirror\b|\s--prune\b|\s["']?:\S)/],
  ["git push로 기본 브랜치 갱신", /\bgit\s+push\b[^\n]*[\s:/](master|main)\b/],
  ["자동 병합 action", /uses:\s*\S*(auto-?merge|merge-?(pull-?request|pr|action))/i],
  ["권한 검사 우회", /bypassPermissions|--dangerously-skip-permissions/],
];

const violations = [];
for (const [name, source] of workflows) {
  for (const [label, pattern] of forbidden) {
    const match = source.match(pattern);
    if (match) violations.push(`${name}: ${label} (${match[0].trim().slice(0, 80)})`);
  }
}
assert.deepEqual(violations, [], "승인 없는 병합·삭제 경로가 있습니다");

const response = workflows.get("claude-review-response.yml");
assert.ok(response, "claude-review-response.yml이 있어야 합니다");

// 에이전트는 GH_PAT(contents 쓰기)를 쓰므로 허용 명령이 실제 상한이다.
const allowedTools = [...response.matchAll(/--allowed-?tools[\s=]+"([^"]+)"/gi)]
  .flatMap((match) => match[1].split(","));
assert.deepEqual([...allowedTools].sort(), [
  "Bash(gh issue list:*)",
  "Bash(gh pr diff:*)",
  "Bash(gh pr view:*)",
  "Bash(git add:*)",
  "Bash(git commit:*)",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git push origin HEAD)",
  "Bash(git status:*)",
], "에이전트 허용 명령이 바뀌었습니다. 병합·삭제·태그 push가 가능한지 확인하세요");
assert.match(
  response,
  /^ {10}allowed_bots: \S/m,
  "allowed_bots가 없으면 action이 auto 권한 모드를 써서 목록 밖 명령도 실행할 수 있습니다",
);
assert.doesNotMatch(response, /--permission-mode/, "에이전트 권한 모드를 바꾸면 허용 목록이 상한이 아닐 수 있습니다");

// 병합과 브랜치 삭제에는 contents: write가 필요하다.
assert.match(response, /^ {6}contents: read$/m, "GITHUB_TOKEN의 contents 권한은 read여야 합니다");
assert.doesNotMatch(response, /contents: write|write-all/, "GITHUB_TOKEN에 contents 쓰기 권한이 있습니다");

// auto_close는 병합 없이 결과를 보고하고, 나머지는 사람 확인을 요청해야 한다.
const step = (name) => response
  .split(/^ {6}- /m)
  .find((part) => part.startsWith(`name: ${name}`)) ?? "";
assert.match(step("리뷰 대응 완료 알림"), /review_verdict == 'auto_close'/);
assert.match(step("특이사항 알림"), /review_verdict != 'auto_close'/);

console.log(`PASS: 워크플로우 ${workflows.size}개에 승인 없는 병합·삭제 경로가 없습니다`);
