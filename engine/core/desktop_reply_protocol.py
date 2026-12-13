"""One desktop JSON envelope, typed optional capabilities, safe structural receipt.

Data/wire only: no store, credential, transport, gallery scan or action execution.
The memory parser and authenticated capability/gallery hosts retain authority.
"""
from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, replace
from . import desktop_memory_intent as mi, r28_sticker_protocol as stickers
from .natural_memory_transport import valid_completion
from . import inline_receipt

VERSION=2
MAX_RAW=14000
MEMORY_KEYS={'intent','source_id','quote','text','target_id','question'}
CODES=frozenset({'ok','completion_missing','completion_invalid','completion_length','completion_filter',
    'completion_unknown','completion_empty','completion_whitespace','completion_type','raw_type','raw_limit',
    'json_syntax','json_depth','duplicate_field','json_number','envelope_shape','version','reply_invalid',
    'memory_shape','mixed_operations','action_unavailable','action_invalid','sticker_unavailable','sticker_invalid',
    'legacy_controls','memory_validation'})
PHASES={'completion','decode','schema','memory','accepted'}
FINISHES={'stop','length','filter','unknown','unobserved'}
CONTENT={'empty','whitespace','type','nonempty'}


@dataclass(frozen=True)
class Decoded:
    reply:str
    memory_wire:str
    action:dict|None
    sticker:dict|None
    diagnostic:dict
    receipt:object=None


class ProtocolError(ValueError):
    def __init__(self,diagnostic):
        self.diagnostic=dict(diagnostic)
        super().__init__(self.diagnostic['code'])


class _Invalid(ValueError):
    pass


def _pairs(pairs):
    value={}
    for k,v in pairs:
        if k in value:raise _Invalid('duplicate_field')
        value[k]=v
    return value


def _integer(value):
    if len(value)>16:raise _Invalid('json_number')
    return int(value)


def _number(_):
    raise _Invalid('json_number')


def read_diagnostic(value):
    """Finite keys/enums/numbers only; never raw response, reasons or secrets."""
    required={'schema','protocol','phase','code','finish_reason','content_state','has_reasoning','content_chars'}
    optional={'json_offset','json_line','json_column','field','kind'}
    if (type(value)is not dict or not required<=set(value)<=required|optional
        or type(value['schema'])is not int or value['schema']!=1
        or type(value['protocol'])is not int or value['protocol']!=VERSION
        or type(value['phase'])is not str or value['phase']not in PHASES
        or type(value['code'])is not str or value['code']not in CODES
        or type(value['finish_reason'])is not str or value['finish_reason']not in FINISHES
        or type(value['content_state'])is not str or value['content_state']not in CONTENT
        or type(value['has_reasoning'])is not bool
        or type(value['content_chars'])is not int or not 0<=value['content_chars']<=1000000):return None
    for k in ('json_offset','json_line','json_column'):
        if k in value and (type(value[k])is not int or not 0<=value[k]<=MAX_RAW+1):return None
    if 'field' in value and (type(value['field'])is not str or value['field']not in mi.DIAGNOSTIC_FIELDS):return None
    if 'kind' in value and (type(value['kind'])is not str or value['kind']not in mi.DIAGNOSTIC_KINDS):return None
    return dict(value)


def memory_diagnostic(diagnostic,error):
    value=read_diagnostic(diagnostic)
    if value is None:raise ValueError('invalid diagnostic')
    field,kind=mi.diagnostic(error)
    return {**value,'phase':'memory','code':'memory_validation','field':field,'kind':kind}


def decode(raw,*,completion=None,require_completion=False,allow_action=False,catalog=None,receipt_offer=None):
    state='type' if type(raw)is not str else 'empty' if not raw else 'whitespace' if not raw.strip() else 'nonempty'
    valid=valid_completion(completion)
    diagnostic={'schema':1,'protocol':VERSION,'phase':'decode','code':'ok',
        'finish_reason':completion.finish_reason if valid else 'unobserved' if completion is None else 'unknown',
        'content_state':completion.content_state if valid else state,
        'has_reasoning':completion.has_reasoning if valid else False,
        'content_chars':min(len(raw),1000000) if type(raw)is str else 0}
    def fail(code,phase='schema',**extra):
        raise ProtocolError({**diagnostic,'phase':phase,'code':code,**extra})
    if completion is None and require_completion:fail('completion_missing','completion')
    if completion is not None and not valid:fail('completion_invalid','completion')
    if valid:
        if completion.finish_reason!='stop':fail('completion_'+completion.finish_reason,'completion')
        if completion.content_state!='nonempty':fail('completion_'+completion.content_state,'completion')
    if type(raw)is not str:fail('raw_type','decode')
    if not raw:fail('completion_empty','decode')
    if not raw.strip():fail('completion_whitespace','decode')
    if len(raw)>MAX_RAW:fail('raw_limit','decode')
    try:
        obj=json.loads(raw,object_pairs_hook=_pairs,parse_int=_integer,parse_float=_number,parse_constant=_number)
    except json.JSONDecodeError as error:
        fail('json_syntax','decode',json_offset=error.pos,json_line=error.lineno,json_column=error.colno)
    except RecursionError:fail('json_depth','decode')
    except _Invalid as error:fail(str(error),'decode')
    required={'version','reply','memory','action','sticker'}
    allowed=required|{'receipt'} if inline_receipt.offered(receipt_offer) else required
    if type(obj)is not dict or not required<=set(obj)<=allowed:fail('envelope_shape')
    if type(obj['version'])is not int or obj['version']!=VERSION:fail('version')
    reply,memory,action,sticker=(obj[k] for k in ('reply','memory','action','sticker'))
    try:mi._text(reply,4000,empty=True,field='reply',json_whitespace=True)
    except mi.IntentError:fail('reply_invalid')
    if (type(memory)is not dict or not {'intent'}<=set(memory)<=MEMORY_KEYS
        or type(memory['intent'])is not str or memory['intent']not in mi.INTENTS):fail('memory_shape')
    if (action is not None or sticker is not None) and (memory['intent']!='none'
        or any(v not in ('',None) for k,v in memory.items() if k!='intent')):fail('mixed_operations')
    # New-protocol replies carry text only. Literal code remains untouched;
    # an active legacy control is a format error, never another action source.
    spans=stickers._code_ranges(reply)
    for token in re.finditer(r'</?whale_(?:action|sticker)\b',reply,re.I):
        if not any(a<=token.start()<b for a,b in spans):fail('legacy_controls')
    if action is not None:
        if allow_action is not True:fail('action_unavailable')
        if type(action)is not dict or set(action)!={'tool','args'} or type(action['tool'])is not str or type(action['args'])is not dict:fail('action_invalid')
        tool,args=action['tool'],action['args']
        expected={'reminder.create':{'when','text'},'reminder.list':set(),'memory.search':{'query'},'dsh.inspect':{'kind'}}
        if tool not in expected or set(args)!=expected[tool]:fail('action_invalid')
        limits={'when':100,'text':500,'query':300,'kind':40}
        try:
            for k,v in args.items():mi._text(v,limits[k],field='raw',json_whitespace=True)
        except mi.IntentError:fail('action_invalid')
        if tool=='dsh.inspect' and args['kind']not in {'qq_process','directory_count'}:fail('action_invalid')
    if sticker is not None:
        if type(catalog)is not stickers.Catalog:fail('sticker_unavailable')
        normalized=stickers.normalize_structured(reply,sticker,catalog)
        if normalized.status!='selected':fail('sticker_invalid')
    canonical=json.dumps({'version':mi.VERSION,'reply':reply,'memory':memory},ensure_ascii=False)
    return Decoded(reply,canonical,copy.deepcopy(action),copy.deepcopy(sticker),{**diagnostic,'phase':'accepted'},
                   inline_receipt.select(receipt_offer,obj.get('receipt') if action is not None else None))


def failure_note(error):
    code=error.diagnostic['code'] if type(error)is ProtocolError else 'memory_validation'
    if code=='completion_length':cause='模型输出达到长度上限，回复被截断'
    elif code=='json_syntax':cause='模型回复的JSON语法不完整或转义错误'
    elif code.startswith('completion_'):cause='模型完成状态未通过核对'
    else:cause='模型回复的结构未通过核对'
    return cause+'；本轮未执行提醒、表情或记忆操作，没有自动重试。'


def prepare(chat_request,snapshot,*,history_rows=(),allow_action=False,catalog=None,receipt_offer=None):
    """Keep original memory source/permission instructions and transport limits.

    Only the outer data protocol and host-wrapped historical reply examples
    change. Raw stored history, A/persona/examples and model parameters do not.
    """
    from . import desktop_memory_natural as natural,natural_capability_router as actions
    base=natural.prepare(chat_request,snapshot,history_rows=history_rows)
    old=json.dumps({'version':1,'reply':'普通回复草稿','memory':{'intent':'none','source_id':'','quote':'','text':'','target_id':'','question':''}},ensure_ascii=False,separators=(',',':'))
    sample=json.dumps({'version':2,'reply':'普通回复草稿','memory':{'intent':'none','source_id':'','quote':'','text':'','target_id':'','question':''},'action':None,'sticker':None},ensure_ascii=False,separators=(',',':'))
    instruction=mi.INSTRUCTION
    if instruction.count(old)!=1 or base.system.count(instruction)!=1:raise mi.IntentError('chat_binding_invalid')
    instruction=instruction.replace(old,sample).replace('所有无用途的操作字段仍输出空字符串，不输出null。','memory内无用途的操作字段仍输出空字符串；外层action/sticker不用时必须为null。')
    instruction=instruction.replace('本协议只管理长期记忆，不创建定时任务；','memory字段只管理长期记忆，不能代替action字段；')
    system=base.system.replace(mi.INSTRUCTION,instruction)
    system+='\n\n【共同回复协议V2】外层只能有version/reply/memory/action/sticker五项，version为2。reply只放自然正文，不把能力JSON或控制标记嵌进字符串；action/sticker是同层对象或null。所有字段须完整合法后主机才处理，不修复残缺JSON、不自动重试。'
    system+=actions.structured_instruction() if allow_action else '\n本轮action必须为null；没有已授权能力入口。'
    if catalog is not None and catalog.items:system+=stickers.catalog_prompt(catalog,structured=True)
    else:system+='\n本轮sticker必须为null；没有可用目录。'
    system+='\n当memory.intent不是none时，action与sticker均为null；不要把多个操作混在一次回复。提案不是执行回执，不声称已创建或已发图。'
    if inline_receipt.offered(receipt_offer) and allow_action:
        system=system.replace('外层只能有version/reply/memory/action/sticker五项',
            '外层必需version/reply/memory/action/sticker五项，仅本轮可选receipt')
        system+=inline_receipt.instruction(receipt_offer)
    history=[]
    for message in base.history:
        if message['role']=='assistant':
            value=json.loads(message['content'])
            history.append({'role':'assistant','content':json.dumps({**value,'version':2,'action':None,'sticker':None},ensure_ascii=False)})
        else:history.append(dict(message))
    return replace(base,system=system,history=tuple(history))
