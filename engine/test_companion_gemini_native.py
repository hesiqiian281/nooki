"""Synthetic native response/guard checks and actual desktop lifecycle, never live."""
import copy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_native as native


def envelope(text='OWNED_OFFLINE\n\n```text\n  line\n\ttab\n```'):
    return dict(version=1, reply=text, memory=dict(intent='none', source_id='', quote='',
                text='', target_id='', question=''))


def response(text=None):
    raw = json.dumps(envelope(), ensure_ascii=False) if text is None else text
    return dict(candidates=[dict(finishReason='STOP', content=dict(role='model', parts=[
        dict(text='OWNED_FAKE_THOUGHT_NOT_VISIBLE', thought=True),
        dict(text=raw[:17]), dict(text=raw[17:])]))],
        usageMetadata=dict(promptTokenCount=100, candidatesTokenCount=20,
                           thoughtsTokenCount=7, totalTokenCount=127))


def source():
    return dict(model='deepseek-flash', temperature=1.05, max_tokens=1200, stream=False,
        thinking={'type': 'disabled'}, response_format={'type': 'json_object'},
        messages=[dict(role='system', content='OWNED_A_AND_PERSONA'),
                  dict(role='user', content='OWNED_USER')])


def approved_fake():
    # Owned in-memory data only: never loaded from an old permit or persisted as approved.
    plan = dict(planSHA256='OWNED_FAKE_NATIVE_PLAN', channel='desktop', expires_at=2000)
    review = dict(reviewed=True, inputBoundVerified=True, outputCapCoversAllBillableOutput=True,
        planSHA256=plan['planSHA256'], model=native.MODEL, endpoint=native.ENDPOINT, currency='CNY',
        expires_at=1500, maxInputTokens=1048576, inputRateMicrounitsPerMillion=1875000,
        outputRateMicrounitsPerMillion=9375000, fixedFeeMicrounitsPerRequest=0,
        evidence='OWNED_OFFLINE_ASSUMPTIONS_NOT_PROVIDER_PROOF')
    approval = dict(approved=True, planSHA256=plan['planSHA256'], channel='desktop',
        model=native.MODEL, endpoint=native.ENDPOINT, currency='CNY', expires_at=1600,
        credential=dict(environmentVariable='OWNED_OFFLINE_KEY', scope='this_plan_only', label='fake'),
        maxCostMicrounits=8000000, costReviewSHA256=ab.digest(review))
    return plan, approval, review


class NativeTests(unittest.TestCase):
    def test_source_roundtrip_roles_and_full_body(self):
        original = source()
        for n in range(4):
            value = copy.deepcopy(original)
            history = [dict(role=role, content=f'OWNED {i}\n\n  indent\n\ttab')
                       for i, role in enumerate(['user', 'assistant']*n)]
            value['messages'][1:1] = history
            before = copy.deepcopy(value)
            body = native.to_native(value)
            restored = [dict(role='system', content=body['systemInstruction']['parts'][0]['text'])] + [
                dict(role='assistant' if m['role'] == 'model' else 'user', content=m['parts'][0]['text'])
                for m in body['contents']]
            self.assertEqual(restored, value['messages'])
            self.assertEqual(value, before)
            self.assertEqual(body['generationConfig']['maxOutputTokens'], 1200)
            self.assertNotIn('thinkingConfig', body['generationConfig'])
            self.assertNotIn('safetySettings', body)
            self.assertNotIn('tools', body)

    def test_source_unexpected_fields_order_and_cap_refused(self):
        mutations = [lambda p: p.update(tools=[]), lambda p: p.update(max_tokens=1201),
            lambda p: p.update(stream=True), lambda p: p.update(temperature=1),
            lambda p: p['messages'].append(dict(role='system', content='OVERRIDE')),
            lambda p: p['messages'][-1].update(role='assistant'),
            lambda p: p['messages'][0].update(content='X'*131073)]
        for mutation in mutations:
            value = source(); mutation(value)
            with self.subTest(mutation=mutation), self.assertRaises(ab.Denied):
                native.to_native(value)

    def test_native_usage_and_visible_text_preserved(self):
        raw = response(); before = copy.deepcopy(raw)
        output = native.from_native(json.dumps(raw))
        self.assertEqual(output['content'], ''.join(p['text'] for p in raw['candidates'][0]['content']['parts'][1:]))
        self.assertEqual(json.loads(output['content']), envelope())
        self.assertEqual(output['completion_tokens'], 27)
        self.assertNotIn('THOUGHT_NOT_VISIBLE', output['content'])
        self.assertEqual(raw, before)

    def test_invalid_json_no_repair_or_partial_extract(self):
        for text in ('{"version":1,"reply":"bad\nliteral"}', 'prefix '+json.dumps(envelope()),
                     '{"version":1,"version":1}', json.dumps(dict(envelope(), extra='unallowed')),
                     json.dumps(dict(envelope(), version=2))):
            with self.subTest(text=text), self.assertRaises(ab.Denied):
                native.from_native(response(text))

    def test_truncation_block_multiple_candidates_and_unknown_parts_stop(self):
        for reason in ('MAX_TOKENS', 'SAFETY', 'OTHER', None):
            raw = response(); raw['candidates'][0]['finishReason'] = reason
            with self.subTest(reason=reason), self.assertRaises(ab.Denied): native.from_native(raw)
        mutations = [lambda r: r['candidates'].append(copy.deepcopy(r['candidates'][0])),
            lambda r: r.update(promptFeedback={'blockReason': 'SAFETY'}),
            lambda r: r['candidates'][0]['content']['parts'].append({'functionCall': {}}),
            lambda r: r['candidates'][0]['content']['parts'][1].update(thoughtSignature='UNKNOWN'),
            lambda r: r['candidates'][0]['content'].update(role='user')]
        for mutation in mutations:
            raw = response(); mutation(raw)
            with self.subTest(mutation=mutation), self.assertRaises(ab.Denied): native.from_native(raw)

    def test_usage_missing_overspent_inconsistent_and_bad_types_stop(self):
        mutations = [lambda u: u.pop('thoughtsTokenCount'), lambda u: u.update(totalTokenCount=126),
            lambda u: u.update(promptTokenCount=True), lambda u: u.update(candidatesTokenCount=-1),
            lambda u: u.update(candidatesTokenCount=1199, thoughtsTokenCount=7, totalTokenCount=1306),
            lambda u: u.update(promptTokenCount=1048577)]
        for mutation in mutations:
            raw = response(); mutation(raw['usageMetadata'])
            with self.subTest(mutation=mutation), self.assertRaises(ab.Denied): native.from_native(raw)

    def test_memory_proposal_and_none_fields_not_accepted(self):
        for key, value in (('intent', 'remember'), ('intent', 'none\n'), ('quote', 'UNREQUESTED')):
            obj = envelope(); obj['memory'][key] = value
            with self.subTest(key=key), self.assertRaises(ab.Denied):
                native.from_native(response(json.dumps(obj)))

    def test_reuses_budget_math_and_original_chat_default(self):
        plan, approval, review = approved_fake()
        policy = native.budget_policy(plan, approval, review, 1000)
        self.assertEqual(policy['ticket'], 1977330)
        self.assertEqual(policy['ticket']*4, 7909320)
        one = dict(approval, maxCostMicrounits=2000000)
        self.assertEqual(native.budget_policy(plan, one, review, 1000, max_requests=1)['ticket'], 1977330)
        with self.assertRaises(ab.Denied): native.budget_policy(plan, one, review, 1000, max_requests=2)
        with self.assertRaises(ab.Denied):
            ab.validate_approval(plan, approval, review, 1000, max_requests=4, max_output=1200)
        approval['endpoint'] = review['endpoint'] = 'https://code0.ai/v1/chat/completions'
        approval['costReviewSHA256'] = ab.digest(review)
        self.assertEqual(ab.validate_approval(plan, approval, review, 1000,
            max_requests=4, max_output=1200)['ticket'], policy['ticket'])
        with self.assertRaises(ab.Denied): native.budget_policy(plan, approval, review, 1000)

    def test_native_endpoint_policy_exact_match_no_fallback(self):
        for endpoint in (native.ENDPOINT+'?key=OWNED', native.ENDPOINT+'#x',
                         native.ENDPOINT.replace('code0.ai', 'other.invalid'),
                         native.ENDPOINT.replace('generateContent', 'streamGenerateContent'),
                         native.ENDPOINT.replace('3.8', '2.5'), 'http://code0.ai/v1/chat/completions'):
            p, a, r = approved_fake(); a['endpoint'] = r['endpoint'] = endpoint
            a['costReviewSHA256'] = ab.digest(r)
            with self.subTest(endpoint=endpoint), self.assertRaises(ab.Denied):
                ab.validate_approval(p, a, r, 1000, max_requests=4, max_output=1200,
                                     endpoint_protocol='code0-gemini-native')

    def test_budget_scope_expiry_hash_and_unverified_billing_stop(self):
        mutations = [lambda a, r: a.update(approved=False),
            lambda a, r: a.update(planSHA256='OLD_EXHAUSTED'),
            lambda a, r: a.update(expires_at=999),
            lambda a, r: a.update(maxCostMicrounits=7909319),
            lambda a, r: a.update(costReviewSHA256='wrong'),
            lambda a, r: a['credential'].update(scope='all_batches'),
            lambda a, r: r.update(outputCapCoversAllBillableOutput=False),
            lambda a, r: r.update(inputBoundVerified=False)]
        for mutation in mutations:
            p, a, r = approved_fake(); mutation(a, r)
            with self.subTest(mutation=mutation), self.assertRaises(ab.Denied):
                native.budget_policy(p, a, r, 1000)
        p, a, r = approved_fake(); r['outputCapCoversAllBillableOutput'] = False
        a['costReviewSHA256'] = ab.digest(r)
        with self.assertRaises(ab.Denied): native.budget_policy(p, a, r, 1000)

    def test_offline_gate_refuses_even_copied_grant(self):
        for kwargs in ({}, {'approved': True, 'oldPermit': 'exhausted'}):
            with self.assertRaises(ab.Denied): native.run(**kwargs)


async def verify(stage):
    """Called only after existing host clears env and redirects all private paths."""
    with (stage/'native-unit-tests.log').open('w', encoding='utf-8') as log:
        result = unittest.TextTestRunner(stream=log, verbosity=2).run(
            unittest.defaultTestLoader.loadTestsFromTestCase(NativeTests))
    ab.require(result.wasSuccessful() and not result.skipped, 'native_unit_failure_evidence_preserved')
    from test_companion_service_continuous import Chain, TURNS
    from core import memory
    from test_desktop_relation import SCOPE
    import httpx

    class NativeChain(Chain):
        async def fake_post(self, url, **kwargs):
            self.assertEqual(url, 'https://fixture.invalid/chat/completions')
            body = native.to_native(kwargs['json'])
            self.native_requests.append(copy.deepcopy(body))
            raw = response(self.queued_raw)
            if self.completed == 1:
                if self.native_failure == 'timeout':
                    self.native_responses.append(dict(transportError='OWNED_FAKE_TIMEOUT'))
                    raise TimeoutError('owned offline only')
                if self.native_failure == 'truncated': raw['candidates'][0]['finishReason'] = 'MAX_TOKENS'
                if self.native_failure == 'invalid-json': raw = response('not-json')
                if self.native_failure == 'usage': raw['usageMetadata'].pop('thoughtsTokenCount')
                if self.native_failure == 'memory':
                    obj = envelope(); obj['memory']['intent'] = 'remember'
                    raw = response(json.dumps(obj))
            self.native_responses.append(copy.deepcopy(raw))  # Save before inner validation.
            normalized = native.from_native(raw)
            # Reuse actual parent call-chain evidence collection, without its fake result.
            await super().fake_post(url, **kwargs)
            return httpx.Response(200, json=dict(choices=[dict(finish_reason=normalized['finish_reason'],
                message=dict(role='assistant', content=normalized['content']))],
                usage=dict(prompt_tokens=normalized['prompt_tokens'], completion_tokens=normalized['completion_tokens'])),
                request=httpx.Request('POST', url))

    NativeChain.setUpClass()
    runs = []
    try:
        for failure in (None, 'timeout', 'truncated', 'invalid-json', 'usage', 'memory'):
            case = NativeChain()
            try:
                case.setUp(); case.variant = 'M1'; case.native_failure = failure
                case.native_requests = []; case.native_responses = []
                await case.run_prefix()
                assert case.completed == (4 if failure is None else 1), (failure, case.stop)
                assert len(case.native_requests) == (4 if failure is None else 2)
                assert case.turns == TURNS
                assert memory.facts(SCOPE, case.state['persona']['id']) == []
                for index, (request, record) in enumerate(zip(case.native_requests, case.records)):
                    assert len(request['contents']) == index*2+1
                    incoming = request['contents'][:-1]
                    for item, saved in zip(incoming, record['historyBefore']):
                        text = item['parts'][0]['text']
                        if item['role'] == 'model': text = ab.decode(text)['reply']
                        assert text == saved['content']
                runs.append(dict(failure=failure, calls=len(case.native_requests), completed=case.completed,
                    requests=case.native_requests, responses=case.native_responses,
                    records=case.records, stop=case.stop))
            finally:
                if hasattr(case, 'native_requests'):
                    ab.write_new(stage/('native-lifecycle-'+str(failure)+'.json'), dict(
                        failure=failure, requests=case.native_requests, responses=case.native_responses,
                        records=case.records, stop=case.stop))
                case.doCleanups()
    finally:
        NativeChain.tearDownClass()
    folder = native.prepare(ROOT)
    captured = ab.read_json(folder/'first-native.request.draft.json')
    assert captured == runs[0]['requests'][0]
    ab.write_new(folder/'offline-evidence.json', dict(stage=str(stage), unitTests=result.testsRun,
        lifecycleCases=len(runs), fakeNativeCalls=sum(r['calls'] for r in runs),
        historyCounts=[0, 2, 4, 6], firstCaptureEqualsReusedMaterial=True,
        fullReplyPreserved=True, flushReloadVerified=True, realResponses=[None]*4,
        realCalls=0, credentialsRead=False, approved=False))
    print('native-materials:'+str(folder), flush=True)
    return dict(state='completed', offlineOnly=True, realCalls=0, material=str(folder),
                unitTests=result.testsRun, lifecycleCases=len(runs))
