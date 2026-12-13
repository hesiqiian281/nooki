"""Exact extension of the existing strict offline runner; no network carrier."""
from pathlib import Path
import sys
ROOT=Path(__file__).resolve().parents[1]
code=(ROOT/'scripts/check-r47-dsh-adapter-boundary.py').read_text(encoding='utf-8')
anchor="exec(compile(code,__file__,'exec'),globals())"
assert code.count(anchor)==1
code=code.replace(anchor,"""
R47_LEASE_ADMISSION=R47_LEASE_ADMISSION.replace('r47-dsh-lease-child.py','r47-dsh-http-lease-child.py')
code=code.replace('r47-dsh-adapter-boundary-20261115','r47-dsh-http-protocol-20261116')
code=code.replace('r47-dsh-lease-child.py','r47-dsh-http-lease-child.py')
old=\"'dsh_service_lease','dsh_runtime_adapter')\"
assert code.count(old)==1
code=code.replace(old,\"'dsh_service_lease','dsh_runtime_adapter','dsh_http_protocol','dsh_minimal_profile','desktop_approval')\")
old=\"selection=('adapter-storage'\"
assert code.count(old)==1
code=code.replace(old,\"selection=('wire-regression' if '--wire-regression' in sys.argv else 'http' if '--http' in sys.argv else 'profile' if '--profile' in sys.argv else 'broker' if '--broker' in sys.argv else 'adapter-storage'\")
code=code.replace(\" 'adapter':'adapter_checks.AdapterBoundaryChecks',\",\" 'http':'http_checks.HttpProtocolChecks',\\n 'profile':'http_checks.ProfileChecks',\\n 'broker':'broker_checks.DesktopApprovalBrokerTests',\\n 'wire-regression':'http_checks.WireRegressionChecks',\\n 'adapter':'adapter_checks.AdapterBoundaryChecks',\")
code=code.replace('import test_r47_dsh_record_repair as records',\"import test_r47_dsh_http_protocol as http_checks\\nimport test_desktop_approval as broker_checks\\nlease_checks.SOURCE=ROOT/'.runtime-cache/r47-dsh-http-protocol-20261116/candidate-source/engine'\\nlease_checks.CHILD=ROOT/'scripts/fixtures/r47-dsh-http-lease-child.py'\\nimport test_r47_dsh_record_repair as records\")
code=code.replace('from core import shared_dsh_tasks,r24_dsh,r24_work_history,dsh,desktop_background_tasks,dsh_runtime_adapter,dsh_service_lease',
                  'from core import shared_dsh_tasks,r24_dsh,r24_work_history,dsh,desktop_background_tasks,dsh_runtime_adapter,dsh_service_lease,dsh_http_protocol,dsh_minimal_profile,desktop_approval')
code=code.replace('dsh_runtime_adapter,dsh_service_lease,*((handler,)',
                  'dsh_runtime_adapter,dsh_service_lease,dsh_http_protocol,dsh_minimal_profile,desktop_approval,*((handler,)')
if '--capture' in sys.argv:
    code=code.replace(\" 'http':'http_checks.HttpProtocolChecks',\",\" 'http':'http_checks.CaptureChecks',\")
exec(compile(code,__file__,'exec'),globals())
""")
exec(compile(code,__file__,'exec'),globals())
