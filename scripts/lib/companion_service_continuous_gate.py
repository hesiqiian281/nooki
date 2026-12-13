"""This batch prepares materials only; it cannot be turned into a live sender."""
from companion_ab_experiment import Denied


def deny_live(_permit=None):
    raise Denied('offline_preparation_only_fresh_scope_and_host_required')


def review_slots(results,mapping):
    """Preserve missing turns and full content; no service/order metadata in review."""
    return [dict(chainLabel=label,turn=index+1,
        fullVisibleContent=results.get((arm,index)),observations=None)
        for arm,label in sorted(mapping.items(),key=lambda pair:pair[1]) for index in range(4)]
