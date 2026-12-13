"""CA1 strict data boundaries, no filesystem or model clients."""
import unittest
import ast
from pathlib import Path

from core import local_code_contract as w

GOAL = 'Inspect fixture only.'


class ContractTests(unittest.TestCase):
    def test_only_approved_pure_import_edges_no_host_execution_primitives(self):
        core = Path(__file__).with_name('core')
        for name in ['local_code_contract.py', 'local_code_plan.py']:
            tree = ast.parse((core / name).read_text('utf-8'))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    self.assertTrue(all(item.name in {'json', 're', 'asyncio', 'math', 'secrets', 'time'}
                                        for item in node.names))
                if isinstance(node, ast.ImportFrom):
                    self.assertEqual(node.level, 1)
                    self.assertIn(node.module, {'computer_run_budget', None})
                    if node.module is None:
                        self.assertEqual([n.name for n in node.names], ['local_code_contract'])
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                    self.assertNotIn(node.func.id, {'open', 'exec', 'eval', '__import__', 'compile'})

    def test_strict_roundtrip_and_default_empty_catalogue(self):
        self.assertEqual(w.decode(w.encode({'a': ['中文', 1, True, None]})), {'a': ['中文', 1, True, None]})
        self.assertEqual(w.tools(), [])
        self.assertEqual([t['name'] for t in w.tools(fixture=True)], ['fixture_inspect'])
        with self.assertRaises(w.CodeProtocolError):
            w.tools(fixture=1)

    def test_duplicate_numbers_wrong_type_and_invalid_utf8(self):
        for raw in [b'{"a":1,"a":2}', b'NaN', b'1.5', b'1e30', b'Infinity', b'"\xff"', {}, 'null']:
            with self.subTest(raw=raw), self.assertRaises(w.CodeProtocolError):
                w.decode(raw)
        for value in [float('nan'), 2**60, {'surrogate': '\ud800'}, {'object': object()}]:
            with self.subTest(value=repr(value)), self.assertRaises(w.CodeProtocolError):
                w.encode(value)

    def test_payload_and_tree_limits(self):
        raw = w.encode({'text': 'a' * 4096})
        self.assertEqual(w.decode(raw, len(raw))['text'], 'a' * 4096)
        with self.assertRaises(w.CodeProtocolError):
            w.decode(raw, len(raw) - 1)
        with self.assertRaises(w.CodeProtocolError):
            w.encode([0] * 1100)
        deep = None
        for _ in range(10):
            deep = [deep]
        with self.assertRaises(w.CodeProtocolError):
            w.encode(deep)

    def test_only_fixture_tool_empty_arguments(self):
        for tool, arguments in [('code_read_chunk', {}), ('code_export_patch', {}), ('shell', {}),
                                ('fixture_inspect', {'path': '.env'})]:
            with self.subTest(tool=tool), self.assertRaises(w.CodeProtocolError):
                w.turn(dict(kind='tool', stepId='inspect', tool=tool, arguments=arguments),
                       goal=GOAL, available=('fixture_inspect',))

    def test_plan_and_finish_cannot_certify_host_goal(self):
        for value in [dict(kind='finish', claim='done', goalVerified=True),
                      dict(kind='plan', goal=GOAL, revision=True, steps=[]),
                      dict(kind='plan', goal='different', revision=1, steps=[]),
                      dict(kind='finish', claim='bad\ncontrol')]:
            with self.subTest(value=value), self.assertRaises(w.CodeProtocolError):
                w.turn(value, goal=GOAL, available=('fixture_inspect',))

    def test_text_and_clone_do_not_coerce_or_share(self):
        self.assertFalse(w.text(True, 10))
        self.assertFalse(w.text('\ud800', 10))
        self.assertFalse(w.integer(True, 10))
        original = {'items': [{'a': 1}]}
        copied = w.clone(original)
        copied['items'][0]['a'] = 2
        self.assertEqual(original['items'][0]['a'], 1)


if __name__ == '__main__':
    unittest.main()
