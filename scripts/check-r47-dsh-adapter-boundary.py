"""Extend only exact selectors/admissions of the P1/P2 strict offline runner."""
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
R47_LEASE_ADMISSION="""    if event=='subprocess.Popen' and R47_LEASE_CHILD_CALLER is not None:
        executable,argv,cwd,environment=args
        frame=sys._getframe(1)
        while frame and frame.f_code is not R47_LEASE_CHILD_CALLER:frame=frame.f_back
        fixture=frame.f_locals.get('self') if frame is not None else None
        owner=frame.f_locals.get('owner') if frame is not None else None
        expected=([sys.executable,'-I','-B',str(ROOT/'scripts/fixtures/r47-dsh-lease-child.py'),str(R47_SOURCE),
                   str(fixture.directory),'http://127.0.0.1:54321',owner,'birth-'+owner,'hold']
                  if fixture is not None and owner in {'child-a','child-b','child-crash'} else None)
        same=expected is not None and (argv==expected or type(argv)is str and argv==subprocess.list2cmdline(expected))
        if (same and R47_LEASE_CHILD_ADMISSIONS<3 and Path(expected[5]).resolve().is_relative_to(OWN)
                and Path(cwd).resolve()==Path(expected[5]).resolve()
                and (executable is None and os.name=='nt' or isinstance(executable,(str,os.PathLike))
                     and Path(executable).resolve()==Path(sys.executable).resolve())
                and type(environment)is dict
                and set(environment)<={'SystemRoot','WINDIR','PATH','HOME','USERPROFILE','TEMP','TMP','PYTHONDONTWRITEBYTECODE'}
                and all(environment.get(k)==str(fixture.directory) for k in ('HOME','USERPROFILE','TEMP','TMP'))
                and environment.get('PYTHONDONTWRITEBYTECODE')=='1'):
            R47_LEASE_CHILD_ADMISSIONS+=1
            return
        raise RuntimeError('only_exact_owned_lease_fixture_child_allowed')
"""
code=(ROOT/'scripts/check-r47-dsh-records-managed.py').read_text(encoding='utf-8')
code=code.replace('r47-dsh-records-managed-20261115','r47-dsh-adapter-boundary-20261115')
old="modules=('shared_dsh_tasks','r24_dsh','r24_work_history','dsh_lifecycle','dsh','desktop_background_tasks')"
assert code.count(old)==1
code=code.replace(old,old[:-1]+",'dsh_service_lease','dsh_runtime_adapter')")
old="selection=('baseline' if baseline else 'records' if '--records' in sys.argv else"
assert code.count(old)==1
code=code.replace(old,"selection=('adapter-storage' if '--adapter-storage' in sys.argv else 'wire' if '--wire' in sys.argv else 'adapter' if '--adapter' in sys.argv else 'lease' if '--lease' in sys.argv else 'lease-process' if '--lease-process' in sys.argv else 'integration' if '--integration' in sys.argv else 'baseline' if baseline else 'records' if '--records' in sys.argv else")
code=code.replace(" 'records':'records.HistoryRecordChecks,records.FinishHistoryChecks',", """ 'records':'records.HistoryRecordChecks,records.FinishHistoryChecks',
 'adapter':'adapter_checks.AdapterBoundaryChecks',
 'adapter-storage':'adapter_checks.AdapterStorageFailureChecks',
 'wire':'adapter_integration.WireBoundaryChecks',
 'lease':'lease_checks.LeaseChecks',
 'lease-process':'lease_checks.LeaseProcessChecks',
 'integration':'adapter_integration.AdapterIntegrationChecks',""")
anchor="import test_r47_dsh_record_repair as records"
assert code.count(anchor)==1
code=code.replace(anchor,"""import test_r47_dsh_runtime_adapter as adapter_checks
import test_r47_dsh_service_lease as lease_checks
import test_r47_dsh_adapter_integration as adapter_integration
R47_LEASE_CHILD_CALLER=lease_checks.LeaseProcessChecks._spawn.__code__
"""+anchor)
anchor="        code=code.replace('r32-chat-repairs-20261112','r47-dsh-adapter-boundary-20261115')"
assert code.count(anchor)==1
code=code.replace(anchor,anchor+"""
        code=code.replace('CHILD_PROGRAM=None','R47_LEASE_CHILD_CALLER=None\\nR47_LEASE_CHILD_ADMISSIONS=0\\nCHILD_PROGRAM=None',1)
        code=code.replace('    global CHILD_ADMISSIONS','    global CHILD_ADMISSIONS,R47_LEASE_CHILD_ADMISSIONS')
        code=code.replace(\"    if event=='subprocess.Popen':\",R47_LEASE_ADMISSION+\"    if event=='subprocess.Popen':\",1)
        code=code.replace('        if path==Path(__file__).resolve():return', '        if path==ROOT/\"scripts/fixtures/r47-dsh-lease-child.py\":return\\n        if path==Path(__file__).resolve():return',1)
        code=code.replace(\"print('exact owned fixture children:',CHILD_ADMISSIONS)\",\"print('exact owned fixture children:',CHILD_ADMISSIONS)\\nprint('exact lease fixture children:',R47_LEASE_CHILD_ADMISSIONS)\")
""")
old='from core import shared_dsh_tasks,r24_dsh,r24_work_history,dsh,desktop_background_tasks'
assert code.count(old)==1
code=code.replace(old,old+',dsh_runtime_adapter,dsh_service_lease')
old='actual_modules=(r26_capability_host,shared_dsh_tasks,r24_dsh,r24_work_history,dsh,desktop_background_tasks,'
assert code.count(old)==1
code=code.replace(old,old+'dsh_runtime_adapter,dsh_service_lease,')
exec(compile(code,__file__,'exec'),globals())
