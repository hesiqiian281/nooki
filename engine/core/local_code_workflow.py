"""CA4-3 trusted synthetic workflow, sharing CA1 accounting and settlement, never a production Agent."""
import secrets

from .local_code_plan import LocalCodePlanForTest
from .local_code_pipe import SyntheticCodePipeForTest
from . import local_code_workflow_contract as wire
from . import local_code_channel as channel


def create_synthetic_code_workflow_for_test(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.CodeProtocolError('enablement_invalid')
    return SyntheticCodeWorkflowForTest(**ports) if enabled else None


class SyntheticCodeWorkflowForTest(LocalCodePlanForTest):
    _protocol = wire

    def __init__(self, *, pipe, budget, binding, goal, deadline, expires_at_ms, current, model_call,
                 max_model_calls=8, max_tool_calls=30):
        if type(pipe) is not SyntheticCodePipeForTest:
            raise wire.CodeProtocolError('parent_invalid')
        pipe.claim(binding, deadline, expires_at_ms, budget=budget)
        self._pipe = pipe
        super().__init__(budget=budget, binding=binding, goal=goal,
                         deadline=min(deadline, pipe.effective_deadline), expires_at_ms=min(expires_at_ms, pipe.effective_expires_at_ms),
                         current=current, model_call=model_call, host_call=pipe.exchange,
                         max_model_calls=max_model_calls, max_tool_calls=max_tool_calls)

    def _tool_names(self):
        return wire.TOOLS

    def _model_view(self):
        return {**super()._model_view(), 'rootDescriptor': wire.clone(self._pipe.descriptor)}

    def _host_request(self, value):
        return dict(version=channel.VERSION, binding=wire.clone(self._binding), requestId=secrets.token_hex(24),
                    sequence=self._tools+self._pipe.bootstrap_actions+1, operation=value['tool'], arguments=wire.clone(value['arguments']))

    def _completion_code(self):
        verified = {f['stepId'] for f in self._facts}
        if not self._plan or any(s['id'] not in verified for s in self._plan['steps']):
            return 'incomplete'
        return 'patch_export_verified' if any(f['operation'] == 'export' for f in self._facts) else 'synthetic_plan_verified'

    def cancel(self):
        super().cancel()
        self._pipe.cancel()

    async def run(self):
        await super().run()
        if self._code not in ('patch_export_verified', 'synthetic_plan_verified'):
            self._pipe.cancel()
        return self.status()

    def status(self):
        result = super().status()
        result.pop('fixtureOnly', None)
        result['phase'] = {'planned_fixture': 'planned_synthetic_code', 'fixture_observing': 'channel_dispatching',
                           'fixture_observed': 'channel_observed'}.get(result['phase'], result['phase'])
        result.update(syntheticOnly=True, physicalUserFilesystemReaderImplemented=False,
                      patchExportVerified=any(f.get('operation') == 'export' for f in self._facts),
                      transport=self._pipe.status())
        if result['cleanup'] != 'complete' or result['transport']['cleanup'] != 'complete':
            result['cleanup'] = 'pending'
        return wire.clone(result)

    async def aclose(self, timeout=.2):
        await super().aclose(timeout)
        await self._pipe.aclose(timeout)
        return self.status()
