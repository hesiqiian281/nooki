"""MR4 metadata-only result of an exact OWN MEMORY audited flow, not authority."""
from . import model_read_audit as audit
from .model_read_flow import SyntheticReadFlowForTest, create_synthetic_read_flow


def create_audited_read_flow_for_test(*, enabled=False, audit_owner=None, **options):
    if type(enabled) is not bool:
        audit.fail()
    if not enabled:
        return None
    if type(audit_owner) is not audit.MemoryReadAuditForTest:
        audit.fail()
    return create_synthetic_read_flow(enabled=True, _audit=audit_owner, **options)


def project_audited_result(flow):
    if type(flow) is not SyntheticReadFlowForTest or type(flow._audit) is not audit.MemoryReadAuditForTest or flow._audit._owner is not flow:
        audit.fail()
    # Withdraw on current-context invalidation before projecting availability.
    if flow._preview is not None:
        try:
            flow.preview_bytes()
        except ValueError:
            flow._audit.note_stop(flow.status()['code'])
    s, a = flow.status(), flow._audit.status()
    calls, reserved = s['modelCallsStarted'], s['reservation']
    attempt = 'unknown' if s['modelOutcomeUnknown'] else 'settled' if calls and s['modelClosed'] else 'started' if calls else 'reserved' if reserved is not None else 'not_started'
    live = (s['previewAvailable'] and a['phase'] == 'preview_ready' and not a['failed'] and a['stopReason'] == 'none' and not flow._closing)
    primary = 'audit_failed' if a['failed'] else 'cleanup_failed' if s['cleanup'] == 'failed' else 'cleanup_pending' if flow._closing and s['cleanup'] != 'complete' else s['code']
    closed = flow._closing and s['cleanup'] == 'complete' and a['terminalAcknowledged'] and not a['failed']
    delivery = 'live_preview' if live else 'revoked' if a['stopReason'] != 'none' or flow._closing else 'withheld'
    return audit.canonical(dict(version='mr4-synthetic-result-v1', operationCode=s['code'], primaryCode=primary,
        stopReason=a['stopReason'], attempt=dict(state=attempt, reservation=reserved, callsStarted=calls),
        usage=dict(state='observed' if s['usageObserved'] else 'missing' if calls else 'not_expected',
            totalTokensLowerBound=s['budget'].get('reportedTotalTokensLowerBound'), requestsReserved=s['budget'].get('modelRequestsReserved')),
        audit=a, resources=dict(state=s['cleanup'], modelClosed=s['modelClosed'], formatterStarted=s['previewStarted'],
            formatterExited=s['previewExited'], dataReleased=s['dataReleased'], pendingJobs=s['pendingJobs'], auditClosePending=s['auditClosePending']),
        delivery=delivery, closedMetadataVerified=bool(closed), previewSha256=s['previewSha256'], changedFiles=s['changedFiles'],
        syntheticOnly=True, resumable=False, parentBudgetBound=False, modelForwardingAllowed=False,
        durableAuditVerified=False, appliedVerified=False, testsExecuted=False, goalVerified=False, productionReady=False))
