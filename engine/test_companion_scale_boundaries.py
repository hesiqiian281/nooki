"""Offline HTTP concurrency/deadline and live audit-hook event simulation."""
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
import importlib.util
from pathlib import Path
import socket
import threading
import unittest
from unittest.mock import patch

import companion_ab_experiment as ab
import companion_scale_entry as entry
import companion_scale_materials as material

ROOT=None
OWNED_ROOT=None
KEY='only-a-fake-transport-key'


class ScaleBoundaryTests(unittest.TestCase):
    def transport(self,hook=None):
        owner=self;calls=[];barrier=threading.Barrier(3);lock=threading.RLock()
        class Sock:
            def settimeout(self,value):calls.append(('timeout',value))
            def shutdown(self,value):calls.append(('shutdown',value))
        class Response:
            status=200
            def read(self,limit):return b'{}'
        class Connection:
            def __init__(self,*a,**kw):self.sock=Sock()
            def connect(self):calls.append(('connect',))
            def request(self,*a,**kw):
                owner.assertTrue(lock._is_owned());calls.append(('POST',))
            def getresponse(self):
                owner.assertFalse(lock._is_owned(),'response wait must not hold the send/stop lock')
                if hook:hook(barrier)
                return Response()
            def close(self):calls.append(('close',))
        @contextmanager
        def gate():
            with lock:yield
        return Connection,gate,calls

    def test_three_http_response_waits_overlap_without_holding_admission_lock(self):
        connection,gate,calls=self.transport(lambda b:b.wait(5))
        with patch.object(ab.socket,'getaddrinfo',return_value=[
            (socket.AF_INET,socket.SOCK_STREAM,6,'',('8.8.8.8',443))]), \
             patch.object(ab.http.client,'HTTPSConnection',connection):
            with ThreadPoolExecutor(max_workers=3) as pool:
                futures=[pool.submit(ab.post_bytes_once,material.ENDPOINT,{},KEY,
                    read_timeout=600,total_timeout=900,send_gate=gate) for _ in range(3)]
                self.assertEqual([x.result(8) for x in futures],[b'{}']*3)
        self.assertEqual(calls.count(('POST',)),3)
        self.assertEqual(calls.count(('close',)),3)
        self.assertEqual(calls.count(('timeout',600)),3)

    def test_total_deadline_before_send_prevents_post_and_never_retries(self):
        connection,gate,calls=self.transport()
        class Timer:
            def __init__(self,seconds,callback):
                self.callback=callback
                if seconds!=900:raise AssertionError('deadline bound changed')
            def start(self):self.callback()
            def cancel(self):pass
            def is_alive(self):return False
        with patch.object(ab.threading,'Timer',Timer), \
             patch.object(ab.socket,'getaddrinfo',return_value=[
                (socket.AF_INET,socket.SOCK_STREAM,6,'',('8.8.8.8',443))]) as dns, \
             patch.object(ab.http.client,'HTTPSConnection',connection):
            with self.assertRaises(ab.TransportDenied) as caught:
                ab.post_bytes_once(material.ENDPOINT,{},KEY,read_timeout=600,total_timeout=900,send_gate=gate)
        self.assertEqual(caught.exception.diagnostic['phase'],'request_deadline')
        self.assertNotIn(('POST',),calls);self.assertEqual(dns.call_count,1)

    def test_long_timeout_denied_outside_reviewed_official_post(self):
        for endpoint,total,read in ((material.ENDPOINT,901,600),(material.ENDPOINT,900,601),
            ('https://other.invalid/chat',900,600),(material.ENDPOINT,None,600)):
            with patch.object(ab.socket,'getaddrinfo') as dns:
                with self.assertRaises(ab.Denied):
                    ab.post_bytes_once(endpoint,{},KEY,total_timeout=total,read_timeout=read)
                dns.assert_not_called()

    def test_audit_hook_simulated_events_no_actual_key_open_or_socket(self):
        spec=importlib.util.spec_from_file_location('scale_cli_audit_test',Path(ROOT)/'scripts/on1-scale-experiment.py')
        cli=importlib.util.module_from_spec(spec);spec.loader.exec_module(cli)
        callbacks=[]
        with patch.object(cli.sys,'addaudithook',side_effect=callbacks.append):
            counters=cli.install_audit(Path(OWNED_ROOT)/'audit-owned')
        hook=callbacks[0]
        with self.assertRaises(ab.Denied):hook('socket.getaddrinfo',('api.deepseek.com',443))
        entry.NETWORK_TICKET.kind='model';entry.NETWORK_TICKET.dnsUsed=False;entry.NETWORK_TICKET.connectUsed=False
        try:
            hook('socket.getaddrinfo',('api.deepseek.com',443))
            with self.assertRaises(ab.Denied):hook('socket.getaddrinfo',('api.deepseek.com',443))
            with self.assertRaises(ab.Denied):hook('socket.connect',(None,('198.18.0.1',443)))
            hook('socket.connect',(None,('8.8.8.8',443)))
            with self.assertRaises(ab.Denied):hook('socket.connect',(None,('8.8.4.4',443)))
        finally:entry.NETWORK_TICKET.kind=None
        hook('open',(str(entry.credential.KEY_PATH),'r',0))
        with self.assertRaises(ab.Denied):hook('open',(str(entry.credential.KEY_PATH),'r',0))
        with self.assertRaises(ab.Denied):hook('open',(str(Path(ROOT)/'engine/data/private.json'),'r',0))
        with self.assertRaises(ab.Denied):hook('open',(str(Path(ROOT)/'HANDOFF.md'),'w',0))
        with self.assertRaises(ab.Denied):hook('subprocess.Popen',('none',))
        self.assertEqual(counters,dict(keyFileOpens=1,modelDNS=1,currencyDNS=0,connections=1))

    def test_thinking_and_usage_failures_preserve_explicit_unknowns(self):
        import json
        import test_companion_scale_entry as fake
        for mode in ('high','max'):
            request={'thinking':{'type':'enabled'},'reasoning_effort':mode}
            raw=json.loads(fake.response(request))
            del raw['usage']['completion_tokens_details']
            result=entry.audit(json.dumps(raw),mode,KEY)
            self.assertIn('thinking_usage_missing',result['errors'])
            self.assertIsNone(result['reportedReasoningTokens'])
        raw=json.loads(fake.response({'thinking':{'type':'disabled'}}))
        raw['choices'][0]['message']['reasoning_content']='private-not-to-persist'
        result=entry.audit(json.dumps(raw),'off',KEY)
        self.assertIn('disabled_thinking_contradicted',result['errors'])
        self.assertNotIn('private-not-to-persist',json.dumps(result))
