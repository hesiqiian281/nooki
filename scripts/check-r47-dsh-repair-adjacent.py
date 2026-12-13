"""Original adapter/lifecycle/lease assertions, isolated filesystem fixture."""
import importlib.util
import sys
import tempfile
import types
import unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'.runtime-cache/r47-dsh-offline-repair-20261116'
source=OUT/'candidate-source/engine/core'
pkg=types.ModuleType('core');pkg.__path__=[str(source)];sys.modules['core']=pkg
own=Path(tempfile.mkdtemp(prefix='adjacent-offline-',dir=OUT));tempfile.tempdir=str(own)
# Adapter tests use only Fixture.directory; avoid importing the original full
# app fixture (which imports configuration, personas and runtime modules).
class DirectoryOnlyFixture:
    def setUp(self):
        directory=tempfile.TemporaryDirectory(dir=own);self.addCleanup(directory.cleanup);self.directory=Path(directory.name)
module=types.ModuleType('test_desktop_relation');module.Fixture=DirectoryOnlyFixture;sys.modules[module.__name__]=module
from core import dsh_live_io
import socket
def audit(event,args):
    if event in {'socket.connect','socket.bind'}:
        frame=sys._getframe(1)
        while frame and frame.f_code is not socket._fallback_socketpair.__code__:frame=frame.f_back
        address=args[1]
        if frame is not None and isinstance(address,tuple) and address[0] in {'127.0.0.1','::1'} and address[1] not in {3080,18298,55471}:return
    if event in {'socket.connect','socket.bind','subprocess.Popen','os.system'}:raise RuntimeError('offline_real_io_denied')
sys.addaudithook(audit)
def load(name):
    spec=importlib.util.spec_from_file_location(name,ROOT/'engine'/str(name+'.py'));module=importlib.util.module_from_spec(spec);sys.modules[name]=module;spec.loader.exec_module(module);return module
a=load('test_r47_dsh_runtime_adapter');l=load('test_r47_dsh_lifecycle');s=load('test_r47_dsh_service_lease')
suite=unittest.TestSuite()
for cls in [a.AdapterBoundaryChecks,l.LifecycleChecks,s.LeaseChecks]:suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(cls))
for name,value in a.AdapterStorageFailureChecks.__dict__.items():
    if name.startswith('test_') and callable(value):suite.addTest(a.AdapterStorageFailureChecks(name))
result=unittest.TextTestRunner(verbosity=2).run(suite)
print('source candidate:',source);print('owned fixture:',own);print('real service/child calls: 0; Windows asyncio stdlib socketpair only')
sys.exit(not result.wasSuccessful())
