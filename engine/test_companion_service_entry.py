"""Fresh eight-draw host guards and actual desktop commit/reload using opaque fake HTTP."""
import json
from pathlib import Path
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_service_continuous_entry as entry
from test_companion_desktop_models import reply


async def verify(stage):
    def save(path,value):path.write_text(json.dumps(value),encoding='utf-8')
    def authorized():
        folder,plan=entry.prepare(ROOT,storage=stage)
        reviews={};grant=dict(approved=True,planSHA256=plan['planSHA256'],acceptUnverifiedRelayBilling=False,arms={})
        for arm,profile in entry.PROFILES.items():
            review=dict(reviewed=True,inputBoundVerified=True,outputCapCoversAllBillableOutput=True,
                planSHA256=plan['planSHA256'],model=profile['model'],endpoint=profile['endpoint'],currency='CNY',
                expires_at=int(time.time())+1800,maxInputTokens=1048576,inputRateMicrounitsPerMillion=2000000,
                outputRateMicrounitsPerMillion=9375000,fixedFeeMicrounitsPerRequest=0,evidence='OFFLINE ONLY fake review')
            reviews[arm]=review
            grant['arms'][arm]=dict(approved=True,planSHA256=plan['planSHA256'],channel='desktop',
                model=profile['model'],endpoint=profile['endpoint'],currency='CNY',expires_at=review['expires_at'],
                credential=dict(environmentVariable=profile['environmentVariable'],scope='this_plan_only',label='fake'),
                maxCostMicrounits=17000000,costReviewSHA256=ab.digest(review))
        save(folder/'approval.json',grant);save(folder/'cost-review.json',reviews)
        return folder,grant,reviews
    denied,_=entry.prepare(ROOT,storage=stage)
    try:entry.Session(ROOT,denied,None,None)
    except ab.Denied as error:assert str(error)=='fresh_service_scope_required'
    else:raise AssertionError('unapproved session permitted')
    results=[]
    for failure,expected in [(None,8),('timeout',2),('length',2),('invalid-json',2),('memory-proposal',2),('body-cleaning',2)]:
        folder,grant,reviews=authorized();calls=[];reads=[]
        def reader(name):reads.append(name);return 'OWNED_FAKE_'+name
        def post(endpoint,payload,key):
            calls.append(dict(endpoint=endpoint,payload=payload))
            assert payload['max_tokens']==1200
            if len(calls)==2:
                if failure=='timeout':raise TimeoutError('fake only')
                if failure=='length':return dict(reply(),finish_reason='length')
                if failure=='invalid-json':return dict(reply(),content='not-json')
                if failure=='memory-proposal':
                    obj=json.loads(reply()['content']);obj['memory']['intent']='remember'
                    return dict(reply(),content=json.dumps(obj))
                if failure=='body-cleaning':return reply('OWNED_OPAQUE\n[表情: 开心]')
            arm='A' if 'deepseek' in endpoint else 'B'
            return reply('OWNED_OPAQUE_'+arm+'\n\n```text\n  literal\n\ttab\n```')
        session=entry.Session(ROOT,folder,post,reader)
        result=await session.run(stage)
        assert len(calls)==expected,(failure,result,calls)
        assert result['state']==('completed' if failure is None else 'stopped_no_retry'),(failure,result)
        assert len(ab.read_json(folder/'review.actual-or-missing.json'))==8
        if failure is None:
            assert len(session.commits)==8
            for arm in entry.PROFILES:
                rows=ab.read_json(folder/('host-'+arm+'.json'))
                assert [len(r['historyBefore']) for r in rows]==[0,2,4,6]
        else:
            assert all('deepseek' in c['endpoint'] for c in calls)
        try:await session.run(stage)
        except ab.Denied:pass
        else:raise AssertionError('host resumed or resent')
        results.append(dict(failure=failure,result=result,calls=len(calls),reads=len(reads)))
    folder,grant,reviews=authorized()
    grant['arms']['M1']['endpoint']='https://wrong.invalid/chat/completions'
    save(folder/'approval.json',grant)
    try:entry.Session(ROOT,folder,None,None)
    except ab.Denied:pass
    else:raise AssertionError('route drift permitted')
    for mode in ('budget','expired','relay-unverified'):
        folder,grant,reviews=authorized()
        if mode=='budget':
            reviews['M0']['inputRateMicrounitsPerMillion']=100000000
        elif mode=='expired':
            grant['arms']['M0']['expires_at']=int(time.time())-1
        else:
            reviews['M1']['outputCapCoversAllBillableOutput']=False
        for arm in entry.PROFILES:
            grant['arms'][arm]['costReviewSHA256']=ab.digest(reviews[arm])
        save(folder/'approval.json',grant);save(folder/'cost-review.json',reviews)
        try:entry.Session(ROOT,folder,None,None)
        except ab.Denied:pass
        else:raise AssertionError(mode+' guard did not refuse')
    ab.write_new(stage/'service-entry-verification.json',dict(exitCode=0,cases=11,results=results,
        realCalls=0,actualCredentialsRead=False,applicationDataIsolated=True))
    print('entry-verification:'+str(stage/'service-entry-verification.json'),flush=True)
    return dict(state='completed',offlineOnly=True,realCalls=0,cases=11)
