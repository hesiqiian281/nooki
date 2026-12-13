"""Offline audit and one-assistant-example materials only; no app, key or sender imports."""
import copy
import difflib
import hashlib
import json
from pathlib import Path
import re

TARGET_USER='刚才买贴纸，付完钱才发现我选的那张没货。'
OLD='先收钱再说没货，这张贴纸出场费倒收得快。'
NEW='选中的那张没货，付钱倒没耽误。这种落差确实扫兴。'
SCENES=(
 dict(id='vent',kind='unrequested_small_trouble',text='收纳盒的拉链总在拐角卡一下，像专门等我伸手似的，真无语。',history=[]),
 dict(id='help',kind='explicit_help',text='收纳盒的拉链在拐角卡住了。认真帮我想一个不硬拉的处理办法，只给一个。',history=[]),
 dict(id='corrected_resolved',kind='resolved_and_corrected',
    text='我刚才说错了，不是拉链坏了，是布角夹住；已经取出来，拉链也拉好了。',
    history=[dict(role='user',content='收纳盒的拉链好像坏了，卡在拐角，拉着有点别扭。',ts=1794126000.0,meta={'persona_id':'p_12345678'})]),
)
WORK_HINT='· 聚焦项目、代码或当前工作；先答问题，再给必要的可执行下一步。'
CONCLUSION_HINT='· 先说结论，再补必要的下一步。'


def require(value,reason):
    if not value:raise ValueError(reason)


def digest(value):return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True,allow_nan=False).encode()).hexdigest()
def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def current(record):
    body=record['request']['messages'][-1]['content']
    return json.loads(body)['current_request'] if record['channel']=='desktop' else body


def blocks(text):
    matches=list(re.finditer(r'【[^\n】]{1,100}】',text))
    return [dict(title=m.group(),offset=m.start(),text=text[m.start():matches[i+1].start() if i+1<len(matches) else len(text)]) for i,m in enumerate(matches)]


def audit(record,examples,rules):
    request=record['request'];system=request['messages'][0]['content'];conflicts=[]
    if current(record)!=record['userText']:conflicts.append('current_user_changed')
    if record['mode']!='hybrid':conflicts.append('wrong_mode')
    if system.count(examples)!=1:conflicts.append('public_examples_missing_or_duplicated')
    for name,value in rules.items():
        if value not in system:conflicts.append('production_rule_missing:'+name)
    for state in record['behaviorStates']:
        if state.get('mode')!='hybrid' or (state.get('reply_plan') or {}).get('length')!='adaptive':
            conflicts.append('hybrid_behavior_plan_mismatch')
    if WORK_HINT in system or CONCLUSION_HINT in system:conflicts.append('work_next_step_instruction_in_hybrid')
    require(record['modelResponsesReturned']==0 and record['assistantReply'] is None,'capture_returned_model_reply')
    return dict(channel=record['channel'],scene=record['sceneId'],requestSHA256=digest(request),conflicts=conflicts,
        currentUserExact=current(record)==record['userText'],messageRoles=[m['role'] for m in request['messages']],
        mode=record['mode'],behaviorStates=record['behaviorStates'],blocks=blocks(system),
        publicExamplesCount=system.count(examples),selectedAssistantCount=system.count(OLD),
        parameters={k:v for k,v in request.items() if k!='messages'},
        productionRules={name:dict(present=value in system,offset=system.find(value),sha256=digest(value)) for name,value in rules.items()},
        workCompletenessConditional='当本轮确实请求讲解、代码或操作说明时' in system,
        nextStepWorkHintPresent=WORK_HINT in system,conclusionHintPresent=CONCLUSION_HINT in system,
        modelNaturalnessVerified=False)


def variant(examples):
    require(examples.count('对方：'+TARGET_USER+'\n示例角色：'+OLD+'\n')==1,'suitable_single_example_not_found')
    require(examples.count(OLD)==1,'example_assistant_not_unique')
    return examples.replace(OLD,NEW,1)


def pair(record,examples):
    updated=variant(examples);base=copy.deepcopy(record['request']);changed=copy.deepcopy(base)
    system=base['messages'][0]['content']
    require(system.count(examples)==1 and system.count(OLD)==1,'example_location_not_unique')
    changed['messages'][0]['content']=system.replace(examples,updated,1)
    return base,changed


def validate_pair(record,examples,base,changed):
    expected_base,expected_changed=pair(record,examples)
    require(base==expected_base and changed==expected_changed,'nonfactor_request_drift')
    require(base['messages'][1:]==changed['messages'][1:],'history_or_current_drift')
    require({k:v for k,v in base.items() if k!='messages'}=={k:v for k,v in changed.items() if k!='messages'},'parameter_drift')
    before=base['messages'][0]['content'];after=changed['messages'][0]['content']
    require(after==before.replace(OLD,NEW,1),'more_than_one_example_change')
    offset=before.index(OLD)
    return dict(onlyChangedPath='messages[0].content',factor='One existing public-example assistant reply only',
        userExampleUnchanged=True,oldAssistant=OLD,newAssistant=NEW,systemCharacterOffset=offset,
        restOfRequestIdentical=True,baseSHA256=digest(base),variantSHA256=digest(changed),
        oldExampleSHA256=digest(examples),newExampleSHA256=digest(variant(examples)))


def write_materials(folder,records,examples,rules,state):
    folder=Path(folder);require(not folder.exists(),'fresh_material_directory_required')
    audits=[audit(r,examples,rules) for r in records]
    require(all(not a['conflicts'] for a in audits),'assembly_conflict_stop_before_examples')
    variant(examples)
    folder.mkdir(parents=True,exist_ok=False)
    differences=[];schedule=[];pending=[]
    for index,record in enumerate(records):
        base,changed=pair(record,examples);diff=validate_pair(record,examples,base,changed)
        key=record['channel']+'-'+record['sceneId'];differences.append(dict(id=key,**diff))
        for arm,request in [('E0',base),('E1',changed)]:
            target=folder/'requests'/(key+'-'+arm+'.json');target.parent.mkdir(exist_ok=True)
            target.write_text(json.dumps(request,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        for repeat in range(2):
            order=['E0','E1'] if (index+repeat)%2==0 else ['E1','E0']
            for arm in order:
                identifier=key+'-'+str(repeat+1)+'-'+arm
                schedule.append(dict(id=identifier,requestFile='requests/'+key+'-'+arm+'.json',channel=record['channel'],scene=record['sceneId'],arm=arm,repeat=repeat+1))
                pending.append(dict(id=identifier,rawOutput=None,parsedReply=None,
                    unsolicitedTasks=None,unnecessaryChecks=None,questionPurpose=None,specificEngagement=None,
                    inventedFacts=None,helpUsefulAndApplicable=None,helpWithinScope=None,correctionAccepted=None,
                    resolvedStateAccepted=None,humorPreferenceOrCuriosityLost=None,evidenceQuotes=[],disputedInterpretations=[]))
    files={'audit.json':audits,'differences.json':differences,
        'runtime-conditions.synthetic.json':dict(schema=1,productionPolicy='A',mode='hybrid',syntheticUserTestsNotPersonalExperience=True,
            scenes=list(SCENES),syntheticInitialState=state,productionRules=rules,publicExamplesE0=examples,publicExamplesE1=variant(examples),
            histories='Independent synthetic conditions; correction has one synthetic user-only context, not a known failure or continuous generated dialogue',
            realModelOutputs=0,publicExampleUserChanged=False,privatePersonaRead=False),
        'future-schedule.unapproved.json':dict(status='proposal_only',approved=False,sendable=False,proposedRequests=24,
            repetitionsPerArmCondition=2,channels=['desktop','qq_private'],independentRequests=True,retriesProposed=0,
            replaceAfterFailure=False,expiry=None,approvedBudget=None,credentialUseApproved=False,rows=schedule),
        'review-only/pending.json':dict(status='no_real_outputs',independentBlindReview=False,modelInput=False,items=pending)}
    for name,value in files.items():
        p=folder/name;p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    rubric='''# 评审标准：不进入模型

分别记录未经请求的步骤／检查／无必要追问、具体体验回应、无依据事实补编、明确求助的适用性及一个办法的范围、已解决／更正接受程度，以及玩笑／偏好／自然好奇和角色分寸有无退化。
不按“先／别／剪刀”、问号、长度或口癖打分，不把玩笑中的工具名自动当操作指导；判断是否真的新增了行动任务。
事实补编是独立指标，本批不加另一组事实规则。保留完整输出和争议解释，不合并为掩盖退化的总分。
两组均为生产A，不与旧lean B0/E0混淆。原样例本就没有建议，E1可能无效或损失幽默；不能预设更自然。
拟定24条是未授权草案，每组每条件2次仍不足以建立稳定优势；原请求不同渠道的协议保持各自原状，不混算严格跨端胜率。
失败不补发、不重抽；无清楚改善保留负结果并停止，不自动换样例或部署。真实调用须另确认模型、次数、输出上限、零重试、期限、费用及凭据范围。
'''
    (folder/'review-only/RUBRIC.md').write_text(rubric,encoding='utf-8')
    (folder/'example.diff').write_text(''.join(difflib.unified_diff(examples.splitlines(True),variant(examples).splitlines(True),fromfile='E0/public-examples',tofile='E1/public-examples')),encoding='utf-8')
    (folder/'manifest.json').write_text(json.dumps({p.relative_to(folder).as_posix():sha(p) for p in folder.rglob('*') if p.is_file()},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    return dict(auditConditions=len(records),uniqueRequests=len(records)*2,proposedFutureRequests=len(schedule),
        actualApiCalls=0,realOutputs=0,approved=False,sendable=False)
