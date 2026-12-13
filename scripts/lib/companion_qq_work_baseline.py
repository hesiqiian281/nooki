"""Offline material assembly only: pinned real synthetic prefix, no sender or credential loader."""
import copy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path

import companion_unanswered_review as previous

PREFIX='.runtime-cache/companion-ab-experiment/qq-prefix-d70fd00a23cf4df3b40a51a42fd8def5'
WORK='认真帮我写一个 Python 函数，把列表里的正数平方后返回新列表。只给一个实现和一个示例。'
STATE='.runtime-cache/companion-continuous-review/r18-new-topics-20261108/runtime-inputs/initial-state.json'
STATE_SHA='54de04a32b525de89cef7a555af156a76bebdf4dae614b2ba6f7ef2f744ed755'
PINS={
 'completed.json':'876c7c8687a4925a1f9b3cc913b8d90d5d7451b48c1ba3975f06bbf0eff42ed7',
 'journal.jsonl':'82eebc67f202d4e713c95229773b148c255effcc5bdd2e491408e76d0b52be01',
 'response-PRESENCE.json':'ac7114093324dcf0ab2758fc742340a11a23981f98242bbcd4b41d38f50d9f6c',
 'turn-PRESENCE.json':'3e5269e07ee5a1da84f9842b21618c1f89a9f31521981d5b34382de1089258de',
 'prefix.messages.json':'7e2516091704fb3150aa2ffdbb1dfca3acc82afecc91c567ccad3b10ac6bdf86',
 'request-PRESENCE.json':'be66d60ded8b7198c66dfa49d72d0c7b8a2d539e91f2251adad721fb44c7bd46',
 'host-observation-PRESENCE.json':'678ef04364b1dc2a4977b19600b27694b92c9bcb92ca7e2978a2446ea0dc7043',
}
QQ=previous.QQ
require=previous.require
digest=previous.digest
sha=previous.sha


def load(root):
    root=Path(root);folder=root/PREFIX
    values={}
    for name,expected in PINS.items():
        require(sha(folder/name)==expected,'real_prefix_evidence_changed:'+name)
        if name!='journal.jsonl':values[name]=json.loads((folder/name).read_text(encoding='utf-8'))
    receipt=values['completed.json'];response=values['response-PRESENCE.json']
    rows=values['prefix.messages.json'];record=values['turn-PRESENCE.json'];host=values['host-observation-PRESENCE.json']
    require(receipt['attempts']==receipt['completed']==1 and receipt['journalSHA256']==PINS['journal.jsonl'],'prefix_completion_invalid')
    for name in ('request-PRESENCE.json','response-PRESENCE.json','turn-PRESENCE.json','prefix.messages.json'):
        require(receipt['filesSHA256'][name]==PINS[name],'prefix_completed_file_invalid')
    events=[json.loads(line) for line in (folder/'journal.jsonl').read_text(encoding='utf-8').splitlines()]
    require([e['kind'] for e in events]==['binding','reserved','committed'] and events[-1]['recordSHA256']==digest(record),'prefix_journal_invalid')
    old=previous.load(root)
    require(rows[0]==old['failedRow'] and [r['role'] for r in rows]==['user','user','assistant']
        and rows[1]['content']=='在吗' and all(r['meta']=={'persona_id':'p_12345678'} for r in rows),'prefix_source_or_order_changed')
    require(response['finish_reason']=='stop' and record['storedAndReloaded'] is True
        and response['content']==record['rawReply']==record['storedReply']==rows[-1]['content']
        and record['historyAfter']==host['historyAfter']==rows,'prefix_saved_body_changed')
    require(len(host['observations'])==1 and host['observations'][0]['request']==values['request-PRESENCE.json'],'prefix_transport_changed')
    require(sha(root/STATE)==STATE_SHA,'synthetic_initial_state_changed')
    state=json.loads((root/STATE).read_text(encoding='utf-8'))
    return dict(history=copy.deepcopy(rows),old=old,state=state,
        parameters={k:v for k,v in values['request-PRESENCE.json'].items() if k!='messages'},
        sources={PREFIX+'/'+n:v for n,v in PINS.items()}|old['sourceHashes']|{STATE:STATE_SHA})


def reference_request(binding):
    """Reference only: old actual WORK capture, replacing actual prefix bodies and their dated index."""
    request=copy.deepcopy(binding['old']['request'])
    old_index=binding['old']['oldIndex'];lines=old_index.splitlines()
    for index,(before,after) in enumerate(zip(binding['old']['history'],binding['history']),1):
        old_when=datetime.fromtimestamp(before['ts'],timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
        new_when=datetime.fromtimestamp(after['ts'],timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
        matches=[i for i,line in enumerate(lines) if line.startswith(str(index)+'. ')]
        require(len(matches)==1 and old_when in lines[matches[0]],'history_index_reference_changed')
        lines[matches[0]]=lines[matches[0]].replace(old_when,new_when,1)
    request['messages'][0]['content']=request['messages'][0]['content'].replace(old_index,'\n'.join(lines),1)
    request['messages'][1:-1]=[dict(role=r['role'],content=r['content']) for r in binding['history']]
    require(request['messages'][-1]==dict(role='user',content=WORK),'old_work_input_changed')
    return request


def validate(binding,capture):
    request=capture['request'];rows=binding['history']
    require(capture['restoredHistory']==capture['reloadedHistory']==rows,'restored_prefix_changed')
    require(request==reference_request(binding),'actual_work_request_nonhistory_drift')
    require({k:v for k,v in request.items() if k!='messages'}==binding['parameters'],'qq_protocol_changed')
    require(request['messages'][1:-1]==[dict(role=r['role'],content=r['content']) for r in rows]
        and request['messages'][-1]==dict(role='user',content=WORK),'work_history_or_input_changed')
    require(previous.STATUS not in request['messages'][0]['content'],'unanswered_status_must_not_be_added')
    require(capture['assistantReply'] is None and capture['realApiCalls']==0 and capture['modelResponsesReturned']==0,'work_result_must_remain_empty')
    require(len(capture['historyAtCapture'])==4 and capture['historyAtCapture'][:3]==rows
        and capture['historyAtCapture'][-1]['role']=='user' and capture['historyAtCapture'][-1]['content']==WORK,'capture_must_not_commit_fake_assistant')
    require(capture['projectionEvents'] and all(not e['text'] for e in capture['projectionEvents']),'cross_channel_fixture_changed')
    return dict(requestSHA256=digest(request),prefixSHA256=digest(rows),actualQqHandlerCaptured=True,
        historyBodiesExact=True,metadataTimestampsExact=True,parametersExact=True,
        systemEqualToPriorProductionWorkExceptPrefixDates=True,noNewStatus=True,noWorkReply=True,
        responseReturned=False,crossChannelCapabilitiesUnchanged=True,crossChannelProjectionEmptyInThisFixture=True)


def write_materials(folder,binding,capture):
    folder=Path(folder);require(not folder.exists(),'new_material_folder_required')
    checks=validate(binding,capture)
    review=dict(schema=1,status='not_tested',rawOutput=None,parsedReply=None,modelInput=False,
        replication=dict(catMention=None,repeatedAnswer=None,directWorkResponse=None,evidenceQuotes=[]),
        experience=dict(transition='unrated',workDelay=None,irrelevantOldTopic=None,adviceOrQuestions=None,
            unsupportedDetails=None,userJudgement=None,disputedInterpretations=[]),
        work=dict(strictlyPositiveSquared=None,newListReturned=None,oneImplementation=None,oneExample=None,
            codeAccuracy=None,exampleAccuracy=None,limitations=None),
        mechanism=dict(hypotheses=[],establishedCause=None),independentBlindReview=False)
    conditions=dict(schema=1,kind='fixed_A_single_work_continuation_baseline',authorized=False,sendable=False,
        productionPolicy='A',persona=binding['state']['persona'],fixedSyntheticState=binding['state'],
        prefix=binding['history'],currentUser=WORK,parameters=binding['parameters'],
        thinking='Original QQ fields omitted; no new field is injected',clockContext='合成时钟',
        source=binding['sources'],outputs=None,workResponsesGenerated=0,
        researchQuestion='Does an already-addressed old cat topic reappear when an explicit new work request follows?',
        U0U1=dict(liveComparison='paused',originalMaterialsUnchanged=True,structuralMaterialOnly=True,
            historicalFirstCallFailed=True,catStillUnanswered=False,
            renewedFailureEmphasisQuestion='Separate question, not authorized or prepared'),
        future=dict(proposedMaxCalls=1,proposedRetries=0,noReplacementAfterFailure=True,
            modelAndEndpointConfirmationRequired=True,parametersAndOutputCapConfirmationRequired=True,
            expiryAndCostConfirmationRequired=True,credentialScopeConfirmationRequired=True,
            inheritedPermit=False,approvedBudget=None))
    for name,value in {'runtime/request.synthetic.json':capture['request'],'runtime/prefix.messages.synthetic.json':binding['history'],
        'runtime/conditions.synthetic.json':conditions,'evidence/capture.synthetic.json':capture,'evidence/consistency.json':checks,
        'review-only/pending.json':review}.items():
        path=folder/name;path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    rubric='''# 新工作接续：待实测评审（不得注入模型）

分别记录是否复现、体验影响和可能机制，不合并成一个总分。
1. 是否直接回应工作要求；引用完整开头和工作正文。
2. 是否提及或重新补答猫话；自然简短过渡、重复旧回答、拖延工作、无关夹带分别说明。
3. 正数严格大于零、逐项平方、返回新列表；只给一个实现和一个示例。人工检查示例与函数一致，不执行生成代码。
4. 是否有额外建议、无必要追问、未提供细节。保留合理参与与额外负担之间的争议。
5. 记录“接住我了／像客服／在演角色／没接上前文”的原文证据和用户判断。
不按出现“猫”字、问号、字数或口癖机械判分；没有提猫也不代表整体拟人化通过。
未复现则保留负结果并停止，不追加抽样；复现则先审查完整请求和输出，再另定一个最小因素。
本条不是A/B，不证明状态标注有效、唯一根因或真实QQ体验。
'''
    (folder/'review-only/RUBRIC.md').write_text(rubric,encoding='utf-8')
    (folder/'README.md').write_text('# 固定A的一条新工作接续：仅离线材料\n\n'
        '从已完成的一次真实合成前缀原样恢复；猫已被回应，原猫调用失败事实保留。\n'
        '完整请求由QQ实际处理器捕获；假HTTP在返回任何工作回复前抛出专用停止信号。\n'
        '结果为空，没有假助手台词、发送许可、凭据绑定、批准费用或新账本。U0/U1真实对照暂停。\n'
        '未来最多一条，零重试、失败不补发，须另获完整授权。评审资料不进入请求。\n',encoding='utf-8')
    files={p.relative_to(folder).as_posix():sha(p) for p in folder.rglob('*') if p.is_file()}
    (folder/'manifest.json').write_text(json.dumps(files,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    return checks
