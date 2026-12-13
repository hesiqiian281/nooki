"""Field projection only. Ignored JSON strings are skipped without decoding."""
import json
import math
import re

class ProjectionError(ValueError):pass
COUNT=object()

class Projection:
    def __init__(self,stream):
        self.stream=stream;self.c=b'';self.decoded=0;self.skipped_strings=0;self.steps=0;self.next()
    def next(self):
        self.c=self.stream.read(1);self.steps+=1
        if self.steps>128*1024*1024:raise ProjectionError('size_limit')
    def ws(self):
        while self.c and self.c in b' \r\n\t':self.next()
    def need(self,c):
        if self.c!=c:raise ProjectionError('invalid_structure')
        self.next();self.ws()
    def string(self,decode):
        if self.c!=b'"':raise ProjectionError('invalid_structure')
        self.next();out=bytearray(b'"') if decode else None;escaped=False
        while self.c:
            c=self.c
            if c==b'"' and not escaped:
                self.next();self.ws()
                if decode:
                    out.extend(b'"');self.decoded+=1
                    try:return json.loads(bytes(out))
                    except (ValueError,UnicodeError):raise ProjectionError('invalid_metadata_string') from None
                self.skipped_strings+=1;return None
            if c[0]<32:raise ProjectionError('invalid_structure')
            if decode:
                out.extend(c)
                if len(out)>4096:raise ProjectionError('metadata_string_limit')
            escaped=not escaped if c==b'\\' else False
            self.next()
        raise ProjectionError('unterminated_string')
    def value(self,schema,depth=0):
        if depth>64:raise ProjectionError('depth_limit')
        self.ws()
        if self.c==b'{':
            self.need(b'{');out={};seen=set()
            while self.c!=b'}':
                key=self.string(schema is not None and schema is not COUNT);self.need(b':')
                child=(schema.get(key,schema.get('*')) if isinstance(schema,dict) else None)
                if child is not None and key in seen:raise ProjectionError('duplicate_selected_key')
                seen.add(key);v=self.value(child,depth+1)
                if child is not None:out[key]=v
                if self.c==b'}':break
                self.need(b',')
                if self.c==b'}':raise ProjectionError('trailing_comma')
            self.need(b'}');return out if schema is not None else None
        if self.c==b'[':
            self.need(b'[');out=[];index=0
            while self.c!=b']':
                child=schema(index) if callable(schema) else schema[0] if isinstance(schema,list) else None
                v=self.value(child,depth+1)
                if schema is not None and schema is not COUNT:out.append(v)
                index+=1
                if index>1000000:raise ProjectionError('array_limit')
                if self.c==b']':break
                self.need(b',')
                if self.c==b']':raise ProjectionError('trailing_comma')
            self.need(b']');return index if schema is COUNT else out if schema is not None else None
        if self.c==b'"':return self.string(schema is True)
        token=bytearray()
        while self.c and self.c not in b',]} \r\n\t':
            token.extend(self.c);self.next()
            if len(token)>128:raise ProjectionError('invalid_scalar')
        self.ws()
        if not re.fullmatch(rb'(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)',token):
            raise ProjectionError('invalid_scalar')
        if schema is not True:return None
        value=json.loads(token)
        if isinstance(value,float) and not math.isfinite(value):raise ProjectionError('invalid_number')
        return value
    def project(self,schema):
        value=self.value(schema)
        if self.c:raise ProjectionError('trailing_data')
        return value

def project_file(path,schema):
    before=path.stat()
    with path.open('rb') as stream:
        parser=Projection(stream);value=parser.project(schema)
    after=path.stat()
    if (before.st_ino,before.st_size,before.st_mtime_ns)!=(after.st_ino,after.st_size,after.st_mtime_ns):
        raise ProjectionError('changed_during_read')
    return value,{'decodedMetadataStrings':parser.decoded,'skippedUnselectedStrings':parser.skipped_strings,
        'sizeBytes':before.st_size,'modifiedNs':before.st_mtime_ns}
