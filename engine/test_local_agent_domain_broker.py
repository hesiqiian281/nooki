"""D2-1e authenticated loopback; fake identity ports + real owned SQLite."""
import asyncio
import ast
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from core.local_agent_domain_broker import create_domain_broker
from core.local_agent_domain_broker_wire import BrokerError, Codec, MAX_SEQUENCE
from core.local_agent_domain_directory import DomainDirectoryError, create_domain_directory, mark_transport_unknown
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal

ROOT=Path(__file__).resolve().parent.parent
POLICY=dict(usageDay="2026-10-28",configuredLimit=100,initialUsed=0,revision="owned-policy-v1")


class CodecTests(unittest.TestCase):
    def pair(self):
        key,session=secrets.token_bytes(32),secrets.token_hex(24)
        return Codec(key,session,"caller"),Codec(key,session,"broker")

    def test_roundtrip_and_replay_permanently_denied(self):
        a,b=self.pair()
        raw=a.encode("hello",{})
        self.assertEqual(b.decode(raw)["kind"],"hello")
        with self.assertRaisesRegex(BrokerError,"broker_frame_denied"):
            b.decode(raw)
        with self.assertRaisesRegex(BrokerError,"broker_channel_closed"):
            b.decode(a.encode("request",{}))

    def test_wrong_key_or_session_or_direction_denied(self):
        a,_=self.pair()
        raw=a.encode("hello",{})
        for b in (Codec(b"x"*32,a._session,"broker"),Codec(a._key,"f"*48,"broker"),Codec(a._key,a._session,"caller")):
            with self.assertRaisesRegex(BrokerError,"broker_frame_denied"):
                b.decode(raw)

    def test_duplicate_fields_noncanonical_utf8_and_oversize_denied(self):
        for raw in ('{"frame":{},"mac":"x","mac":"y"}', ' {"frame":{},"mac":"x"}',"x"*8193,"\ud800"):
            _,b=self.pair()
            with self.assertRaisesRegex(BrokerError,"broker_frame_denied"):
                b.decode(raw)

    def test_sequence_limit_does_not_renew(self):
        a,b=self.pair()
        for _ in range(MAX_SEQUENCE):
            b.decode(a.encode("request",{}))
        with self.assertRaisesRegex(BrokerError,"broker_channel_closed"):
            a.encode("request",{})

    def test_cross_protocol_envelope_does_not_authenticate(self):
        from core.local_agent_boot_wire import Codec as OldCodec
        a,b=self.pair()
        old=OldCodec(a._key,a._session,"main")
        with self.assertRaisesRegex(BrokerError,"broker_frame_denied"):
            b.decode(old.encode("hello",{}))


class BrokerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.owned=Path(tempfile.mkdtemp(prefix="d2-broker-owned-",dir=ROOT/".runtime-cache"))
        self.db=sqlite3.connect(self.owned/"quota.sqlite",isolation_level=None,timeout=.1)
        self.key,self.anchor=secrets.token_bytes(32),secrets.token_hex(24)
        initialize_owned_journal(enabled=True,connection=self.db,owner_cap=self.key,anchor=self.anchor,
            usage_day=POLICY["usageDay"],configured_limit=100,initial_used=0)
        self.now,self.live=1000,True
        self.j=open_domain_journal(enabled=True,connection=self.db,owner_cap=self.key,anchor=self.anchor,
            expected_epoch=1,expected_policy=POLICY,clock_ms=lambda:self.now)
        self.domain,self.owner,self.boot,self.store,self.caller,self.caller_boot=(object() for _ in range(6))
        self.peers={self.owner:dict(subject=self.owner,boot=self.boot,process=object(),alive=True,closed=False),
            self.caller:dict(subject=self.caller,boot=self.caller_boot,process=object(),alive=True,closed=False)}
        self.parents,self.bounds={},{}
        self.d=create_domain_directory(enabled=True,domain_lookup=lambda _:dict(owner=self.owner,boot=self.boot,
            store=self.store,epoch=1,revision="pin-v1"),peer_lookup=self.peers.get,parent_lookup=self.parents.get,
            bound_lookup=lambda p,r:self.bounds.get((p,r)),handover_lookup=lambda _:None,
            journal_lookup=lambda s,e:self.j if s is self.store and e==1 else None,clock_ms=lambda:self.now)
        self.b=create_domain_broker(enabled=True,clock_ms=lambda:self.now)
        self.sockets=[]
        self.expect_pending=False

    async def asyncTearDown(self):
        for _,writer,_ in self.sockets:
            writer.close()
            await writer.wait_closed()
        result=await self.b.close()
        self.assertEqual(result,not self.expect_pending)
        self.assertEqual(self.b.snapshot()["tasks"],0)
        self.assertEqual(self.b.snapshot()["sockets"],0)
        self.db.close()

    def enroll(self):
        proof,request=object(),object()
        self.parents[proof]=dict(parent=proof,domain=self.domain,caller=self.caller,callerBoot=self.caller_boot,
            participant="qq",expiresAtMs=31000,active=True)
        self.bounds[proof,request]=dict(parent=proof,request=request,inputBound=20,outputCap=40)
        admission=self.d.admit(proof)
        session=self.b.enroll(admission,(request,),caller_guard=lambda:self.live)
        return session,admission,request

    async def connect(self,session,*,wrong_key=False):
        boot=self.b.bootstrap(session)
        reader,writer=await asyncio.open_connection(boot["host"],boot["port"])
        codec=Codec(b"x"*32 if wrong_key else bytes.fromhex(boot["key"]),boot["session"],"caller")
        self.sockets.append((reader,writer,codec))
        writer.write((codec.encode("hello",{})+"\n").encode())
        await writer.drain()
        raw=await asyncio.wait_for(reader.readline(),2)
        if wrong_key:
            self.assertEqual(raw,b"")
        else:
            self.assertEqual(codec.decode(raw[:-1].decode())["payload"],dict(code="ready"))
        return reader,writer,codec,boot

    async def request(self,connection,op,ref,**extra):
        reader,writer,codec,_=connection
        writer.write((codec.encode("request",dict(op=op,ref=ref)|extra)+"\n").encode())
        await writer.drain()
        raw=await asyncio.wait_for(reader.readline(),2)
        return None if not raw else codec.decode(raw[:-1].decode())["payload"]

    async def test_default_off_and_strict_enablement(self):
        self.assertIsNone(create_domain_broker(clock_ms=object()))
        for flag in (1,None,"true"):
            with self.assertRaisesRegex(BrokerError,"enablement_invalid"):
                create_domain_broker(enabled=flag)

    async def test_unadmitted_json_cannot_enroll(self):
        with self.assertRaisesRegex(BrokerError,"broker_admission_denied"):
            self.b.enroll({"budget":1000},(object(),),caller_guard=lambda:True)

    async def test_no_reenrollment_or_extra_requests_after_start(self):
        s,admission,request=self.enroll()
        second=create_domain_broker(enabled=True,clock_ms=lambda:self.now)
        with self.assertRaisesRegex(BrokerError,"broker_admission_denied"):
            second.enroll(admission,(request,),caller_guard=lambda:True)
        await second.close()
        await self.b.start()
        with self.assertRaisesRegex(BrokerError,"broker_enrollment_closed"):
            self.b.enroll(admission,(request,),caller_guard=lambda:True)
        self.assertTrue(self.b.bootstrap(s))

    async def test_normal_single_intent_then_cancel_keeps_unknown(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        r=await self.request(c,"reserve",c[3]["requests"][0])
        self.assertEqual(r["code"],"reserved")
        self.assertEqual(await self.request(c,"dispatch",r["ticketRef"]),dict(code="dispatched"))
        self.assertEqual(await self.request(c,"cancel",r["ticketRef"]),dict(code="unknown"))
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)
        self.assertTrue(self.j.snapshot()["usageUnknown"])

    async def test_two_callers_share_one_atomic_hold(self):
        a,_,_=self.enroll()
        b,_,_=self.enroll()
        await self.b.start()
        ca,cb=await self.connect(a),await self.connect(b)
        results=await asyncio.gather(self.request(ca,"reserve",ca[3]["requests"][0]),self.request(cb,"reserve",cb[3]["requests"][0]))
        self.assertEqual(sorted(r["code"] for r in results),["journal_exhausted","reserved"])
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_bad_handshake_has_zero_actions_and_no_bootstrap_retry(self):
        s,_,_=self.enroll()
        await self.b.start()
        await self.connect(s,wrong_key=True)
        self.assertEqual(self.j.snapshot()["attempts"],0)
        self.assertEqual(self.b.snapshot()["authenticated"],0)
        with self.assertRaisesRegex(BrokerError,"broker_bootstrap_denied|broker_channel_closed"):
            self.b.bootstrap(s)

    async def test_wire_cannot_set_budget_account_or_path(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        self.assertIsNone(await self.request(c,"reserve",c[3]["requests"][0],budget=1000,account="claimed",path="claimed"))
        self.assertEqual(self.j.snapshot()["attempts"],0)

    async def test_publish_or_recover_not_wire_operations(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        self.assertIsNone(await self.request(c,"publish",c[3]["requests"][0]))
        self.assertEqual(self.j.snapshot()["attempts"],0)

    async def test_cross_client_ticket_denied(self):
        a,_,_=self.enroll()
        b,_,_=self.enroll()
        await self.b.start()
        ca,cb=await self.connect(a),await self.connect(b)
        r=await self.request(ca,"reserve",ca[3]["requests"][0])
        self.assertIsNone(await self.request(cb,"dispatch",r["ticketRef"]))
        self.assertEqual(self.j.snapshot()["unsettledRequests"],0)
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_duplicate_request_ref_never_replays(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        await self.request(c,"reserve",c[3]["requests"][0])
        self.assertIsNone(await self.request(c,"reserve",c[3]["requests"][0]))
        self.assertEqual(self.j.snapshot()["attempts"],1)

    async def test_expiry_after_reserve_no_refund_or_new_grant(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        r=await self.request(c,"reserve",c[3]["requests"][0])
        self.now=31000
        self.assertIsNone(await self.request(c,"dispatch",r["ticketRef"]))
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)
        self.assertEqual(self.j.snapshot()["unsettledRequests"],0)

    async def test_lost_dispatch_ack_marks_unknown_without_refund(self):
        a,_,_=self.enroll()
        b,_,_=self.enroll()
        await self.b.start()
        ca,cb=await self.connect(a),await self.connect(b)
        original=self.b._write
        async def drop(writer,row,kind,payload):
            if payload.get("code")=="dispatched":
                writer.transport.abort()
                raise OSError("OWNED_DROP_ACK")
            await original(writer,row,kind,payload)
        self.b._write=drop
        r=await self.request(ca,"reserve",ca[3]["requests"][0])
        self.assertIsNone(await self.request(ca,"dispatch",r["ticketRef"]))
        self.assertTrue(self.j.snapshot()["usageUnknown"])
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)
        self.assertEqual(await self.request(cb,"reserve",cb[3]["requests"][0]),dict(code="journal_usage_unknown"))

    async def test_cleanup_failure_is_pending_and_never_retried(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        r=await self.request(c,"reserve",c[3]["requests"][0])
        await self.request(c,"dispatch",r["ticketRef"])
        calls=0
        def fail(**_):
            nonlocal calls
            calls+=1
            raise OSError("OWNED_PRIVATE_FAILURE")
        self.j.mark_transport_unknown=fail
        self.expect_pending=True
        c[1].close()
        await c[1].wait_closed()
        self.assertFalse(await self.b.close())
        self.assertTrue(self.b.snapshot()["cleanupPending"])
        self.assertEqual(calls,1)
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_lost_reserve_ack_holds_budget_without_dispatch(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        original=self.b._write
        async def drop(writer,row,kind,payload):
            if payload.get("code")=="reserved":
                writer.transport.abort()
                raise OSError("OWNED_DROP_RESERVE_ACK")
            await original(writer,row,kind,payload)
        self.b._write=drop
        self.assertIsNone(await self.request(c,"reserve",c[3]["requests"][0]))
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)
        self.assertEqual(self.j.snapshot()["unsettledRequests"],0)
        with self.assertRaises(BrokerError):
            self.b.bootstrap(s)

    async def test_late_dispatch_reply_after_expiry_is_not_delivered(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        original=self.b._write
        async def late(writer,row,kind,payload):
            if payload.get("code")=="dispatched":
                self.now=31000
            await original(writer,row,kind,payload)
        self.b._write=late
        r=await self.request(c,"reserve",c[3]["requests"][0])
        self.assertIsNone(await self.request(c,"dispatch",r["ticketRef"]))
        self.assertTrue(self.j.snapshot()["usageUnknown"])
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_parent_cancelled_before_dispatch_reply_never_gets_ack(self):
        s,admission,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        original=self.b._write
        async def cancel(writer,row,kind,payload):
            if payload.get("code")=="dispatched":
                self.parents[admission._row["proof"]]["active"]=False
            await original(writer,row,kind,payload)
        self.b._write=cancel
        r=await self.request(c,"reserve",c[3]["requests"][0])
        self.assertIsNone(await self.request(c,"dispatch",r["ticketRef"]))
        self.assertTrue(self.j.snapshot()["usageUnknown"])
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_domain_source_changes_before_dispatch_reply_never_gets_ack(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        original=self.b._write
        async def replace(writer,row,kind,payload):
            if payload.get("code")=="dispatched":
                self.store=object()
            await original(writer,row,kind,payload)
        self.b._write=replace
        r=await self.request(c,"reserve",c[3]["requests"][0])
        self.assertIsNone(await self.request(c,"dispatch",r["ticketRef"]))
        self.assertTrue(self.j.snapshot()["usageUnknown"])
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_caller_identity_change_latches_and_never_dispatches(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        r=await self.request(c,"reserve",c[3]["requests"][0])
        self.live=False
        self.assertIsNone(await self.request(c,"dispatch",r["ticketRef"]))
        self.live=True
        with self.assertRaises(BrokerError):
            self.b.bootstrap(s)
        self.assertEqual(self.j.snapshot()["unsettledRequests"],0)
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_clock_rollback_latches_channel(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        self.now=999
        self.assertIsNone(await self.request(c,"reserve",c[3]["requests"][0]))
        self.now=1000
        with self.assertRaises(BrokerError):
            self.b.bootstrap(s)
        self.assertEqual(self.j.snapshot()["attempts"],0)

    async def test_invalid_socket_utf8_has_zero_actions(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        c[1].write(b"\xff\n")
        await c[1].drain()
        self.assertEqual(await asyncio.wait_for(c[0].readline(),2),b"")
        self.assertEqual(self.j.snapshot()["attempts"],0)

    async def test_oversized_socket_frame_has_zero_actions(self):
        s,_,_=self.enroll()
        await self.b.start()
        c=await self.connect(s)
        c[1].write(b"x"*8194+b"\n")
        await c[1].drain()
        self.assertEqual(await asyncio.wait_for(c[0].readline(),2),b"")
        self.assertEqual(self.j.snapshot()["attempts"],0)

    async def test_cleanup_cannot_use_json_or_another_parent_ticket(self):
        _,a,request=self.enroll()
        _,b,_=self.enroll()
        ticket=a.reserve(request)
        for client,claimed,code in ((a,{},"directory_ticket_denied"),(b,ticket,"directory_ticket_denied"),
                ({},ticket,"directory_client_denied")):
            with self.assertRaisesRegex(DomainDirectoryError,"^"+code+"$"):
                mark_transport_unknown(client,claimed)
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_cleanup_after_epoch_change_cannot_mutate_new_owner(self):
        _,admission,request=self.enroll()
        ticket=admission.reserve(request)
        admission.dispatch(ticket)
        self.db.execute("UPDATE quota_meta SET epoch=2")
        before=self.db.execute("SELECT state,input_cap,output_cap,owner_epoch FROM quota_attempts").fetchall()
        with self.assertRaisesRegex(DomainDirectoryError,"^directory_cleanup_pending$"):
            mark_transport_unknown(admission,ticket)
        self.assertEqual(self.db.execute("SELECT state,input_cap,output_cap,owner_epoch FROM quota_attempts").fetchall(),before)

    async def test_close_stops_unauthenticated_socket_and_is_idempotent(self):
        s,_,_=self.enroll()
        await self.b.start()
        boot=self.b.bootstrap(s)
        reader,writer=await asyncio.open_connection(boot["host"],boot["port"])
        self.sockets.append((reader,writer,None))
        self.assertTrue(await self.b.close())
        self.assertEqual(await asyncio.wait_for(reader.readline(),2),b"")
        self.assertTrue(await self.b.close())

    async def test_state_only_cleanup_after_expiry_never_refunds_reserved(self):
        _,admission,request=self.enroll()
        ticket=admission.reserve(request)
        self.now=31000
        mark_transport_unknown(admission,ticket)
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)
        self.assertFalse(self.j.snapshot()["usageUnknown"])

    async def test_state_only_cleanup_after_expiry_retains_dispatched_unknown(self):
        _,admission,request=self.enroll()
        ticket=admission.reserve(request)
        admission.dispatch(ticket)
        self.now=31000
        mark_transport_unknown(admission,ticket)
        self.assertTrue(self.j.snapshot()["usageUnknown"])
        self.assertEqual(self.j.snapshot()["reservedTokens"],60)

    async def test_no_provider_budget_creation_or_production_assembly(self):
        path=ROOT/"engine/core/local_agent_domain_broker.py"
        tree=ast.parse(path.read_text(encoding="utf-8"))
        calls={n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)}
        self.assertFalse(calls & {"Popen","kill","terminate","execute","admit","publish","open"})
        for file in ("desktop/main.js","engine/bot.py","engine/core/local_agent_parent_registry.py"):
            self.assertNotIn("local_agent_domain_broker",(ROOT/file).read_text(encoding="utf-8"))


@unittest.skipUnless(sys.platform=="win32","original Popen handle source is Windows-only")
class OwnedProcessBrokerTests(unittest.TestCase):
    def test_two_actual_owned_callers_and_handles_are_reclaimed(self):
        run=subprocess.run([sys.executable,str(ROOT/"scripts/local-agent-domain-broker-probe.py"),
            "--owned-broker-probe"],cwd=ROOT,capture_output=True,text=True,timeout=40,
            creationflags=subprocess.CREATE_NO_WINDOW)
        self.assertEqual(run.returncode,0,run.stderr)
        result=json.loads(run.stdout)
        self.assertTrue(result["passed"])
        self.assertTrue(result["simultaneousLiveCallers"])
        self.assertEqual(result["authenticated"],2)
        self.assertEqual(result["reservedTokens"],60)
        self.assertEqual(sum(r["fakeSenderCalls"] for r in result["results"]),1)
        self.assertTrue(result["disconnectUnknownRetained"])
        self.assertEqual(result["watchdogKills"],0)
        self.assertEqual(result["clientExits"],[0,0])
        self.assertEqual(result["ownerExitCode"],0)
        self.assertEqual(result["peer"]["ownedHandles"],0)
        self.assertEqual(result["peer"]["originalHandlesPending"],0)
        self.assertFalse(result["broker"]["cleanupPending"])
        self.assertEqual(result["broker"]["tasks"],0)
        self.assertEqual(result["broker"]["sockets"],0)
        self.assertFalse(result["globalHardLimitGuaranteed"])
