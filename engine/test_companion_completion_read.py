"""Completed-receipt counters: owned synthetic artifacts, no app/credential/network."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab
import companion_continuous_experiment as continuous


class CompletionReadTests(unittest.TestCase):
    def setUp(self):
        base = ROOT / '.runtime-cache/companion-continuous-review'
        self.temp = tempfile.TemporaryDirectory(prefix='cold-read-owned-', dir=base)
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name).resolve()
        self.assertTrue(self.folder.is_relative_to(base.resolve()))
        self.policy = dict(binding='owned-synthetic-binding-only')
        (self.folder / 'journal.jsonl').write_text('{"kind":"synthetic-only"}\n', encoding='utf-8')
        (self.folder / 'sample.json').write_text('{"fixture":"not a model output"}', encoding='utf-8')
        self.receipt = dict(binding=self.policy['binding'], attempts=2, completed=2,
            journalSHA256=continuous.sha(self.folder / 'journal.jsonl'),
            filesSHA256={'sample.json': continuous.sha(self.folder / 'sample.json')})
        self.save()

    def save(self):
        (self.folder / 'completed.json').write_text(json.dumps(self.receipt), encoding='utf-8')

    def test_normal_cold_counts_remain_integers_for_two_and_three(self):
        self.observations = []
        for count in (2, 3):
            with self.subTest(count=count):
                self.receipt.update(attempts=count, completed=count)
                self.save()
                actual = continuous.completed_read(self.folder, self.policy, expected=count)
                self.observations.append(dict(receipt=self.receipt.copy(), expectedCount=count, actual=actual))
                self.assertIs(type(actual['attempts']), int)
                self.assertIs(type(actual['completed']), int)
                self.assertEqual(actual, dict(state='completed', attempts=count, completed=count, callsThisRun=0))

    def test_wrong_counts_still_fail(self):
        for attempts, completed in ((1, 2), (2, 1), (3, 3), ('2', '2')):
            with self.subTest(attempts=attempts, completed=completed):
                self.receipt.update(attempts=attempts, completed=completed)
                self.save()
                with self.assertRaisesRegex(ab.Denied, 'completed_receipt_changed'):
                    continuous.completed_read(self.folder, self.policy, expected=2)

    def test_changed_file_hash_still_fails(self):
        (self.folder / 'sample.json').write_text('ALTERED_OWNED_FIXTURE', encoding='utf-8')
        with self.assertRaisesRegex(ab.Denied, 'completed_file_changed'):
            continuous.completed_read(self.folder, self.policy, expected=2)

    def test_changed_journal_and_binding_still_fail(self):
        for field in ('journalSHA256', 'binding'):
            with self.subTest(field=field):
                prior = self.receipt[field]
                self.receipt[field] = 'ALTERED'
                self.save()
                with self.assertRaisesRegex(ab.Denied, 'completed_receipt_changed'):
                    continuous.completed_read(self.folder, self.policy, expected=2)
                self.receipt[field] = prior

    def test_live_and_execute_cold_paths_never_read_key_or_send(self):
        context = (dict(jobIds=['owned-1', 'owned-2']), {}, {}, self.policy, [], {})
        class OwnedGateway:
            @staticmethod
            def context(*_):
                return context
        sender = Mock(side_effect=AssertionError('cold send forbidden'))
        key = Mock(side_effect=AssertionError('cold credential forbidden'))
        with patch.object(continuous, 'read_approved_credential', key), patch.object(ab, 'post_once', sender):
            live = continuous.live(ROOT, self.folder, context_reader=lambda *_: context, max_requests=2)
            execute = asyncio.run(continuous.execute(ROOT, self.folder, gateway_type=OwnedGateway,
                transport=sender, credential_reader=key))
        key.assert_not_called()
        sender.assert_not_called()
        for actual in (live, execute):
            self.assertEqual(actual, dict(state='completed', attempts=2, completed=2, callsThisRun=0))
        self.assertFalse((self.folder / 'started.json').exists())
        self.assertFalse((self.folder / 'live-attempt.json').exists())


def main():
    # Strict standalone verification; there is no application bootstrap or authorized plan.
    def guard(event, args):
        if event == 'socket.connect':
            frame = sys._getframe(1)
            while frame:
                if frame.f_code is socket.socketpair.__code__:
                    listener = frame.f_locals.get('lsock')
                    if listener is not None and listener.getsockname()[:2] == args[1][:2]:
                        return
                frame = frame.f_back
        if event in {'socket.getaddrinfo', 'socket.connect', 'socket.sendto', 'subprocess.Popen'}:
            raise RuntimeError('completion_read_verification_external_action_denied')
        if event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
            path = Path(os.fsdecode(args[0])).resolve()
            if path.name == '.env' or path.name.startswith('.env.') or path.is_relative_to(ROOT / 'engine/data'):
                raise RuntimeError('completion_read_verification_private_data_denied')
    sys.addaudithook(guard)
    stage = Path(tempfile.mkdtemp(prefix='completion-read-verify-', dir=ROOT / '.runtime-cache/companion-continuous-review'))
    cases = list(unittest.defaultTestLoader.loadTestsFromTestCase(CompletionReadTests))
    with (stage / 'test.log').open('w', encoding='utf-8') as log:
        result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
    summary = dict(tests=result.testsRun, failures=len(result.failures), errors=len(result.errors), skipped=len(result.skipped),
        exitCode=0 if result.wasSuccessful() and not result.skipped else 1, realApiCalls=0, credentialReads=0,
        applicationImported=any(n in sys.modules for n in ('core.config', 'plugins.desktop_app', 'nonebot')),
        stage=str(stage), sourceSHA256={n: hashlib.sha256((ROOT / n).read_bytes()).hexdigest() for n in (
            'engine/test_companion_completion_read.py', 'scripts/lib/companion_continuous_experiment.py')})
    (stage / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    (stage / 'observations.synthetic.json').write_text(json.dumps([v for c in cases for v in getattr(c, 'observations', [])], indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in summary.items() if k != 'sourceSHA256'}))
    return summary['exitCode']


if __name__ == '__main__':
    raise SystemExit(main())
