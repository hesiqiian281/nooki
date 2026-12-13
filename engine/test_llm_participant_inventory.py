"""Owned source strings only; inventory must never authorize or import them."""
import importlib.util
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location('owned_llm_inventory', Path(__file__).resolve().parent.parent/'scripts/llm-participant-inventory.py')
inventory = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(inventory)


class InventoryTests(unittest.TestCase):
    def inspect(self, source):return inventory.inspect_sources({'engine/core/owned.py':source.encode()})

    def test_module_alias_and_function_alias(self):
        r = self.inspect('from core import llm_service as svc\nfrom core.deepseek import chat_text as ask\nasync def f():\n await svc.chat_text([])\n await ask([])\n')
        self.assertEqual([x['target'] for x in r['references']], ['core.llm_service.chat_text','core.deepseek.chat_text'])
        self.assertEqual([x['scope'] for x in r['references']], ['f','f'])

    def test_relative_import_and_deferred_reference_are_not_counted_as_sends(self):
        r = self.inspect('from . import llm\ndef f():\n return llm.chat_tool_turn\n')
        self.assertEqual(r['references'][0]['target'], 'core.llm.chat_tool_turn')
        self.assertEqual(r['references'][0]['kind'], 'reference')

    def test_local_import_and_dynamic_caller_are_explicit(self):
        r = self.inspect('async def f():\n from core.deepseek import chat_with_history\n model_call = chat_with_history\n return await model_call([])\n')
        self.assertEqual(r['functionImports'][0]['target'], 'core.deepseek.chat_with_history')
        self.assertEqual(r['dynamicCalls'][0]['scope'], 'f')

    def test_distinct_named_httpx_clients_and_model_list_are_preserved(self):
        r = self.inspect('import httpx as h\nasync def f():\n async with h.AsyncClient() as sender:\n  await sender.post("owned")\n  await sender.get("owned")\n')
        self.assertEqual([x['method'] for x in r['transports']], ['post','get'])
        self.assertEqual(r['references'], [])

    def test_inventory_does_not_execute_top_level_source(self):
        r = self.inspect('raise RuntimeError("must not run")\nimport core.config\n')
        self.assertEqual(r['sourceErrors'], [])
        self.assertFalse(r['runtimeAuthorizationIssued']); self.assertFalse(r['globalHardLimitGuaranteed'])
        self.assertEqual(r['decision'], 'blocked')

    def test_parse_failure_is_reported_without_partial_approval(self):
        r = self.inspect('def broken(')
        self.assertEqual(r['sourceErrors'][0]['code'], 'source_unreadable')
        self.assertEqual(r['decision'], 'blocked'); self.assertFalse(r['productionReady'])

    def test_comments_and_strings_do_not_create_callers_or_disclose_values(self):
        r = self.inspect('# llm.chat_text([])\ns = "owned sentinel data"\n')
        self.assertEqual(r['references'], []); self.assertEqual(r['transports'], [])
        self.assertNotIn('owned sentinel data', str(r))
