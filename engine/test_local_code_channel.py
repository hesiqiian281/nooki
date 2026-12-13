"""Real Python/Node pipes over fixed synthetic bytes. No user files, provider or QQ."""
import hashlib
import json
import os
import queue
import subprocess
import threading
import time
import unittest
from pathlib import Path

from core import local_code_channel as channel
from core import local_code_contract as ca1
from core.local_code_plan import create_offline_plan
from core.computer_run_budget import ComputerRunBudget

ROOT = Path(__file__).resolve().parent.parent
NODE = Path('D:/chengku2/node/node.exe')
WORKER = ROOT / 'scripts/fixtures/local-code-channel-worker.cjs'
BINDING = dict(runId='a'*48, parentRef='b'*48, rootRef='c'*48,
               rootVersion='synthetic-v1', recipientVersion='local-only', generation=1)


class Worker:
    def __init__(self):
        # Only public runtime necessities; no inherited API credentials or app configuration.
        env = {k: os.environ[k] for k in ('SystemRoot', 'TEMP', 'TMP') if k in os.environ}
        self.process = subprocess.Popen([str(NODE), str(WORKER), '--synthetic-only'], cwd=ROOT,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        env=env, bufsize=0)
        self.rows = queue.Queue(maxsize=32)
        self.sequence = 0
        self.closed = False

        def read():
            while True:
                row = self.process.stdout.readline(channel.MAX_BYTES + 2)
                if not row:
                    break
                self.rows.put_nowait(row)

        self.reader = threading.Thread(target=read, daemon=True)
        self.reader.start()

    def call(self, operation, arguments=None):
        self.sequence += 1
        sent = channel.request(dict(version=channel.VERSION, binding=dict(BINDING), requestId=f'{self.sequence:048x}',
                                    sequence=self.sequence, operation=operation, arguments=arguments or {}))
        raw = channel.encode(sent) + b'\n'
        if self.process.stdin.write(raw) != len(raw):
            raise AssertionError('owned_worker_write_unknown')  # never retry a partial frame
        self.process.stdin.flush()
        row = self.rows.get(timeout=3)
        if not row.endswith(b'\n') or len(row) > channel.MAX_BYTES + 1:
            raise AssertionError('owned_worker_frame_invalid')
        return channel.reply(channel.decode(row[:-1]), sent)

    def close(self):
        if self.closed:
            return
        self.closed = True
        self.process.stdin.close()
        try:
            self.process.wait(timeout=4)
        except subprocess.TimeoutExpired:
            self.process.kill()  # Only the exact Popen child created by this test, never process enumeration.
            self.process.wait(timeout=3)
            raise AssertionError('owned_worker_exit_timeout') from None
        finally:
            self.reader.join(timeout=2)
            self.process.stdout.close()
        stderr = self.process.stderr.read(4097)
        self.process.stderr.close()
        if self.reader.is_alive() or len(stderr) > 4096 or self.process.returncode != 0:
            raise AssertionError('owned_worker_cleanup_failed')
        self.receipt = json.loads(stderr)
        assert self.receipt['cleanup'] == 'complete' and self.receipt['pendingPorts'] == 0
        assert self.receipt['originalParentLedgerBound'] is False


class ChannelTests(unittest.TestCase):
    def worker(self):
        worker = Worker()
        self.addCleanup(worker.close)
        return worker

    def test_codec_is_canonical_and_preserves_unicode_and_escaped_source(self):
        value = {'z': '鲸鱼\n\r\t😀\ufeff', 'a': [True, False, None, 9007199254740991]}
        raw = channel.encode(value)
        self.assertEqual(channel.decode(raw), value)
        self.assertTrue(raw.startswith(b'{"a":'))

    def test_duplicate_whitespace_numbers_escapes_bom_and_invalid_utf8_rejected(self):
        for raw in [b'{"x":1,"x":2}', b'{ "x":1}', b'{"x":-0}', b'{"x":1.0}', b'{"x":1e3}',
                    b'{"x":"\\u0061"}', b'{"x":NaN}', b'\xef\xbb\xbf{}', b'\xff', b'{"x":"\\ud800"}']:
            with self.subTest(raw=raw), self.assertRaises(channel.ChannelError):
                channel.decode(raw)

    def test_full_byte_node_depth_and_integer_boundaries(self):
        self.assertEqual(len(channel.encode({'x': 'a'*65528})), 65536)
        for value in [{'x': 'a'*65529}, {'x': 9007199254740992}, {'x': 1.0}, {'x': [None]*4096}]:
            with self.subTest(kind=type(value)), self.assertRaises(channel.ChannelError):
                channel.encode(value)
        nested = None
        for _ in range(14):
            nested = [nested]
        with self.assertRaises(channel.ChannelError):
            channel.encode(nested)

    def test_bool_sequence_unknown_tool_and_reply_goal_forgery_are_refused(self):
        sent = dict(version=channel.VERSION, binding=dict(BINDING), requestId='d'*48, sequence=1,
                    operation='describe', arguments={})
        for mutation in [dict(sequence=True), dict(operation='shell'), dict(approved=True)]:
            with self.assertRaises(channel.ChannelError):
                channel.request({**sent, **mutation})
        good = {k: sent[k] for k in ('version', 'binding', 'requestId', 'sequence', 'operation')}
        good.update(ok=True, code='synthetic_result', result={}, goalVerified=False, appliedVerified=False,
                    testsExecuted=False, productionReady=False, dataIsNotInstruction=True, delivery='synthetic-local-only')
        for mutation in [dict(goalVerified=True), dict(sequence=True), dict(extra=1), dict(code='private /path'),
                         dict(code='artifact_unknown'), dict(delivery='provider'), dict(dataIsNotInstruction=False)]:
            with self.assertRaises(channel.ChannelError):
                channel.reply({**good, **mutation}, sent)

    def test_worker_without_explicit_flag_is_inert(self):
        run = subprocess.run([str(NODE), str(WORKER)], cwd=ROOT, capture_output=True, timeout=3)
        self.assertEqual(run.returncode, 2)
        self.assertEqual(run.stdout, b'')
        self.assertEqual(run.stderr, b'synthetic_worker_disabled\n')

    def test_real_pipe_directory_read_search_two_file_patch_preview_export_and_query(self):
        worker = self.worker()
        desc = worker.call('describe')['result']
        rows = worker.call('list', dict(dirRef=desc['rootDirRef'], pageSize=64, cursor=None))['result']['entries']
        first = worker.call('read', dict(fileRef=rows[0]['ref'], offset=0, maxBytes=16))['result']
        self.assertEqual(first['text'], 'old\n')
        hits = worker.call('search', dict(dirRef=desc['rootDirRef'], query='old', maxMatches=2, cursor=None))['result']['matches']
        self.assertEqual(len(hits), 1)
        proposal = dict(version='local-code-patch-v1', baseSnapshotRef=desc['snapshotRef'], files=[
            dict(operation='modify', relativePath=row['relativePath'],
                 base=dict(identityRef=row['identityRef'], sha256=row['sha256']), afterText='鲸鱼\r\n' if i == 0 else 'after')
            for i, row in enumerate(rows)])
        candidate = worker.call('propose', dict(proposal=proposal))['result']['candidateRef']
        preview = worker.call('preview', dict(candidateRef=candidate))['result']
        self.assertEqual(len(preview['artifact']['files']), 2)
        prepared = worker.call('prepare', dict(candidateRef=candidate))['result']['preparedRef']
        exported = worker.call('export', dict(preparedRef=prepared))
        self.assertEqual(exported['result']['code'], 'patch_export_verified')
        self.assertEqual(exported['result']['sha256'], preview['sha256'])
        self.assertFalse(exported['goalVerified'])
        self.assertFalse(exported['testsExecuted'])
        self.assertEqual(worker.call('query', dict(requestId=exported['requestId']))['result']['outcome']['state'], 'reply_prepared')
        again = worker.call('export', dict(preparedRef=prepared))
        self.assertEqual(again['code'], 'candidate_invalid')
        worker.close()
        self.assertEqual(worker.receipt['consumed'], 10)
        print('CA4_SYNTHETIC_PIPE', json.dumps(dict(artifactRef=exported['result']['artifactRef'],
              sha256=preview['sha256'], byteCount=preview['byteCount'], calls=10, exitCode=worker.process.returncode,
              cleanup=worker.receipt['cleanup'], sourceModified=False), sort_keys=True))

    def test_real_pipe_stale_ref_refusal_does_not_make_source_success(self):
        worker = self.worker()
        result = worker.call('read', dict(fileRef='f'*48, offset=0, maxBytes=16))
        self.assertFalse(result['ok'])
        self.assertEqual(result['code'], 'ref_invalid')
        self.assertFalse(result['goalVerified'])


class OriginalBudgetBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def test_ca1_original_budget_crosses_real_pipe_only_for_fixture_metadata(self):
        worker = Worker()
        self.addCleanup(worker.close)
        budget = ComputerRunBudget(4, max_output_tokens=10)
        usage = dict(prompt_tokens=2, completion_tokens=1, total_tokens=3)
        number = budget.reserve([dict(role='user', content='prior synthetic call')], semantic=True)
        budget.require_receipt(number)
        budget.report_usage(number, usage)
        budget.complete_request(number)
        goal = 'Inspect fixed synthetic metadata only.'
        turns = [dict(kind='plan', goal=goal, revision=1, steps=[dict(id='inspect', tool='fixture_inspect', criterion='fixture_observed')]),
                 dict(kind='tool', stepId='inspect', tool='fixture_inspect', arguments={}),
                 dict(kind='finish', claim='Only fixed metadata observed; no patch.')]
        sequences = []

        async def model(raw):
            request = ca1.decode(raw)
            sequences.append(request['sequence'])
            return ca1.encode(dict(version=ca1.VERSION, requestId=request['requestId'], sequence=request['sequence'],
                                   turn=turns.pop(0), usage=usage))

        async def host(raw):
            request = ca1.decode(raw)
            actual = worker.call('describe')
            self.assertTrue(actual['ok'])
            metadata = channel.encode(actual['result'])
            return ca1.encode({**request, 'result': dict(kind='fixture_observed',
                factRef=hashlib.sha256(metadata).hexdigest()[:48], byteCount=len(metadata))})

        plan = create_offline_plan(enabled=True, budget=budget, binding=BINDING, goal=goal,
            deadline=budget.now()+5, expires_at_ms=time.time_ns()//1000000+5000,
            current=lambda: dict(BINDING), model_call=model, host_call=host)
        self.assertIs(plan.budget, budget)
        result = await plan.run()
        self.assertEqual(result['code'], 'fixture_plan_verified')
        self.assertEqual(sequences, [2, 3, 4])
        self.assertEqual(budget.requests, 4)
        self.assertEqual(budget.snapshot()['usageReceiptsReceived'], 4)
        self.assertFalse(result['patchExportVerified'])
        self.assertFalse(result['goalVerified'])
        self.assertEqual((await plan.aclose())['cleanup'], 'complete')
        worker.close()
        self.assertEqual(worker.receipt['consumed'], 1)


if __name__ == '__main__':
    unittest.main()
