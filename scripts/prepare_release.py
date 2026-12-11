"""发布前生成前端资源版本，防止线上浏览器混用新旧缓存。"""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
files = [ROOT / 'index.html', ROOT / '题库/全部题目.json', *sorted((ROOT / 'web').glob('*.mjs')), *sorted((ROOT / 'web').glob('*.css'))]
digest = hashlib.sha256()
for path in files:
    digest.update(str(path.relative_to(ROOT)).encode())
    digest.update(path.read_bytes())
version = digest.hexdigest()[:16]
(ROOT / 'web/release.json').write_text(json.dumps({'version': version}) + '\n')
print(version)
