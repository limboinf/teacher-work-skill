#!/usr/bin/env bash
set -euo pipefail
revision=${1:?missing revision}
cd /opt/teacher-work-skill
maintenance=/run/teacher-work-maintenance
config=/etc/nginx/conf.d/teacher.conf
lock=/var/lib/teacher-work/workbench/.worker.lock
if ! grep -Fq 'if (-f /run/teacher-work-maintenance)' "$config"; then
  echo 'Nginx 缺少部署停写保护，拒绝部署。' >&2
  exit 1
fi
if ! systemctl is-active --quiet teacher-work-api.service; then
  echo '源码 API 服务未运行，停止部署。' >&2
  exit 1
fi
git fetch origin "$revision"
touch "$maintenance"
exec 9>>"$lock"
if ! flock -n 9; then
  rm -f "$maintenance"
  echo '批改任务正在运行，请任务结束后再部署。' >&2
  exit 1
fi
# 停止 API 后再放开执行锁，确保部署期间没有新写入或计费任务。
systemctl stop teacher-work-api.service
umask 077
backup_dir=/var/backups/teacher-work
mkdir -p "$backup_dir"
stamp=$(date -u +%Y%m%dT%H%M%S)-$(git rev-parse --short HEAD)
python3 - "$backup_dir/$stamp.sqlite3" <<'PY'
import sqlite3, sys
from pathlib import Path
src = Path('/var/lib/teacher-work/workbench/batches.sqlite3')
if src.exists():
    with sqlite3.connect(f'file:{src}?mode=ro', uri=True) as original:
        with sqlite3.connect(sys.argv[1]) as backup:
            original.backup(backup)
PY
install -m 600 /etc/teacher-work-skill.env "$backup_dir/$stamp.env"
# 保留运行配置，只更新 Actions 明确提供的腾讯云配置。
python3 - <<'PY'
from pathlib import Path
import os, tempfile
path = Path('/etc/teacher-work-skill.env')
incoming = Path('.env.deploy-tmp')
keys = {'TENCENTCLOUD_SECRET_ID', 'TENCENTCLOUD_SECRET_KEY', 'TENCENTCLOUD_REGION'}
updates = {}
for line in incoming.read_text().splitlines():
    name, sep, value = line.partition('=')
    if not sep or name not in keys or name in updates or not value:
        raise SystemExit('部署环境变量格式无效')
    updates[name] = value
if set(updates) != keys:
    raise SystemExit('部署环境变量不完整')
lines = [line for line in path.read_text().splitlines()
         if line.partition('=')[0].strip() not in keys]
lines.extend(f'{name}={updates[name]}' for name in sorted(keys))
fd, tmp = tempfile.mkstemp(prefix='.teacher-env-', dir=str(path.parent))
try:
    with os.fdopen(fd, 'w') as out:
        out.write('\n'.join(lines) + '\n')
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
finally:
    if os.path.exists(tmp): os.unlink(tmp)
PY
rm .env.deploy-tmp
umask 022
git checkout --detach "$revision"
chmod -R u=rwX,go=rX app
/opt/teacher-work-venv/bin/pip install -r requirements.txt
# 整批留痕图导出用 Chromium 渲染。浏览器装到共享目录，服务账号无需 HOME 也能找到；
# 安装失败只影响导出功能，不阻塞部署，但要在日志里明确提示。
export PLAYWRIGHT_BROWSERS_PATH=/opt/teacher-work-browsers
if ! /opt/teacher-work-venv/bin/python -m playwright install chromium; then
  echo 'Chromium 下载失败：整批留痕图 ZIP / PDF 导出不可用，其它功能不受影响。' >&2
  echo '如服务器缺少系统库，请以 root 执行：/opt/teacher-work-venv/bin/python -m playwright install-deps chromium' >&2
fi
chmod -R a+rX /opt/teacher-work-browsers 2>/dev/null || true
install -d -m 755 /etc/systemd/system/teacher-work-api.service.d
install -m 644 deploy/teacher-work-api.conf /etc/systemd/system/teacher-work-api.service.d/app-path.conf
systemctl daemon-reload
flock -u 9
systemctl start teacher-work-api.service
for attempt in $(seq 1 30); do
  if curl -fsS --max-time 3 http://127.0.0.1:8765/api/health >/dev/null; then
    echo "API 已启动，版本 $revision；前端发布完成前仍保持维护状态。"
    exit 0
  fi
  sleep 2
done
echo 'API 启动失败，已保留维护状态及备份，请人工检查；不会自动回退到无鉴权版本。' >&2
exit 1
