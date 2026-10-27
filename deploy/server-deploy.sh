#!/usr/bin/env bash
set -euo pipefail
revision=${1:?missing revision}
cd /opt/teacher-work-skill
if ! systemctl is-active --quiet teacher-work-api.service; then
  echo '源码 API 服务未运行，停止部署。' >&2
  exit 1
fi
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
previous=$(git rev-parse HEAD)
git fetch origin "$revision"
backup=$(mktemp /etc/teacher-work-env.XXXXXX)
cp -p /etc/teacher-work-skill.env "$backup"
rollback() {
  echo '部署失败，尝试恢复先前代码及配置。' >&2
  git checkout --detach "$previous" || true
  install -m 600 "$backup" /etc/teacher-work-skill.env || true
  /opt/teacher-work-venv/bin/pip install -r requirements.txt || true
  systemctl restart teacher-work-api.service || true
  rm -f "$backup" .env.deploy-tmp
}
trap rollback ERR
git checkout --detach "$revision"
/opt/teacher-work-venv/bin/pip install -r requirements.txt
install -m 600 .env.deploy-tmp /etc/teacher-work-skill.env
rm .env.deploy-tmp
systemctl restart teacher-work-api.service
for attempt in $(seq 1 30); do
  if curl -fsS --max-time 3 http://127.0.0.1:8765/api/batches >/dev/null; then
    trap - ERR
    rm -f "$backup"
    echo "API 已启动，版本 $revision"
    exit 0
  fi
  sleep 2
done
echo 'API 启动检查失败。' >&2
false
