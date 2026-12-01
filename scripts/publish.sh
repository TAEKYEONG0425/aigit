#!/bin/sh
# 공개 저장소(github: beyondworks/aigit main)에 지금 커밋의 파일만 한 커밋으로 올린다(개발 기록은 올리지 않음).
# 쓰기: scripts/publish.sh "커밋 메시지"
set -e
cd "$(dirname "$0")/.."
msg=${1:?커밋 메시지를 주세요}
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "커밋하지 않은 변경이 있습니다"; exit 1; }
if git ls-files | xargs grep -lIE "/Users/[a-z]+|xox[abpr]-[0-9A-Za-z-]{10,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}" 2>/dev/null | grep -v '^scripts/publish.sh$'; then echo "개인 경로나 비밀 값처럼 보이는 줄이 있어 멈춥니다(위 파일)"; exit 1; fi
git fetch -q github
c=$(git commit-tree "HEAD^{tree}" -p github/main -m "$msg")
[ "$(git rev-parse "$c^{tree}")" != "$(git rev-parse "github/main^{tree}")" ] || { echo "바뀐 파일이 없습니다"; exit 0; }
git push -q github "$c:refs/heads/main" && echo "올렸습니다: $(git rev-parse --short "$c")"
