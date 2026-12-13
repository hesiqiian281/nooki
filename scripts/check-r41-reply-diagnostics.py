"""Reuse strict owned-data runner; frozen R41 or explicit isolated source overlay."""
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[1]
code=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
code=code.replace('r32-chat-repairs-20261112','r41-reply-diagnostics-20261114').replace('candidate-ph1-r32-chat-repairs','candidate-ph1-r41-default-reminder')
if '--diagnostic-candidate' in sys.argv:
    assert '--source-diagnostics' not in sys.argv
    code=code.replace('candidate-ph1-r41-default-reminder','candidate-ph1-r42-reply-diagnostics')
    code=code.replace("        if path==Path(__file__).resolve():return", "        if path==ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r41-default-reminder/bundle/win-unpacked/resources/engine/core/receipt_narration.py':return\n        if path==Path(__file__).resolve():return")
code=code.replace('import test_r32_chat_repairs as repairs','import test_r41_receipt_diagnostics as repairs')
code=code.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)','(repairs.AdapterChecks,) if "--prompt-evidence" in sys.argv else (repairs.BoundaryChecks,repairs.ReasonChecks,repairs.AdapterChecks,repairs.DetailedBoundaryChecks,repairs.DetailedAdapterChecks) if any(v in sys.argv for v in ("--source-diagnostics","--diagnostic-candidate")) else (repairs.BoundaryChecks,repairs.ReasonChecks,repairs.AdapterChecks)')
code=code.replace('repairs.ChatRepairs.app','repairs.AdapterChecks.app')
code=code.replace('suite=unittest.TestSuite()',"""if '--source-diagnostics' in sys.argv:
    import importlib.util,core
    source=ROOT/'engine/core/receipt_narration.py'
    spec=importlib.util.spec_from_file_location('core.receipt_narration',source)
    module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module
    spec.loader.exec_module(module);core.receipt_narration=module
    print('Explicit offline source overlay:',source)
suite=unittest.TestSuite()""")
exec(compile(code,__file__,'exec'),globals())
