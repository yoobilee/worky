<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

설치된 패키지에 위 디렉터리가 없으면 `package.json`의 버전에 해당하는 Next.js 공식 문서를 확인한다.

# Worky 공통 개발 규칙

이 문서는 사람과 모든 AI 도구(ChatGPT, Claude 채팅방, Claude Code, Codex CLI)가 따르는 공통 규칙의 기준이다. 도구별 지침은 각 도구의 파일(Claude Code는 `CLAUDE.md`)에만 둔다.

## 문서 지도

| 정보 | 기준 문서 |
| --- | --- |
| 공통 개발·협업·보안·운영 규칙 | `AGENTS.md` (이 문서) |
| Claude Code 전용 지침 | `CLAUDE.md` |
| 제품 로드맵, 현재 작업 상태 | `worky_context.md` 상단 |
| UI 설계 결정과 검증 이력 | `docs/UI_REDESIGN.md` |
| 자동 리뷰 판정 게이트 설계 | `docs/issue-88-redesign.md` |
| Supabase 보안 로컬 검증 | `docs/supabase-security-local-validation.md` |
| 버전, 릴리스 기록 | `package.json`, `CHANGELOG.md`, `PATCH_NOTES.md`, git tag |
| 소개, 설치, 테스트 명령 | `README.md` |

- 같은 정보를 여러 문서에 중복 기록하지 않는다.
- 실제 구현 상태의 근거는 GitHub Issue, PR, Git 이력, CI 결과다. 문서와 다르면 이를 우선한다.
- 버전 번호는 문서에 고정해 적지 않고 `package.json`과 릴리스 기록을 참조한다.

## 1. 프로젝트 개요

Worky는 신입사원(외국인 포함)을 위한 AI 기반 업무 보조 웹 앱이다. Groq API(gpt-oss-120b)를 활용해 데이터 정리, 문서 작성, Q&A 등 18개 기능을 제공한다. 배포: https://worky-ai.vercel.app

업무 보조 웹 서비스에서 출발하여 사용자의 일상적인 업무 흐름을 지원하는 통합 업무 환경으로 발전한다. 기능의 개수보다 실제 사용 편의성, 디자인 완성도, 안정성, 서비스 간 연결성을 중요하게 생각한다.

## 2. 기초 원칙 (모든 작업의 최우선 기준)

아래 6가지는 순서와 무관하게 항상 함께 고려하며, 서로 충돌할 경우 안정성 > 보안성을 우선한다.

- **시인성**: 상태/정보가 화면에서 명확히 눈에 띄어야 함 (대비, 배지, 여백, 색상 활용)
- **가독성**: 코드와 UI 텍스트 모두 한눈에 이해되도록 작성
- **일관성**: 기존 컴포넌트/패턴/네이밍을 재사용, 새 스타일 도입 시 기존 톤에 맞출 것
- **확장성**: 기능이 늘어나도 재사용 가능한 구조로 설계 (공통 컴포넌트/유틸리티 우선)
- **안정성**: 기존 기능의 회귀를 막는 것이 최우선, 변경 범위는 항상 최소화
- **보안성**: 인증/권한 체크 누락 여부를 항상 검증, 민감정보(API 키 등) 노출 금지

## 3. 역할과 협업

### 사용자 — 제품 책임자

- 제품 방향 및 요구사항 결정
- 작업 우선순위 결정
- 디자인 및 기능 최종 승인
- PR 병합, 브랜치 삭제, 릴리스, 패치 공지 및 주요 변경 최종 승인

### ChatGPT — 제품 기획·디자인

- 사용자와 공동으로 제품 기획 및 요구사항 정의
- UI/UX 설계 및 실제 디자인 시안 제작
- HTML 프로토타입, 이미지 시안, 디자인 명세 제작
- 디자인 시스템 및 제품 간 일관성 관리
- 확정 시안과 구현 결과를 비교하는 디자인 검수

### Claude 채팅방 — 기술 설계·개발 관리

- 기술 설계와 작업 범위 정의
- 개발 작업 순서와 진행 상황 관리
- Claude Code 및 Codex CLI에 전달할 구현 프롬프트 작성
- 테스트, 리뷰, PR 관리

### Claude Code / Codex CLI — 구현·검증

- 확정된 요구사항과 디자인에 따른 구현
- 기존 코드 분석 및 기술적 문제 해결
- 변경 범위에 적합한 테스트 수행
- 구현 결과 및 미해결 위험 보고
- 작업 브랜치, 커밋, PR 생성
- 필요시 독립 리뷰
- 사용 한도 또는 작업 특성에 따른 상호 교대

### GitHub Actions / Vercel — 자동 검증·배포

- GitHub Actions: 빌드, E2E, 리뷰 대응, 알림 (11절)
- Vercel: `master` 병합 후 Production 배포

### 확정된 디자인과 제품 정책의 변경

확정된 디자인과 제품 정책은 구현 과정에서 임의로 변경하지 않는다. 기술적 제약으로 변경이 필요하면 사유와 대안을 제품·디자인 담당자(사용자, ChatGPT)에게 전달하고 결정을 기다린다.

### 독립 리뷰

구현에 참여하지 않은 AI가 필요에 따라 독립 리뷰를 수행한다. 리뷰는 실제 결함, 회귀 위험, 데이터 손실, 보안 문제 및 요구사항 충족 여부에 집중한다.

### AI 간 작업 교대

- 동일한 작업 경로에서 여러 AI가 동시에 파일을 수정하지 않는다.
- 한 작업의 구현 담당 AI는 한 번에 하나로 지정한다.
- 작업 시작 전 Git 상태, 현재 브랜치, 작업 범위를 확인한다.
- 기존 로컬 변경 및 환경 설정을 보호한다.
- 별도 복제본과 worktree 생성을 최소화한다.
- 작업 교대 시 현재 작업 상태와 검증 결과를 `worky_context.md`의 "현재 작업 상태"에 기록한다.
- 이미 완료한 작업을 다른 AI가 처음부터 반복하지 않는다.
- 전체 대화 내용 대신 실제 작업 상태와 결정 사항을 전달한다.

## 4. 디자인

### 제품 및 디자인 방향

Worky OS — Calm Future를 공통 디자인 방향으로 유지한다.

- 기존 Worky의 브랜드 정체성 유지
- 대표 색상 #6D63FF 기반 (Calm Future로 개편한 화면). 개편 전 기존 화면의 #6C63FF와 구분한다
- 정보의 우선순위가 명확한 화면 구성
- 불필요한 장식과 복잡한 화면 요소 최소화
- 사용자의 업무 흐름을 중심으로 UI 설계
- 라이트 모드, 다크 모드, 반응형 및 다국어 지원
- 웹과 데스크톱 제품 간 디자인 일관성 유지

실제 구현 시 기존 디자인 토큰과 확정된 시안을 대조한다. 차이가 발견되면 임의로 통일하지 않고 변경 필요성을 보고한다. 개편된 화면의 토큰과 결정은 `docs/UI_REDESIGN.md`를 따른다.

### 기존 화면의 디자인 원칙 (2026 리뉴얼 반영)

Calm Future로 개편하지 않은 기능 페이지에 적용 중인 기준이다.

- AI 네이티브 미니멀리즘 — 정보 나열보다 AI 요약 + 다음 행동 제안 우선
- 포인트 컬러: 배경/버튼 #6C63FF, 텍스트는 라이트 #4D44CC / 다크 #8B85FF
- AI 입력 폼: 라벨 대신 placeholder, 옵션 선택은 pill 칩, 입력+옵션+버튼 통합 카드로 구성
- 탭: 화면 전환용은 밑줄(border-b-2) 스타일, 짧은 세그먼트 전환(할일/메모 등)은 배경 채우기 유지
- 마이크로 애니메이션: card-hover, animate-result-in, tab-underline, btn-press (globals.css 유틸리티)
- 다크모드 지원, Tabler Icons만 사용 (인라인 SVG 지양 — EmailReply.tsx에서 좌표 오류로 아이콘 깨진 전례 있음)
- 글래스모피즘은 시도 후 롤백됨 (Worky 단색 배경과 안 어울림) — 재도입 지양

### 디자인 작업 절차

1. 사용자와 ChatGPT가 요구사항 및 기존 화면의 문제점을 논의한다.
2. ChatGPT가 디자인 시안 또는 프로토타입을 제작한다.
3. 사용자의 피드백을 반영하여 디자인을 확정한다.
4. 확정된 디자인과 구현 명세를 Claude 채팅방에 전달하고, Claude 채팅방이 구현 프롬프트로 정리해 개발 담당 AI에 전달한다.
5. 개발 담당 AI가 구현하고 관련 검증을 수행한다.
6. ChatGPT가 확정 시안과 구현 결과를 비교한다.
7. 필요한 수정 및 검증을 마친 뒤 승인 절차를 진행한다.

작업 규모에 따라 산출물을 간소화한다. 모든 변경에 이미지, HTML, Figma 산출물을 중복 제작하지 않는다.

## 5. 기술 스택과 구조

실제 버전은 `package.json`을 확인한다.

- Framework: Next.js (App Router), React
- Language: TypeScript
- Styling: Tailwind CSS
- AI: Groq API (openai/gpt-oss-120b, 스트리밍 지원)
- DB/Auth: Supabase (Google OAuth, PKCE)
- 배포: Vercel

```
src/
  app/            # 대부분 컴포넌트를 감싸는 얕은 wrapper (예: data/page.tsx → <DataCleaner />)
                  # page.tsx(홈), settings/page.tsx, login/page.tsx는 로직 직접 포함
  components/     # 실제 페이지 로직 대부분 위치 (DataCleaner, TemplateGen, QnA, ClientManager 등)
  lib/
    i18n/         # LocaleContext.tsx, translations.ts (ko/en) — useLocale() 훅으로 사용
    db/           # Supabase 테이블별 CRUD 함수
    menuSettings.ts, notifications.ts, holidays.ts, leave.ts 등
  middleware.ts
```

### 환경 변수

- 서버 전용, 절대 클라이언트 노출 금지: `GROQ_API_KEY`, `KAKAO_REST_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`(RLS 우회 관리자 키)
- 클라이언트 공개: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_KAKAO_MAP_KEY`
- 기타: `NEXT_PUBLIC_SITE_URL`(GitHub 웹훅 콜백 주소)

### 인증

- `src/middleware.ts`에서 서버 사이드 인증 가드 (/login, /auth/callback, /api/** 제외 전부 보호)
- /api/groq, /api/kakao-places는 라우트 내부에서도 `supabase.auth.getUser()`로 재확인

## 6. 코딩 컨벤션과 보안 규칙

- 컴포넌트: 함수형, TypeScript interface로 props 정의
- API 호출은 반드시 서버 사이드(api/groq/route.ts 등)를 통할 것, 인증 체크 포함
- 에러 처리 필수 (로딩 상태, 에러 메시지 UI + `role="alert"` 포함). 토스트는 `useToast()`를 사용하고 빈 `.catch(() => {})`는 금지
- 초기 로딩 가드는 `if (!hydrated) return null` 대신 실제 콘텐츠와 같은 wrapper + animate-pulse 스켈레톤으로 처리 (레이아웃 시프트 방지)
- localStorage는 Supabase와 이중 저장 시 캐시 역할만 담당. Supabase에 저장 가능한 데이터를 localStorage에만 저장하지 말고, 빈 값으로 덮어쓰지 말 것
- 모달/오버레이는 `createPortal`로 `document.body`에 직접 렌더링 (스크롤 컨테이너 안에 두면 `position: fixed` 기준점이 어긋나는 문제 있었음)
- 다국어: 한국어(기본)/영어, `useLocale()` 훅의 `t('키')`/`tFormat(t('키'), {변수})` 사용. 새 UI 텍스트는 하드코딩하지 말고 `translations.ts`에 ko/en 키 추가 후 사용. 언어는 `user_settings.language` 컬럼에 저장
- `auth.users(id)`를 참조하는 외래키는 기본적으로 `ON DELETE CASCADE` 사용 (저장소 전체 컨벤션, 계정 삭제 시 관련 데이터도 함께 정리). 단, 감사 로그·청구 기록처럼 계정 삭제 후에도 보존이 필요한 테이블은 예외로 두고 설계 시 별도 판단할 것
- API 키/PAT 등 민감정보는 저장은 하되, 조회 API 응답·서버 로그·에러 메시지 어디에도 원문을 포함하지 말 것 - "연결됨/안 됨" 같은 상태(boolean)만 반환하는 쓰기 전용(write-only) 원칙을 전 구간에 적용

## 7. 운영 DB

- Supabase 스키마 변경은 항상 사용자가 SQL Editor에서 직접 실행한다 (자동 마이그레이션 금지).
- 운영 DB 변경은 사용자 승인 및 위 수동 적용 절차를 따른다.
- 다음 마이그레이션은 운영 DB에 적용된 것으로 보고받았다. **재실행하지 않는다.**
  - `20261221000000_memo_monotonic_updated_at.sql` — 재실행하면 이전 트리거 함수가 복원될 수 있음
  - `20261221010000_memo_field_versions.sql`
  - `20261226000000_save_memo_field.sql`
  - `20261226010000_revoke_direct_memo_writes.sql`
- `20260906010000_public_api_least_privileges.sql`을 재실행하면 `memos` 직접 쓰기 권한이 되살아날 수 있다.
- 메모 기능 롤백은 RPC(`save_memo_field`) 호환 버전으로만 진행한다. 조건 없는 클라이언트 직접 쓰기를 복원하지 않는다.

## 8. 작업 경로 관리

- Worky 웹의 기본 작업 경로는 `C:\Users\yblrr\Documents\.vscode\Workspace\worky`이다. 일반적인 개발, PR 검증 및 테스트는 이 저장소에서 수행한다.
- 작업 시작 전 `git status`, 현재 브랜치, `git worktree list`를 확인한다. 기존 로컬 변경 사항, 미추적 파일 및 환경 설정을 보존하고 안전한 경우 현재 저장소에서 브랜치를 전환한다.
- 별도 복제본이나 worktree는 사용자 요청 또는 기존 작업의 안전한 격리 등 실질적인 이유가 있을 때만 생성한다. 기존 작업 경로를 재사용할 수 있는지 먼저 확인한다.
- 임시 작업 경로가 필요하면 생성 목적을 기록하고 작업 종료 시 원격 반영 여부와 미커밋·미추적·무시된 파일(환경 설정 포함)을 확인한다. 삭제 대상과 판단 근거를 보고하고 사용자 승인을 받은 후 정리하며, worktree는 `git worktree remove`로 제거한다.
- 작업 중 생성한 임시 산출물도 작업 종료 시 확인하고, 보존할 변경 사항과 사용자의 기존 파일을 보호하며 같은 승인 절차에 따라 정리한다.
- `worky-desktop`처럼 별도 제품의 독립 저장소는 Worky 웹의 임시 작업 경로와 구분하여 관리한다.

## 9. 검증과 리뷰

### 위험도에 따른 검증

- 문서 및 단순 UI 변경: 변경 범위 중심 검증
- 일반 기능 개발: 관련 단위 테스트 및 E2E 검증
- 인증, 권한, DB, 데이터 정합성 변경: 격리 환경 검증 및 독립 리뷰 강화
- 필수 원격 CI는 기존 정책에 따라 유지

관련 코드가 변경되지 않았고 기존 검증 결과가 유효하다면 동일한 검사를 불필요하게 반복하지 않는다.

### 리뷰 지적 처리

- 리뷰 지적은 실제 병합 차단 여부를 구분한다. 현재 변경과 무관한 기존 결함은 별도 Issue로 관리한다.
- 데이터 손실, 보안 취약점, 주요 기능 회귀 등 병합 차단 결함은 미해결 상태로 병합하지 않는다.

### 테스트 코드 리뷰 원칙

- **새로 추가되는 테스트 파일/테스트 케이스**: Codex 리뷰를 거치는 것을 권장. 테스트가 "실행된다"와 "제대로 검증한다"는 다르다 — 실제로 PR #107(Playwright 스모크 테스트)에서 클린 체크아웃 시 브라우저 미설치로 실패, 하드코딩된 언어 텍스트로 인한 불안정한 assertion, URL만 확인하고 실제 렌더링 실패를 못 잡는 취약한 검증 등 3건의 실질적 결함을 리뷰가 잡아낸 바 있음 (Issue #108, PR #107 라운드 2).
- **기존에 검증된 테스트 파일의 사소한 수정** (셀렉터 변경, 타임아웃 조정 등): 리뷰 생략 가능. 다만 "사소한 수정"과 "실질적으로 새 테스트 추가"의 경계가 diff만으로 항상 명확하진 않으므로, 아직 이 구분을 워크플로우 자동화 로직으로 강제하지는 않음 — 향후 사례가 더 쌓이면 자동 트리거 조건화 여부를 재검토.
- 이 원칙은 2026-09-03 판단 기준으로 기록만 해둔 상태이며, 워크플로우 코드에는 아직 반영되지 않음.

## 10. Git, PR, 배포

### 기본 원칙

- 작업 완료 후: 새 브랜치(feature/설명 또는 fix/설명)를 만들어 commit+push, PR을 오픈한다 (master에 직접 push 금지). 사용자가 커밋·push를 제한한 작업에서는 그 지시를 따른다.
- 커밋 메시지는 한국어 제목 한 줄로 작성한다 (본문과 trailer 없음).
- PR 병합, 브랜치 삭제, 정식 릴리스 발행(`v*` 태그 push), 패치 공지 등록은 각각 사용자의 명시적 승인을 받은 뒤 수행한다. 그 밖의 삭제 및 파괴적 작업도 같다.
- CI 통과, 리뷰 지적 없음, 👍 반응, Draft 해제, ready 상태는 그 자체로 병합 승인이 아니다.
- QA 검증과 운영 반영을 구분한다.
- 사용자 승인 범위를 벗어난 병합 및 배포를 하지 않는다.

### PR 범위 통제 원칙

- 하나의 PR은 시작할 때 정한 기능 흐름 하나만 다룬다.
- 작업 중 그 범위 밖의 문제를 발견하면(심각도 무관), 해당 PR에서 고치지 않고 별도 GitHub Issue로 등록한 뒤 원래 작업으로 복귀한다.
- 판단 기준: 발견된 문제가 "이번 PR의 커밋이 만들어졌기 때문에 새로 생긴 것"이면 같은 PR에서 고치고, "이 PR과 무관하게 원래 있었던 것"이면 범위 밖으로 분리한다.
- Codex/Claude Code가 작업 중 범위 밖 P1을 스스로 판단해 수정하지 않도록, 세션 시작 시 이 PR의 범위를 한 문장으로 명시한다.
- 실제 사례(PR #148): "할 일 완료 상태 E2E 추가"로 시작했으나 테스트 정리 로직 결함(#149, 범위 안 — PR이 만든 부작용) → 그 수정이 만든 service-role 키 노출(#150, 범위 안 — 직접적 부작용) → workflow 동시성 문제(#152/#153, 범위 밖 — 원래부터 있던 별개 설계 문제, 이슈만 만들고 별도 처리했어야 함)로 이어짐.

### 릴리스

사용자가 릴리스를 승인한 뒤, master에 merge된 상태에서 진행한다. `v*` 태그를 push하면 `patch-announcement.yml`이 GitHub Release와 서비스 패치 공지를 바로 만들기 때문에, 태그 push가 곧 릴리스 발행이자 공지 등록이다.

CHANGELOG.md 갱신 → PATCH_NOTES.md 갱신 (사용자 체감 변경사항만, CHANGELOG와 별도) → package.json version 갱신 → git tag vX.Y.Z → git push origin vX.Y.Z

## 11. 자동 리뷰 파이프라인과 병합 승인

아래는 현재 워크플로우의 동작과 운영 지침이다. 문서를 바꾼다고 자동화 동작이 바뀌지 않는다.

| 자동 실행 | 사용자의 명시적 승인 필요 |
| --- | --- |
| 빌드 및 E2E 테스트 | PR 최종 병합 |
| Codex 코드 리뷰 | 브랜치 삭제 |
| Claude 리뷰 읽기 전용 분석 (자동 수정·재검증은 2차 복구 전까지 중단) | 정식 릴리스 발행 |
| 리뷰 지연 및 실패 알림 | 패치 공지 등록 |
| `master` 병합 후 Production 배포 | |

- PR이 열리면 빌드 체크(GitHub Actions)와 Codex(chatgpt-codex-connector) 리뷰가 자동 실행됨
- PR 생성 직후에는 항상 `gh pr comment <PR번호> --body "@codex review"`로 Codex 리뷰를 명시적으로 트리거한다. Automatic review는 draft→ready 전환이나 PR 최초 open 시점에만 걸리고, 이미 ready 상태로 바로 생성된 PR에는 안 걸릴 수 있음(PR #51에서 실측 확인됨) - 자동 트리거에 의존하지 않는다. 단, 사용자가 리뷰를 제한한 작업에서는 트리거하지 않는다
- Codex 리뷰 후 `codex-review-analysis.yml`이 결과를 읽기 전용으로 분석해 Slack으로 알린다. 지적이 있거나 결과를 확정하지 못하면 #worky-검증-특이사항으로 보낸다. 지적이 없으면 알리지 않으므로, 알림이 없다는 것을 지적 없음으로 보지 말고 병합 전에 PR의 Codex 카드를 확인한다. **코드 수정, push, 병합, 브랜치 삭제, 이슈 등록을 하지 않으며, 어떤 알림도 병합 승인이 아니다**. 지적 대응은 로컬 에이전트로 한다
- `codex-review-analysis.yml`의 분석 job에는 읽기 전용 `GITHUB_TOKEN`과 Claude 인증만, 알림 job에는 Slack webhook만 전달한다. `.github/tests/validate-codex-review-analysis.mjs`가 필수 검사 `build`에서 확인한다. 이 검사는 병합을 막을 뿐이며, PR에서 바뀐 워크플로우가 먼저 실행되는 것은 막지 못한다(#179)
- `claude-review-response.yml`(자동 수정)은 2026-12-29에 수동 비활성화했다. #176 이전 실행을 재실행하면 옛 병합 코드가 돌 수 있으므로 **2027-01-28 전에는 다시 활성화하지 않는다**. 이후에도 권한 분리(#179) 전에는 활성화하지 않는다
- 워크플로우에 병합·브랜치 삭제 경로를 다시 추가하지 않는다. `.github/tests/validate-explicit-merge-approval.mjs`가 필수 검사 `build`에서 이를 확인한다. CI 에이전트에 `Bash(gh api:*)`, `Bash(git push:*)`처럼 병합·삭제·태그 push가 가능한 명령을 허용하지 않는다
- 리뷰 분석은 Draft에서도 Codex 리뷰가 실행되면 동작한다
- 하나의 PR에서 Codex 재리뷰가 2~3회를 넘어가며 계속 새로운 지적사항이 나오면(특히 매번 다른 종류가 아니라 직전 수정과 상호작용해서 생기는 후속 버그인 경우), 그 PR을 무한정 키우지 말고 현재까지의 안전한 개선 상태에서 사용자에게 병합 승인을 요청하고, 남은 지적사항은 별도 Issue로 남겨 다음 PR에서 처음부터 차분히 다루는 방향으로 전환한다. 계속 같은 파일에서 파생되는 버그가 나올 때는 근본적인 재설계가 필요하다는 신호일 수 있으므로, 그 경우 재설계 자체를 별도 작업으로 분리한다. 이때도 9절의 병합 차단 결함과 10절의 사용자 승인 범위가 우선한다
- 리뷰 봇이 "리뷰를 실행하지 않았다/스킵했다"는 취지의 안내만 남긴 경우는 절대 "지적사항 없음"으로 해석하지 않고 항상 사람 확인 필요로 처리 (실제 코드 검증 없이 자동 merge된 사고가 있었음 - `claude-review-response.yml`의 is_review_skipped 감지 로직 및 `review-timeout-watchdog.yml` 참고)
- `.github/workflows/` 파일에 대한 Codex 지적은 자동 수정 대상에서 제외, 항상 Slack(#worky-검증-특이사항)으로 사람 판단 요청
- 자동화 스크립트(GitHub Actions 등)의 조건 판단은 fail-closed 원칙 적용 - 값이 비어있거나 예상과 다르거나 처리 자체가 실패하면 항상 안전한 쪽(사람 확인 필요)으로 처리, jq의 `// 기본값`처럼 실패해도 조용히 통과되는 fail-open 패턴 금지
- Slack 알림 전송 자체가 실패하면 fail-closed로 처리 (알림 실패를 "문제없음"으로 오인하지 말 것)
- merge가 일어나면 항상 #worky-activity에 요약 알림, 발견된 결함은 #worky-issues에 기록
