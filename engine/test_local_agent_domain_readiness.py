"""Source drift/red-team checks + original OFFLINE objects; no readiness issuer."""
import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from core import local_agent_append_windows as windows
from core.local_agent_domain_budget import create_domain_owner
from core.local_agent_domain_host import create_domain_host
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal
from core.local_agent_domain_owner import create_owner_qualification
from core.llm_frozen_send import freeze_request, create_offline_frozen_sender
from test_local_agent_append_windows import FakeNative, BINDING, reserve
from test_local_agent_domain_owner import Harness

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT/"scripts/local-agent-domain-readiness.py"
SPEC = importlib.util.spec_from_file_location("offline_domain_readiness_script", SCRIPT)
readiness = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(readiness)


class SourceReadinessTests(unittest.TestCase):
    def test_prompt_subset_defaults_and_authority_flags_cannot_drift(self):
        path='engine/core/llm_deepseek_prompt.py'
        mutations=[(b'enabled=False',b'enabled=True')]+[
            ((flag+'=False').encode(),(flag+'=True').encode()) for flag in (
                'nativeTokenizerVerified','completeRecipeEquivalent','trustedInputBoundAvailable',
                'productionProfileSupported','productionReady','formalAgentConnected',
                'runtimeAuthorizationIssued','billingReceiptIssued','parentBudgetBound','httpDispatchImplemented')]
        for old,new in mutations:
            with self.subTest(old=old):
                sources=dict(self.baseline);self.assertIn(old,sources[path])
                sources[path]=sources[path].replace(old,new)
                report=self.report(sources);self.blocked(report)
                self.assertFalse(report['sourceInvariantsIntact'])

    def test_prompt_subset_cannot_be_referenced_by_ordinary_entries(self):
        for path in readiness.ENTRIES:
            for marker in (b'llm_deepseek_prompt',b'render_text_request',b'encode_diagnostic_prompt'):
                with self.subTest(path=path,marker=marker):
                    sources=dict(self.baseline)
                    sources[path]+=(b'\n# ' if path.endswith('.py') else b'\n// ')+marker+b'\n'
                    report=self.report(sources);self.blocked(report)
                    self.assertFalse(report['sourceInvariantsIntact'])

    @classmethod
    def setUpClass(cls):
        cls.baseline = {path:(ROOT/path).read_bytes() for path in readiness.FILES}

    def report(self, sources=None):
        return readiness._inspect_sources(self.baseline if sources is None else sources)

    def blocked(self, report):
        self.assertEqual(report["decision"], "blocked")
        self.assertIs(report["productionReady"], False)
        self.assertIs(report["globalHardLimitGuaranteed"], False)
        self.assertIs(report["runtimeAuthorizationIssued"], False)
        self.assertIs(report["semanticSafetyProven"], False)
        self.assertIs(report["pathsOrSettingsChanged"], False)

    def test_current_checkout_invariants_do_not_authorize_production(self):
        report = self.report(); self.blocked(report)
        self.assertTrue(report["sourceInvariantsIntact"])
        self.assertEqual(len(report["sources"]), 27)
        self.assertIn("engine/core/llm_deepseek_prompt.py", {row['path'] for row in report['sources']})
        self.assertEqual(set(report["blockers"]), set(readiness.BLOCKERS))

    def test_all_actual_factories_remain_disabled_without_touching_ports(self):
        def forbidden(*args, **kwargs):
            self.fail("disabled factory must not touch ports")
        for factory in (create_domain_owner, create_owner_qualification, open_domain_journal, create_domain_host):
            self.assertIsNone(factory(enabled=False, unavailable=forbidden))
        self.assertIsNone(initialize_owned_journal(enabled=False))
        with patch.object(windows, "_Native", side_effect=forbidden):
            self.assertIsNone(windows.open_owned_windows_ledger(enabled=False))

    def test_public_quota_source_default_and_authority_flags_cannot_drift(self):
        path='engine/core/local_agent_quota_source.py'
        for old,new in [(b'enabled=False',b'enabled=True')]+[
            ((flag+'=False').encode(),(flag+'=True').encode()) for flag in (
                'productionReady','actualAppStartupEnabled','runtimeAuthorizationIssued','nativeHumanConsentVerified',
                'productionProfileAllowed','accountGlobalCoverage','antiRollbackGuaranteed')]:
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_quota_source_cannot_be_loaded_by_ordinary_entries(self):
        for path in readiness.ENTRIES:
            for marker in (b'local_agent_quota_source',b'create_quota_source'):
                sources=dict(self.baseline);sources[path]+=(b'\n# ' if path.endswith('.py') else b'\n// ')+marker+b'\n'
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_quota_source_actual_plugin_factory_remains_off_and_private(self):
        path='engine/plugins/desktop_app.py'
        for old,new in ((b'def _create_crash_budget_source(*, enabled=False',b'def _create_crash_budget_source(*, enabled=True'),
                        (b'\n',b'\n_create_crash_budget_source(enabled=True)\n')):
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_quota_index_defaults_and_authority_flags_cannot_drift(self):
        path='engine/core/local_agent_quota_index.py'
        for old,new in [(b'enabled=False',b'enabled=True')]+[
            ((flag+'=False').encode(),(flag+'=True').encode()) for flag in (
                'automaticCalendarRolloverImplemented','runtimeAdmissionAllowed','productionReady','inventoryComplete',
                'wholeDayAccountUsageVerified','antiRollbackGuaranteed','providerExitObserved',
                'applicationCoverageComplete','formalAgentConnected')]:
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_quota_index_direct_ordinary_entries_are_drift(self):
        for path in readiness.ENTRIES:
            for marker in (b'local_agent_quota_index',b'open_quota_index'):
                sources=dict(self.baseline)
                sources[path]+=(b'\n# ' if path.endswith('.py') else b'\n// ')+marker+b'\n'
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_original_plugin_does_not_import_or_start_quota_index(self):
        path='engine/plugins/desktop_app.py'
        for marker in (b'local_agent_quota_index',b'open_quota_index'):
            sources=dict(self.baseline);sources[path]+=b'\n# '+marker+b'\n'
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_day_assessment_cannot_claim_inventory_rollover_or_runtime_authority(self):
        path='engine/core/local_agent_quota_day.py'
        for old,new in [(b'enabled=False',b'enabled=True')]+[
            ((flag+'=False').encode(),(flag+'=True').encode()) for flag in (
                'runtimeAdmissionAllowed','productionReady','inventoryComplete','wholeDayAccountUsageVerified',
                'antiRollbackGuaranteed','persistentDayIndexImplemented','automaticRolloverImplemented')]:
            with self.subTest(old=old):
                sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_day_assessment_direct_production_entry_reference_is_drift(self):
        for path in readiness.ENTRIES:
            for marker in (b'local_agent_quota_day',b'assess_quota_day'):
                with self.subTest(path=path,marker=marker):
                    sources=dict(self.baseline)
                    sources[path]+= (b'\n# ' if path.endswith('.py') else b'\n// ')+marker+b'\n'
                    report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_modified_default_is_drift_even_when_snapshot_flags_remain_false(self):
        sources = dict(self.baseline)
        path = "engine/core/local_agent_append_windows.py"
        sources[path] = sources[path].replace(b"enabled=False", b"enabled=True", 1)
        report = self.report(sources); self.blocked(report)
        self.assertFalse(report["sourceInvariantsIntact"])
        self.assertTrue(any(not check["passed"] and "default_off" in check["id"] for check in report["checks"]))

    def test_resident_host_default_or_production_flag_cannot_drift(self):
        path='engine/core/local_agent_resident_host.py'
        for old,new in ((b'enabled=False',b'enabled=True'),(b'productionReady=False',b'productionReady=True'),
                        (b'formalAgentConnected=False',b'formalAgentConnected=True')):
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_root_producer_default_or_production_flag_cannot_drift(self):
        path='engine/core/local_agent_root_tasks.py'
        for old,new in ((b'enabled=False',b'enabled=True'),(b'productionReady=False',b'productionReady=True'),
                        (b'formalAgentConnected=False',b'formalAgentConnected=True')):
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_dynamic_root_host_cannot_be_enabled_by_source_or_flag_drift(self):
        path='engine/core/local_agent_dynamic_host.py'
        for old,new in ((b'enabled=False',b'enabled=True'),(b'productionReady=False',b'productionReady=True'),
                        (b'formalAgentConnected=False',b'formalAgentConnected=True')):
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_frozen_sender_source_is_a_required_inspected_boundary(self):
        self.assertIn('engine/core/llm_frozen_send.py', readiness.FILES)
        required = {'engine/core/llm.py', 'engine/core/llm_service.py', 'engine/core/deepseek.py'}
        self.assertTrue(required <= set(readiness.ENTRIES))

    def test_frozen_factories_default_off_without_touching_body_or_ports(self):
        class ForbiddenBody:
            def __iter__(self):raise AssertionError('must not inspect disabled body')
        self.assertIsNone(freeze_request(body=ForbiddenBody()))
        self.assertIsNone(create_offline_frozen_sender(unavailable=ForbiddenBody()))

    def test_each_frozen_factory_default_drift_is_rejected(self):
        path = 'engine/core/llm_frozen_send.py'
        for factory in ('freeze_request', 'create_offline_frozen_sender'):
            for default in ('True', '0', 'None', 'bool()'):
                with self.subTest(factory=factory, default=default):
                    old = ('def '+factory+'(*, enabled=False').encode()
                    new = ('def '+factory+'(*, enabled='+default).encode()
                    sources = dict(self.baseline); self.assertIn(old, sources[path])
                    sources[path] = sources[path].replace(old,new,1)
                    report = self.report(sources); self.blocked(report)
                    self.assertFalse(report['sourceInvariantsIntact'])
                    self.assertTrue(any(not c['passed'] and factory+':default_off' in c['id'] for c in report['checks']))

    def test_frozen_snapshot_cannot_claim_supported_profile_agent_or_global_limit(self):
        path = 'engine/core/llm_frozen_send.py'
        for flag in ('productionReady', 'productionProfileSupported', 'formalAgentConnected', 'globalHardLimitGuaranteed'):
            for value in ('True','0','bool()'):
                with self.subTest(flag=flag,value=value):
                    sources = dict(self.baseline); old = (flag+'=False').encode()
                    self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,(flag+'='+value).encode(),1)
                    report=self.report(sources);self.blocked(report)
                    self.assertFalse(report['sourceInvariantsIntact'])

    def test_direct_frozen_sender_import_in_each_production_entry_is_drift(self):
        for path in readiness.ENTRIES:
            if path.endswith('.py'):
                endings = (b'\nfrom core.llm_frozen_send import create_offline_frozen_sender\n',
                    b'\nfrom . import llm_frozen_send as sender\n',
                    b"\n__import__('core.llm_frozen_send')\n")
            else:endings=(b"\nrequire('../engine/core/llm_frozen_send');\n",)
            for ending in endings:
                with self.subTest(path=path,ending=ending):
                    sources=dict(self.baseline);sources[path]+=ending
                    report=self.report(sources);self.blocked(report)
                    self.assertFalse(report['sourceInvariantsIntact'])
                    self.assertTrue(any(not c['passed'] and c['id'].startswith(path+':') for c in report['checks']))

    def test_inspector_never_imports_new_ordinary_llm_entrypoints(self):
        for path in ('engine/core/llm.py','engine/core/llm_service.py','engine/core/deepseek.py'):
            with self.subTest(path=path):
                sources=dict(self.baseline)
                self.assertIn(path,sources)
                sources[path]+=b"\nraise RuntimeError('OWNED_ENTRY_MUST_NOT_RUN')\n"
                report=self.report(sources);self.blocked(report)
                self.assertTrue(report['sourceInvariantsIntact'])
                self.assertNotIn('OWNED_ENTRY_MUST_NOT_RUN',json.dumps(report))

    def test_chat_projection_default_and_ordinary_method_reference_drift_are_blocked(self):
        path='engine/core/chat_service.py'
        changes=[(b'def _freeze_desktop_text_request(*, enabled=False',b'def _freeze_desktop_text_request(*, enabled=True'),
                 (b'        model_call = self._resolve_model_call()',b'        _freeze_desktop_text_request(enabled=True)\n        model_call = self._resolve_model_call()'),
                 (b'from dataclasses import dataclass, field',
                  b'from .llm_deepseek_text import encode_text_request\nfrom dataclasses import dataclass, field')]
        for old,new in changes:
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_chat_projection_reference_in_normal_entries_needs_review(self):
        for path in readiness.ENTRIES:
            sources=dict(self.baseline);sources[path]+=(b'\n# ' if path.endswith('.py') else b'\n// ')+b'_freeze_desktop_text_request\n'
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_deepseek_attempt_defaults_flags_and_snapshot_authority_cannot_drift(self):
        path='engine/core/llm_deepseek_attempt.py';self.assertIn(path,readiness.FILES)
        for factory in ('assess_text_input','create_offline_text_attempt'):
            sources=dict(self.baseline);old=('def '+factory+'(*, enabled=False').encode()
            self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,('def '+factory+'(*, enabled=True').encode(),1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])
        for flag in ('trustedInputBoundAvailable','productionHttpDispatchImplemented','parentBudgetBound',
                     'productionReady','formalAgentConnected','globalHardLimitGuaranteed',
                     'runtimeAuthorizationIssued','billingReceiptIssued','providerAuthenticated','billingSettled'):
            sources=dict(self.baseline);old=(flag+'=False').encode();self.assertIn(old,sources[path])
            sources[path]=sources[path].replace(old,(flag+'=True').encode())
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_deepseek_attempt_cannot_be_imported_by_ordinary_entries(self):
        for path in readiness.ENTRIES:
            for marker in (b'llm_deepseek_attempt',b'assess_text_input',b'create_offline_text_attempt'):
                sources=dict(self.baseline);sources[path]+=(b'\n# ' if path.endswith('.py') else b'\n// ')+marker+b'\n'
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_deepseek_codec_is_required_and_all_factories_remain_off(self):
        path='engine/core/llm_deepseek_text.py';self.assertIn(path,readiness.FILES)
        for factory in ('encode_text_request','decode_text_response'):
            for default in ('True','0','None','bool()'):
                sources=dict(self.baseline);old=('def '+factory+'(*, enabled=False').encode()
                self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,('def '+factory+'(*, enabled='+default).encode(),1)
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_deepseek_data_codec_cannot_claim_http_or_meter_authority(self):
        path='engine/core/llm_deepseek_text.py'
        for flag in ('httpDispatchImplemented','trustedInputBoundAvailable','productionProfileSupported','productionReady',
                     'formalAgentConnected','globalHardLimitGuaranteed','runtimeAuthorizationIssued','billingReceiptIssued'):
            for value in ('True','0','bool()'):
                sources=dict(self.baseline);old=(flag+'=False').encode();self.assertIn(old,sources[path])
                sources[path]=sources[path].replace(old,(flag+'='+value).encode(),1)
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_new_codec_direct_production_reference_requires_review(self):
        for path in readiness.ENTRIES:
            sources=dict(self.baseline)
            sources[path]+=(b'\nfrom core.llm_deepseek_text import encode_text_request\n' if path.endswith('.py')
                else b"\nrequire('../engine/core/llm_deepseek_text');\n")
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_crash_store_default_and_weak_flags_cannot_drift_into_strong_authority(self):
        path='engine/core/local_agent_crash_store.py';self.assertIn(path,readiness.FILES)
        mutations=[(b'def open_crash_store(*, enabled=False',b'def open_crash_store(*, enabled=True')]
        mutations += [((flag+'=False').encode(),(flag+'=True').encode()) for flag in
            ('antiRollbackGuaranteed','strongProfileSupported','productionReady','applicationCoverageComplete',
             'accountGlobalCoverage','formalAgentConnected')]
        for old,new in mutations:
            sources=dict(self.baseline);self.assertIn(old,sources[path]);sources[path]=sources[path].replace(old,new,1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_crash_store_direct_reference_in_each_production_entry_is_drift(self):
        for path in readiness.ENTRIES:
            sources=dict(self.baseline)
            sources[path]+=(b'\nfrom core.local_agent_crash_store import open_crash_store\n' if path.endswith('.py')
                else b"\nrequire('../engine/core/local_agent_crash_store');\n")
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_crash_backend_core_and_private_app_factory_stay_disabled(self):
        for path,factory in [('engine/core/local_agent_crash_backend.py','create_crash_backend'),
                             ('engine/plugins/desktop_app.py','_create_crash_budget_backend'),
                             ('engine/plugins/desktop_app.py','_start_crash_budget_backend')]:
            for value in ('True','0','None','bool()'):
                sources=dict(self.baseline);old=('def '+factory+'(*, enabled=False').encode();self.assertIn(old,sources[path])
                sources[path]=sources[path].replace(old,('def '+factory+'(*, enabled='+value).encode(),1)
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_crash_backend_flags_cannot_claim_actual_app_or_strong_profile(self):
        path='engine/core/local_agent_crash_backend.py'
        for flag in ('productionReady','formalAgentConnected','actualAppStartupEnabled','trustedRealInputBoundAvailable',
                     'applicationCoverageComplete','antiRollbackGuaranteed','strongProfileSupported'):
            sources=dict(self.baseline);old=(flag+'=False').encode();self.assertIn(old,sources[path])
            sources[path]=sources[path].replace(old,(flag+'=True').encode(),1)
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_crash_backend_reference_in_normal_entry_or_app_startup_is_drift(self):
        for path in readiness.ENTRIES:
            endings=(b'\nfrom core.local_agent_crash_backend import create_crash_backend\n',
                     b'\nfrom plugins.desktop_app import _start_crash_budget_backend\n') if path.endswith('.py') else (
                         b"\nrequire('../engine/core/local_agent_crash_backend');\n",b'\n_start_crash_budget_backend();\n')
            for ending in endings:
                sources=dict(self.baseline);sources[path]+=ending
                report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])
        path='engine/plugins/desktop_app.py'
        for ending in (b'\n_create_crash_budget_backend(enabled=True)\n',b'\n_start_crash_budget_backend(enabled=True)\n',
                       b'\nfrom core.local_agent_crash_backend import create_crash_backend\n',
                       b'\nf = _create_crash_budget_backend\n'):
            sources=dict(self.baseline);sources[path]+=ending
            report=self.report(sources);self.blocked(report);self.assertFalse(report['sourceInvariantsIntact'])

    def test_dynamic_or_integer_default_is_not_literal_false(self):
        for value in (b"0", b"False or True", b"bool()", b"None"):
            sources = dict(self.baseline); path = "engine/core/local_agent_domain_owner.py"
            sources[path] = sources[path].replace(b"enabled=False", b"enabled="+value, 1)
            self.assertFalse(self.report(sources)["sourceInvariantsIntact"])

    def test_flag_true_integer_and_dynamic_all_rejected(self):
        for value in (b"True", b"0", b"False if False else True", b"bool()"):
            sources = dict(self.baseline); path = "engine/core/local_agent_append_windows.py"
            sources[path] = sources[path].replace(b"coldRecovery=False", b"coldRecovery="+value, 1)
            report = self.report(sources); self.blocked(report)
            self.assertFalse(report["sourceInvariantsIntact"])

    def test_dict_unpack_cannot_override_false_flags(self):
        sources = dict(self.baseline); path = "engine/core/local_agent_append_windows.py"
        sources[path] = sources[path].replace(b"globalHardLimitGuaranteed=False)",
            b"globalHardLimitGuaranteed=False, **{\"productionReady\":True})", 1)
        self.assertFalse(self.report(sources)["sourceInvariantsIntact"])

    def test_literal_dict_duplicate_and_unpack_not_accepted(self):
        for value in ("{'ready':False,'ready':True}", "{'ready':False, **extra}", "dict(ready=False, **extra)"):
            tree = readiness.ast.parse("def snapshot():\n return "+value)
            self.assertFalse(readiness._false_returns(readiness._member(tree, "snapshot"), ("ready",)))

    def test_second_return_cannot_hide_ready_path(self):
        sources = dict(self.baseline); path = "engine/core/local_agent_append_windows.py"
        sources[path] = sources[path].replace(b"    def snapshot(self):", b"    def snapshot(self):\n        if self._closed:\n            return dict(productionReady=True)", 1)
        self.assertFalse(self.report(sources)["sourceInvariantsIntact"])

    def test_renamed_or_duplicate_factory_requires_review(self):
        for ending in (b"\ndef open_owned_windows_ledger(*, enabled=False): pass\n",):
            sources = dict(self.baseline); path = "engine/core/local_agent_append_windows.py"
            sources[path] += ending
            self.assertFalse(self.report(sources)["sourceInvariantsIntact"])
        sources = dict(self.baseline)
        sources[path] = sources[path].replace(b"def open_owned_windows_ledger", b"def other_factory", 1)
        self.assertFalse(self.report(sources)["sourceInvariantsIntact"])

    def test_direct_production_import_marker_requires_review(self):
        for path in readiness.ENTRIES:
            sources = dict(self.baseline)
            sources[path] += b"\n# local_agent_append_windows\n" if path.endswith('.py') else b"\n// local_agent_append_windows\n"
            report = self.report(sources); self.blocked(report)
            self.assertFalse(report["sourceInvariantsIntact"])

    def test_invalid_source_does_not_leak_exception_or_content(self):
        for data in (b"PRIVATE_RAW = (", b"\xffPRIVATE_RAW", b"", b"x"*(1024*1024+1), "PRIVATE_RAW"):
            sources = dict(self.baseline); sources[readiness.FILES[0]] = data
            report = self.report(sources); self.blocked(report)
            self.assertFalse(report["sourceInvariantsIntact"])
            self.assertNotIn("PRIVATE_RAW", json.dumps(report))

    def test_missing_extra_or_serialized_sources_are_not_evidence(self):
        sources = dict(self.baseline); sources.pop(readiness.FILES[0])
        self.assertFalse(self.report(sources)["sourceInvariantsIntact"])
        sources = self.baseline | {".env":b"PRIVATE_RAW"}
        self.assertFalse(self.report(sources)["sourceInvariantsIntact"])
        self.assertFalse(readiness._inspect_sources(json.dumps({"productionReady":True}))["sourceInvariantsIntact"])

    def test_report_copy_and_claims_do_not_mint_capability(self):
        report = copy.deepcopy(self.report())
        report.update(productionReady=True, globalHardLimitGuaranteed=True, decision="approved")
        self.assertTrue(report["productionReady"])
        self.blocked(self.report())  # inspector never accepts a report as authorization input
        with self.assertRaises(TypeError):
            readiness._inspect_sources(self.baseline, productionReady=True)
        self.assertEqual(set(self.report()), set(report))

    def test_source_inspection_does_not_execute_application(self):
        sources = dict(self.baseline)
        sources["engine/bot.py"] += b"\nraise RuntimeError('PRIVATE_EXECUTION_SENTINEL')\n"
        report = self.report(sources); self.blocked(report)
        self.assertTrue(report["sourceInvariantsIntact"])
        self.assertNotIn("PRIVATE_EXECUTION_SENTINEL", json.dumps(report))
        # Intact means syntax/selected source boundaries, NOT semantic safety.

    def test_cli_blocked_exit_and_ci_invariants_exit_are_distinct(self):
        for arguments, exit_code in (([], 2), (["--check-invariants"], 0)):
            run = subprocess.run([sys.executable, str(SCRIPT), *arguments], cwd=ROOT,
                capture_output=True, text=True, encoding="utf-8", timeout=10)
            self.assertEqual(run.returncode, exit_code, run.stderr[:200])
            report = json.loads(run.stdout); self.blocked(report)
            self.assertTrue(report["sourceInvariantsIntact"])

    def test_cli_has_no_approval_recovery_or_user_root_option(self):
        for option in ("--enable", "--approved", "--recover", "--root"):
            run = subprocess.run([sys.executable, str(SCRIPT), option], cwd=ROOT,
                capture_output=True, text=True, encoding="utf-8", timeout=10)
            self.assertNotEqual(run.returncode, 0)
            self.assertEqual(run.stdout, "")

    def test_full_gate_includes_invariants_check_not_production_enable(self):
        text = (ROOT/"scripts/check-all.ps1").read_text(encoding="ascii")
        self.assertIn('"scripts/local-agent-domain-readiness.py", "--check-invariants"', text)
        self.assertNotIn('"scripts/local-agent-domain-readiness.py", "--enable"', text)


class IndependentEvidenceCompositionTests(unittest.TestCase):
    def test_offline_qualified_original_owner_plus_native_contract_is_still_not_production(self):
        # Original qualification and original budget, but SYNTHETIC trusted sources.
        harness = Harness(); client = harness.qualify()
        self.assertEqual(client.check()["code"], "owner_qualified_offline")
        self.assertFalse(client.check()["productionReady"])
        native = FakeNative()
        with patch.dict(windows._CLAIMS, {}, clear=True), patch.object(windows, "_Native", return_value=native):
            session = windows.open_owned_windows_ledger(enabled=True, host_path=r"D:\owned", file_id="a"*48,
                binding=BINDING, owner=harness.owner, boot=harness.boot,
                owner_current=lambda owner, boot:owner is harness.owner and boot is harness.boot)
            try:
                ledger = session.ledger(); ticket = reserve(ledger)
                self.assertEqual(ledger.dispatch(ticket)["code"], "intent_recorded")
                recovered = session.recover(ledger)
                self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
                self.assertTrue(recovered.snapshot()["usageUnknown"])
                self.assertFalse(session.snapshot()["durableContinuity"])
                self.assertFalse(readiness.inspect_checkout()["productionReady"])
                self.assertEqual(harness.budget.requests, 0)  # metadata intent did not call provider
            finally:
                self.assertTrue(session.close())

    def test_parent_cancellation_does_not_turn_independent_file_head_into_new_authority(self):
        harness = Harness(); client = harness.qualify(); harness.parent_value["active"] = False
        with self.assertRaises(ValueError):
            client.check()
        # Even if other independently passing components remain healthy, no issuer exists.
        report = readiness.inspect_checkout()
        self.assertTrue(report["sourceInvariantsIntact"])
        self.assertFalse(report["runtimeAuthorizationIssued"])

    def test_existing_windows_late_link_counterexample_remains_in_suite(self):
        tree = readiness.ast.parse((ROOT/"engine/test_local_agent_append_windows.py").read_text(encoding="utf-8"))
        self.assertIsNotNone(readiness._member(tree,
            "OwnedWindowsTests.test_hardlink_between_last_guard_and_write_is_unresolved_counterexample"))
        self.assertIsNotNone(readiness._member(tree,
            "CandidateTests.test_fake_new_owner_is_not_global_domain_uniqueness_counterexample"))


if __name__ == "__main__":
    unittest.main()
