<div align="center">

# 🅦 Worky

### AI 업무 보조 도구

신입부터 실무자까지, 직장인을 위한 AI 기반 업무 보조 웹 앱.

반복적인 업무 문서 작성, 일정 정리, 거래처 관리 등을 AI가 빠르게 처리해 드립니다.

**[🔗 지금 사용해보기](https://worky-ai.vercel.app)**

[![로그인 없이 게스트로 체험하기](https://img.shields.io/badge/%F0%9F%91%A4_로그인_없이_게스트로_체험하기-22C55E?style=for-the-badge)](https://worky-ai.vercel.app)

로그인 화면에서 **"게스트로 체험하기"**를 선택하면 회원가입 없이 더미 데이터로 바로 둘러보실 수 있습니다.
(Google 로그인은 승인된 테스트 계정만 가능하니, 게스트 버튼을 이용해주세요.)

<br/>

![Next.js](https://img.shields.io/badge/Next.js_15-000000?style=for-the-badge&logo=nextdotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)
![Groq](https://img.shields.io/badge/Groq_API-F55036?style=for-the-badge&logo=groq&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)

</div>

<br/>

<p align="center">
  <img src="./docs/images/home.png" alt="Worky 홈 화면 (라이트/다크 모드)" width="850"/>
</p>

<br/>

<details>
<summary><strong>📑 목차</strong></summary>
<br/>

- [왜 만들었나](#왜-만들었나)
- [기술 스택](#기술-스택)
- [아키텍처](#아키텍처)
- [주요 기능](#주요-기능)
- [개발 프로세스](#개발-프로세스)
- [테스트 & 검증](#테스트--검증)
- [트러블슈팅 & 배운 점](#트러블슈팅--배운-점)
- [프로젝트 구조](#프로젝트-구조)
- [로컬 실행 방법](#로컬-실행-방법)
- [환경변수](#환경변수)
- [라이선스](#라이선스)

</details>

<br/>

## 왜 만들었나

마케팅 회사에서 일하는 지인은 각각 다른 거래처를 맡은 영업사원들의 스프레드시트를 한데 모아 업무를 보조해야 했습니다. 영업사원마다 열 이름과 배치 등 정리 방식이 달라 자신의 스프레드시트로 옮겨 모아볼 수는 있어도, 필요한 정보를 다시 살피는 과정이 불편했습니다. 이 자료를 한곳에서 모아 보고 거래처별 정보를 시각적으로 더 편하게 확인할 수 있도록 Worky의 거래처 관리 화면과 업무 흐름을 구성했습니다.

여기에 신입사원 시절 직접 겪었던 어려움(업무 용어, 메모 정리, 메일 답장 등)을 더해 다른 기능도 확장했습니다. 지인이 Worky를 실제로 사용하며 편해졌다고 말했고, 다른 페이지도 사용하면서 아쉬운 점이나 필요한 기능을 알려주면 바로 반영해 왔습니다. 현재도 유지보수와 기능 추가를 이어가며 다양한 직군의 직장인이 함께 쓸 수 있는 생산성 서비스로 넓혀가고 있습니다.

<br/>

## 기술 스택

| 영역 | 기술 |
|---|---|
| **Frontend** | Next.js 15 (App Router), TypeScript, Tailwind CSS |
| **AI** | Groq API, GPT-OSS 120B, react-markdown + remark-gfm |
| **인증 / DB** | Supabase (Auth + Database + Realtime), Google OAuth, Gmail API |
| **배포** | Vercel |

> **왜 Groq인가?**
> 무료 티어가 충분하고, 한국에서 제약 없이 사용 가능하며, 동급 모델 대비 응답 속도가 매우 빠릅니다.
> 초기에는 LLaMA 4 Scout를 사용했으나, 2026년 6월 Groq의 모델 지원 종료에 따라 GPT-OSS 120B로 전환했습니다. 이후 실제 후보 모델 여러 개를 직접 비교 테스트해 응답 속도·정확도·다국어 안정성을 확인했고, 그 결과를 바탕으로 `reasoning_effort` 파라미터를 낮게 설정해 숨은 추론 과정에 토큰이 소모되어 응답이 잘리는 문제를 해결했습니다.

> 이 프로젝트는 Claude Code를 아키텍처 설계 및 구현 보조 도구로 활용해 개발했으며,
> 직접 설계한 부분과 AI로 가속화한 부분은 트러블슈팅 섹션에 구체적으로 명시했습니다.

<br/>

## 아키텍처

```mermaid
flowchart TD
    User(["사용자"]) --> App["Next.js App Router"]

    App -->|"/api/groq"| Groq["Groq API<br/>(GPT-OSS 120B)"]
    App -->|"Supabase Client"| DB[("Supabase<br/>Auth + Database")]
    App -->|"/api/kakao-places"| Kakao["카카오맵 API"]

    Groq -.->|"AI 텍스트 생성/분석"| App
    DB -.->|"인증, 데이터 저장/조회"| App
    Kakao -.->|"장소 검색"| App
```

- 클라이언트에서 직접 Groq API를 호출하지 않고, `/api/groq` 서버 라우트를 경유해 API 키를 보호합니다.
- 로그인은 Supabase Auth + Google OAuth를 사용하며, 로그인 세션을 기반으로 각 API 라우트에서 인증 여부를 검사합니다.
- 포트폴리오 열람용으로 이메일/비밀번호 기반 게스트 체험 계정을 별도로 제공하며, 이메일 발송 등 일부 쓰기 작업은 서버 단에서 제한됩니다.

<br/>

## 주요 기능

### 🏠 홈 & 개인화

<details>
<summary><strong>홈 대시보드</strong></summary>
<br/>

오늘의 업무 현황을 AI가 요약해서 보여주고, 핵심 지표와 실사용 패턴 기반 추천 기능을 함께 제공합니다.
플로팅 바로가기 버튼으로 자주 쓰는 외부 사이트에 빠르게 접근할 수 있으며, 기본 제공 링크(Claude, ChatGPT, Gemini, 구글, 노션, Gmail, 네이버, Google Drive) 외에 커스텀 바로가기를 직접 추가할 수 있습니다. 유명 사이트는 브랜드 아이콘이 자동으로 적용됩니다.

</details>

<details>
<summary><strong>할 일 / 메모</strong></summary>
<br/>

날짜별 할 일 관리와 자유 메모를 지원합니다.
미완료 항목은 다음 날로 자동 이월되며, 업무·회의·개인 탭으로 메모를 구분해 관리합니다.

</details>

<details>
<summary><strong>설정</strong></summary>
<br/>

내 정보, 다크모드, 사이드바 메뉴 표시 항목, 직업군별 프리셋 등 앱 환경을 설정합니다.
입사일·입사 유형을 입력하면 잔여 연차를 자동으로 계산하며, 시간대·요일별 커스텀 인사말도 설정할 수 있습니다. 한국어/영어 언어 설정도 지원합니다.

</details>

### 🤖 AI 문서 · 커뮤니케이션

<details>
<summary><strong>Q&A</strong></summary>
<br/>

업무 관련 질문을 AI에게 자유롭게 물어볼 수 있습니다.
신입사원 업무 맥락을 고려한 답변과 대화 히스토리 유지를 지원하며, 답변은 마크다운(표 포함)으로 렌더링됩니다. 질문 내용에 따라 내가 등록한 거래처·일정·할 일 등 실제 데이터를 자동으로 반영해 답변합니다. 대화 시작 전에는 추천 질문을 먼저 보여드립니다.

<img src="./docs/images/qna.png" alt="Q&A 화면" width="720"/>

</details>

<details>
<summary><strong>이메일 작성</strong></summary>
<br/>

- **새 이메일 작성**: 핵심 내용만 입력하면 AI가 맞춤법·표현을 다듬어 완성도 높은 이메일을 생성합니다.
- **답장 작성**: 받은 이메일을 붙여넣으면 AI가 톤에 맞는 답장 초안을 생성합니다.
- Gmail API 연동으로 앱에서 직접 이메일 전송이 가능합니다. (게스트 체험 계정에서는 실제 발송이 제한됩니다.)

</details>

<details>
<summary><strong>메시지 작성</strong></summary>
<br/>

완료한 작업 내용을 입력하면 AI가 보고 메시지 또는 인스타그램 게시글을 생성합니다.
거래처별 선호 톤(간결함·수치 중심·정중체 등)을 반영한 맞춤 메시지를 작성합니다.

</details>

<details>
<summary><strong>템플릿 생성</strong></summary>
<br/>

업무보고서, 회의록, 기획안, 공문서 등 업무 문서를 AI가 즉시 작성합니다.
결과물은 인라인 편집 후 복사·다운로드할 수 있으며, 텍스트 선택·검색이 가능한 PDF로도 내보낼 수 있습니다.

<img src="./docs/images/template.png" alt="템플릿 생성 화면" width="720"/>

</details>

<details>
<summary><strong>공문서 작성</strong></summary>
<br/>

품의서, 공문, 지출결의서, 업무협조 요청서를 AI가 즉시 작성합니다.
양식별 필수 항목을 가이드하여 누락 없이 작성할 수 있으며, PDF로 다운로드해 바로 제출할 수 있습니다.

</details>

<details>
<summary><strong>번역 · 다듬기</strong></summary>
<br/>

텍스트를 원하는 언어로 번역하거나 비즈니스 톤으로 다듬어 드립니다.
원문과 결과물을 나란히 비교할 수 있습니다.

</details>

<details>
<summary><strong>문서 요약</strong></summary>
<br/>

텍스트를 붙여넣으면 AI가 핵심 내용을 글머리·표 형식으로 요약합니다.
긴 보고서나 회의록에서 액션 아이템만 빠르게 추출하는 데 유용하며, 요약본은 PDF로도 저장할 수 있습니다.

</details>

<details>
<summary><strong>피드백 정리</strong></summary>
<br/>

클라이언트 피드백을 붙여넣으면 AI가 수정사항·액션 아이템으로 깔끔하게 정리합니다.
피드백의 우선순위와 담당자를 함께 정리해 팀 공유에 바로 활용할 수 있습니다.

</details>

### 📊 데이터 · 일정 · 거래처

<details>
<summary><strong>데이터 정리</strong></summary>
<br/>

지저분한 텍스트 데이터를 AI가 분석해 정형화된 표로 변환합니다.
CSV·PDF 다운로드 및 클립보드 복사를 지원합니다.

</details>

<details>
<summary><strong>데이터 분석</strong></summary>
<br/>

숫자 데이터를 붙여넣으면 AI가 핵심 수치와 트렌드를 분석합니다.
표나 CSV 형태의 데이터를 인식해 의미 있는 인사이트를 도출합니다.

</details>

<details>
<summary><strong>일정 추출</strong></summary>
<br/>

이메일·공지·메시지에서 일정 정보를 자동으로 추출해 정리합니다.
"다음주 화요일", "다음달 첫째 주 월요일" 같은 상대적 날짜도 실제 날짜로 변환합니다.

</details>

<details>
<summary><strong>일정 관리</strong></summary>
<br/>

월별 캘린더로 일정을 등록하고 관리합니다.
한국 공휴일 및 대체공휴일이 표시되며, 카카오맵 장소 검색으로 일정 장소를 바로 추가할 수 있습니다.

<img src="./docs/images/calendar.png" alt="일정 관리 화면" width="720"/>

</details>

<details>
<summary><strong>거래처 관리</strong></summary>
<br/>

거래처별 보고 현황, 담당자 정보, 계약 기간을 통합 관리합니다.
계약 D-day 자동 계산, GitHub 스타일 잔디밭 그리드로 일별 진행 현황 시각화, 카카오맵 장소 연동을 지원합니다.

<img src="./docs/images/clients.png" alt="거래처 관리 화면" width="720"/>

</details>

<details>
<summary><strong>구성원 관리</strong></summary>
<br/>

팀 구성원 정보를 등록하고 관리합니다.

</details>

<details>
<summary><strong>용어집</strong></summary>
<br/>

사내 용어·약어를 등록하고 AI로 뜻을 설명받을 수 있습니다.
팀마다 다른 내부 용어를 한 곳에서 관리하고 빠르게 검색합니다.

</details>

### 🐞 이슈 정리

<details>
<summary><strong>이슈 정리</strong></summary>
<br/>

발견한 버그나 개선사항을 자유롭게 서술하면 AI가 예상 동작·실제 동작·재현 방법·환경·발생 빈도·심각도로 구조화합니다.
설정 페이지에서 GitHub 저장소와 개인 액세스 토큰을 연결하면, 정리된 이슈를 바로 GitHub Issue로 등록할 수 있습니다.
등록한 이슈는 페이지 하단에서 전체/열림/닫힘으로 필터링해 확인할 수 있으며, GitHub에서 이슈 상태가 바뀌면 웹훅과 Supabase Realtime을 통해 새로고침 없이 화면에 즉시 반영됩니다.

</details>

### 🌐 다국어 & 접근성

한국어/영어 전체 다국어를 지원하며, 스크린리더 호환성과 색상 대비 등 접근성 기준을 준수합니다.
각 페이지 우측 상단의 도움말 버튼을 통해 기능별 사용법을 바로 확인할 수 있습니다.

<br/>

## 개발 프로세스

PR이 열리면 Build Check와 E2E Check가 실행됩니다. [OpenAI Codex](https://openai.com/codex/) 리뷰가 도착하면 Claude Code 에이전트가 내용을 다시 읽어, 안전하게 고칠 수 있는 문제는 후속 커밋으로 처리하고 보안·설계처럼 판단이 필요한 사안은 Slack으로 사람 확인을 요청합니다. 지적이 없거나 모두 해소되면 병합 승인 대기 상태로 알립니다. 자동 병합은 하지 않으며, 병합과 브랜치 삭제는 사람이 결과를 확인하고 승인한 뒤에만 진행합니다. 리뷰가 오지 않거나 실행하지 못했다는 안내만 남긴 경우는 통과로 보지 않으며, 15분 안에 리뷰가 도착하지 않으면 별도 감시 워크플로우가 알려줍니다. 검사와 리뷰가 모두 확인되고 승인된 PR만 병합합니다.

발견된 결함은 Worky의 이슈 정리 페이지와 같은 방식으로 GitHub Issue에도 등록되어, 제품 기능과 개발 과정을 같은 흐름으로 관리합니다.

<br/>

## 테스트 & 검증

기능 성격에 따라 단위 테스트, 브라우저 E2E, Supabase 보안 검증을 나눠 실행합니다.

| 구분 | 실행 명령 | 확인 내용 |
|---|---|---|
| 단위 테스트 | `npm run test:unit` | `src` 내부 로직과 UI 단위 검증 |
| 타입 검사 | `npx tsc --noEmit` | TypeScript 오류 없이 빌드 가능한지 확인 |
| 프로덕션 빌드 | `npm run build` | Next.js 배포 빌드 검증 |
| 게스트 E2E | `npm run test:e2e` | 게스트 체험 흐름을 Playwright로 검증 |
| 로그인 CRUD E2E | `npx playwright test --config=playwright.crud.config.ts` | 테스트 계정으로 일정·거래처 CRUD, 할 일 완료 유지 및 설정 저장 검증 |
| 격리 메모 CRUD E2E | `npm run test:e2e:local-security -- --memo-ci` | 모든 마이그레이션을 적용한 격리 Supabase에서 실제 메모 CRUD, 동시 저장, 인증 및 응답 유실 검증 |
| DB 보안 회귀 | `npm run test:db:security` | RLS, 권한, 정책 등 Supabase 보안 규칙 검증 |
| 로컬 보안 E2E | `npm run test:e2e:local-security` | 로컬 Supabase 환경에서 전체 마이그레이션과 게스트·로그인 일정·거래처·할 일 흐름 검증 |

PR의 Build Check는 단위 테스트와 `npm run build`를 실행합니다. E2E Check의 필수 CRUD 작업은 공유 DB의 일정·거래처·할 일·설정 검증과 Docker 기반 격리 Supabase 메모 검증을 모두 수행합니다. 메모 검증에는 공유 DB 자격 증명을 전달하지 않으며 모든 마이그레이션을 적용한 일회용 DB와 Auth 계정을 사용합니다. 어느 단계든 실패하면 필수 작업이 실패합니다. 로그인 CRUD E2E는 사용자 access token을 REST 요청에 함께 전달하며, 테스트가 만든 데이터는 각 시나리오 종료 시 정리합니다. 할 일 테스트는 기존 항목이 자동 이월되지 않도록 브라우저 날짜를 기존 데이터보다 이전의 격리된 날짜로 고정하고, 테스트가 만든 항목만 배열에서 제거합니다(앱과 동일하게 빈 날짜 행은 유지). 일반 Playwright 설정은 테스트 계정 비밀값이 필요한 `*-crud.spec.ts`를 제외합니다.

게스트 E2E는 CI에서 `npm run build` 뒤 `next start`로 띄운 앱을 worker 2개(파일 단위 병렬)로 검사합니다. 로컬에서는 개발 서버를 사용합니다. CI와 같은 조건으로 실행하려면 3000 포트를 비운 상태에서 `npm run build` 후 `CI=1` 환경 변수를 설정해 `npx playwright test`를 실행합니다. CRUD 설정은 개발 서버와 직렬 실행을 유지합니다.

<br/>

## 트러블슈팅 & 배운 점

QA 엔지니어로 일하며 익힌 "결함을 먼저 의심하고 검증하는" 습관이 프론트엔드 개발에서도 그대로 도움이 되고 있습니다.

- **인증 체크 누락 (API 키 무단 사용 위험)**: `/api/groq`, `/api/kakao-places`가 로그인 확인 없이 열려 있어 누구나 직접 호출해 API 키를 소진시킬 수 있는 구조였습니다. 서버 사이드에서 `supabase.auth.getUser()`로 검증하도록 수정했고, 이후 게스트 체험 계정 기능을 만들며 다른 라우트와 비교하다 `/api/gmail`에만 이 검증이 빠진 것도 추가로 발견해 마저 막았습니다.
- **모달이 화면 하단을 못 덮는 레이아웃 버그**: 여러 모달이 스크롤되는 `<main>` 컨테이너 내부에서 `position: fixed`로 렌더링되고 있었던 게 원인이었습니다. `createPortal`로 `document.body`에 직접 렌더링하도록 바꿔 근본적으로 해결했습니다.
- **Q&A 히스토리 중복 저장**: 스트리밍 응답이 완료되기 전에 저장 로직이 여러 번 호출되던 문제를
발견했습니다. 현대오토에버 MyHyundai 앱 QA 당시, 주소 즐겨찾기를 1회 등록했는데 즐겨찾기 탭에
동일 항목이 중복으로 표시되는 결함을 찾았던 경험이 있는데, 두 사례 모두 "완료되지 않은 상태에서
저장 로직이 여러 번 실행된다"는 같은 유형의 결함이었습니다. 이 패턴을 알고 있었기에 스트리밍
완료 시점을 명확히 특정해 그 시점에만 1회 저장하도록 수정했습니다.
- **Groq 모델 지원 종료 대응**: 오랜만에 접속했더니 AI 연결이 실패해 있었습니다. Groq가 사용 중이던 모델(`llama-4-scout`)의 지원을 종료한 상태였고, 공식 마이그레이션 가이드를 참고해 `gpt-oss-120b`로 교체한 뒤 Q&A·데이터 정리·일정 추출 등 AI 응답을 파싱하는 기능들을 직접 테스트해 형식이 깨지지 않는지 확인하고 배포했습니다.
- **상대적 날짜 표현 오변환**: "다음주 화요일" 같은 표현을 추출하면 실제 날짜가 아닌 오늘 날짜로 저장되는 문제가 있었습니다. AI 프롬프트에 오늘 날짜를 명시적으로 포함시켜 1차로 해결했지만, "다음달 첫째 주 월요일"처럼 복잡한 표현은 여전히 잘못 계산됐습니다(7월 1일로 계산됐는데 정답은 7월 7일). 예시로 직접 검증하며 어떤 패턴에서 계산이 틀리는지 좁혀나갔고, 프롬프트를 한 번 더 보강해 해결했습니다.
- **조용히 실패하는 자동화**: 매일 자동 알림을 보내는 Edge Function이 설정 하나가 비활성화된 채로 계속 실패하고 있었고, 릴리스 공지를 Supabase에 올리는 GitHub Actions는 워크플로우 자체는 "success"로 표시됐지만 CHANGELOG 안의 큰따옴표가 JSON을 깨뜨려 실제로는 매번 실패하고 있었습니다. 둘 다 겉보기엔 정상이라 오래 방치될 수 있는 유형이라, 이후 HTTP 상태 코드를 명시적으로 검사하도록 스크립트를 보강했습니다.
- **PR 검증 파이프라인의 "확실하지 않으면 통과" 구멍**: 위 개발 프로세스를 처음 구현했을 때, "이 PR을 자동으로 병합해도 되는가"를 판단하는 조건들이 전부 값이 비어 있거나 예상과 다르면 오히려 통과되는 방향으로 짜여 있었습니다. `jq`의 `// 기본값` 문법이 `false`를 "없는 값"으로 취급해 안전 판단을 뒤집거나, 판단 스텝 자체가 실패했을 때 그 실패가 아무 표시 없이 넘어가 결과적으로 자동 병합 조건을 만족해버리는 식이었습니다. 같은 유형의 문제가 여러 지점에서 반복적으로 발견되어, "판단 근거가 확실할 때만 자동으로 진행하고, 애매하거나 실패하면 무조건 사람에게 넘긴다"는 원칙으로 조건을 전부 뒤집었습니다.
- **리뷰 봇 교체 후 발견된 데이터 정합성 공백**: 리뷰 봇을 CodeRabbit에서 OpenAI Codex로 교체하는 과정에서, 결함이 발견되면 GitHub Issue를 자동 등록하고 동시에 Supabase에도 동일한 기록을 남기는 파이프라인의 일부를 수동으로(자동화를 거치지 않고 직접) 처리한 경우가 있었습니다. 이후 GitHub Issue 탭의 전체 개수와 앱 내 이슈 정리 페이지의 개수가 서로 달라진 것을 발견했고, 원인을 추적한 결과 "GitHub에만 등록하고 Supabase 기록은 건너뛴" 이슈 6건이 있었습니다. 두 시스템이 각자 독립적인 진실 소스(source of truth)를 갖는 구조에서는, 한쪽 파이프라인만 거치고 다른 쪽을 생략하면 시스템 두 개가 조용히 어긋난다는 걸 확인한 사례였습니다. 누락된 6건을 실제 GitHub 데이터 기준으로 Supabase에 백필(backfill)하고, 이후 두 시스템의 개수가 정확히 일치하는지 재검증하는 방식으로 정합성을 복구했습니다.
- **권한 강화 뒤 드러난 E2E 인증 누락**: Supabase 공개 권한을 최소화한 뒤 일정 CRUD E2E의 첫 조회가 401로 실패했습니다. 브라우저는 테스트 계정으로 로그인했지만, 테스트가 직접 보내는 REST 요청에는 anon key만 있고 사용자 access token이 없었던 것이 원인이었습니다. 로그인 세션에서 access token을 가져와 REST 요청에 함께 전달하도록 고쳐, 익명 접근을 허용하지 않으면서도 실제 로그인 사용자 흐름을 검증하도록 보완했습니다.

> 더 자세한 변경 이력은 [`CHANGELOG.md`](./CHANGELOG.md)에서 확인하실 수 있습니다.

<br/>

## 프로젝트 구조

```
src/
  app/          # Next.js App Router 페이지 및 API 라우트
  components/   # UI 컴포넌트
  contexts/     # React Context (Toast 등)
  hooks/        # 커스텀 훅
  lib/          # 유틸리티, DB 함수, 설정
  types/        # TypeScript 타입 정의
```

<br/>

## 로컬 실행 방법

```bash
# 1. 저장소 클론
git clone https://github.com/yoobilee/worky.git
cd worky

# 2. 의존성 설치
npm install

# 3. 환경변수 설정
cp .env.example .env.local
# .env.local에 필요한 값 입력

# 4. 개발 서버 실행
npm run dev
```

브라우저에서 [http://localhost:3000](http://localhost:3000) 접속

<br/>

## 환경변수

`.env.local` 파일에 아래 변수를 설정하세요.

```env
# Groq API — https://console.groq.com
GROQ_API_KEY=

# Supabase — https://supabase.com
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# 카카오 API — https://developers.kakao.com
KAKAO_REST_API_KEY=
NEXT_PUBLIC_KAKAO_MAP_KEY=

# 배포 URL (GitHub 웹훅 콜백 주소로 사용)
NEXT_PUBLIC_SITE_URL=
```

> `GROQ_API_KEY`는 서버 사이드(`/api/groq`)에서만 사용되며 클라이언트에 노출되지 않습니다.
> `SUPABASE_SERVICE_ROLE_KEY`는 RLS를 우회하는 관리자 권한 키로, GitHub 웹훅 처리(`/api/webhooks/github`)에서만 사용되며 절대 클라이언트에 노출되지 않습니다.

### Google OAuth 설정

로그인 기능은 Supabase + Google OAuth를 사용합니다.

1. **Supabase 대시보드** → Authentication → Providers → Google 활성화
2. **Google Cloud Console** → API 및 서비스 → OAuth 2.0 클라이언트 ID 생성 후 Client ID / Secret을 Supabase에 입력
3. 승인된 리디렉션 URI에 `https://<your-supabase-project>.supabase.co/auth/v1/callback` 추가

<br/>

## 라이선스

Copyright © 2026 yoobilee. All Rights Reserved.
