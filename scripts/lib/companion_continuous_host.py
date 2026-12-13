"""Isolated real desktop lifecycle; reuse reviewed fixture setup, not fixture replies."""
import copy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys

import httpx

import companion_ab_experiment as ab


async def run_host(gateway):
    # Imported only after approval validation, environment isolation and audit installation.
    from test_companion_continuous import ContinuousDesktopTests
    from test_desktop_relation import A, SCOPE, Request
    from core import chatlog, desktop_relation, memory

    class Environment(ContinuousDesktopTests):
        def runTest(self):
            pass

    Environment.setUpClass()
    env = Environment()
    records = []
    try:
        env.setUp()
        gateway.restore_environment(env)
        env.make_raw = lambda *_: (_ for _ in ()).throw(AssertionError('fixture reply prohibited'))
        def clock_context(*_):
            gateway.current_clock_text = datetime.now(timezone(timedelta(hours=8))).isoformat() + '（隔离实测时钟）'
            return gateway.current_clock_text
        env.app.clock.context.side_effect = clock_context
        async def bridge(url, **kwargs):
            frame, options = sys._getframe(), None
            frames = []
            while frame:
                filename = Path(frame.f_code.co_filename).name
                if filename in {'desktop_app.py', 'chat_service.py', 'llm.py'}:
                    frames.append(dict(file=filename, function=frame.f_code.co_name))
                if filename == 'llm.py' and frame.f_code.co_name == '_post':
                    kw = frame.f_locals['kw']
                    options = dict(retry_limit=kw.get('retry_limit'),
                                   naturalMemoryPolicyPresent=kw.get('natural_memory_policy') is not None)
                frame = frame.f_back
            gateway.observation = dict(endpoint=url, frames=frames, taskBoundaryEntry=copy.deepcopy(env.entry.get()),
                                      transport=options)
            ab.require((env.entry.get() or {}).get('handler') == '_send_chat'
                and {'generate', 'chat_with_history', '_post'} <= {v['function'] for v in frames},
                'continuous_actual_route_missing')
            # The reused host never receives the real key; its HTTP authentication stays fixture-only.
            result = gateway.send(url, copy.deepcopy(kwargs['json']), options)
            return httpx.Response(200, json={'choices': [{'finish_reason': result['finish_reason'],
                'message': {'role': 'assistant', 'content': result['content']}}],
                'usage': {'prompt_tokens': result['prompt_tokens'], 'completion_tokens': result['completion_tokens'],
                          'total_tokens': result['prompt_tokens'] + result['completion_tokens']}},
                request=httpx.Request('POST', 'https://fixture.invalid/chat/completions'))
        env.http.post.side_effect = bridge
        for index, turn in enumerate(gateway.turns):
            before = env.history()
            gateway.begin_turn(index, before)
            state_before = copy.deepcopy(desktop_relation.snapshot(desktop_relation.capture(SCOPE), 'hybrid'))
            body = dict(persona_id=A, mode='hybrid', text=turn['userText'], request_id=gateway.plan['id'] + '-' + turn['id'])
            result = await env.app._send_chat(Request(body))
            host = result if isinstance(result, dict) else json.loads(result.body)
            record = dict(turnId=turn['id'], body=body, historyBefore=before, historyAfter=env.history(),
                hostResult=copy.deepcopy(host), stateBefore=state_before,
                stateAfter=copy.deepcopy(desktop_relation.snapshot(desktop_relation.capture(SCOPE), 'hybrid')),
                route=copy.deepcopy(gateway.observation),
                preparation=copy.deepcopy(env.preparations[-1]) if env.preparations else None)
            records.append(record)
            ab.write_new(gateway.folder / ('host-observation-' + turn['id'] + '.json'), record)
            ab.require(gateway.stopped is None, 'continuous_gateway_stopped_no_retry')
            chatlog.flush()
            chatlog.reload()
            ab.require(env.history() == record['historyAfter'], 'continuous_disk_reload_mismatch')
            env.mutate.assert_not_called()
            env.bot.call_api.assert_not_awaited()
            ab.require(memory.facts(SCOPE, A) == [], 'continuous_memory_changed')
            gateway.commit_turn(record)
        return records
    finally:
        env.doCleanups()
        Environment.tearDownClass()
