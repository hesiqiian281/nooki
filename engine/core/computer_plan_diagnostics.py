"""Finite shared diagnostic labels only; never model content or authority."""
import json
import re
from pathlib import Path
from types import MappingProxyType

_bytes = Path(__file__).with_suffix('.json').read_bytes()
_raw = json.loads(_bytes.decode('utf-8'))
if (len(_bytes) > 8192 or set(_raw) != {'version', 'messages'} or type(_raw['version']) is not int
        or _raw['version'] != 1 or not isinstance(_raw['messages'], dict) or len(_raw['messages']) != 14
        or any(not re.fullmatch(r'web_plan_[a-z_]{1,32}', key) or not isinstance(value, str)
               or not 1 <= len(value) <= 160 for key, value in _raw['messages'].items())):
    raise ValueError('invalid plan diagnostic catalogue')
PLAN_FAILURE_MESSAGES = MappingProxyType(_raw['messages'])
PLAN_FAILURE_CODES = frozenset(PLAN_FAILURE_MESSAGES)
