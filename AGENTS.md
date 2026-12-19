<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## 작업 경로 관리

- Worky 웹의 기본 작업 경로는 `C:\Users\yblrr\Documents\.vscode\Workspace\worky`이다. 일반적인 개발, PR 검증 및 테스트는 이 저장소에서 수행한다.
- 작업 시작 전 `git status`, 현재 브랜치, `git worktree list`를 확인한다. 기존 로컬 변경 사항, 미추적 파일 및 환경 설정을 보존하고 안전한 경우 현재 저장소에서 브랜치를 전환한다.
- 별도 복제본이나 worktree는 사용자 요청 또는 기존 작업의 안전한 격리 등 실질적인 이유가 있을 때만 생성한다. 기존 작업 경로를 재사용할 수 있는지 먼저 확인한다.
- 임시 작업 경로가 필요하면 생성 목적을 기록하고 작업 종료 시 원격 반영 여부와 미커밋·미추적·무시된 파일(환경 설정 포함)을 확인한다. 삭제 대상과 판단 근거를 보고하고 사용자 승인을 받은 후 정리하며, worktree는 `git worktree remove`로 제거한다.
- 작업 중 생성한 임시 산출물도 작업 종료 시 확인하고, 보존할 변경 사항과 사용자의 기존 파일을 보호하며 같은 승인 절차에 따라 정리한다.
- `worky-desktop`처럼 별도 제품의 독립 저장소는 Worky 웹의 임시 작업 경로와 구분하여 관리한다.
