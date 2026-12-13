"""Role-local references to one explicitly authorized existing image library.

No default-gallery discovery, image copies, network, QQ sender or upload API.
Only selected bytes are decoded, using the existing R27 raster validator.
The embedding native host owns directory selection and permission confirmation.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid

from . import jsonstore
from .desktop_daily_delivery import Principal
from .desktop_sticker_assets import MAX_BYTES, validate_raster

MAX_FILES=4096
MAX_TAGS=128
MAX_ENTRIES=8192
MAX_PAGE=256
_EXTENSIONS=frozenset({'.png','.jpg','.jpeg','.gif','.webp'})
_ID=re.compile(r'u_0a29cafe[a-f0-9]{24}')
_GENERATION=re.compile(r'[a-f0-9]{32}')


class GalleryRejected(ValueError):
    """Finite rejection only; callers must not echo library paths or fall back."""


class _Capacity(GalleryRejected):
    pass


def _identity(identity,channel='desktop'):
    if channel!='desktop':raise GalleryRejected('gallery_channel_rejected')
    try:
        p=Principal('local-user',identity.persona_id,identity.scope);p.key()
    except (AttributeError,TypeError,ValueError):raise GalleryRejected('gallery_identity_rejected') from None
    return p


def _alias(path,info):
    return (stat.S_ISLNK(info.st_mode) or bool(getattr(info,'st_file_attributes',0)&0x400)
        or getattr(path,'is_junction',lambda:False)())


def _stat(path,*,directory=False):
    info=path.lstat()
    if _alias(path,info) or not (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)):
        raise GalleryRejected('gallery_path_rejected')
    return info


def _fingerprint(info):
    return [int(info.st_dev),int(info.st_ino),int(info.st_mode),int(info.st_size),
        int(info.st_mtime_ns),int(info.st_ctime_ns),int(getattr(info,'st_birthtime_ns',0))]


def _root_identity(info):
    return [int(info.st_dev),int(info.st_ino),int(info.st_mode)]


def _same_open_identity(path_fingerprint,handle_fingerprint):
    # Windows directory-entry lstat can expose creation-time as ctime while
    # fstat exposes change-time. Compare equivalent birthtime fields only in
    # that observed shape; both full snapshots remain checked independently.
    comparable=list(handle_fingerprint)
    if (os.name=='nt' and path_fingerprint[6]>0 and comparable[6]>0
            and path_fingerprint[5]==path_fingerprint[6]):
        comparable[5]=comparable[6]
    return comparable==path_fingerprint


def _checked_directory(value):
    if not isinstance(value,(str,Path)):raise GalleryRejected('gallery_root_rejected')
    path=Path(value)
    if not path.is_absolute() or '..' in path.parts:raise GalleryRejected('gallery_root_rejected')
    for ancestor in reversed((path,*path.parents)):_stat(ancestor,directory=True)
    resolved=path.resolve(strict=True)
    if os.path.normcase(str(path))!=os.path.normcase(str(resolved)):raise GalleryRejected('gallery_root_rejected')
    return resolved


def _index(roots):
    # Lazy and explicit: never call memes._roots/load, even indirectly.
    from .memes import index_for_roots
    return index_for_roots(roots,max_files=MAX_FILES,max_tags=MAX_TAGS,max_entries=MAX_ENTRIES)


class LegacyGallery:
    def __init__(self,root,*,index_provider=None,configured_roots=()):
        self.root=Path(root)
        # Reject existing aliases before creating host-owned metadata storage.
        for ancestor in reversed((self.root,*self.root.parents)):
            if ancestor.exists() or ancestor.is_symlink():_stat(ancestor,directory=True)
        self.root.mkdir(parents=True,exist_ok=True)
        self.root=_checked_directory(self.root)
        self.path=self.root/'authorizations.json'
        self.index_provider=index_provider or _index
        # Host-supplied application configuration, never home-directory discovery.
        # No extra per-role grant/store is needed for this existing shared library.
        if not isinstance(configured_roots,(tuple,list)) or len(configured_roots)>128:
            raise GalleryRejected('gallery_configured_roots_rejected')
        self.configured_roots=tuple(dict.fromkeys(Path(value) for value in configured_roots))
        if any(not value.is_absolute() or '..' in value.parts for value in self.configured_roots):
            raise GalleryRejected('gallery_configured_roots_rejected')
        self._catalogs={}

    @staticmethod
    def owns_id(asset_id):
        """Reserved namespace remains classified after revoke/restart/missing files."""
        return type(asset_id)is str and _ID.fullmatch(asset_id)is not None

    def _read(self):
        _checked_directory(self.root)
        if not self.path.exists():
            if any(self.path.with_name(self.path.name+suffix).exists() for suffix in ('.bak','.tmp')):
                raise GalleryRejected('gallery_state_uncertain')
            return {'schema':1,'grants':{}}
        info=_stat(self.path)
        if info.st_size>256*1024:raise GalleryRejected('gallery_state_rejected')
        try:data=json.loads(self.path.read_text(encoding='utf-8'))
        except (ValueError,UnicodeError):raise GalleryRejected('gallery_state_rejected') from None
        if (type(data)is not dict or set(data)!={'schema','grants'} or data['schema']!=1
                or type(data['grants'])is not dict or len(data['grants'])>128):raise GalleryRejected('gallery_state_rejected')
        for key,grant in data['grants'].items():
            if (type(key)is not str or not re.fullmatch(r'p_[a-f0-9]{8}',key) or type(grant)is not dict
                    or set(grant)!={'generation','root','root_identity','source'}
                    or type(grant['generation'])is not str or not _GENERATION.fullmatch(grant['generation'])):
                raise GalleryRejected('gallery_state_rejected')
            if grant['root'] is None:
                if grant['root_identity'] is not None or grant['source'] is not None:raise GalleryRejected('gallery_state_rejected')
            elif (type(grant['root'])is not str or not Path(grant['root']).is_absolute()
                    or type(grant['root_identity'])is not list or len(grant['root_identity'])!=3
                    or any(type(n)is not int or n<0 for n in grant['root_identity'])
                    or grant['source'] not in {'native','managed'}):raise GalleryRejected('gallery_state_rejected')
        return data

    def _write(self,data):
        # jsonstore writes atomically. Never recover a revoked grant from .bak.
        _checked_directory(self.root)
        for suffix in ('','.tmp','.bak','.bak.tmp'):
            target=self.path.with_name(self.path.name+suffix)
            if target.exists() or target.is_symlink():_stat(target)
        jsonstore.dump(self.path,data)

    @staticmethod
    def _public(grant):
        return {'ok':True,'authorized':bool(grant and grant['root'] is not None),
            'generation':grant['generation'] if grant else None,'source':grant['source'] if grant else None}

    def state(self,identity,channel='desktop'):
        p=_identity(identity,channel)
        with jsonstore.lock_for(self.path):return self._public(self._grant(p))

    def _grant(self,p):
        stored=self._read()['grants'].get(p.persona)
        # Old "managed" grants named the workbench's single import directory.
        # Keep that receipt untouched, but include the host's original-library
        # roots as for a fresh managed view. Explicit native selection still wins.
        if stored and stored['root'] is not None and (stored['source'] != 'managed'
                or not self.configured_roots or Path(stored['root']) != self.configured_roots[0]):
            return stored
        roots=[]
        for value in self.configured_roots:
            if not value.exists() and not value.is_symlink():continue
            root=_checked_directory(value)
            roots.append({'root':str(root),'identity':_root_identity(_stat(root,directory=True))})
        if not roots:return stored
        seed=[p.key(),stored['generation'] if stored else 'configured-v1',roots]
        generation=hashlib.sha256(json.dumps(seed,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()[:32]
        return {'generation':generation,'root':roots[0]['root'],'root_identity':roots[0]['identity'],
                'source':'managed','configured_roots':roots}

    def authorize(self,identity,selected_root,source='native'):
        p=_identity(identity)
        if source not in {'native','managed'}:raise GalleryRejected('gallery_source_rejected')
        try:directory=_checked_directory(selected_root);root_id=_root_identity(_stat(directory,directory=True))
        except OSError:raise GalleryRejected('gallery_root_unavailable') from None
        with jsonstore.lock_for(self.path):
            data=self._read()
            if p.persona not in data['grants'] and len(data['grants'])>=128:raise GalleryRejected('gallery_role_capacity')
            data['grants'][p.persona]={'generation':uuid.uuid4().hex,'root':str(directory),
                'root_identity':root_id,'source':source}
            self._write(data)
            self._catalogs.pop(p.key(),None)
        return self._public(self._grant(p))

    def revoke(self,identity):
        p=_identity(identity)
        with jsonstore.lock_for(self.path):
            data=self._read()
            if p.persona not in data['grants'] and len(data['grants'])>=128:raise GalleryRejected('gallery_role_capacity')
            data['grants'][p.persona]={'generation':uuid.uuid4().hex,'root':None,'root_identity':None,'source':None}
            self._write(data)
            self._catalogs.pop(p.key(),None)
        return self._public(self._grant(p))

    def _live_root(self,grant):
        if not grant or grant['root'] is None:raise GalleryRejected('gallery_not_authorized')
        root=_checked_directory(grant['root'])
        if _root_identity(_stat(root,directory=True))!=grant['root_identity']:raise GalleryRejected('gallery_root_changed')
        return root

    def _live_roots(self,grant):
        if not grant or grant['root'] is None:raise GalleryRejected('gallery_not_authorized')
        specifications=grant.get('configured_roots') or [{'root':grant['root'],'identity':grant['root_identity']}]
        roots=[]
        for specification in specifications:
            root=_checked_directory(specification['root'])
            if _root_identity(_stat(root,directory=True))!=specification['identity']:
                raise GalleryRejected('gallery_root_changed')
            roots.append(root)
        return roots

    def _unchanged(self,p,grant):
        if self._grant(p)!=grant:raise GalleryRejected('gallery_authority_changed')
        return self._live_roots(grant)

    def _candidate(self,p,grant,root,path):
        if not isinstance(path,(str,Path)):raise GalleryRejected('gallery_item_rejected')
        path=Path(path)
        try:relative=path.relative_to(root)
        except ValueError:raise GalleryRejected('gallery_item_rejected') from None
        if (len(relative.parts)!=2 or any(part in {'.','..'} for part in relative.parts)
                or path.suffix.lower() not in _EXTENSIONS):raise GalleryRejected('gallery_item_rejected')
        label=relative.parts[0]
        if (not label.strip() or label.startswith('.') or label=='__pycache__' or len(label)>40
                or any(ord(c)<32 for c in label)):raise GalleryRejected('gallery_label_rejected')
        parent=root/label;parent_stat=_stat(parent,directory=True)
        info=_stat(path)
        if not 0<info.st_size<=MAX_BYTES:raise GalleryRejected('gallery_item_bounds')
        if path.resolve(strict=True)!=path:raise GalleryRejected('gallery_item_rejected')
        fingerprint=_fingerprint(info)
        binding=[p.key(),grant['generation'],_root_identity(_stat(root,directory=True)),relative.as_posix(),fingerprint]
        digest=hashlib.sha256(json.dumps(binding,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
        return {'asset_id':'u_0a29cafe'+digest[:24],'label':label,'relative':relative.as_posix(),
            'root':str(root),'file_stat':fingerprint,'parent_stat':_fingerprint(parent_stat)}

    def _scan(self,p,grant):
        roots=self._live_roots(grant)
        before=[_fingerprint(_stat(root,directory=True)) for root in roots]
        try:index=self.index_provider(tuple(roots))
        except ValueError as exc:
            if str(exc)=='meme_index_limit':raise _Capacity('gallery_capacity_exceeded') from None
            raise GalleryRejected('gallery_index_unavailable') from None
        if type(index)is not dict:raise GalleryRejected('gallery_index_rejected')
        if len(index)>MAX_TAGS:raise _Capacity('gallery_capacity_exceeded')
        count=0;records={}
        for rows in index.values():
            if type(rows) not in (list,tuple):raise GalleryRejected('gallery_index_rejected')
            count+=len(rows)
            if count>MAX_FILES:raise _Capacity('gallery_capacity_exceeded')
            for path in rows:
                for root in roots:
                    try:record=self._candidate(p,grant,root,path)
                    except (GalleryRejected,OSError):continue
                    records[record['asset_id']]=record
                    break
        self._unchanged(p,grant)
        if [_fingerprint(_stat(root,directory=True)) for root in roots]!=before:raise GalleryRejected('gallery_root_changed')
        ordered=sorted(records.values(),key=lambda row:(row['label'],row['root'],row['relative']))
        # Metadata only. Cached selection still rechecks the exact grant, root,
        # ancestors and file before/after opening, reading and full decoding.
        self._catalogs.pop(p.key(),None)
        if len(self._catalogs)>=4:self._catalogs.pop(next(iter(self._catalogs)))
        self._catalogs[p.key()]={'grant':dict(grant),'records':records}
        return ordered

    def catalog(self,identity,channel='desktop',offset=0,limit=64,query='',tag=''):
        p=_identity(identity,channel)
        if type(offset)is not int or not 0<=offset<=MAX_FILES or type(limit)is not int or not 1<=limit<=MAX_PAGE:
            raise GalleryRejected('gallery_page_rejected')
        if (type(query) is not str or len(query)>120 or type(tag) is not str or len(tag)>40
                or any(ord(c)<32 for c in query+tag)):
            raise GalleryRejected('gallery_search_rejected')
        with jsonstore.lock_for(self.path):
            grant=self._grant(p);public=self._public(grant)
            empty={**public,'items':[],'offset':offset,'limit':limit,'total':0,'more':False,'nextOffset':None}
            if not public['authorized']:return {**empty,'status':'unauthorized'}
            try:records=self._scan(p,grant)
            except _Capacity:return {**empty,'status':'capacity_exceeded','total':None}
            except (GalleryRejected,OSError):return {**empty,'status':'unavailable','total':None}
            tags=sorted({row['label'] for row in records})
            if tag:records=[row for row in records if row['label']==tag]
            if query:
                from .memes import descriptions_for_roots
                descriptions=descriptions_for_roots(self._live_roots(grant))
                needle=query.casefold()
                records=[row for row in records if needle in (row['label']+' '+row['relative']+' '+
                    descriptions.get(os.path.normcase(str(Path(row['root'])/row['relative'])), '')).casefold()]
            items=[{key:row[key] for key in ('asset_id','label')} for row in records[offset:offset+limit]]
            more=offset+len(items)<len(records)
            return {**public,'status':'ready','items':items,'offset':offset,'limit':limit,'total':len(records),'tags':tags,
                'more':more,'nextOffset':offset+len(items) if more else None}

    def _revalidate(self,p,grant,record):
        roots=self._unchanged(p,grant)
        root=next((root for root in roots if str(root)==record['root']),None)
        if root is None:raise GalleryRejected('gallery_root_changed')
        current=self._candidate(p,grant,root,root/record['relative'])
        if current!=record:raise GalleryRejected('gallery_asset_changed')
        return root/record['relative']

    def asset(self,identity,opaqueid,channel='desktop'):
        p=_identity(identity,channel)
        if not self.owns_id(opaqueid):raise GalleryRejected('gallery_asset_rejected')
        try:
            with jsonstore.lock_for(self.path):
                grant=self._grant(p)
                cached=self._catalogs.get(p.key())
                record=(cached['records'].get(opaqueid) if cached and cached['grant']==grant else None)
                if record is None:
                    record=next((row for row in self._scan(p,grant) if row['asset_id']==opaqueid),None)
                if record is None:raise GalleryRejected('gallery_asset_unavailable')
                path=self._revalidate(p,grant,record)
                fd=os.open(path,os.O_RDONLY|getattr(os,'O_BINARY',0)|getattr(os,'O_NOFOLLOW',0))
                with os.fdopen(fd,'rb') as stream:
                    handle_before=_fingerprint(os.fstat(stream.fileno()))
                    if not _same_open_identity(record['file_stat'],handle_before):raise GalleryRejected('gallery_asset_changed')
                    self._revalidate(p,grant,record)
                    raw=stream.read(MAX_BYTES+1)
                    if _fingerprint(os.fstat(stream.fileno()))!=handle_before:raise GalleryRejected('gallery_asset_changed')
                self._revalidate(p,grant,record)
                mime=validate_raster(raw)
                self._revalidate(p,grant,record)
                return {'asset_id':opaqueid,'mime':mime,'base64':base64.b64encode(raw).decode('ascii')}
        except (OSError,ValueError,TypeError) as exc:
            if isinstance(exc,GalleryRejected):raise
            raise GalleryRejected('gallery_asset_unavailable') from None
