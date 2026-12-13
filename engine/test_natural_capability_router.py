"""Offline protocol safety tests; synthetic data and callbacks only."""
import asyncio
import dataclasses
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from core.natural_capability_router import Journal, Router, RouterError, Turn, extract_action, instruction


class RouterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.now = 1000.0
        self.turn = Turn('desktop', 'local-user', 'p_12345678', 'request-1', '明早七点叫我上课', 1100)
        self.path = Path(self.temp.name)/'journal.sqlite'
        self.calls = []
        async def callback(turn,args,operation):
            self.calls.append((turn,args,operation))
            return {'status':'completed','receipt_id':'owned-receipt','summary':'已登记测试提醒'}
        self.callback=callback
        self.router=Router(mode='execute',journal=Journal(self.path),callbacks={x:callback for x in ('reminder.create','reminder.list','memory.search')},clock=lambda:self.now)

    def raw(self,tool='reminder.create',args=None,**extra):
        if args is None:
            args={'when':'明早七点','text':'上课'} if tool=='reminder.create' else {'query':'课程'} if tool=='memory.search' else {}
        return json.dumps({'version':1,'reply':'我准备一下','proposal':{'tool':tool,'args':args,'source_quote':self.turn.source,**extra}},ensure_ascii=False)

    def marker(self,tool='reminder.create',args=None):
        action=json.loads(self.raw(tool,args))['proposal'];action.pop('source_quote')
        return '我准备一下<whale_action>'+json.dumps(action,ensure_ascii=False)+'</whale_action>'

    async def test_shadow_has_no_callbacks_ticket_or_journal_io(self):
        cb=Mock()
        router=Router(callbacks={'reminder.create':cb},clock=lambda:self.now)
        value=router.propose_text(self.turn,self.marker())
        self.assertEqual(value,{'status':'shadow','tool':'reminder.create','executed':False})
        cb.assert_not_called()
        self.assertEqual(router._tickets,{})

    async def test_create_requires_separate_confirmation_and_exact_receipt(self):
        p=self.router.propose_text(self.turn,self.marker())
        self.assertEqual(p['status'],'confirmation_required')
        with self.assertRaisesRegex(RouterError,'approval_required'):
            await self.router.execute(p['ticket'],self.turn)
        self.router.approve(p['ticket'],self.turn)
        r=await self.router.execute(p['ticket'],self.turn)
        self.assertEqual(r['status'],'completed');self.assertEqual(len(self.calls),1)
        self.assertEqual(self.calls[0][0],self.turn)
        with self.assertRaises(RouterError):
            await self.router.execute(p['ticket'],self.turn)

    async def test_read_callbacks_receive_host_identity_only(self):
        for tool in ('memory.search','reminder.list'):
            turn=dataclasses.replace(self.turn,request_id=tool.replace('.', '-'))
            p=self.router.propose(turn,self.raw(tool))
            self.assertEqual(p['status'],'ready')
            self.assertEqual((await self.router.execute(p['ticket'],turn))['status'],'completed')
        self.assertTrue(all(c[0].actor_id=='local-user' for c in self.calls))

    async def test_preview_argument_mutation_does_not_change_bound_proposal(self):
        p=self.router.propose(self.turn,self.raw());p['args']['text']='被篡改'
        self.router.approve(p['ticket'],self.turn)
        await self.router.execute(p['ticket'],self.turn)
        self.assertEqual(self.calls[0][1]['text'],'上课')

    async def test_changed_source_role_actor_channel_or_deadline_rejected(self):
        p=self.router.propose(self.turn,self.raw())
        for kw in ({'source':'别的原话'},{'persona_id':'p_87654321'},{'channel':'qq_private','actor_id':'12345'},{'deadline':1101},{'request_id':'new'}):
            with self.subTest(kw=kw),self.assertRaises(RouterError):
                self.router.approve(p['ticket'],dataclasses.replace(self.turn,**kw))
        self.assertFalse(self.calls)

    async def test_expired_cancelled_and_unknown_ticket(self):
        p=self.router.propose(self.turn,self.raw());self.router.cancel(p['ticket'])
        with self.assertRaises(RouterError):self.router.approve(p['ticket'],self.turn)
        self.now=1200
        with self.assertRaises(RouterError):self.router.propose(self.turn,self.raw())
        with self.assertRaises(RouterError):await self.router.execute('made-up',self.turn)

    async def test_group_attachment_and_unbound_role_fail_closed(self):
        for kw in ({'channel':'qq_group'},{'source_kind':'attachment'},{'eligible':False},{'persona_id':''},{'actor_id':'nickname'},{'deadline':float('nan')}):
            with self.subTest(kw=kw),self.assertRaises(RouterError):
                self.router.propose(dataclasses.replace(self.turn,**kw),self.raw())

    async def test_bad_schema_forged_scope_unknown_tool_and_bad_sources(self):
        cases=[self.raw('shell.exec',{}),self.raw(args={'when':'明天','text':'事','scope':'private:66666'}),self.raw(confirmed=True),self.raw('memory.search',{'query':''}),self.raw('dsh.inspect',{'kind':[]})]
        bad=json.loads(self.raw());bad['proposal']['source_quote']='历史原话';cases.append(json.dumps(bad))
        for raw in cases:
            with self.subTest(raw=raw),self.assertRaises(RouterError):self.router.propose(self.turn,raw)

    async def test_duplicate_json_and_reasoning_are_not_accepted(self):
        for raw in ('{"version":1,"version":1,"reply":"","proposal":null}', '{"version":1,"reply":"","proposal":null,"reasoning":"secret"}'):
            with self.assertRaises(RouterError):self.router.propose(self.turn,raw)

    async def test_marker_is_removed_and_malformed_never_returned_as_chat(self):
        value=extract_action(self.marker(),self.turn)
        self.assertEqual(value['reply'],'我准备一下')
        for raw in (self.marker()+self.marker(),self.marker()+'tail','raw<whale_action>{','<whale_action>{"tool":"memory.search","args":{},"scope":"other"}</whale_action>'):
            with self.assertRaises(RouterError):extract_action(raw,self.turn)
        self.assertEqual(extract_action('普通聊天',self.turn)['proposal'],None)

    async def test_dsh_is_proposal_only_and_has_no_python_executor(self):
        p=self.router.propose_text(self.turn,self.marker('dsh.inspect',{'kind':'qq_process'}))
        self.assertEqual(p['status'],'external_confirmation_required')
        self.router.approve(p['ticket'],self.turn)
        with self.assertRaisesRegex(RouterError,'external_executor_required'):
            await self.router.execute(p['ticket'],self.turn)
        self.assertFalse(self.calls)

    async def test_restart_never_replays_completed_or_crashed_claim(self):
        p=self.router.propose(self.turn,self.raw());self.router.approve(p['ticket'],self.turn)
        await self.router.execute(p['ticket'],self.turn)
        other=Router(mode='execute',journal=Journal(self.path),callbacks={'reminder.create':self.callback},clock=lambda:self.now)
        p=other.propose(self.turn,self.raw());other.approve(p['ticket'],self.turn)
        self.assertEqual((await other.execute(p['ticket'],self.turn))['status'],'not_replayed')
        self.assertEqual(len(self.calls),1)
        new=dataclasses.replace(self.turn,request_id='crash')
        other.journal.claim(new.operation_id(),'synthetic-pending')
        p=other.propose(new,self.raw());other.approve(p['ticket'],new)
        r=await other.execute(p['ticket'],new)
        self.assertEqual(r['prior_state'],'pending');self.assertEqual(len(self.calls),1)

    async def test_exception_or_unverified_callback_never_claims_success(self):
        async def broken(*args):raise RuntimeError('secret path and data')
        self.router.callbacks['reminder.list']=broken
        p=self.router.propose(self.turn,self.raw('reminder.list'))
        r=await self.router.execute(p['ticket'],self.turn)
        self.assertEqual(r['status'],'unknown');self.assertNotIn('secret',str(r))
        self.assertEqual(self.router.journal.state(self.turn.operation_id()),'unknown')

    async def test_cancel_during_callback_returns_uncertain_not_false_failure(self):
        started,release=asyncio.Event(),asyncio.Event()
        async def slow(*args):
            started.set();await release.wait()
            return {'status':'completed','receipt_id':'receipt','summary':'done'}
        self.router.callbacks['reminder.list']=slow
        p=self.router.propose(self.turn,self.raw('reminder.list'))
        running=asyncio.create_task(self.router.execute(p['ticket'],self.turn))
        await started.wait();self.router.cancel(p['ticket']);release.set()
        r=await running
        self.assertEqual(r['status'],'unknown');self.assertEqual(r.get('summary'),'')

    async def test_ledger_contains_no_original_text_or_results(self):
        p=self.router.propose(self.turn,self.raw());self.router.approve(p['ticket'],self.turn)
        await self.router.execute(p['ticket'],self.turn)
        data=self.path.read_bytes()
        for text in (self.turn.source,'上课','已登记测试提醒','owned-receipt'):
            self.assertNotIn(text.encode('utf-8'),data)

    async def test_instruction_not_selected_by_keyword(self):
        for text in ('五分钟后叫我一下','明早不要叫我','还记得我选的那门课吗','哈哈哈'):
            self.assertEqual(instruction(dataclasses.replace(self.turn,source=text),now=self.now),instruction(self.turn,now=self.now))

    async def test_execute_mode_requires_persistent_journal(self):
        with self.assertRaisesRegex(RouterError,'journal_required'):Router(mode='execute')

    async def test_finish_write_failure_after_effect_returns_unknown_no_retry(self):
        p=self.router.propose(self.turn,self.raw())
        self.router.approve(p['ticket'],self.turn)
        with patch.object(self.router.journal,'finish',side_effect=OSError('persistent disk failure')) as finish:
            result=await self.router.execute(p['ticket'],self.turn)
        self.assertEqual(result['status'],'unknown')
        self.assertEqual(result.get('summary'),'')
        self.assertEqual(len(self.calls),1)
        self.assertEqual(finish.call_count,1)
        self.assertEqual(self.router.journal.state(self.turn.operation_id()),'pending')
        with self.assertRaises(RouterError):
            await self.router.execute(p['ticket'],self.turn)
        other=Router(mode='execute',journal=Journal(self.path),callbacks={'reminder.create':self.callback},clock=lambda:self.now)
        p=other.propose(self.turn,self.raw());other.approve(p['ticket'],self.turn)
        replay=await other.execute(p['ticket'],self.turn)
        self.assertEqual(replay['status'],'not_replayed')
        self.assertEqual(replay['prior_state'],'pending')
        self.assertEqual(len(self.calls),1)

    async def test_callback_exception_plus_finish_failure_is_unknown(self):
        async def broken(*args):
            self.calls.append(args)
            raise OSError('after possible effect')
        self.router.callbacks['reminder.list']=broken
        p=self.router.propose(self.turn,self.raw('reminder.list'))
        with patch.object(self.router.journal,'finish',side_effect=OSError('disk failure')):
            result=await self.router.execute(p['ticket'],self.turn)
        self.assertEqual(result['status'],'unknown')
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.router.journal.state(self.turn.operation_id()),'pending')

    async def test_cancellation_not_replaced_by_finish_io_failure(self):
        started=asyncio.Event()
        async def wait_forever(*args):
            self.calls.append(args);started.set()
            await asyncio.Future()
        self.router.callbacks['reminder.list']=wait_forever
        p=self.router.propose(self.turn,self.raw('reminder.list'))
        with patch.object(self.router.journal,'finish',side_effect=OSError('disk failure')):
            task=asyncio.create_task(self.router.execute(p['ticket'],self.turn))
            await started.wait();task.cancel()
            with self.assertRaises(asyncio.CancelledError):await task
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.router.journal.state(self.turn.operation_id()),'pending')
        with self.assertRaises(RouterError):await self.router.execute(p['ticket'],self.turn)
