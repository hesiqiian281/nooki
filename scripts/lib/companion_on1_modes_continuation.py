"""One explicitly authorized 13-attempt segment; terminal parent is never reset."""
import copy
import json
from pathlib import Path
import time

import companion_ab_experiment as ab
import companion_on1_modes_budget as budget
import companion_on1_modes_entry as original

AUTH_ID='on1resume20261110firsttls'
RUN_NAME='on1-continuation-13-26k-20261110-063237'
PROOF='.runtime-cache/companion-dsh-prompt-review/on1-continuation-check-20261110-0720'
PARENT_HASHES={
    'journal.jsonl':'67df59404c031a5d3e056b732c3eb8c551b175ce7a7d597a58bc51be8745856a',
    'receipt.json':'253136dd60637b132879ed39ce5aecb17b8fc487746a212b519c6f774b28ed71',
    'binding.json':'fd3d49929c730a0a0f39fbd5e86b6334d0ce76f523ff414f80dc2f34235de1cc',
    'currency.json':'3a2ae7043b7dfda1cc0eff15c96ce68cc807edf1f8d295ac521171a84921d211',
    'failure.json':'ccac3dc0faec2315c5b733dcb03eb3df479cd347f476a0b96c24343a6c2ef729',
    'jobs.json':'33e199a9a69100084a12021d0222fa5e6f4c05784f835cc9cf6bb1d3deb7f9f9'}
SOURCE_FILES=(*original.SOURCE_FILES,'scripts/lib/companion_on1_modes_continuation.py',
              'scripts/on1-modes-continuation.py')


def parent_folder(root):
    return Path(root)/'.runtime-cache/companion-ab-experiment'/original.RUN_NAME


def parent(root):
    folder=parent_folder(root)
    ab.require(all(original.file_hash(folder/name)==sha for name,sha in PARENT_HASHES.items()),
               'terminal_parent_changed')
    state=budget.replay(folder)
    ab.require(state['terminal'] and state['attempts']==12 and state['accepted']==11
        and state['verifiedUpperMicrounits']==76220 and state['heldUnknownMicrounits']==2228224
        and state['reservedExposureMicrounits']==2304444,'parent_risk_or_counts_changed')
    ab.require(ab.read_json(folder/'currency.json')['currency']=='CNY','parent_currency_not_cny')
    material=ab.read_json(folder/'materials.json')
    snapshots={'scripts/lib/companion_on1_modes_budget.py':'budget-source.used-by-original-run.py.txt',
               'scripts/on1-modes-experiment.py':'cli-source.used-by-original-run.py.txt'}
    for name,sha in material['sourceHashes'].items():
        source=Path(root)/PROOF/snapshots[name] if name in snapshots else Path(root)/name
        ab.require(original.file_hash(source)==sha,'original_sender_snapshot_changed')
    jobs=ab.read_json(folder/'jobs.json')[11:]
    ab.require(len(jobs)==13 and jobs[0]['id']=='off/goodbye/O'
               and [j['stage'] for j in jobs]==['off']+['enabled']*12,'resume_slots_changed')
    return jobs


def credential_metadata():
    path=original.KEY_PATH
    stat=path.stat()
    return dict(pathSHA256=ab.digest(str(path.resolve())),mtimeNs=stat.st_mtime_ns,size=stat.st_size)


def sources(root):
    return {name:original.file_hash(Path(root)/name) for name in SOURCE_FILES}


def prepare(root,folder,*,metadata=None,fixture=False):
    root=Path(root);folder=ab.contained(root,folder);folder.mkdir()
    jobs=parent(root)
    meta=credential_metadata() if metadata is None else metadata
    if not fixture:
        ab.require(meta['mtimeNs']<= (parent_folder(root)/'credential-load-started.json').stat().st_mtime_ns,
                   'credential_file_changed_since_currency_proof')
    ab.write_new(folder/'jobs.json',jobs)
    ab.write_new(folder/'materials.json',dict(schema='on1-resume-materials-v1',approved=False,
        parentFilesSHA256=PARENT_HASHES,parentAttempts=12,parentCompleted=11,
        carriedExposureMicrounits=2304444,newMaxAttempts=13,combinedMaxAttempts=25,combinedMaxResults=24,
        inputAcceptanceLimit=26624,outputCap=16384,totalCeilingMicrounits=6760000,
        conditionalCombinedWorstMicrounits=6744508,jobsSHA256=ab.digest(jobs),
        sourceHashes=sources(root),credentialFileMetadata=meta,fixtureOnly=fixture))
    mapping=[dict(label='S%02d'%(i+1),job=job) for i,(_,job) in enumerate(sorted(
        (ab.digest(dict(auth=AUTH_ID,job=j['id'])),j['id']) for j in jobs))]
    ab.write_new(folder/'mapping.private.json',mapping)
    (folder/'review').mkdir()
    by_id={j['id']:j for j in jobs}
    ab.write_new(folder/'review/items.prepared.json',[dict(label=m['label'],status='not_attempted',
        currentUserMessage=by_id[m['job']]['request']['messages'][-1]['content'],
        completeVisibleOutput=None,assessment=None) for m in mapping])
    return jobs


def grant_data(root,folder,*,approved=False,fixture=False):
    folder=Path(folder)
    return dict(schema='on1-resume-grant-v1',approved=approved,authId=AUTH_ID,
        endpoint=original.ENDPOINT,model=budget.MODEL,parentHashes=PARENT_HASHES,
        jobsSHA256=ab.digest(ab.read_json(folder/'jobs.json')),
        materialsSHA256=original.file_hash(folder/'materials.json'),fixtureOnly=fixture,
        maxNewAttempts=13,maxCombinedAttempts=25,maxCombinedResults=24,
        outputCap=16384,inputAcceptanceLimit=26624,carriedExposureMicrounits=2304444,
        totalCeilingMicrounits=6760000,expiresAt=original.EXPIRES,retries=0,
        firstNewAnomalyStopsSegment=True,credentialLoads=1,currencyChecks=0,
        reuseCurrencyOnlyIfCredentialSourceUnchanged=True)


def validate(root,folder,grant,now,*,fixture=False):
    folder=ab.contained(root,folder)
    ab.require(grant==grant_data(root,folder,approved=True,fixture=fixture),'resume_not_authorized')
    ab.require(original.START<=now<original.EXPIRES,'original_deadline_expired')
    jobs=ab.read_json(folder/'jobs.json');material=ab.read_json(folder/'materials.json')
    ab.require(material['carriedExposureMicrounits']==2304444 and material['inputAcceptanceLimit']==26624
        and material['newMaxAttempts']==13 and material['combinedMaxAttempts']==25
        and material['combinedMaxResults']==24 and material['totalCeilingMicrounits']==6760000,
        'resume_material_risk_changed')
    ab.require(jobs==parent(root) and ab.digest(jobs)==material['jobsSHA256'],'resume_payload_changed')
    ab.require(material['sourceHashes']==sources(root),'resume_sender_changed')
    ab.require(material['fixtureOnly'] is fixture,'fixture_cannot_authorize_live')
    if not fixture:
        ab.require(folder==Path(root)/'.runtime-cache/companion-ab-experiment'/RUN_NAME,'resume_directory_changed')
        ab.require(credential_metadata()==material['credentialFileMetadata'],'credential_source_changed')
    return jobs


def run(root,folder,*,fixture=False,reader=None,post=None,clock=None,timer=None):
    root=Path(root);folder=ab.contained(root,folder);clock=clock or time.time;timer=timer or time.monotonic
    grant=ab.read_json(folder/'grant.json');jobs=validate(root,folder,grant,clock(),fixture=fixture)
    if fixture:ab.require(reader is not None and post is not None,'fixture_dependencies_required')
    else:ab.require(reader is None and post is None,'unreviewed_live_dependencies')
    reader=reader or original.read_r19_key_once
    post=post or (lambda payload,key:ab.post_bytes_once(original.ENDPOINT,payload,key,connect_timeout=30,read_timeout=180))
    ledger=budget.OfflineBudgetLedger(folder.parent,folder,AUTH_ID,jobs,clock=clock,
        expires_at=original.EXPIRES,ceiling=6760000,output_cap=16384,profile='resume13-26k',
        authorization_binding=None if fixture else ab.digest(grant))
    key=None;reads=0;received=0;failure=None
    grant_hash=original.file_hash(folder/'grant.json')
    try:
        ab.write_new(folder/'credential-load-started.json',dict(reads=1,valuesPersisted=False))
        reads=1;key,metadata=reader()
        ab.require(isinstance(key,str) and 8<=len(key)<=4096,'credential_unavailable')
        ab.require(ab._secret_free_text(json.dumps(metadata),key),'credential_metadata_leak')
        if not fixture:
            ab.require(metadata==ab.read_json(parent_folder(root)/'configuration.nonsecret.json'),
                       'effective_configuration_changed')
        ab.write_new(folder/'configuration.nonsecret.json',metadata)
        ab.write_new(folder/'currency-reused.json',dict(currency='CNY',source='terminal_parent_currency_proof',
            newAccountQueries=0,credentialMetadataUnchanged=True,cryptographicKeyIdentityClaimed=False))
        for index,job in enumerate(jobs):
            validate(root,folder,grant,clock(),fixture=fixture)
            ab.require(original.file_hash(folder/'grant.json')==grant_hash,'resume_grant_changed')
            ab.write_new(folder/('request-%02d.json'%(index+1)),job['request'])
            def transport(payload):
                nonlocal received
                validate(root,folder,grant,clock(),fixture=fixture)
                ab.require(original.file_hash(folder/'grant.json')==grant_hash,'resume_grant_changed')
                start=timer()
                try:raw=post(copy.deepcopy(payload),key)
                except BaseException as error:
                    diag=ab.failure_record(error,'transport',secret=key);diag['latencySeconds']=timer()-start
                    ab.write_new(folder/('transport-failure-%02d.json'%(index+1)),diag);raise
                received+=1
                mode=budget.request_mode(payload,16384)
                result=original.safe_result(raw,mode,key)
                audit=budget.audit_response(raw,mode,16384,26624)
                result.update(accepted=audit['accepted'],errors=audit['errors'],
                    exposureAssumptionsViolated=audit['exposureAssumptionsViolated'],
                    latencySeconds=timer()-start,requestSHA256=ab.digest(payload),
                    effectiveFields={k:v for k,v in payload.items() if k!='messages'})
                ab.write_new(folder/('response-%02d.json'%(index+1)),result)
                return raw
            result=ledger.execute(job,transport)
            if not result['accepted']:break
    except BaseException as error:
        ledger.closed=True;failure=ab.failure_record(error,'runtime',secret=key)
        ab.write_new(folder/'failure.json',failure)
        if not (folder/'halt.json').exists():ab.write_new(folder/'halt.json',dict(neverResume=True,code=failure['code']))
    finally:key=None
    state=budget.replay(folder);original.export_review(folder,jobs)
    receipt=dict(state='completed_stop_for_review' if state['accepted']==13 else 'stopped_no_retry',
        newAttempts=state['attempts'],newCompleted=state['accepted'],responsesReceived=received,
        combinedAttempts=12+state['attempts'],combinedCompleted=11+state['accepted'],
        credentialLoadAttempts=reads,accountQueries=0,retries=0,budget=state,failure=failure,
        parentLedgerUnchanged=True,additionalCallsAuthorized=False)
    ab.write_new(folder/'receipt.json',receipt)
    return receipt
