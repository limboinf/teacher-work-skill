#!/usr/bin/env bash
set -euo pipefail
revision=${1:?missing revision}
cd /opt/teacher-work-skill
# Refuse to restart an API with active jobs, or take over an unknown service.
if docker compose -p teacher-work -f deploy/compose.yml ps --status running --services | grep -qx api; then
  python3 - <<'PY'
import json, urllib.request
base = 'http://127.0.0.1:8765/api/batches'
with urllib.request.urlopen(base, timeout=5) as response:
    batches = json.load(response)
for batch in batches:
    with urllib.request.urlopen(base + '/' + batch['id'], timeout=5) as response:
        if json.load(response)['running']:
            raise SystemExit('批改任务正在运行，请任务结束后再部署。')
PY
elif ss -ltn | awk '{print $4}' | grep -Eq '(^|:)8765$'; then
  echo '端口 8765 已被其他服务占用，停止部署。' >&2
  exit 1
fi
git fetch origin "$revision"
git checkout --detach "$revision"
install -m 600 .env.deploy-tmp .env
rm .env.deploy-tmp
docker compose -p teacher-work -f deploy/compose.yml up -d --build
for attempt in $(seq 1 30); do
  if curl -fsS --max-time 3 http://127.0.0.1:8765/api/batches >/dev/null; then
    echo "API 已启动，版本 $revision"
    exit 0
  fi
  sleep 2
done
echo 'API 启动检查失败，请查看服务器容器日志。' >&2
exit 1
