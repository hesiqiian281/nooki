"""Draft a 24-call OFF/HIGH proposal from verified O/N1 requests. Never sends."""
import copy
from decimal import Decimal, ROUND_CEILING
import hashlib
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'.runtime-cache/companion-controlled-review/dsh-persona-offline-rkcconfb'
DEST=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-modes-prep-20261110-24c57f438a'


def envelope(payload,mode):
    value=copy.deepcopy(payload)
    for key in ('temperature','top_p','frequency_penalty','presence_penalty','reasoning_effort'):
        value.pop(key,None)
    value['max_tokens']=8192
    if mode=='off':value['thinking']={'type':'disabled'}
    elif mode in ('high','max'):
        value['thinking']={'type':'enabled'};value['reasoning_effort']=mode
    else:raise ValueError('mode_not_supported')
    return value


def main():
    if sys.argv[1:]:
        print(json.dumps({'state':'denied','code':'draft_only_no_live_or_freeze_command','calls':0,'keyReads':0}))
        return 2
    rows=json.loads((SOURCE/'requests.synthetic.json').read_text(encoding='utf-8'))
    order=json.loads((SOURCE/'proposed-order.json').read_text(encoding='utf-8'))
    by_id={x['id']:x for x in rows}
    assert len(rows)==len(order)==12
    old_manifest=json.loads((ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-prep-20261110-0191712888/final-delivery-manifest.json').read_text(encoding='utf-8'))
    assert all(hashlib.sha256((SOURCE/name).read_bytes()).hexdigest()==digest for name,digest in old_manifest['files'].items())
    draft=[]
    for mode in ('off','high'):
        for key in order:
            before=by_id[key]['request'];request=envelope(before,mode)
            assert request['messages']==before['messages'] and request['model']==before['model']
            assert not ({'temperature','top_p','frequency_penalty','presence_penalty'}&set(request))
            assert request['max_tokens']==8192 and request['stream'] is False
            draft.append(dict(id=mode+'/'+key,stage=mode,condition=by_id[key]['condition'],arm=by_id[key]['arm'],
                request=request,sourceRequestSHA256=by_id[key]['requestSHA256'],
                inheritedActualHandlerRoute=by_id[key]['route'],actualHandlerRerunThisBatch=False))
    assert len(draft)==24 and all(x['stage']=='off' for x in draft[:12]) and all(x['stage']=='high' for x in draft[12:])
    for off,on in zip(draft[:12],draft[12:]):
        assert off['condition']==on['condition'] and off['arm']==on['arm']
        normalized=copy.deepcopy(off['request']);normalized['thinking']={'type':'enabled'};normalized['reasoning_effort']='high'
        assert normalized==on['request']
    max_example=envelope(rows[0]['request'],'max')
    assert max_example['reasoning_effort']=='max' and max_example['messages']==rows[0]['request']['messages']
    total=Decimal(24)*(Decimal(1048576)*2+Decimal(8192)*8)/Decimal(1000000)
    ceiling=total.quantize(Decimal('.01'),rounding=ROUND_CEILING)
    assert total==Decimal('51.904512') and ceiling==Decimal('51.91')
    proposal=dict(state='draft_not_frozen_not_authorized',version='on1-two-thinking-modes-proposal-v1',
        model='deepseek-flash',publicVersionFromSuppliedReview='DeepSeek-V4.1-Flash-1017',
        endpoint='https://api.deepseek.com/chat/completions',recommendedThinking='high_not_yet_chosen',
        alternativeThinking='max_only_if_explicitly_chosen',stages=['off/O','off/N1','high/O','high/N1'],
        maxRequests=24,maxOutputPerRequest=8192,maxTotalOutput=196608,retries=0,
        firstAnomalyStopsWhole24IncludingBeforeStage2=True,attemptsOrUnknownsNeverRefunded=True,
        proposedAuthorizationHours=2,proposedConnectTimeoutSeconds=30,proposedReadTimeoutSeconds=180,
        senderCurrentReadTimeoutSeconds=30,liveSenderAttached=False,currencyConfirmed=False,
        credentialSupplierUserConfirmed='DeepSeek official',credentialFileOrFieldConfirmed=False,
        credentialValuesRead=0,credentialLoadsProposed=1,credentialScope='this new 24-call batch in memory only',
        tokenInputReservedPerCall=1048576,peakCNYInputPerMillion=2,peakCNYOutputPerMillion=8,
        reservedTotalCNY=str(total),proposedCeilingCNY=str(ceiling),supplierHardLimit=False,rechargeAuthorized=False,
        bodiesAndSixCasesUnchanged=True,old12AuthorityReusable=False,independentBlindReview=False,
        note='Equal completion caps do not imply equal visible tokens, sampling or causal isolation of thinking itself.')
    for name,value in {'draft-requests.off-high.json':draft,'alternative-max.first-request.example.json':max_example,
        'proposal.not-frozen.json':proposal,'draft-validation.json':dict(sourceActualHandlerRequestsReused=12,
            modeEnvelopeDrafts=24,actualHandlerReruns=0,sameBodyHistoryAndCurrentText=True,onlyModeFieldsAcrossModes=True,
            maxIsAlternativeNotSelected=True,commonCap8192=True,budgetDecimalExact=True,
            calls=0,keyReads=0,qualityJudgments=0)}.items():
        with (DEST/name).open('x',encoding='utf-8') as f:json.dump(value,f,ensure_ascii=False,indent=2)
    print(json.dumps({'state':'draft_prepared_not_frozen','requests':24,'recommendedMode':'high_pending_confirmation',
        'alternative':'max','outputCap':8192,'CNYProposed':'51.91','actualHandlerReruns':0,'calls':0,'keyReads':0}))
    return 0


if __name__=='__main__':raise SystemExit(main())
