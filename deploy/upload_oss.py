"""Publish built assets first and index.html last; retain previous assets."""
import mimetypes
import os
from pathlib import Path
import sys

import oss2

root = Path('web/dist')
bucket = oss2.Bucket(
    oss2.Auth(os.environ['ALIYUN_OSS_ACCESS_KEY_ID'], os.environ['ALIYUN_OSS_ACCESS_KEY_SECRET']),
    os.environ['ALIYUN_OSS_ENDPOINT'], os.environ['ALIYUN_OSS_BUCKET'],
)
phase = sys.argv[1]
if phase == 'assets':
    files = [p for p in root.rglob('*') if p.is_file() and p != root / 'index.html']
elif phase == 'index':
    files = [root / 'index.html']
else:
    raise SystemExit('unknown phase')
for path in files:
    key = path.relative_to(root).as_posix()
    headers = {'Content-Type': mimetypes.guess_type(key)[0] or 'application/octet-stream'}
    if key == 'index.html':
        headers['Cache-Control'] = 'no-cache'
    bucket.put_object_from_file(key, str(path), headers=headers)
print(f'Uploaded {len(files)} files ({phase}).')
