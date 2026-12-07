#!/usr/bin/env bash
# https://kumbimind.github.io/ 가 실제 사이트를 서빙하는지 확인 (최대 5분 대기)
URL="https://kumbimind.github.io/"
for i in $(seq 1 30); do
  code=$(curl -s -o /tmp/kumbi_live.html -w '%{http_code}' "$URL" || echo 000)
  title=$(grep -o '<title>[^<]*</title>' /tmp/kumbi_live.html 2>/dev/null | head -1)
  echo "[$i] HTTP $code  $title"
  if [ "$code" = "200" ] && echo "$title" | grep -q "Kumbi"; then
    echo "OK — 라이브: $URL"
    exit 0
  fi
  sleep 10
done
echo "아직 반영 안 됨 (Pages 최초 빌드는 수 분 걸릴 수 있음). 나중에 다시: $(basename "$0")"
exit 1
