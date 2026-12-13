"""Offline-only DSH persona capture using the existing isolated review entry."""
import importlib.util
import json
from pathlib import Path
import random
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT/'.runtime-cache/companion-dsh-prompt-review/current-card-20261110-fd51847e27b0'
OLD = ROOT/'.runtime-cache/companion-dsh-prompt-review/intake-20261110-5a64a50fd9c8'


class Preparation:
    def allow_open(self, path, args, stage):
        mode = args[1] if len(args)>1 and isinstance(args[1],str) else ''
        flags = args[2] if len(args)>2 and isinstance(args[2],int) else 0
        import os
        write = any(c in mode for c in 'wax+') or flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
        if path.is_relative_to(stage): return True
        if write: return False
        if any(path.is_relative_to(Path(prefix).resolve()) for prefix in (sys.base_prefix,sys.prefix)): return True
        if (path.is_relative_to(ROOT/'engine') or path.is_relative_to(ROOT/'scripts')) and path.suffix == '.py': return True
        if path.is_relative_to(ROOT/'scripts/fixtures') and path.suffix == '.json': return True
        if path in {ROOT/'engine/core'/name for name in (
                'computer_plan_diagnostics.json','computer_web_capabilities.json','local_task_contract.json')}:
            return True  # Reviewed static code contracts, not runtime configuration.
        allowed = {SOURCE/'global.card.redacted.json',SOURCE/'candidate-drafts.manifest.json',OLD/'cases.proposed.json'}
        allowed.update(SOURCE/'candidate-drafts'/name for name in (
            'O-current-disk-v1.txt','VA-current-disk-v1.txt','VB-current-disk-v1.txt'))
        if path in allowed: return True
        relative = str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else '<outside-code-and-owned-roots>'
        with (stage/'open-denials.jsonl').open('a',encoding='utf-8') as log:
            log.write(json.dumps(dict(path=relative,mode=mode,flags=flags),ensure_ascii=True)+'\n')
        return False

    def run(self, stage, guards):
        from test_companion_dsh import DshAuditTests, DshWireTests
        from test_companion_ab_experiment import TransportTests
        from companion_dsh_review import ARMS, MODEL, ENDPOINT
        import companion_ab_experiment as ab
        wire = DshWireTests('test_current_card_three_fragments_actual_qq_capture')
        suite = unittest.TestSuite([wire,*unittest.defaultTestLoader.loadTestsFromTestCase(DshAuditTests),
            TransportTests('test_transport_has_one_post_no_redirect_retry_or_sampling_fallback'),
            TransportTests('test_nonpublic_dns_never_connects_or_falls_back'),
            TransportTests('test_connection_failure_is_not_retried_and_is_closed')])
        with (stage/'test.log').open('w',encoding='utf-8') as log:
            result = unittest.TextTestRunner(stream=log,verbosity=2).run(suite)
        records = getattr(wire,'records',[])
        ab.write_new(stage/'handler-captures.raw.synthetic.json',getattr(wire,'captured',[]))
        ab.write_new(stage/'requests.synthetic.json',records)
        ab.write_new(stage/'auxiliary-probes.not-for-calls.json',getattr(wire,'probe_records',[]))
        ab.write_new(stage/'exact-differences.json',getattr(wire,'pairs',[]))
        ready = result.wasSuccessful() and not result.skipped and len(records)==18
        if ready:
            order = []
            for index,condition in enumerate(dict.fromkeys(row['condition'] for row in records)):
                for arm in ARMS[index%3:]+ARMS[:index%3]: order.append(condition+'/'+arm)
            shuffled = list(order); random.Random(20261110).shuffle(shuffled)
            mapping = [{'label':'Q'+str(i+1).zfill(2),'sample':sample,'arm':sample.rsplit('/',1)[1],
                        'proposedSendOrder':order.index(sample)+1} for i,sample in enumerate(shuffled)]
            (stage/'review-only').mkdir()
            by_id = {r['id']:r for r in records}
            blank = [{'label':m['label'],'user':by_id[m['sample']]['request']['messages'][-1]['content'],
                      'completeVisibleOutput':None,'state':'not_called','judgments':None,'evidenceQuotes':[],
                      'disputedInterpretations':[]} for m in mapping]
            ab.write_new(stage/'review-only/hidden-output-slots.json',blank)
            ab.write_new(stage/'private-mapping.json',mapping)
            ab.write_new(stage/'proposed-order.json',order)
            proposal = dict(status='not_authorized_not_sendable',version='dsh-current-disk-v1',
                channel='qq_private_synthetic',fragmentScope='main rendered persona only; auxiliary baseline card reminders fixed',
                provider='DeepSeek official',model=MODEL,endpoint=ENDPOINT,maxRequests=18,maxOutputTokens=1200,
                maxTotalOutputTokens=21600,retries=0,expiryHoursProposed=1,
                credentialScope='Existing DeepSeek credential for this new batch only; not read or bound',
                firstFailureStopsWholeBatch=True,replacementRequests=False,
                parameters={k:v for k,v in records[0]['request'].items() if k!='messages'},
                thinking='field omitted: original QQ provider default, not verified off or on',
                conditionalArchivedPricing=dict(date='2026-11-08',inputCNYPerMillion=2,outputCNYPerMillion=8,
                    fixedFee=0,inputTokensReservedPerRequest=1048576,perRequestCNY='2.106752',
                    eighteenRequestsCNY='37.921536',proposedRoundedCeilingCNY=38,
                    currentPriceVerified=False,supplierHardCap=False,
                    missing=['current official price/model route','output cap inclusive billing semantics','fresh explicit scope/credentials/budget approval']),
                artifactSHA256={'requests.synthetic.json':ab.digest(records)},
                independentBlindReview=False,preparerKnowsGrouping=True,outputs=[])
            ab.write_new(stage/'proposal.not-authorized.json',proposal)
        summary = dict(schema=1,scope='dsh-persona-offline',stage=str(stage.relative_to(ROOT)),
            tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),skipped=len(result.skipped),
            actualHandlerCaptures=len(records)+len(getattr(wire,'probe_records',[])),
            rawFakeHttpCaptures=len(getattr(wire,'captured',[])),
            experimentRequests=len(records),actualModelOutputs=0,realApiCalls=0,credentialsRead=0,
            guards=guards,readyForMaterialReview=ready,readyForLiveSending=False,
            actualLoadedRoleStillUnconfirmed=True,productionModified=False,
            sourceSHA256={n:ab.hashlib.sha256((ROOT/n).read_bytes()).hexdigest() for n in (
                'scripts/prepare-dsh-persona-review.py','scripts/companion-controlled-review.py',
                'scripts/lib/companion_dsh_review.py','engine/test_companion_dsh.py')},
            exitCode=0 if ready else 1)
        ab.write_new(stage/'summary.json',summary)
        print(json.dumps(summary,ensure_ascii=True))
        return summary['exitCode']


if __name__ == '__main__':
    if sys.argv[1:]:
        print(json.dumps({'state':'denied','code':'offline_entry_has_no_live_send_command','credentialsRead':0,'apiCalls':0}))
        raise SystemExit(2)
    spec=importlib.util.spec_from_file_location('controlled_review',ROOT/'scripts/companion-controlled-review.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    raise SystemExit(module.main(argv=['--scope','dsh-persona-offline'],offline_callback=Preparation()))
