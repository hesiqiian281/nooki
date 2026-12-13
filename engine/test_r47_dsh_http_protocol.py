"""rc.2 bridge admission/framing regressions with synthetic frames only."""
import asyncio
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock,patch
import httpx
from core import config,dsh,desktop_approval
from core.dsh_http_protocol import Rc2Protocol,ProtocolError
from core.dsh_minimal_profile import ValidationProfile
from core.dsh_lifecycle import Lifecycle
from test_desktop_relation import Fixture
from test_r47_dsh_lifecycle import FakeAdapter,URL


class WireRegressionChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        Fixture.setUp(self)
        self.wire=Rc2Protocol(ValidationProfile())
        self.stack.enter_context(patch.object(dsh,'_HTTP_PROTOCOL',self.wire,create=True))
        self.stack.enter_context(patch.object(config,'DSH_CWD',str(self.directory)))
        self.stack.enter_context(patch.object(dsh,'_ensure_approval_guard',new=AsyncMock()))

    async def test_rc2_selected_mux_is_remote_not_events_mux(self):
        self.assertEqual(dsh._events_mux_url(URL),URL.replace('http://','ws://')+'/api/remote.mux')

    async def test_rc2_ensure_adopts_actual_server_session_id(self):
        session=dsh.DshSession('synthetic-user:persona-a')
        session._rpc=AsyncMock(return_value={'sessionId':'server-actual-a','agentPreset':self.wire.policy.preset})
        await session.ensure()
        self.assertEqual(session.session_id,'server-actual-a')
        self.assertEqual(session._rpc.await_count,1)


class ProfileChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    async def test_profile_is_zero_tools_and_explicitly_not_real_boot_proof(self):
        value=ValidationProfile().describe()
        self.assertEqual(value['http_tools'],[])
        self.assertFalse(value['real_connection_allowed'])
        self.assertFalse(value['actual_plugin_composition_verified'])
        for change in ({'tools':('shell',)},{'real_boot_verified':True},{'synthetic_only':False},{'preset':'web'}):
            with self.assertRaisesRegex(ValueError,'not_admitted'):ValidationProfile(**change).validate()

    async def test_original_broker_displays_policy_cap_and_cannot_approve_it(self):
        broker=desktop_approval.DesktopApprovalBroker()
        task=asyncio.create_task(broker.request({'toolName':'synthetic-shell'},can_approve=False))
        item=await broker.next_request(timeout=.2)
        self.assertIsNotNone(item);self.assertFalse(item['can_approve'])
        self.assertFalse(broker.respond(item['request_id'],True))
        self.assertTrue(broker.respond(item['request_id'],False));self.assertFalse(await task)


class FakeMux:
    def __init__(self,transport):
        self.transport=transport;self.queue=asyncio.Queue();self.sent=[];self.opened=False;self.closed=False
    async def __aenter__(self):self.opened=True;return self
    async def __aexit__(self,*args):self.closed=True
    def put(self,stream,value):self.queue.put_nowait({'type':'item','streamId':stream,'value':value})
    async def send(self,raw):
        frame=json.loads(raw);self.sent.append(copy.deepcopy(frame))
        if frame['endpoint']=='$events':
            self.transport.events=frame['streamId']
            if self.transport.auto_ready:
                self.put(frame['streamId'],{'type':'ready','clientId':'client-owned','host':{'kind':'synthetic'}})
        elif frame['endpoint']=='session/follow':
            req=frame['payload']['args']['request'];sid=req['address']['sessionId']
            self.transport.follow[sid]=frame['streamId'];created=self.transport.created[sid]
            self.put(frame['streamId'],{'type':'snapshot','header':{
                'version':1,'id':sid,'createdAt':1,'cwd':created['cwd'],
                'isSeeded':False,'agentPreset':created['agentPreset']},
                'cursor':0,'records':[],'hasMore':False,'projections':{}})
        else:raise AssertionError('undeclared stream')
    async def recv(self):
        frame=await self.queue.get()
        if isinstance(frame,Exception):raise frame
        return json.dumps(frame)


class FakeCarrier:
    synthetic_only=True
    def __init__(self):
        self.mux=FakeMux(self);self.urls=[];self.calls=[];self.events=None;self.follow={};self.created={}
        self.auto_ready=True;self.complete=True;self.status=200;self.result_status=200;self.wrong_rpc=False;self.seq=0
        self.pending=None;self.output='合成回复\n```python\n    return 1\n\n```\n'
        self.end_kind='completed';self.end_turn=None;self.user_rpc=None;self.on_prompt=None
    def open_websocket(self,url):self.urls.append(url);return self.mux
    def row(self,sid,kind,data):
        self.seq+=1
        event={'type':kind,'seq':self.seq,'time':1000+self.seq,'data':copy.deepcopy(data)}
        self.mux.put(self.follow[sid],{'type':'event','event':event});return event
    def end(self):
        sid,rid,turn=self.pending
        self.row(sid,'assistant/message',{'message':{'role':'assistant','content':[{'type':'text','text':self.output}]}})
        self.row(sid,'turn/end',{'turn':self.end_turn if self.end_turn is not None else turn,'reason':{'kind':self.end_kind}})
    async def post(self,url,*,json):
        self.calls.append((url,copy.deepcopy(json)))
        if self.status!=200:return httpx.Response(self.status,request=httpx.Request('POST',url))
        method=json['method'];rid=json['rpcId'];args=json['payload']['args'];value={}
        if method=='session/create':
            sid='actual-session-'+str(len(self.created)+1);self.created[sid]=copy.deepcopy(args['request'])
            value={'sessionId':sid,'agentPreset':args['request']['agentPreset']}
        elif method=='session/prompt':
            req=args['request'];sid=req['sessionId'];turn=self.seq+1;self.pending=(sid,rid,turn)
            self.row(sid,'turn/start',{'turn':turn})
            self.row(sid,'user/message',{'source':{'kind':'user','rpcId':self.user_rpc or rid},
                                       'role':'user','content':req['content']})
            if self.on_prompt:self.on_prompt(self,sid,rid)
            if self.complete:self.end()
            value={'accepted':True}
        elif method=='session/cancel':value={'accepted':True}
        elif method=='$events/result':
            if self.pending:self.end()
            if self.result_status!=200:return httpx.Response(self.result_status,request=httpx.Request('POST',url))
        else:raise AssertionError('undeclared RPC')
        result={'type':'server-response','rpcId':'wrong-rpc' if self.wrong_rpc else rid,'result':{'ok':True,'value':value}}
        return httpx.Response(200,json=result,request=httpx.Request('POST',url))


async def until(predicate):
    for _ in range(120):
        if predicate():return
        await asyncio.sleep(0)
    raise AssertionError('owned fixture did not reach expected phase')


class HttpProtocolChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        Fixture.setUp(self)
        for name,value in (('_LIFECYCLE',None),('_MANAGED_CONNECTION',None),('_HTTP_PROTOCOL',None),
                           ('_HTTP_TRANSPORT',None),('_HTTP_SOCKET',None),('_HTTP_APPROVALS',{}),
                           ('_APPROVAL_GUARD_TASK',None),('_APPROVAL_GUARD_ERROR',None),('_sessions',{}),
                           ('_APPROVAL_GUARD_READY',asyncio.Event()),('_APPROVAL_GUARD_CONNECTED',asyncio.Event()),
                           ('_APPROVAL_GUARD_START_LOCK',asyncio.Lock())):
            self.stack.enter_context(patch.object(dsh,name,value))
        self.stack.enter_context(patch.object(config,'DSH_BASE_URL',URL))
        self.stack.enter_context(patch.object(config,'DSH_CWD',str(self.directory)))
        self.stack.enter_context(patch.object(dsh,'_desktop_mode',return_value=True))
        self.auth=self.stack.enter_context(patch.object(dsh.dshauth,'headers',side_effect=AssertionError('no credential access')))
        self.stack.enter_context(patch.object(dsh.dshauth,'forget',side_effect=AssertionError('no credential cache access')))
        self.http=self.stack.enter_context(patch.object(dsh.httpx,'AsyncClient',side_effect=AssertionError('no real HTTP carrier')))
        self.broker=desktop_approval.DesktopApprovalBroker()
        self.stack.enter_context(patch.object(desktop_approval,'broker',self.broker))
        self.adapter=FakeAdapter();self.owner=Lifecycle(self.adapter,URL);dsh.install_lifecycle(self.owner)
        self.carrier=FakeCarrier();dsh.install_http_protocol(ValidationProfile(),self.carrier)
        self.wire=dsh._HTTP_PROTOCOL;self.session=dsh.DshSession('desktop:synthetic-user:persona-a')
        dsh._sessions['owned']=self.session

    async def asyncTearDown(self):
        await dsh.shutdown_service()
        self.auth.assert_not_called();self.http.assert_not_called()

    async def start(self):await dsh.prepare_service(confirmed=True)
    def approvals(self):return [body for url,body in self.carrier.calls if body['method']=='$events/result']
    def prompts(self):return [body for url,body in self.carrier.calls if body['method']=='session/prompt']
    def capture(self,name):
        if not getattr(self,'_save_wire',False):return
        directory=Path(tempfile.gettempdir())/'wire-captures';directory.mkdir(exist_ok=True)
        target=directory/(name+'.json')
        if target.exists():raise AssertionError('capture must not overwrite')
        target.write_text(json.dumps({'synthetic_only':True,'socket_urls':self.carrier.urls,
            'opens':self.carrier.mux.sent,'http_requests':self.carrier.calls,
            'session_events':list(self.wire.record(self.session)['rows'].values()),
            'receipt':self.session._http_receipt},ensure_ascii=False,indent=2),encoding='utf-8')
        self.assertEqual(json.loads(target.read_text(encoding='utf-8'))['receipt'],self.session._http_receipt)
    def approval(self,event_id='event-owned',sid=None):
        return {'type':'waterfall','event':'approval/request','eventId':event_id,
                'agentId':sid or self.session.session_id,
                'request':{'toolName':'shell','callId':'call-owned','reason':'synthetic',
                           'approved':True,'path':'D:/not-approved','command':'synthetic forbidden'}}
    def emit_approval(self,event_id='event-owned',sid=None):
        self.carrier.mux.put(self.carrier.events,self.approval(event_id,sid))

    async def test_complete_rc2_chain_preserves_text_adopts_id_and_matches_receipt(self):
        await self.start();original='合成原话\n    保留缩进和代码\n'
        result=await self.session.ask(original,timeout=.2)
        self.assertEqual(result,self.carrier.output);self.assertEqual(self.session.session_id,'actual-session-1')
        self.assertEqual(self.carrier.urls,[URL.replace('http://','ws://')+'/api/remote.mux'])
        self.assertEqual(self.carrier.mux.sent[0],{'type':'open','streamId':self.wire.stream_id,
            'endpoint':'$events','payload':{'args':{}}})
        prompt=self.prompts()[0]
        self.assertEqual(prompt['payload']['args']['request']['content'],[{'type':'text','text':original}])
        self.assertEqual(self.session._http_receipt['requestId'],prompt['rpcId'])
        self.assertEqual(self.session._http_receipt['sessionId'],self.session.session_id)
        self.assertEqual([e['type'] for e in await self.session._history()],
                         ['turn/start','user/message','assistant/message','turn/end'])
        self.assertTrue(self.carrier.mux.opened);self.assertEqual(len(self.carrier.calls),2)
        self.capture('complete-text')

    async def test_socket_open_alone_never_sets_ready_or_sends_rpc(self):
        await self.start();self.carrier.auto_ready=False
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.2))
        await until(lambda:bool(self.carrier.mux.sent))
        self.assertFalse(dsh._APPROVAL_GUARD_CONNECTED.is_set());self.assertEqual(self.carrier.calls,[])
        self.carrier.mux.put(self.carrier.events,{'type':'ready','clientId':'client-owned','host':{}})
        self.assertEqual(await task,self.carrier.output)

    async def test_waterfall_before_ready_fails_closed_and_no_reconnect(self):
        await self.start();self.carrier.auto_ready=False
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.2))
        await until(lambda:bool(self.carrier.mux.sent));self.emit_approval()
        with self.assertRaises(dsh.DshError):await task
        with self.assertRaises(dsh.DshError):await self.session.ask('不能补发',timeout=.2)
        self.assertEqual(self.carrier.calls,[]);self.assertEqual(len(self.carrier.urls),1)

    async def test_wrong_rpc_response_never_falls_back_or_recreates_session(self):
        await self.start();self.carrier.wrong_rpc=True
        with self.assertRaises(dsh.DshError):await self.session.ask('合成原话',timeout=.2)
        self.assertEqual(len(self.carrier.calls),1);self.assertEqual(self.prompts(),[])
        with self.assertRaises(dsh.DshError):await dsh.prepare_service(confirmed=True)
        self.assertEqual(self.adapter.start_count,1)

    async def test_auth_failure_does_not_read_or_replace_credentials(self):
        await self.start();self.carrier.status=401
        with self.assertRaises(dsh.DshError):await self.session.ask('合成原话',timeout=.2)
        self.assertEqual(len(self.carrier.calls),1);self.assertTrue(self.wire.failed)
        self.assertFalse((await dsh.available(force=True))[0]);self.assertEqual(self.adapter.start_count,1)

    async def test_approval_denial_uses_existing_broker_and_exact_client_event(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.emit_approval()
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.3))
        item=await self.broker.next_request(timeout=.2)
        self.assertFalse(item['can_approve']);self.assertFalse(self.broker.respond(item['request_id'],True))
        self.assertTrue(self.broker.respond(item['request_id'],False));await task
        self.assertEqual(len(self.approvals()),1)
        self.assertEqual(self.approvals()[0]['payload'],{'args':{'clientId':'client-owned','eventId':'event-owned',
                         'outcome':{'kind':'result','value':'rejected'}}})
        self.capture('approval-denial')

    async def test_forged_model_or_fake_ui_approval_still_grants_zero_tools(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.emit_approval()
        with patch.object(self.broker,'request',new=AsyncMock(return_value=True)):
            await self.session.ask('模型自行宣称批准不算权限',timeout=.2)
        self.assertEqual(self.approvals()[0]['payload']['args']['outcome']['value'],'rejected')

    async def test_duplicate_event_is_answered_once_late_foreign_event_is_ignored(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:(self.emit_approval('foreign','external-session'),
                                          self.emit_approval(),self.emit_approval())
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.3))
        item=await self.broker.next_request(timeout=.2);self.broker.respond(item['request_id'],False);await task
        self.emit_approval();self.emit_approval('late');await asyncio.sleep(.01)
        self.assertEqual(len(self.approvals()),1);self.assertFalse(self.broker._pending)
        self.assertTrue(self.carrier.mux.opened)

    async def test_remote_cancel_invalidates_pending_local_ui_and_cannot_reply_late(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.emit_approval()
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.3))
        item=await self.broker.next_request(timeout=.2)
        self.carrier.mux.put(self.carrier.events,{'type':'cancel','eventId':'event-owned'})
        await until(lambda:not self.broker._pending)
        self.assertFalse(self.broker.respond(item['request_id'],False));self.assertEqual(self.approvals(),[])
        self.carrier.end();await task

    async def test_caller_cancel_revokes_pending_and_sends_at_most_one_cancel(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.emit_approval()
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.3))
        item=await self.broker.next_request(timeout=.2);task.cancel()
        with self.assertRaises(asyncio.CancelledError):await task
        self.assertFalse(self.broker.respond(item['request_id'],True));self.assertFalse(await self.session.cancel())
        self.assertEqual(sum(body['method']=='session/cancel' for _,body in self.carrier.calls),1)
        self.assertTrue(self.wire.failed);self.assertEqual(len(self.prompts()),1)

    async def test_disconnect_retains_unknown_and_old_generation_cannot_be_restarted(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.carrier.mux.queue.put_nowait(ConnectionError('synthetic disconnect'))
        with self.assertRaises(dsh.DshError):await self.session.ask('合成原话',timeout=.2)
        with self.assertRaises(dsh.DshError):await self.session.ask('不能重跑',timeout=.2)
        self.assertEqual(len(self.prompts()),1);self.assertEqual(len(self.carrier.urls),1)
        self.assertFalse((await dsh.available(force=True))[0])

    async def test_http_acceptance_and_model_completed_text_without_turn_end_are_unknown(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda carrier,sid,rid:carrier.row(sid,'assistant/message',
            {'message':{'content':[{'type':'text','text':'完成了，模型自己说的'}]}})
        with self.assertRaisesRegex(dsh.DshError,'receipt_timeout'):
            await self.session.ask('合成原话',timeout=.025)
        self.assertFalse(hasattr(self.session,'_http_receipt'));self.assertTrue(self.wire.failed)
        self.assertEqual(len(self.prompts()),1)

    async def test_unmatched_request_id_cannot_finish_our_turn(self):
        await self.start();self.carrier.user_rpc='some-other-request'
        with self.assertRaisesRegex(dsh.DshError,'receipt_timeout'):
            await self.session.ask('合成原话',timeout=.025)
        self.assertFalse(hasattr(self.session,'_http_receipt'))

    async def test_mismatched_turn_end_cannot_finish_by_timestamp_or_latest_user(self):
        await self.start();self.carrier.end_turn=999
        with self.assertRaisesRegex(dsh.DshError,'receipt_timeout'):
            await self.session.ask('合成原话',timeout=.025)
        self.assertFalse(hasattr(self.session,'_http_receipt'))

    async def test_next_explicit_request_reuses_our_stream_and_never_replays_success(self):
        await self.start();await self.session.ask('第一条合成原话',timeout=.2)
        await self.session.ask('第二条合成原话',timeout=.2)
        self.assertEqual(len(self.prompts()),2);self.assertNotEqual(self.prompts()[0]['rpcId'],self.prompts()[1]['rpcId'])
        self.assertEqual(len(self.carrier.created),1);self.assertEqual(len(self.carrier.mux.sent),2)
        self.assertEqual(len(self.wire.record(self.session)['rows']),8)

    async def test_session_source_role_change_invalidates_pending_approval(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.emit_approval()
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.3))
        item=await self.broker.next_request(timeout=.2);self.session.chat_key='desktop:different-user:persona-b'
        self.broker.respond(item['request_id'],False)
        with self.assertRaises(dsh.DshError):await task
        self.assertEqual(self.approvals(),[]);self.assertTrue(self.wire.failed)

    async def test_expired_event_and_forged_token_cannot_return_approval(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.emit_approval()
        task=asyncio.create_task(self.session.ask('合成原话',timeout=.3))
        item=await self.broker.next_request(timeout=.2);event=self.wire.events['event-owned']
        with self.assertRaises(ProtocolError):self.wire.claim_reply('event-owned',object(),False)
        self.wire.clock=lambda:event['expires']+1
        with self.assertRaises(ProtocolError):self.wire.claim_reply('event-owned',event['token'],False)
        self.broker.respond(item['request_id'],False);self.carrier.end();await task
        self.assertEqual(self.approvals(),[])

    async def test_ended_mux_fails_without_approving_or_reconnecting(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda *_:self.carrier.mux.queue.put_nowait({'type':'end','streamId':self.carrier.events})
        with self.assertRaises(dsh.DshError):await self.session.ask('合成原话',timeout=.2)
        self.assertTrue(self.wire.failed);self.assertEqual(self.approvals(),[]);self.assertEqual(len(self.carrier.urls),1)

    async def test_external_lifecycle_never_becomes_owned_or_is_stopped_by_wire_shutdown(self):
        self.adapter.external=True;await self.start();await self.session.ask('合成原话',timeout=.2)
        await dsh.shutdown_service()
        self.assertEqual((self.adapter.start_count,self.adapter.stop_count,self.adapter.detach_count),(0,0,1))

    async def test_install_rejects_real_carrier_profile_widening_or_duplicate(self):
        for carrier in (None,object()):
            with patch.object(dsh,'_HTTP_PROTOCOL',None),self.assertRaises(dsh.DshError):
                dsh.install_http_protocol(ValidationProfile(),carrier)
        with patch.object(dsh,'_HTTP_PROTOCOL',None),self.assertRaises(ValueError):
            dsh.install_http_protocol(ValidationProfile(tools=('shell',)),self.carrier)
        with self.assertRaises(dsh.DshError):dsh.install_http_protocol(ValidationProfile(),self.carrier)
        self.assertEqual(self.carrier.calls,[])

    async def test_conflicting_duplicate_session_event_stops_instead_of_reordering(self):
        await self.start()
        def corrupt(carrier,sid,rid):
            event={'type':'user/message','seq':carrier.seq,'time':1000+carrier.seq,
                   'data':{'source':{'kind':'user','rpcId':rid},'content':[{'type':'text','text':'被篡改'}]}}
            carrier.mux.put(carrier.follow[sid],{'type':'event','event':event})
        self.carrier.on_prompt=corrupt
        with self.assertRaises(dsh.DshError):await self.session.ask('原话',timeout=.2)
        self.assertTrue(self.wire.failed);self.assertEqual(len(self.prompts()),1)

    async def test_identical_duplicate_durable_events_do_not_duplicate_reply(self):
        await self.start()
        def duplicate(carrier,sid,rid):
            row={'type':'user/message','seq':carrier.seq,'time':1000+carrier.seq,
                 'data':{'source':{'kind':'user','rpcId':rid},'role':'user','content':[{'type':'text','text':'原话'}]}}
            carrier.mux.put(carrier.follow[sid],{'type':'event','event':row})
        self.carrier.on_prompt=duplicate
        self.assertEqual(await self.session.ask('原话',timeout=.2),self.carrier.output)
        self.assertEqual(len(self.wire.record(self.session)['rows']),4)

    async def test_duplicate_ready_never_approves(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda carrier,*_:carrier.mux.put(carrier.events,
            {'type':'ready','clientId':'new-client','host':{}})
        with self.assertRaises(dsh.DshError):await self.session.ask('原话',timeout=.2)
        self.assertTrue(self.wire.failed);self.assertEqual(self.approvals(),[])

    async def test_observed_tool_call_breaks_zero_tool_profile_and_cannot_report_success(self):
        await self.start()
        self.carrier.on_prompt=lambda carrier,sid,rid:carrier.row(sid,'tool/call',{'name':'shell'})
        with self.assertRaises(dsh.DshError):await self.session.ask('原话',timeout=.2)
        self.assertFalse(hasattr(self.session,'_http_receipt'));self.assertTrue(self.wire.failed)

    async def test_old_stream_after_restart_cannot_supply_new_ready_or_approval(self):
        await self.start();await self.session.ask('原话',timeout=.2)
        old_client=self.wire.client_id;old_stream=self.wire.stream_id
        fresh=Rc2Protocol(ValidationProfile());fresh.opening()
        self.assertIsNone(fresh.consume({'type':'item','streamId':old_stream,
            'value':{'type':'ready','clientId':old_client,'host':{}}}))
        self.assertFalse(fresh.ready)
        self.assertIsNone(fresh.consume({'type':'item','streamId':old_stream,'value':self.approval()}))
        self.assertEqual(fresh.events,{})

    async def test_collision_actual_session_identity_blocks_no_recreate(self):
        await self.start();await self.session.ask('第一条原话',timeout=.2)
        other=dsh.DshSession('desktop:other-user:persona-b')
        with patch.object(other,'_rpc',new=AsyncMock(return_value={'sessionId':self.session.session_id})) as rpc:
            with self.assertRaises(dsh.DshError):await other.ensure()
        rpc.assert_awaited_once();self.assertTrue(self.wire.failed)

    async def test_reply_ack_without_value_is_valid_transport_ack_not_business_completion(self):
        self.assertEqual(self.wire.response({'type':'server-response','rpcId':'owned-rpc','result':{'ok':True}},'owned-rpc'),{})
        for value in ({'accepted':True},{'result':{'ok':True}},
                      {'type':'server-response','rpcId':'somebody-else','result':{'ok':True}}):
            with self.assertRaises(ProtocolError):self.wire.response(value,'owned-rpc')

    async def test_oversize_mux_fails_before_parsing_or_approval(self):
        await self.start();self.carrier.complete=False
        self.carrier.on_prompt=lambda carrier,*_:carrier.mux.put(carrier.events,
            {'type':'emit','body':'x'*256001})
        with self.assertRaises(dsh.DshError):await self.session.ask('原话',timeout=.2)
        self.assertTrue(self.wire.failed);self.assertEqual(self.approvals(),[])

    async def test_unknown_snapshot_scope_or_preset_is_not_an_owned_session(self):
        await self.start();await self.session.ensure()
        frame=self.wire.follow_opening(self.session)
        wrong={'type':'snapshot','header':{'id':self.session.session_id,'cwd':'D:/not-owned',
            'agentPreset':'web','isSeeded':False},'cursor':0,'records':[]}
        with self.assertRaises(ProtocolError):self.wire.consume({'type':'item','streamId':frame['streamId'],'value':wrong})
        self.assertFalse(self.wire.session_ready(self.session));self.assertEqual(self.prompts(),[])

    async def test_not_ready_or_extra_unary_fields_never_authorize_prompt_or_tools(self):
        with self.assertRaises(ProtocolError):self.wire.body('session.create',{},'owned-rpc')
        await self.start();await self.session.ask('原话',timeout=.2)
        for method,payload in (('shell/exec',{'command':'synthetic'}),
                               ('session/prompt',{'sessionId':self.session.session_id,'requestId':'owned-rpc',
                                'mode':'queue','content':[{'type':'file','path':'D:/not-owned'}]}),
                               ('$events/result',{'clientId':'client-owned','eventId':'invented',
                                                  'outcome':{'kind':'result','value':'allowed-once'}})):
            with self.assertRaises(ProtocolError):self.wire.body(method,payload,'owned-rpc')
        self.assertEqual(len(self.prompts()),1)

    async def test_approval_reply_auth_failure_cannot_race_into_completed_success(self):
        await self.start();self.carrier.complete=False;self.carrier.result_status=401
        self.carrier.on_prompt=lambda *_:self.emit_approval()
        with patch.object(self.broker,'request',new=AsyncMock(return_value=False)):
            with self.assertRaises(dsh.DshError):await self.session.ask('原话',timeout=.2)
        self.assertFalse(hasattr(self.session,'_http_receipt'));self.assertEqual(len(self.approvals()),1)


class CaptureChecks(HttpProtocolChecks):
    """Replay two existing assertions solely to retain synthetic wire samples."""
    _save_wire=True
    async def test_text_capture(self):
        await self.test_complete_rc2_chain_preserves_text_adopts_id_and_matches_receipt()
    async def test_denial_capture(self):
        await self.test_approval_denial_uses_existing_broker_and_exact_client_event()
