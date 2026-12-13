"""Prepare an isolated O/N1 package comparison. No live-command or key loader."""
import importlib.util
import json
from pathlib import Path
import random
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
PREP=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-prep-20261110-0191712888'
N1=ROOT/'.runtime-cache/companion-dsh-prompt-review/n1-draft-20261110-430c1c5815/鲸鱼娘-N1-自然相处-审阅稿.txt'
spec=importlib.util.spec_from_file_location('dsh_preparation',ROOT/'scripts/prepare-dsh-persona-review.py')
prior=importlib.util.module_from_spec(spec);spec.loader.exec_module(prior)


class Preparation(prior.Preparation):
    def allow_open(self,path,args,stage):
        mode=args[1] if len(args)>1 and isinstance(args[1],str) else ''
        flags=args[2] if len(args)>2 and isinstance(args[2],int) else 0
        import os
        if path in {PREP/'cases.json',N1}:
            return not any(c in mode for c in 'wax+') and not flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
        return super().allow_open(path,args,stage)

    def run(self,stage,guards):
        import companion_ab_experiment as ab
        import companion_on1_review as review
        from test_companion_on1 import ON1WireTests,ON1GuardTests
        from test_companion_dsh import DshAuditTests
        from test_companion_ab_experiment import TransportTests
        wire=ON1WireTests('test_two_packages_capture_and_exact_differences')
        suite=unittest.TestSuite([wire,*unittest.defaultTestLoader.loadTestsFromTestCase(ON1GuardTests),
            DshAuditTests('test_distinct_anomalies_and_combined_evidence'),
            DshAuditTests('test_raw_single_post_model_metadata_reaches_new_audit'),
            TransportTests('test_transport_has_one_post_no_redirect_retry_or_sampling_fallback')])
        with (stage/'test.log').open('w',encoding='utf-8') as log:
            result=unittest.TextTestRunner(stream=log,verbosity=2).run(suite)
        rows=getattr(wire,'records',[]);probes=getattr(wire,'probes',[])
        for name,value in {'requests.synthetic.json':rows,'raw-handler-requests.synthetic.json':getattr(wire,'raw_requests',[]),
            'auxiliary-probes.not-for-calls.json':probes,'package-differences.json':getattr(wire,'audits',[])}.items():
            ab.write_new(stage/name,value)
        ready=result.wasSuccessful() and not result.skipped and len(rows)==12
        if ready:
            maximum=max(len(json.dumps(r['request'],ensure_ascii=False).encode()) for r in rows)
            ab.require(maximum<=131072,'on1_payload_oversize')
            order=[]
            for i,case in enumerate(dict.fromkeys(r['condition'] for r in rows)):
                for arm in (('O','N1') if i%2==0 else ('N1','O')):order.append(case+'/'+arm)
            labels=list(order);random.Random(2026111012).shuffle(labels)
            mapping=[dict(label='R'+str(i+1).zfill(2),sample=key,arm=key.split('/')[-1],sendOrder=order.index(key)+1) for i,key in enumerate(labels)]
            by_id={r['id']:r for r in rows};(stage/'review-only').mkdir()
            blank=[dict(label=m['label'],user=by_id[m['sample']]['request']['messages'][-1]['content'],
                prefix=by_id[m['sample']]['request']['messages'][1:-1],completeVisibleOutput=None,state='not_called',
                quotedEvidence=[],judgments=None,disputedInterpretations=[]) for m in mapping]
            ab.write_new(stage/'review-only/hidden-output-slots.json',blank);ab.write_new(stage/'private-mapping.json',mapping)
            ab.write_new(stage/'proposed-order.json',order)
            ab.write_new(stage/'proposal.not-authorized.json',dict(status='not_authorized_not_sendable',version='O-vs-N1-package-v1',
                channel='qq_private_synthetic',model=review.MODEL,modelVersionFromSuppliedOfficialReview='DeepSeek-V4.1-Flash-1017',
                endpoint=review.ENDPOINT,arms=['O','N1'],sourceSHA256={'O':review.O_SHA,'N1':review.N1_SHA},
                factor='whole persona package: rendered body + card-derived sample/anchor',
                envelopeProjection='both arms keep effective nonthinking temperature 1.05; drop top_p and deprecated penalties; add thinking.disabled',
                protocolRevision='nonthinking-temperature105-v2',
                parameters={k:v for k,v in rows[0]['request'].items() if k!='messages'},maximumPayloadBytes=131072,
                capturedMaximumPayloadBytes=maximum,maxRequests=12,maxOutputTokens=1200,maxTotalOutputTokens=14400,
                retries=0,firstAnomalyStopsWholeBatch=True,noReplacement=True,expiryHoursProposed=1,
                currency='CNY_account_confirmation_required',inputRateCNYPerMillion=2,outputRateCNYPerMillion=8,
                inputTokensReservedPerRequest=1048576,reservationPerRequestCNY='2.106752',
                reservationTotalCNY='25.281024',proposedCeilingCNY='25.29',maxCostMicrounits=25290000,supplierHardLimit=False,
                currencyOrCredentialConfirmed=False,credentialValidityProbed=False,
                credentialScopeProposed='one existing DeepSeek official credential, in memory only for this new 12-request batch',
                approved=False,preparerKnowsGroups=True,independentBlindReview=False))
            ab.write_new(stage/'persona-cards.synthetic.json',wire.cards)
        summary=dict(schema=1,scope='O-N1-offline',stage=stage.relative_to(ROOT).as_posix(),
            tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),skips=len(result.skipped),
            experimentRequests=len(rows),probeRequests=len(probes),rawFakeHttpCaptures=len(getattr(wire,'raw_requests',[])),
            guards=guards,readyForMaterialReview=ready,liveCalls=0,credentialReads=0,approved=False,liveTransportAttached=False,
            originalN1BodyUnchanged=True,productionModified=False,exitCode=0 if ready else 1)
        ab.write_new(stage/'summary.json',summary);print(json.dumps(summary));return summary['exitCode']


if __name__=='__main__':
    if sys.argv[1:]:
        print(json.dumps(dict(state='denied',code='offline_entry_has_no_live_send_command',credentialReads=0,calls=0)))
        raise SystemExit(2)
    spec=importlib.util.spec_from_file_location('controlled_review',ROOT/'scripts/companion-controlled-review.py')
    controller=importlib.util.module_from_spec(spec);spec.loader.exec_module(controller)
    raise SystemExit(controller.main(argv=['--scope','dsh-persona-offline'],offline_callback=Preparation()))
