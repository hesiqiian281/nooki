"""Explicit original-gallery metadata only; no app config, chat or image bytes."""
import json
from pathlib import Path
import re
import sqlite3
from contextlib import closing
import sys

root = Path(__file__).resolve().parents[1]
packs = Path.home() / '.dsh' / 'meme-packs'
names = ('dafeiyu-learned', 'deepseek-chan', 'maid-emoji', 'official-001', 'whale-girl-emoji')
result = {'scope': 'original_gallery_metadata_only', 'image_bytes_read': 0, 'config_reads': 0, 'packs': []}
for name in names:
    pack = packs / name
    for directory in (packs, pack, pack / 'memes'):
        if directory.is_symlink() or directory.is_junction() or not directory.is_dir():
            raise ValueError('gallery_directory_refused')
    counts = {}
    tags = tuple((pack / 'memes').iterdir())
    if len(tags) > 128:
        raise ValueError('gallery_tag_limit')
    for tag in tags:
        if tag.is_symlink() or tag.is_junction() or not tag.is_dir():
            continue
        for file in tag.iterdir():
            if file.suffix.lower() in {'.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'} and file.is_file() and not file.is_symlink():
                counts[file.suffix.lower()] = counts.get(file.suffix.lower(), 0) + 1
    item = {'pack': name, 'relative_root': name + '/memes', 'extensions': counts, 'total': sum(counts.values()), 'tables': {}}
    database = pack / 'index.db'
    if database.is_symlink() or not database.is_file():
        raise ValueError('gallery_index_refused')
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro&immutable=1', uri=True)) as connection:
        connection.execute('PRAGMA query_only=ON')
        for (table,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table'"):
            if not re.fullmatch(r'[A-Za-z0-9_]{1,80}', table):
                raise ValueError('gallery_table_refused')
            item['tables'][table] = [row[1] for row in connection.execute('PRAGMA table_info("' + table + '")')]
        if '--coverage' in sys.argv:
            rows, captioned, keywords = connection.execute('SELECT count(*),sum(length(caption)>0),sum(length(keywords)>0) FROM memes').fetchone()
            item.update(index_rows=rows, captioned_rows=captioned, keyword_rows=keywords)
    result['packs'].append(item)
result['total_files'] = sum(item['total'] for item in result['packs'])
target = root / '.runtime-cache/r32-chat-repairs-20261112' / ('gallery-index-coverage.json' if '--coverage' in sys.argv else 'original-gallery-metadata.json')
with target.open('x',encoding='utf-8') as stream:
    stream.write(json.dumps(result, ensure_ascii=False, indent=2))
print(json.dumps({'scope':result['scope'],'total_files':result['total_files'], 'index_counts':[
    {key:value for key,value in item.items() if key in {'pack','total','index_rows','captioned_rows','keyword_rows'}}
    for item in result['packs']]},ensure_ascii=False))
