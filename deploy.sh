#!/usr/bin/env bash
# Kumbi · 마음 쉼터 — GitHub Pages 배포 (커스텀 도메인 없이 kumbimind.github.io)
# 준비: /workspace/kumbimind.github.io 에 index.html, style.css, app.js, .nojekyll 커밋됨 (CNAME 없음)
set -uo pipefail
REPO="kumbimind/kumbimind.github.io"
URL="https://kumbimind.github.io/"
cd "$(dirname "$0")"

echo "== 1/4 저장소 확인 =="
if gh repo view "$REPO" >/dev/null 2>&1; then
  echo "이미 존재: $REPO"
else
  echo "$REPO 없음 → 생성 시도"
  if ! gh repo create "$REPO" --public --description "Kumbi · 마음 쉼터"; then
    echo "!! 저장소 생성 실패: Pickle GitHub App 에 저장소 생성 권한이 없습니다."
    echo "   사용자가 github.com/new 에서 공개 저장소 '$REPO' 를 만들고"
    echo "   https://github.com/apps/pickle/installations/new 에서 접근을 허용한 뒤 다시 실행하세요."
    exit 2
  fi
fi

echo "== 2/4 푸시 =="
git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$REPO.git"
if ! git push -u origin main; then
  echo "!! 푸시 실패: App 이 이 저장소에 접근하지 못할 수 있습니다 (저장소 접근 허용 필요)."
  exit 3
fi

echo "== 3/4 Pages 활성화 =="
if gh api "repos/$REPO/pages" >/dev/null 2>&1; then
  echo "Pages 이미 활성화됨"
else
  gh api -X POST "repos/$REPO/pages" -f 'source[branch]=main' -f 'source[path]=/' \
    || echo "!! Pages POST 실패 (아래 상태 확인)"
fi
gh api "repos/$REPO/pages" -q '{status:.status,html_url:.html_url,branch:.source.branch,path:.source.path}' 2>/dev/null \
  || echo "(pages 상태 조회 실패)"

echo "== 4/4 라이브 확인 =="
"$(dirname "$0")/verify.sh"
