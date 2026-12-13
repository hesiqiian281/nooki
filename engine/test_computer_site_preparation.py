import copy
import time
import unittest
from unittest.mock import patch

from core.computer_web_capabilities import PREPARE, MANIFEST
from core.computer_web_protocol import browser_tools, browser_task_state, validate_browser_action, validate_web_packet
from core.computer_web_service import ComputerWebContext, ComputerWebService
from core.desktop_tool_model import DesktopToolProtocolError
from core.computer_diagnostics import format_diagnostic

URL = 'https://example.com/'


def packet(tool='web_navigate', ref='a'):
    kind = {'web_navigate': 'document_loaded', 'web_observe': 'observation_available',
            'web_fill_site': 'site_field_filled', PREPARE['name']: PREPARE['receiptKind']}[tool]
    result = {'ok': True, 'tool': tool, 'generation': 1, 'url': URL, 'expiresAtMs': 5000,
              'snapshotRef': 'b' * 48 if tool == 'web_observe' else None,
              'elements': [{'ref': 1, 'kind': 'field', 'name': 'Item'}] if tool == 'web_observe' else [],
              'hostReceipt': {'version': 1, 'source': 'electron-main', 'ref': ref * 48, 'tool': tool,
                              'kind': kind, 'generation': 1, 'capturedAtMs': 1000, 'expiresAtMs': 5000}}
    if tool == 'web_fill_site':
        result['siteInput'] = {'textUnits': 5, 'networkFrozen': True, 'submitted': False, 'goalVerified': False}
    if tool == PREPARE['name']:
        result[PREPARE['resultKey']] = {'fieldCount': 1, 'formVersion': 1, 'networkFrozen': True,
                                      'prepared': True, 'submitted': False, 'goalVerified': False}
    return result


def context(submit=True):
    return ComputerWebContext(packet(), session_id='c' * 48, origin=URL[:-1], deadline=10000, revision='d' * 64,
                              site_observation=True, site_fields=True, site_input=True, site_submit=submit)


class SitePreparationTests(unittest.TestCase):
    @patch('core.computer_web_service.time.time', return_value=1)
    def test_submit_plan_catalog_reserves_final_revision_and_does_not_mutate_other_modes(self, _clock):
        h = context()
        tools = browser_task_state('提交Item').bind_plan_tools(h.tools())
        original = copy.deepcopy(tools)
        self.assertEqual([t['function']['name'] for t in h.bind_submit_tools(tools, None)], ['computer_update_plan'])
        for revision in [1, 2]:
            current = {'planRevision': revision, 'nextDecision': 'observe', 'missingInformation': []}
            bound = h.bind_submit_tools(tools, current)
            function = next(t['function'] for t in bound if t['function']['name'] == 'computer_update_plan')
            self.assertEqual(function['parameters']['properties']['nextDecision']['enum'], ['ask_user'])
            self.assertEqual(function['parameters']['properties']['missingInformation']['minItems'], 1)
        self.assertEqual(tools, original)
        self.assertEqual(context(submit=False).bind_submit_tools(tools, None), original)
        exhausted = h.bind_submit_tools(tools, {'planRevision': 3})
        self.assertNotIn('computer_update_plan', [t['function']['name'] for t in exhausted])

    @patch('core.computer_web_service.time.time', return_value=1)
    def test_submit_plan_validator_denies_progress_churn_and_premature_finish_but_keeps_real_questions(self, _clock):
        from core.computer_task_state import PlanValidationError
        h = context()
        current = {'planRevision': 1, 'nextDecision': 'observe', 'missingInformation': []}
        for decision, missing in [('observe', []), ('act', []), ('finish', []), ('ask_user', [])]:
            with self.subTest(decision=decision), self.assertRaises(PlanValidationError):
                h.validate_submit_plan({'nextDecision': decision, 'missingInformation': missing}, current)
        h.validate_submit_plan({'nextDecision': 'ask_user', 'missingInformation': ['确实缺少Notes内容']}, current)
        stale = {**current, 'nextDecision': 'ask_user', 'missingInformation': ['过时问题']}
        h.validate_submit_plan({'nextDecision': 'observe', 'missingInformation': []}, stale)
        with self.assertRaises(PlanValidationError):
            h.validate_submit_plan({'nextDecision': 'observe', 'missingInformation': []}, {**stale, 'planRevision': 2})
        h.site_prepared = True
        h.validate_submit_plan({'nextDecision': 'finish', 'missingInformation': []}, current)
        with self.assertRaises(PlanValidationError):
            h.validate_submit_plan({'nextDecision': 'finish', 'missingInformation': ['尚缺内容']}, current)

    @patch('core.computer_web_service.time.time', return_value=1)
    def test_completion_hint_requires_verified_writes_and_respects_terminal_or_question_state(self, _clock):
        h = context()
        plan = {'nextDecision': 'act', 'missingInformation': []}
        self.assertEqual(h.completion_hint(plan), '')
        h.accept('web_observe', packet('web_observe'), 1)
        h.accept('web_fill_site', packet('web_fill_site', 'e'), 1,
                 {'snapshotRef': 'b' * 48, 'ref': 1, 'text': 'Whale'})
        self.assertIn('先web_observe', h.completion_hint(plan))
        self.assertIn('不猜填', h.completion_hint({**plan, 'missingInformation': ['Item缺失']}))
        self.assertIn('不是用户任务参数缺失', h.completion_hint({**plan, 'nextDecision': 'ask_user'}))
        self.assertEqual(h.completion_reason({**plan, 'nextDecision': 'ask_user'}), 'information_pending')
        h.accept('web_observe', packet('web_observe', 'f'), 1)
        h.accept(PREPARE['name'], packet(PREPARE['name'], '1'), 1)
        self.assertIn('仅调用computer_update_plan', h.completion_hint(plan))
        self.assertEqual(h.completion_hint({**plan, 'nextDecision': 'finish'}), '')
        h.closed = True
        self.assertEqual(h.completion_hint(plan), '')
        plain = context(submit=False); plain.site_writes = 1
        self.assertEqual(plain.completion_hint(plan), '')

    def test_catalog_and_action_deny_every_non_submit_mode(self):
        for mode in [{}, {'form_draft': True}, {'search_mode': True}, {'site_observation': True},
                     {'site_observation': True, 'site_input': True}]:
            self.assertNotIn(PREPARE['name'], {row['function']['name'] for row in browser_tools(**mode)})
            with self.assertRaises(DesktopToolProtocolError):
                validate_browser_action(PREPARE['name'], {}, approved_urls=[URL], **mode)
        flags = dict(site_observation=True, site_input=True, site_submit=True, allow_prepare=True)
        self.assertEqual(validate_browser_action(PREPARE['name'], {}, approved_urls=[URL], **flags), {})
        for args in [{'url': URL}, {'body': 'x'}, {'risk': 'safe'}, {'approved': True}]:
            with self.assertRaises(DesktopToolProtocolError):
                validate_browser_action(PREPARE['name'], args, approved_urls=[URL], **flags)
        self.assertNotIn(PREPARE['name'], browser_task_state('plain').tools)

    @patch('core.computer_web_service.time.time', return_value=1)
    def test_current_verified_edit_and_observation_required_then_only_finish_is_available(self, _clock):
        h = context()
        self.assertFalse(h.can_prepare())
        with self.assertRaises(DesktopToolProtocolError): h.validate(PREPARE['name'], {})
        h.accept('web_observe', packet('web_observe'), 1)
        h.accept('web_fill_site', packet('web_fill_site', 'e'), 1, {'snapshotRef': 'b' * 48, 'ref': 1, 'text': 'Whale'})
        self.assertFalse(h.can_prepare())
        h.accept('web_observe', packet('web_observe', 'f'), 1)
        self.assertTrue(h.can_prepare()); h.validate(PREPARE['name'], {})
        self.assertIn(PREPARE['name'], {row['function']['name'] for row in h.tools()})
        h.accept(PREPARE['name'], packet(PREPARE['name'], '1'), 1)
        self.assertEqual({row['function']['name'] for row in h.tools()}, {'computer_update_plan'})
        for name in [PREPARE['name'], 'web_fill_site', 'web_observe']:
            with self.assertRaises(DesktopToolProtocolError): h.validate(name, {})
        with self.assertRaises(DesktopToolProtocolError): h.accept(PREPARE['name'], packet(PREPARE['name'], '1'), 1)

    def test_receipt_category_shape_generation_and_no_hidden_content(self):
        good = packet(PREPARE['name'])
        options = dict(origin=URL[:-1], deadline=10000, now_ms=1000, site_fields=True, site_input=True, site_submit=True)
        self.assertEqual(validate_web_packet(good, **options), good)
        for key, value in [('submitted', True), ('goalVerified', True), ('fieldCount', True), ('fieldCount', 17),
                           ('formVersion', 0), ('body', 'PRIVATE'), ('revision', 'x')]:
            bad = copy.deepcopy(good); bad['sitePreparation'][key] = value
            with self.assertRaises(DesktopToolProtocolError): validate_web_packet(bad, **options)
        with self.assertRaises(DesktopToolProtocolError): validate_web_packet(good, **{**options, 'site_submit': False})
        for captured in [True, 1001, -11000]:
            bad = copy.deepcopy(good); bad['hostReceipt']['capturedAtMs'] = captured
            with self.assertRaises(DesktopToolProtocolError): validate_web_packet(bad, **options)
        with patch('core.computer_web_service.time.time', return_value=1):
            h = context(); h.site_writes = 1; h.packet = packet('web_observe')
            with self.assertRaises(DesktopToolProtocolError): h.accept(PREPARE['name'], good, 2)

    def test_preparation_is_a_public_fact_not_business_completion(self):
        h = browser_task_state('synthetic', now_ms=lambda: 1000, site_observation=True, site_input=True, site_submit=True)
        h.update({'goal': 'synthetic', 'route': 'browser-semantic', 'planRevision': 1, 'nextDecision': 'act',
                  'missingInformation': [], 'subgoals': [{'id': 'prepare', 'title': 'Prepare only',
                    'tool': PREPARE['name'], 'successCriteria': PREPARE['receiptKind']}]})
        h.record(PREPARE['name'], packet(PREPARE['name']), 1)
        self.assertFalse(h.finish('completed')['goalVerified'])
        with self.assertRaises(DesktopToolProtocolError): h.record(PREPARE['name'], packet(PREPARE['name']), 1)
        diagnostic = format_diagnostic('c' * 48, 'tool_result', tool=PREPARE['name'], ok=True, body='PRIVATE')
        self.assertIn(PREPARE['name'], diagnostic); self.assertNotIn('PRIVATE', diagnostic)


class SiteManifestTests(unittest.IsolatedAsyncioTestCase):
    async def test_bad_or_missing_manifest_stops_before_model_or_acquire(self):
        calls = []
        service = ComputerWebService(acquire=lambda: calls.append('acquire'), release=lambda: None)
        raw = {'sessionId': 'c' * 48, 'bridgeId': 'b' * 48, 'task': 'Synthetic', 'url': URL,
               'expiresAtMs': int(time.time() * 1000) + 60000, 'maxSteps': 10, 'maxDurationSeconds': 60,
               'recipient': {}, 'initial': packet(), 'siteObservation': True, 'siteFields': True, 'siteInput': True, 'siteSubmit': True}
        for manifest in [None, {**MANIFEST, 'sha256': '0' * 64}, {**MANIFEST, 'version': True}, {**MANIFEST, 'extra': True}]:
            value = copy.deepcopy(raw)
            if manifest is not None: value['capabilityManifest'] = manifest
            with self.assertRaises(DesktopToolProtocolError): await service.start(value)
        self.assertEqual(calls, [])
