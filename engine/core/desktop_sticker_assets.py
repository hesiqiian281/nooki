"""Explicit built-in raster manifest only. Never scans configured/user/DSH roots."""
from __future__ import annotations
import base64
import hashlib
import io
import re
from pathlib import Path, PurePosixPath
from PIL import Image, ImageFile

MAX_BYTES=4*1024*1024
MAX_PIXELS=4_000_000
MAX_FRAMES=60
MAX_DECODED_PIXELS=16_000_000
MIMES={'PNG':'image/png','JPEG':'image/jpeg','GIF':'image/gif','WEBP':'image/webp'}


def validate_raster(raw):
    if not isinstance(raw,bytes) or not raw or len(raw)>MAX_BYTES:
        raise ValueError('raster byte bounds rejected')
    if ImageFile.LOAD_TRUNCATED_IMAGES:
        raise ValueError('strict raster decoding unavailable')
    try:
        with Image.open(io.BytesIO(raw)) as im:
            mime=MIMES.get(im.format)
            if not mime or im.width*im.height>MAX_PIXELS or getattr(im,'n_frames',1)>MAX_FRAMES:
                raise ValueError('asset raster bounds rejected')
            im.verify()
        # verify() alone does not decode JPEG or later animated frames. Reopen
        # and fully decode each bounded frame before any bytes reach renderer.
        with Image.open(io.BytesIO(raw)) as im:
            total=0
            for index in range(getattr(im,'n_frames',1)):
                im.seek(index)
                pixels=im.width*im.height;total+=pixels
                if pixels>MAX_PIXELS or total>MAX_DECODED_PIXELS:
                    raise ValueError('cumulative raster decode bounds rejected')
                im.load()
        return mime
    except (OSError,ValueError,SyntaxError,Image.DecompressionBombError) as exc:
        raise ValueError('invalid or oversized raster') from exc


class StickerAssets:
    def __init__(self, root, manifest):
        source=Path(root)
        if source.is_symlink() or getattr(source,'is_junction',lambda:False)():
            raise ValueError('asset root alias rejected')
        self.root=source.resolve(strict=True)
        if not self.root.is_dir() or not isinstance(manifest,dict) or len(manifest)>512:
            raise ValueError('invalid asset catalog')
        self.items={}
        for asset_id,row in manifest.items():
            if not isinstance(asset_id,str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}',asset_id) or not isinstance(row,dict):
                raise ValueError('invalid asset id')
            rel=row.get('file');sha=row.get('sha256')
            if not isinstance(rel,str) or not isinstance(sha,str) or not re.fullmatch(r'[a-f0-9]{64}',sha):
                raise ValueError('invalid manifest entry')
            pure=PurePosixPath(rel)
            if pure.is_absolute() or any(part in {'.','..'} for part in rel.split('/')) or '\\' in rel or ':' in rel or not pure.parts:
                raise ValueError('asset path rejected')
            self.items[asset_id]={'file':rel,'sha256':sha}

    def payload(self, asset_id):
        if not isinstance(asset_id,str) or asset_id not in self.items:
            raise ValueError('unknown asset')
        row=self.items[asset_id];path=self.root
        for part in row['file'].split('/'):
            path=path/part
            if path.is_symlink() or getattr(path,'is_junction',lambda:False)():
                raise ValueError('asset symlink rejected')
        if not path.resolve(strict=True).is_relative_to(self.root) or not path.is_file() or path.stat().st_size>MAX_BYTES:
            raise ValueError('asset containment/size rejected')
        raw=path.read_bytes()
        if len(raw)>MAX_BYTES or hashlib.sha256(raw).hexdigest()!=row['sha256']:
            raise ValueError('asset replaced or oversized')
        mime=validate_raster(raw)
        return {'asset_id':asset_id,'mime':mime,'base64':base64.b64encode(raw).decode('ascii')}


# An explicitly named app-logo preview, NOT a persona emotion pack. The host
# must place this manifest under its trusted ui/assets root; never scan user art.
