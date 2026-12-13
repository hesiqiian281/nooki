"""Fixed-A S1-S5 scope using the existing continuous host, ledger and one-shot transport."""
import copy
import json
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_continuous_experiment as continuous

MODEL, ENDPOINT = continuous.MODEL, continuous.ENDPOINT
TURNS = ('S1', 'S2', 'S3', 'S4', 'S5')
LIMITS = dict(maxRequests=5, maxOutputTokens=1200, maxTotalOutputTokens=6000, maxPayloadBytes=131072, retries=0)
ENV_NAME = 'COMPANION_SOCIAL_BATCH_KEY'
MATERIAL = '.runtime-cache/companion-continuous-review/s-chain-fixed-a-20261108'
MANIFEST_SHA = '8b6c9258f9533c149507fdc3f26a4ac14e704dd60eef398e3da89d879754a484'
PARSER_SHA = '046daaceaf61d2c5dca0e94dbf0f7a7054c2473045a543a817862ec0dd62d014'


def inputs(root):
    root = Path(root)
    folder = root / MATERIAL
    ab.require(continuous.sha(folder / 'manifest.json') == MANIFEST_SHA, 'social_frozen_manifest_changed')
    manifest = ab.read_json(folder / 'manifest.json')['filesSHA256']
    values, hashes = {}, {}
    for name in ('user-chain.pending.json', 'initial-state.json', 'S1.request.synthetic.json',
                 'first-request.summary.json', 'preparation-context.json'):
        rel = 'runtime-inputs/' + name
        path = ab.contained(root, folder / rel)
        ab.require(continuous.sha(path) == manifest[rel], 'social_frozen_input_changed')
        values[name] = ab.read_json(path)
        hashes[path.relative_to(root).as_posix()] = manifest[rel]
    hashes[(folder / 'manifest.json').relative_to(root).as_posix()] = MANIFEST_SHA
    original_state = continuous.inputs(root)[1]
    original = ab.read_json(root / continuous.MATERIAL / 'runtime-inputs/chains.json')['chains']
    chain = values['user-chain.pending.json']
    ab.require(chain == next(c for c in original if c['id'] == 'share-sun')
        and chain['initialHistory'] == [] and values['initial-state.json'] == original_state,
        'social_initial_material_changed')
    turns, state = chain['userTurns'], values['initial-state.json']
    ab.require(tuple(t['id'] for t in turns) == TURNS and all(t['assistantReply'] is None for t in turns)
        and state['initialHistory'] == state['initialMemoryFacts'] == state['initialCrossChannelContext'] == []
        and state['initialSummary'] == '', 'social_scope_invalid')
    for name, h in continuous.INPUT_HASHES.items():
        hashes[continuous.MATERIAL + '/' + name] = h
    return turns, state, hashes, values


def source_hashes(root):
    values = continuous.source_hashes(root)
    for name in ('scripts/lib/companion_social_experiment.py', 'engine/test_companion_social_entry.py',
                 'engine/test_companion_social_chain.py', 'engine/test_companion_completion_read.py'):
        values[name] = continuous.sha(Path(root) / name)
    return values


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    turns, _state, hashes, _values = inputs(root)
    ab.require(continuous.sha(root / continuous.shared.LOADER) == PARSER_SHA, 'social_reviewed_parser_changed')
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    folder = ab.contained(storage, storage / ('social-' + uuid.uuid4().hex))
    plan = dict(schema='companion-social-s1-s5-v1', id=folder.name, channel='desktop',
        directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp + 86400,
        jobIds=list(TURNS), limits=copy.deepcopy(LIMITS), policy='A-production-only',
        model=MODEL, endpoint=ENDPOINT, thinking={'type': 'disabled'}, temperature=1.05,
        response_format={'type': 'json_object'}, dynamicHistory=True, stopOnAnyNonStop=True,
        materialSHA256=hashes, userTurnsSHA256=ab.digest(turns), sourceSHA256=source_hashes(root),
        credentialLoaderSHA256=PARSER_SHA, initialHistory=[])
    plan['planSHA256'] = ab.digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    proposal = dict(approved=False, currency='CNY', maxCostMicrounits=11000000, maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000, outputRateMicrounitsPerMillion=8000000,
        reservationMicrounitsPerRequest=2106752, reservationTotalMicrounits=10533760,
        checkedDate='2026-11-08', source='https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
        credentialScope='Existing credential proposed only for these five synthetic requests; not authorized.')
    for name, value in {'plan.json': plan, 'approval.json': dict(approved=False, planSHA256=plan['planSHA256']),
        'cost-review.json': dict(reviewed=False, planSHA256=plan['planSHA256']), 'cost-proposal.json': proposal,
        'user-turns.synthetic.json': turns}.items():
        ab.write_new(folder / name, value)
    return folder, plan


def context(root, folder, now=None):
    root, folder = Path(root), ab.contained(root, folder)
    now = time.time() if now is None else now
    plan = ab.read_json(folder / 'plan.json')
    ab.require(plan.get('schema') == 'companion-social-s1-s5-v1'
        and re.fullmatch(r'social-[0-9a-f]{32}', plan.get('id', '')) and plan['id'] == folder.name
        and plan.get('directory') == folder.relative_to(root).as_posix(), 'social_identity_invalid')
    ab.require(plan.get('planSHA256') == ab.digest({k: v for k, v in plan.items() if k != 'planSHA256'}), 'social_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'social_time_invalid')
    ab.require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'social_expired')
    ab.require(plan.get('jobIds') == list(TURNS) and plan.get('limits') == LIMITS
        and plan.get('channel') == 'desktop' and plan.get('policy') == 'A-production-only'
        and plan.get('model') == MODEL and plan.get('endpoint') == ENDPOINT
        and plan.get('thinking') == {'type': 'disabled'} and plan.get('temperature') == 1.05
        and plan.get('response_format') == {'type': 'json_object'} and plan.get('dynamicHistory') is True
        and plan.get('stopOnAnyNonStop') is True and plan.get('initialHistory') == [], 'social_scope_changed')
    approval, review = (ab.read_json(folder / n) for n in ('approval.json', 'cost-review.json'))
    policy = ab.validate_approval(plan, approval, review, now, max_requests=5, max_output=1200)
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT and approval['currency'] == 'CNY'
        and policy['ceiling'] <= 11000000 and approval['credential']['environmentVariable'] == ENV_NAME,
        'social_approval_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
        and review['outputRateMicrounitsPerMillion'] == 8000000 and review['fixedFeeMicrounitsPerRequest'] == 0,
        'social_cost_assumptions_changed')
    ab.require(plan['sourceSHA256'] == source_hashes(root)
        and plan['credentialLoaderSHA256'] == continuous.sha(root / continuous.shared.LOADER) == PARSER_SHA,
        'social_source_changed')
    turns, state, hashes, _values = inputs(root)
    ab.require(plan['materialSHA256'] == hashes and plan['userTurnsSHA256'] == ab.digest(turns)
        and ab.read_json(folder / 'user-turns.synthetic.json') == turns, 'social_material_changed')
    return plan, approval, review, policy, turns, state


class Gateway(continuous.Gateway):
    turn_ids = TURNS
    context = staticmethod(context)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.expected_history = []
        self.frozen_values = inputs(self.root)[3]

    def restore_environment(self, env):
        ab.require(env.state == self.state and env.history() == [], 'social_isolated_start_changed')

    def begin_turn(self, index, before):
        super().begin_turn(index, before)
        ab.require(before == self.expected_history, 'social_committed_history_changed')

    def expected_sources(self, index, source_id):
        selected = [dict(id=row['meta']['desktop_message_id'], text=row['content'], origin='history')
                    for row in self.before[::2][-2:] if 0 <= self.clock() - row['ts'] <= 120]
        return selected + [dict(id=source_id, text=self.turns[index]['userText'], origin='current')]

    def committed_source(self, index, request_id):
        return 'eligible:' + request_id

    def send(self, url, payload, observed):
        if self.active == 0:
            normalized = copy.deepcopy(payload)
            frozen = self.frozen_values['S1.request.synthetic.json']
            clock = getattr(self, 'current_clock_text', '')
            system = normalized['messages'][0]['content']
            ab.require(clock and system.count(clock) == 1, 'social_clock_unobserved')
            normalized['messages'][0]['content'] = system.replace(clock,
                self.frozen_values['preparation-context.json']['frozenClockText'], 1)
            current = ab.decode(normalized['messages'][-1]['content'])
            old = ab.decode(frozen['messages'][-1]['content'])
            current['current_source_id'] = old['current_source_id']
            for source in current['sources']:
                if source['origin'] == 'current': source['id'] = old['current_source_id']
            normalized['messages'][-1]['content'] = json.dumps(current, ensure_ascii=False)
            ab.require(normalized == frozen, 'social_extra_first_turn_variable_changed')
        return super().send(url, payload, observed)

    def commit_turn(self, host_record):
        super().commit_turn(host_record)
        self.expected_history = copy.deepcopy(host_record['historyAfter'])


async def execute(root, folder, **kwargs):
    return await continuous.execute(root, folder, gateway_type=Gateway, **kwargs)


def live(root, folder):
    return continuous.live(root, folder, context_reader=context, execute_runner=execute,
                           runtime_scope='social-chain-runtime', max_requests=5)
