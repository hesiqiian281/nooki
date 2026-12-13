"""Run the original repair/adjacent assertions against sealed R47, no overlays."""
from pathlib import Path
import sys
ROOT=Path(__file__).resolve().parents[1]
code=(ROOT/'scripts/check-r46-sticker-offline.py').read_text(encoding='utf-8')
code=code.replace('candidate-ph1-r46-shared-settings-dsh','candidate-ph1-r47-sticker-protocol').replace('r46-sticker-protocol-20261115','r47-sticker-trial-20261115')
old="code=code.replace('import test_r32_chat_repairs as repairs','import test_r46_sticker_protocol as repairs')"
assert code.count(old)==1
replacement="""fixture_import='''from types import ModuleType
fixture_path=ROOT/'engine/test_r46_sticker_protocol.py'
fixture_source=fixture_path.read_text(encoding='utf-8')
assert fixture_source.count('candidate-ph1-r46-shared-settings-dsh')==1
fixture_source=fixture_source.replace('candidate-ph1-r46-shared-settings-dsh','candidate-ph1-r47-sticker-protocol')
repairs=ModuleType('owned_r47_sticker_checks');repairs.__file__=str(fixture_path)
sys.modules[repairs.__name__]=repairs
exec(compile(fixture_source,str(fixture_path),'exec'),repairs.__dict__)
'''
code=code.replace('import test_r32_chat_repairs as repairs',fixture_import)"""
code=code.replace(old,replacement)
# In the reused runner this flag disables its five-source loader. All production
# imports must therefore come from this final candidate, not the prior stage.
if '--baseline' not in sys.argv:sys.argv.append('--baseline')
exec(compile(code,__file__,'exec'),globals())
