"""W4/W5 scope on the existing continuous host, one-shot meter and transport."""
import copy
import json
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_continuous_experiment as continuous

MODEL, ENDPOINT = continuous.MODEL, continuous.ENDPOINT
TURNS = ('W4', 'W5')
LIMITS = dict(maxRequests=2, maxOutputTokens=1200, maxTotalOutputTokens=2400, maxPayloadBytes=131072, retries=0)
ENV_NAME = 'COMPANION_FOLLOWUP_BATCH_KEY'
MATERIAL = '.runtime-cache/companion-continuous-review/w4-w5-from-real-prefix-20261108'
MANIFEST_SHA = '2e0b08602af6af1975fd385bc4c79a005f85e3af282f49795dd1b954e7fe972e'
ORIGIN = '.runtime-cache/companion-ab-experiment/continuous-593a7fe98ebf45e7a8dd857950d6e29a'


def inputs(root):
    root = Path(root)
    folder = root / MATERIAL
    ab.require(continuous.sha(folder / 'manifest.json') == MANIFEST_SHA, 'followup_frozen_manifest_changed')
    manifest = ab.read_json(folder / 'manifest.json')['filesSHA256']
    names = ('start.messages.json', 'start.state.visible.json', 'user-turns.pending.json',
             'W4.request.synthetic.json', 'W4.capture.summary.json', 'preparation-context.json')
    values, hashes = {}, {}
    for name in names:
        rel = 'runtime-inputs/' + name
        path = ab.contained(root, folder / rel)
        ab.require(continuous.sha(path) == manifest[rel], 'followup_frozen_input_changed')
        values[name] = ab.read_json(path)
        hashes[path.relative_to(root).as_posix()] = manifest[rel]
    hashes[(folder / 'manifest.json').relative_to(root).as_posix()] = MANIFEST_SHA
    summary = values['W4.capture.summary.json']
    origin = root / ORIGIN
    ab.require(continuous.sha(origin / 'completed.json') == summary['originCompletedFileSHA256'], 'followup_origin_changed')
    completed = ab.read_json(origin / 'completed.json')
    for name, expected in dict(completed['filesSHA256'], **{'journal.jsonl': completed['journalSHA256']}).items():
        path = ab.contained(origin, origin / name)
        ab.require(continuous.sha(path) == expected, 'followup_origin_file_changed')
        hashes[path.relative_to(root).as_posix()] = expected
    hashes[(origin / 'completed.json').relative_to(root).as_posix()] = summary['originCompletedFileSHA256']
    original_state = continuous.inputs(root)[1]
    chain = ab.read_json(root / continuous.MATERIAL / 'runtime-inputs/chains.json')['chains']
    original_turns = next(c for c in chain if c['id'] == 'work-dedupe')['userTurns'][3:]
    turns = values['user-turns.pending.json']
    ab.require(turns == original_turns and tuple(t['id'] for t in turns) == TURNS
               and all(t['assistantReply'] is None for t in turns), 'followup_user_scope_changed')
    for name, h in continuous.INPUT_HASHES.items():
        hashes[continuous.MATERIAL + '/' + name] = h
    last = ab.read_json(origin / 'turn-W3.json')
    ab.require(last['historyAfter'] == values['start.messages.json']
               and last['stateAfter'] == values['start.state.visible.json'], 'followup_start_changed')
    state = dict(original_state, followupStartRows=values['start.messages.json'],
                 followupVisibleState=values['start.state.visible.json'])
    return turns, state, hashes, values


def source_hashes(root):
    values = continuous.source_hashes(root)
    for name in ('scripts/lib/companion_followup_experiment.py', 'engine/test_companion_followup.py',
                 'engine/test_companion_followup_entry.py'):
        values[name] = continuous.sha(Path(root) / name)
    return values


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    turns, _state, material_hashes, _values = inputs(root)
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    folder = ab.contained(storage, storage / ('followup-' + uuid.uuid4().hex))
    plan = dict(schema='companion-followup-w4-w5-v1', id=folder.name, channel='desktop',
        directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp + 86400,
        jobIds=list(TURNS), limits=copy.deepcopy(LIMITS), policy='A-production-only',
        model=MODEL, endpoint=ENDPOINT, thinking={'type': 'disabled'}, temperature=1.05,
        response_format={'type': 'json_object'}, dynamicHistory=True, stopOnAnyNonStop=True,
        materialSHA256=material_hashes, userTurnsSHA256=ab.digest(turns), sourceSHA256=source_hashes(root),
        credentialLoaderSHA256=continuous.sha(root / continuous.shared.LOADER), origin=ORIGIN)
    plan['planSHA256'] = ab.digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    proposal = dict(approved=False, currency='CNY', maxCostMicrounits=5000000, maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000, outputRateMicrounitsPerMillion=8000000,
        reservationMicrounitsPerRequest=2106752, reservationTotalMicrounits=4213504,
        checkedDate='2026-11-08', source='https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
        credentialScope='Existing credential proposed only for these two synthetic requests; fresh approval required.')
    for name, value in {'plan.json': plan, 'approval.json': dict(approved=False, planSHA256=plan['planSHA256']),
        'cost-review.json': dict(reviewed=False, planSHA256=plan['planSHA256']), 'cost-proposal.json': proposal,
        'user-turns.synthetic.json': turns}.items():
        ab.write_new(folder / name, value)
    return folder, plan


def context(root, folder, now=None):
    root, folder = Path(root), ab.contained(root, folder)
    now = time.time() if now is None else now
    plan = ab.read_json(folder / 'plan.json')
    ab.require(plan.get('schema') == 'companion-followup-w4-w5-v1'
        and re.fullmatch(r'followup-[0-9a-f]{32}', plan.get('id', '')) and plan['id'] == folder.name
        and plan.get('directory') == folder.relative_to(root).as_posix(), 'followup_identity_invalid')
    ab.require(plan.get('planSHA256') == ab.digest({k: v for k, v in plan.items() if k != 'planSHA256'}), 'followup_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'followup_time_invalid')
    ab.require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'followup_expired')
    ab.require(plan.get('jobIds') == list(TURNS) and plan.get('limits') == LIMITS
        and plan.get('channel') == 'desktop' and plan.get('policy') == 'A-production-only'
        and plan.get('model') == MODEL and plan.get('endpoint') == ENDPOINT
        and plan.get('thinking') == {'type': 'disabled'} and plan.get('temperature') == 1.05
        and plan.get('response_format') == {'type': 'json_object'} and plan.get('dynamicHistory') is True
        and plan.get('stopOnAnyNonStop') is True and plan.get('origin') == ORIGIN, 'followup_scope_changed')
    approval, review = (ab.read_json(folder / n) for n in ('approval.json', 'cost-review.json'))
    policy = ab.validate_approval(plan, approval, review, now, max_requests=2, max_output=1200)
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT and approval['currency'] == 'CNY'
        and policy['ceiling'] <= 5000000 and approval['credential']['environmentVariable'] == ENV_NAME,
        'followup_approval_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
        and review['outputRateMicrounitsPerMillion'] == 8000000 and review['fixedFeeMicrounitsPerRequest'] == 0,
        'followup_cost_assumptions_changed')
    ab.require(plan['sourceSHA256'] == source_hashes(root)
        and plan['credentialLoaderSHA256'] == continuous.sha(root / continuous.shared.LOADER), 'followup_source_changed')
    turns, state, material_hashes, _values = inputs(root)
    ab.require(plan['materialSHA256'] == material_hashes and plan['userTurnsSHA256'] == ab.digest(turns)
        and ab.read_json(folder / 'user-turns.synthetic.json') == turns, 'followup_material_changed')
    return plan, approval, review, policy, turns, state


class Gateway(continuous.Gateway):
    turn_ids = TURNS
    history_offset = 6
    context = staticmethod(context)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.expected_history = copy.deepcopy(self.state['followupStartRows'])
        self.frozen_values = inputs(self.root)[3]

    def restore_environment(self, env):
        from test_companion_followup import FollowupPreparationTests, load_saved
        env.saved = load_saved()
        FollowupPreparationTests.restore_prefix(env)
        ab.require(env.history() == self.expected_history, 'followup_restoration_changed')

    def begin_turn(self, index, before):
        super().begin_turn(index, before)
        ab.require(before == self.expected_history, 'followup_committed_prefix_changed')

    def expected_sources(self, index, source_id):
        sources = [dict(id=source_id, text=self.turns[index]['userText'], origin='current')]
        if index == 1:
            prior = self.before[-2]
            if 0 <= self.clock() - prior['ts'] <= 120:
                sources.insert(0, dict(id=prior['meta']['desktop_message_id'], text=prior['content'], origin='history'))
        return sources

    def committed_source(self, index, request_id):
        return 'eligible:' + request_id

    def send(self, url, payload, observed):
        if self.active == 0:
            normalized = copy.deepcopy(payload)
            frozen = self.frozen_values['W4.request.synthetic.json']
            clock = getattr(self, 'current_clock_text', '')
            system = normalized['messages'][0]['content']
            ab.require(clock and system.count(clock) == 1, 'followup_clock_unobserved')
            normalized['messages'][0]['content'] = system.replace(clock,
                self.frozen_values['preparation-context.json']['frozenClockText'], 1)
            current = ab.decode(normalized['messages'][-1]['content'])
            old = ab.decode(frozen['messages'][-1]['content'])
            current['current_source_id'] = old['current_source_id']
            for source in current['sources']:
                if source['origin'] == 'current':
                    source['id'] = old['current_source_id']
            normalized['messages'][-1]['content'] = json.dumps(current, ensure_ascii=False)
            ab.require(normalized == frozen, 'followup_extra_W4_variable_changed')
        return super().send(url, payload, observed)

    def commit_turn(self, host_record):
        super().commit_turn(host_record)
        self.expected_history = copy.deepcopy(host_record['historyAfter'])


async def execute(root, folder, **kwargs):
    return await continuous.execute(root, folder, gateway_type=Gateway, **kwargs)


def live(root, folder):
    return continuous.live(root, folder, context_reader=context, execute_runner=execute,
                           runtime_scope='continuous-w4-w5-runtime', max_requests=2)
