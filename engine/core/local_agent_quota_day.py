"""Default-off READ-ONLY day/cutover/capacity assessment of original v2 ledgers.

No file opener, budget, permit, day index, rollover, refund, archive or sender.
Provided history is NOT proof that all managed calls/files have been included.
"""
from datetime import date,timedelta

from .local_agent_append_ledger import _Ledger,_id,_int,_canonical,MAX_BYTES,MAX_FRAME,MAX_RECORDS,MAX_ATTEMPTS
from .local_agent_crash_store import CONTRACT

MAX_DAYS=32
_POLICY={'domainId','epoch','day','limit','cutoverDay','cutoverId','initialUsed'}


class QuotaDayError(ValueError):
    pass


def contract_status():
    return dict(readOnlyDayRulesImplemented=True,runtimeAdmissionAllowed=False,productionReady=False,
        inventoryComplete=False,wholeDayAccountUsageVerified=False,antiRollbackGuaranteed=False,
        persistentDayIndexImplemented=False,automaticRolloverImplemented=False)


def _policy(value):
    if (type(value) is not dict or set(value)!=_POLICY or not _id(value['domainId']) or not _id(value['cutoverId'])
            or not _int(value['epoch'],1) or not _int(value['limit'],maximum=10**9)
            or not _int(value['initialUsed'],maximum=10**9)):
        raise ValueError()
    for key in ('day','cutoverDay'):
        if type(value[key]) is not str or date.fromisoformat(value[key]).isoformat()!=value[key]:raise ValueError()
    if value['day']<value['cutoverDay']:raise ValueError()
    return dict(value)


def _capture(ledger):
    if type(ledger) is not _Ledger or ledger._settlement is not True or ledger._version!=2:raise ValueError()
    # Same original thread/transaction. Decode original bytes, not caller claims
    # or mutable cached rows. No commit or file IO is introduced by this module.
    with ledger._transaction():
        ledger._live()
        raw,binding=ledger._data,dict(ledger._binding)
        sequence,digest,rows,_stamp=ledger._decode(raw)
        if binding['revision']!=CONTRACT:raise ValueError()
        summary=dict(day=binding['usageDay'],records=sequence,bytes=len(raw),attempts=len(rows),head=digest,
            used=binding['initialUsed']+sum(r['total'] for r in rows.values() if r['state']=='settled'),
            held=sum(r['input']+r['output'] for r in rows.values() if r['state'] not in {'cancelled','settled'}),
            unknown=any(r['state'] in {'dispatched','unknown'} for r in rows.values()))
        ledger._live()
        if ledger._data!=raw or _canonical(ledger._binding)!=_canonical(binding):raise ValueError()
        return binding,summary,tuple(rows),tuple(r['receiptId'] for r in rows.values() if r['state']=='settled'),raw


def assess_quota_day(*, enabled=False, policy=None, ledgers=(), request=None):
    if type(enabled) is not bool:raise QuotaDayError('enablement_invalid')
    if not enabled:return None
    try:
        p=_policy(policy)
        if type(ledgers) is not tuple or len(ledgers)>MAX_DAYS or len({id(g) for g in ledgers})!=len(ledgers):raise ValueError()
        if request is not None and (type(request) is not dict or set(request)!={'inputBound','outputCap'}
                or not _int(request['inputBound'],maximum=10**9) or not _int(request['outputCap'],1,32768)):raise ValueError()
        request=dict(request) if request is not None else None
    except Exception:
        raise QuotaDayError('day_policy_invalid') from None
    try:
        captures=[_capture(g) for g in ledgers]
        # Cross-source callbacks cannot silently replace an earlier captured head.
        for ledger,capture in zip(ledgers,captures):
            with ledger._transaction():
                ledger._live()
                if ledger._data!=capture[4] or _canonical(ledger._binding)!=_canonical(capture[0]):raise ValueError()
    except Exception:
        raise QuotaDayError('day_source_unproven') from None
    days={};attempts=set();receipts=set();state=None
    for binding,summary,ids,receipt_ids,_raw in captures:
        day=summary['day']
        if binding['domainId']!=p['domainId']:state=state or 'pool_mismatch'
        if binding['epoch']!=p['epoch'] or binding['configuredLimit']!=p['limit']:state=state or 'policy_transition_unproven'
        if day in days:state=state or 'duplicate_day'
        if day<p['cutoverDay'] or day>p['day']:state=state or 'day_range_mismatch'
        expected=p['initialUsed'] if day==p['cutoverDay'] else 0
        if binding['initialUsed']!=expected:state=state or 'baseline_mismatch'
        if attempts.intersection(ids):state=state or 'attempt_reused_across_days'
        if receipts.intersection(receipt_ids):state=state or 'receipt_reused_across_days'
        attempts.update(ids);receipts.update(receipt_ids);days[day]=summary
    current=days.get(p['day']);span=(date.fromisoformat(p['day'])-date.fromisoformat(p['cutoverDay'])).days+1
    if span>MAX_DAYS:state=state or 'history_archive_required'
    elif any((date.fromisoformat(p['cutoverDay'])+timedelta(days=i)).isoformat() not in days for i in range(span)):
        state=state or ('current_day_missing' if current is None else 'history_gap')
    if any(s['unknown'] for s in days.values()):state=state or 'unknown_usage'
    if any(s['held'] for day,s in days.items() if day!=p['day']):state=state or 'old_day_hold'
    remaining=None
    if state is None and current is not None:
        remaining=None if p['limit']==0 else max(0,p['limit']-current['used']-current['held'])
        if current['attempts']>=MAX_ATTEMPTS or current['records']+3>MAX_RECORDS or current['bytes']+3*(MAX_FRAME+36)>MAX_BYTES:
            state='capacity_blocked'
        elif p['limit'] and (remaining==0 or request is not None and request['inputBound']+request['outputCap']>remaining):
            state='day_exhausted'
    state=state or 'observed_candidate_ready'
    return dict(contract='quota-day-assessment-v1',state=state,day=p['day'],cutoverId=p['cutoverId'],
        scope='managed_since_explicit_cutover',initialUsedRequired=p['initialUsed'] if p['day']==p['cutoverDay'] else 0,
        observedUsed=current['used'] if current is not None else None,
        observedHeld=current['held'] if current is not None else None,
        remainingTokens=remaining if state in {'observed_candidate_ready','day_exhausted','capacity_blocked'} else None,
        days=[dict(days[d]) for d in sorted(days)],requiredFramesForOneAttempt=3,
        archiveRequirements=('preserve_day_totals','preserve_attempt_receipt_dedup','bind_original_heads',
            'resolve_unknown_and_holds','observe_original_provider_writer_exit','atomic_index_publication')
            if state in {'capacity_blocked','history_archive_required'} else (),
        runtimeAdmissionAllowed=False,productionReady=False,inventoryComplete=False,
        wholeDayAccountUsageVerified=False,antiRollbackGuaranteed=False,
        persistentDayIndexImplemented=False,automaticRolloverImplemented=False)
