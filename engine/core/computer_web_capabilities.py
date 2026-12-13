"""Static declarations, not grants. The installed engine resource is canonical."""
import hashlib
import json
from pathlib import Path


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate capability declaration")
        result[key] = value
    return result


_bytes = Path(__file__).with_suffix('.json').read_bytes()
_raw = json.loads(_bytes.decode('utf-8'), object_pairs_hook=_unique)
if (len(_bytes) > 4096 or set(_raw) != {'version', 'prepare'} or type(_raw['version']) is not int or _raw['version'] != 1
        or _raw['prepare']['name'] != 'web_prepare_site_submit' or _raw['prepare']['receiptKind'] != 'site_transaction_prepared'
        or _raw['prepare']['resultKey'] != 'sitePreparation' or not isinstance(_raw['prepare']['description'], str)
        or _raw['prepare']['contentCategory'] != 'bounded-site-preparation-status'
        or _raw['prepare']['parameters'] != {'type': 'object', 'additionalProperties': False, 'required': [], 'properties': {}}):
    raise ValueError('Invalid capability declaration')
PREPARE = _raw['prepare']
MANIFEST = {'version': _raw['version'], 'sha256': hashlib.sha256(_bytes).hexdigest()}
