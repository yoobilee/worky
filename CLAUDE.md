# Worky — Claude Code 지침

공통 개발·협업·보안·운영 규칙의 기준은 `AGENTS.md`다. 아래 import로 함께 읽으며, 이 파일에는 Claude Code 전용 지침만 둔다.

@AGENTS.md

## Claude Code 전용

- CLAUDE.md를 수정하는 PR에서는 claude-code-action의 프롬프트 인젝션 방지 기능이 CLAUDE.md를 origin/master 버전으로 되돌려쓰면서 git status가 dirty로 잡혀 "자기 보고와 실제 git 상태 불일치" 알림이 발생할 수 있음 - 알려진 오탐(fail-closed가 의도대로 작동한 것이므로 안전하지만, 원인이 코드 문제가 아님을 인지하고 확인만 하면 됨)
- 커밋 메시지는 `AGENTS.md` 10절을 따른다. `Co-Authored-By` 등 자동 서명 trailer도 붙이지 않는다.
