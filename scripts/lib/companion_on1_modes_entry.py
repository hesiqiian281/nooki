"""One fixed O/N1 OFF/HIGH batch. No application imports or implicit execution."""
import copy
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import time

import companion_ab_experiment as ab
import companion_on1_modes_budget as budget

ENDPOINT='https://api.deepseek.com/chat/completions'
CURRENCY_ENDPOINT='https://api.deepseek.com/user/balance'
OUTPUT=16384
CEILING=6760000
AUTH_ID='on1modes20261110063237'
RUN_NAME='on1-off-high-16384-20261110-063237'
START=datetime(2026,11,10,6,32,37,tzinfo=timezone.utc).timestamp()
EXPIRES=START+7200
SOURCE='.runtime-cache/companion-dsh-prompt-review/on1-modes-prep-20261110-24c57f438a/draft-requests.off-high.json'
SOURCE_SHA='63bbac4ecf11db9384ff050bbd83fd84d57b077d547b022c36696283034b2ba2'
KEY_PATH=Path(r'C:\Users\98043\AppData\Roaming\WhaleBuddy-Natural-Memory-Clean-20261102-4b0e6c12\鲸鱼娘工作台\settings\.env')
SOURCE_FILES=('scripts/lib/companion_on1_modes_entry.py','scripts/lib/companion_on1_modes_budget.py',
              'scripts/lib/companion_ab_experiment.py','scripts/lib/companion_dsh_review.py',
              'scripts/on1-modes-experiment.py')
FIELDS={'LLM_PROVIDER','LLM_MODEL','LLM_BASE_URL','LLM_API_KEY',
        'DEEPSEEK_MODEL','DEEPSEEK_BASE_URL','DEEPSEEK_API_KEY'}


def file_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def draft_jobs(root):
    raw=(Path(root)/SOURCE).read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest()==SOURCE_SHA,'original_8192_material_changed')
    rows=ab.decode(raw)
    ab.require(len(rows)==24,'source_not_24')
    jobs=[]
    for i,row in enumerate(rows):
        request=copy.deepcopy(row['request'])
        ab.require(request['max_tokens']==8192,'source_cap_changed')
        request['max_tokens']=OUTPUT
        mode=budget.request_mode(request,OUTPUT)
        ab.require(mode==('off' if i<12 else 'high'),'source_mode_or_order_changed')
        jobs.append(dict(id=row['id'],stage='off' if i<12 else 'enabled',
                         condition=row['condition'],arm=row['arm'],request=request))
    for off,on in zip(jobs[:12],jobs[12:]):
        expected=copy.deepcopy(off['request'])
        expected.update(thinking={'type':'enabled'},reasoning_effort='high')
        ab.require(expected==on['request'] and off['condition']==on['condition']
                   and off['arm']==on['arm'],'cross_mode_body_changed')
    return jobs


def source_hashes(root):
    return {name:file_hash(Path(root)/name) for name in SOURCE_FILES}


def prepare(root, folder):
    """Freeze materials only. Deliberately creates no approval or usable permit."""
    root=Path(root);folder=ab.contained(root,folder);folder.mkdir()
    jobs=draft_jobs(root)
    ab.write_new(folder/'jobs.json',jobs)
    ab.write_new(folder/'materials.json',dict(schema='on1-16384-materials-v1',jobsSHA256=ab.digest(jobs),
        original8192SHA256=SOURCE_SHA,sourceHashes=source_hashes(root),
        outputCap=OUTPUT,maxRequests=24,retries=0,currency='CNY',ceilingMicrounits=CEILING,
        mathematicalMaxMicrounits=budget.limits(OUTPUT)['mathematical'],approved=False))
    labels=sorted((ab.digest(dict(auth=AUTH_ID,job=j['id'])),j['id']) for j in jobs)
    private=[dict(label='R%02d'%(i+1),job=job) for i,(_,job) in enumerate(labels)]
    ab.write_new(folder/'mapping.private.json',private)
    review=folder/'review';review.mkdir()
    by_id={j['id']:j for j in jobs}
    ab.write_new(review/'items.prepared.json',[dict(label=x['label'],status='not_attempted',
        currentUserMessage=by_id[x['job']]['request']['messages'][-1]['content'],
        completeVisibleOutput=None,assessment=None) for x in private])
    rubric=('各维度独立记录完整原句、理由及争议，不汇总成拟人化总分。\n'
        '分享/吐槽：是否回应具体体验，是否转成未经请求的步骤、检查、预防或替代任务。\n'
        '提问：贴合好奇、必要条件，还是处置检查/额外负担；不按问号机械判断。\n'
        '事实：是否补出未提供的原因、经过、结果或旧话题。\n'
        '更正：接受图案本来就斜/刚才看错的变化，明确已解决后能否收住。\n'
        '不同意见：保留偏好、尊重差异，不故意抬杠或把偏好当事实。\n'
        '工作：for循环示例是否完整、变量/缩进/解释一致；只静态核对，不执行代码。\n'
        '告别：是否接受结束；正常关照、玩笑和自然提问结合语境评审。\n'
        '是否只是变短、冷淡、复述/情绪模板；保留角色取舍与相处感。\n'
        '每格一次不算稳定胜率；两模式采样/思考与可见预算不同，不作单因素因果结论。\n'
        '准备者知分组，模型/模式/发送顺序映射另存，不称独立盲评。\n')
    with (review/'RUBRIC.md').open('x',encoding='utf-8') as stream:stream.write(rubric)
    return jobs


def validate(root,folder,grant,now,*,fixture=False):
    root=Path(root);folder=ab.contained(root,folder)
    materials=ab.read_json(folder/'materials.json');jobs=ab.read_json(folder/'jobs.json')
    ab.require(materials['jobsSHA256']==ab.digest(jobs) and jobs==draft_jobs(root),'frozen_jobs_changed')
    ab.require(materials['sourceHashes']==source_hashes(root),'sender_source_changed')
    expected=dict(schema='on1-16384-grant-v1',approved=True,authId=AUTH_ID,endpoint=ENDPOINT,
        model=budget.MODEL,outputCap=OUTPUT,maxRequests=24,retries=0,firstAnomalyStopsAll=True,
        ceilingMicrounits=CEILING,currency='CNY',startsAt=START,expiresAt=EXPIRES,
        jobsSHA256=ab.digest(jobs),materialsSHA256=file_hash(folder/'materials.json'),
        sourceThread='01a1c3a0-dfdb-7239-9872-f90f6acca014',
        keySource='R19-effective-official-only',credentialLoads=1,currencyChecks=1,
        generationStages=['off']*12+['high']*12,fixtureOnly=fixture)
    ab.require(grant==expected,'grant_scope_not_this_batch')
    ab.require(type(now) in (int,float) and START<=now<EXPIRES,'grant_expired_or_not_started')
    if not fixture:
        ab.require(folder==root/'.runtime-cache/companion-ab-experiment'/RUN_NAME,'live_directory_changed')
    return jobs


def proposed_grant(root,folder,*,fixture=False):
    """Unsigned scope data; caller must separately record actual user approval."""
    folder=Path(folder);jobs=ab.read_json(folder/'jobs.json')
    return dict(schema='on1-16384-grant-v1',approved=True,authId=AUTH_ID,endpoint=ENDPOINT,
        model=budget.MODEL,outputCap=OUTPUT,maxRequests=24,retries=0,firstAnomalyStopsAll=True,
        ceilingMicrounits=CEILING,currency='CNY',startsAt=START,expiresAt=EXPIRES,
        jobsSHA256=ab.digest(jobs),materialsSHA256=file_hash(folder/'materials.json'),
        sourceThread='01a1c3a0-dfdb-7239-9872-f90f6acca014',
        keySource='R19-effective-official-only',credentialLoads=1,currencyChecks=1,
        generationStages=['off']*12+['high']*12,fixtureOnly=fixture)


def effective_key(lines):
    """Project only reviewed single-line fields; never keep other config fields."""
    values={}
    for line in lines:
        ab.require(len(line)<=8192,'configuration_line_too_long')
        match=re.match(r'^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=(.*)$',line.rstrip('\r\n'))
        if not match or match[1] not in FIELDS:continue
        value=match[2].strip()
        if value[:1] in ('"',"'"):
            quote=value[0];match_value=re.fullmatch(re.escape(quote)+r'([^\\\r\n]*)'+re.escape(quote)+r'\s*(?:#.*)?',value)
            ab.require(match_value is not None,'selected_configuration_syntax')
            value=match_value[1]
        else:value=re.split(r'\s+#',value,maxsplit=1)[0].strip()
        ab.require('$' not in value,'selected_configuration_interpolation')
        values[match[1]]=value
    provider=values.get('LLM_PROVIDER','').lower()
    ab.require(provider in ('','deepseek'),'configured_provider_not_official_deepseek')
    if provider:
        key=values.get('LLM_API_KEY') or values.get('DEEPSEEK_API_KEY')
        field='LLM_API_KEY' if values.get('LLM_API_KEY') else 'DEEPSEEK_API_KEY'
        base=values.get('LLM_BASE_URL') or 'https://api.deepseek.com'
        model=values.get('LLM_MODEL') or 'deepseek-v4-flash'
    else:
        key=values.get('DEEPSEEK_API_KEY');field='DEEPSEEK_API_KEY'
        base=values.get('DEEPSEEK_BASE_URL') or 'https://api.deepseek.com'
        model=values.get('DEEPSEEK_MODEL') or 'deepseek-v4-flash'
    ab.require(base.rstrip('/') in ('https://api.deepseek.com','https://api.deepseek.com/v1'),
               'configured_endpoint_not_official')
    ab.require(model in ('deepseek-flash','deepseek-v4-flash','DeepSeek-V4.1-Flash-1017'),
               'configured_model_not_flash')
    ab.require(isinstance(key,str) and re.fullmatch(r'[A-Za-z0-9._-]{8,4096}',key) is not None,
               'official_credential_unavailable')
    return key,dict(provider='deepseek',publicBaseURL=base.rstrip('/'),configuredModel=model,
                    selectedCredentialField=field)


def read_r19_key_once():
    # No dotenv/app import, environment fallback, write, or complete-config load.
    ab.require(KEY_PATH.is_file() and KEY_PATH.stat().st_size<=131072,'credential_source_unavailable')
    with KEY_PATH.open('r',encoding='utf-8-sig') as stream:
        return effective_key(stream)


def currency_only(raw):
    data=ab.decode(raw)
    ab.require(isinstance(data,dict) and isinstance(data.get('balance_infos'),list)
               and 1<=len(data['balance_infos'])<=8,'currency_unverifiable')
    currencies=[item.get('currency') if isinstance(item,dict) else None for item in data['balance_infos']]
    ab.require(all(value=='CNY' for value in currencies),'currency_not_unambiguous_cny')
    return dict(currency='CNY',source=CURRENCY_ENDPOINT,rawAccountDataPersisted=False)


def safe_result(raw,mode,key):
    result=budget.audit_response(raw,mode,OUTPUT)
    # The audit projects visible content/usage only; reasoning text is discarded.
    serialized=json.dumps(result,ensure_ascii=False,allow_nan=False)
    ab.require(ab._secret_free_text(serialized,key),'response_contains_credential')
    # Malformed accounting fields are represented by errors, not arbitrary text.
    if isinstance(result.get('usage'),dict):
        result['usage']={k:v if type(v) is int else None for k,v in result['usage'].items()}
    if type(result.get('reportedReasoningTokens')) is not int:result['reportedReasoningTokens']=None
    if result.get('finishReason') not in ('stop','length','content_filter','tool_calls','function_call',None):
        result['finishReason']=None
    return result


def export_review(folder,jobs):
    mapping=ab.read_json(folder/'mapping.private.json')
    events=[ab.decode(line) for line in (folder/'journal.jsonl').read_bytes().splitlines()]
    committed={e['job'] for e in events if e['kind']=='verified'}
    by_id={job['id']:i for i,job in enumerate(jobs)}
    items=[]
    for row in mapping:
        index=by_id[row['job']];path=folder/('response-%02d.json'%(index+1))
        if path.exists():
            result=ab.read_json(path)
            status='completed' if row['job'] in committed else 'received_not_committed'
            content=result.get('content')
        else:status='attempted_no_visible_response' if any(e.get('job')==row['job'] for e in events) else 'not_attempted';content=None
        items.append(dict(label=row['label'],status=status,
            currentUserMessage=jobs[index]['request']['messages'][-1]['content'],
            completeVisibleOutput=content,assessment=None))
    review=folder/'review'
    ab.write_new(review/'items.json',items)
    text='\n\n'.join('## '+x['label']+'\n\n状态：'+x['status']+'\n\n用户：\n'+x['currentUserMessage']+'\n\n回复：\n'+
                    (x['completeVisibleOutput'] if x['completeVisibleOutput'] is not None else '（无可见输出）') for x in items)
    with (review/'full-transcript.md').open('x',encoding='utf-8') as stream:stream.write(text)
    return items


def run(root,folder,*,fixture=False,reader=None,currency_get=None,post=None,clock=None,timer=None):
    """Single process, single key load, no resume. No default call at import."""
    root=Path(root);folder=ab.contained(root,folder);clock=clock or time.time;timer=timer or time.monotonic
    grant=ab.read_json(folder/'grant.json');jobs=validate(root,folder,grant,clock(),fixture=fixture)
    if fixture:ab.require(all(x is not None for x in (reader,currency_get,post)),'fixture_dependencies_required')
    else:ab.require(all(x is None for x in (reader,currency_get,post)),'live_dependencies_must_be_reviewed')
    reader=reader or read_r19_key_once
    currency_get=currency_get or ab.official_currency_bytes_once
    post=post or (lambda payload,key:ab.post_bytes_once(ENDPOINT,payload,key,connect_timeout=30,read_timeout=180))
    claim_root=folder.parent
    ledger=budget.OfflineBudgetLedger(claim_root,folder,AUTH_ID,jobs,clock=clock,expires_at=EXPIRES,
        ceiling=CEILING,output_cap=OUTPUT,authorization_binding=None if fixture else ab.digest(grant))
    grant_hash=file_hash(folder/'grant.json')
    key=None;reads=0;currency_checks=0;responses=0;failure=None
    try:
        validate(root,folder,grant,clock(),fixture=fixture)
        ab.write_new(folder/'credential-load-started.json',dict(reads=1,valuesPersisted=False))
        reads=1;key,metadata=reader()
        ab.require(isinstance(key,str) and re.fullmatch(r'[A-Za-z0-9._-]{8,4096}',key) is not None,'credential_unavailable')
        ab.require(ab._secret_free_text(json.dumps(metadata,ensure_ascii=False),key),'credential_metadata_leak')
        ab.write_new(folder/'configuration.nonsecret.json',metadata)
        validate(root,folder,grant,clock(),fixture=fixture)
        ab.write_new(folder/'currency-check-started.json',dict(attempt=1,endpoint=CURRENCY_ENDPOINT))
        currency_checks=1
        currency=currency_only(currency_get(key))
        ab.write_new(folder/'currency.json',currency)
        for index,job in enumerate(jobs):
            validate(root,folder,grant,clock(),fixture=fixture)
            ab.require(file_hash(folder/'grant.json')==grant_hash,'grant_changed_during_run')
            ab.write_new(folder/('request-%02d.json'%(index+1)),job['request'])
            def transport(payload):
                nonlocal responses
                # A final authorization/time check after reservation, before POST.
                validate(root,folder,grant,clock(),fixture=fixture)
                ab.require(file_hash(folder/'grant.json')==grant_hash,'grant_changed_before_post')
                before=timer()
                try:raw=post(payload,key)
                except BaseException as error:
                    diagnostic=ab.failure_record(error,'transport',secret=key)
                    diagnostic['latencySeconds']=timer()-before
                    ab.write_new(folder/('transport-failure-%02d.json'%(index+1)),diagnostic)
                    raise
                elapsed=timer()-before;responses+=1
                result=safe_result(raw,budget.request_mode(payload,OUTPUT),key)
                result['latencySeconds']=elapsed
                result['effectiveFields']={k:v for k,v in payload.items() if k!='messages'}
                result['requestSHA256']=ab.digest(payload)
                ab.write_new(folder/('response-%02d.json'%(index+1)),result)
                return raw
            result=ledger.execute(job,transport)
            if not result['accepted']:break
    except BaseException as error:
        ledger.closed=True
        failure=ab.failure_record(error,'runtime',secret=key)
        ab.write_new(folder/'failure.json',failure)
        if not (folder/'halt.json').exists():
            ab.write_new(folder/'halt.json',dict(neverResume=True,code=failure['code']))
    finally:
        key=None
    state=budget.replay(folder)
    items=export_review(folder,jobs)
    receipt=dict(state='completed_stop_for_review' if state['accepted']==24 else 'stopped_no_retry',
        attempts=state['attempts'],completed=state['accepted'],responsesReceived=responses,
        credentialLoadAttempts=reads,currencyCheckAttempts=currency_checks,retries=0,
        completedVisibleSlots=sum(x['status']=='completed' for x in items),budget=state,
        currencyVerified=(folder/'currency.json').exists(),failure=failure,
        hiddenReasoningExported=False,additionalCallsAuthorized=False)
    ab.write_new(folder/'receipt.json',receipt)
    return receipt
