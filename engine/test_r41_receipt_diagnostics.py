"""R41 rejected-response audit: synthetic messages, never private responses."""
import copy
import json
import os
import unittest
from pathlib import Path
from unittest.mock import AsyncMock,patch
from test_r28_runtime import RuntimeChecks
from test_r35_shared_settings import SettingsChecks

CREATED='{{task}}这件事记在这里了。{{when}}，在{{target}}喊你一声。{{status}}；{{limit}}'
DUE='在{{target}}叫你：{{task}}。{{when}}；{{status}}。{{limit}}'
VALID={'registered':CREATED,'due':DUE}

def raw(value):return json.dumps(value,ensure_ascii=False)

def cases():
    return [
        ('valid',raw(VALID),True),
        ('markdown_fence','```json\n'+raw(VALID)+'\n```',False),
        ('plain_prose','合成提醒已经记下，稍后喊你。',False),
        ('duplicate_json_key','{"registered":"x","registered":"y","due":null}',False),
        ('extra_json_key',raw({**VALID,'reply':'extra'}),False),
        ('registered_type',raw({**VALID,'registered':None}),False),
        ('registered_length',raw({**VALID,'registered':CREATED+'合成'*150}),False),
        ('registered_controls',raw({**VALID,'registered':CREATED+'\u202e'}),False),
        ('missing_slot',raw({**VALID,'registered':CREATED.replace('{{status}}','')}),False),
        ('duplicate_slot',raw({**VALID,'registered':CREATED+'{{when}}'}),False),
        ('unknown_slot',raw({**VALID,'registered':CREATED+'{{extra}}'}),False),
        ('literal_punctuation',raw({**VALID,'registered':CREATED+'[]'}),False),
        ('literal_provided_target',raw({**VALID,'registered':CREATED+'在本机桌面。'}),False),
        ('only_due_claim',raw({**VALID,'due':DUE+'明天见。'}),False),
        ('registered_valid_due_null',raw({**VALID,'due':None}),False),
    ]

class BoundaryChecks(unittest.TestCase):
    def test_frozen_matrix_and_valid_control_show_satisfiable_but_strict_contract(self):
        from core import receipt_narration as v
        report=[]
        for name,body,allowed in cases():
            try:v.voice_templates(body);accepted=True;code='accepted'
            except (ValueError,TypeError,KeyError) as error:
                accepted=False;code=getattr(error,'reason',str(error) if str(error) in {'receipt_duplicate_key','receipt_schema','receipt_unconfirmed_due','receipt_slots','receipt_literal_claim'} else 'json_or_type')
            self.assertEqual(accepted,allowed,name)
            report.append({'case':name,'accepted':accepted,'finiteReason':code,'syntheticOnly':True})
        (Path(os.environ['BOT_DATA_DIR']).parent/'protocol-matrix.json').write_text(json.dumps(report,indent=2),encoding='utf-8')

    def test_unknown_result_must_not_get_successful_due_or_promise(self):
        from core import receipt_narration as v
        template='{{task}}这件事的结果是{{status}}。{{when}}，{{target}}。{{limit}}'
        self.assertEqual(v.voice_templates(raw({'registered':template,'due':None}),outcome='未知')['due'],None)
        for value in ({'registered':template,'due':DUE},{'registered':template+'放心我会','due':None}):
            with self.assertRaises(ValueError):v.voice_templates(raw(value),outcome='未知')

class ReasonChecks(RuntimeChecks):
    async def test_valid_registration_with_invalid_due_loses_both_and_opaque_reason(self):
        v=self.host.narrator;attempts=[]
        async def provider(_identity,request):
            attempts.append(request);request.observe('http_started')
            return raw({**VALID,'due':DUE+'明天见。'})
        v.provider=provider
        facts={'status':'已登记','when':'2026-11-14 17:30','target':'本机桌面','task':'合成事项','limit':'合成限制'}
        self.assertIsNone(await v.narrate(self.a,'synthetic-only-due-invalid',facts))
        state=v.status(self.a)
        self.assertEqual([state[k] for k in ('entered','providerStarted','httpStarted','completed')],[1,1,1,0])
        self.assertEqual(len(attempts),1)
        (Path(os.environ['BOT_DATA_DIR']).parent/'due-only-runtime.json').write_text(json.dumps(state),encoding='utf-8')
        # Intentionally fails on frozen R41: distinct checks collapse here.
        self.assertEqual(state['lastReason'],'reply_due_claim')

class AdapterChecks(SettingsChecks):
    async def capture(self,desktop=True,response=None):
        from core import receipt_narration as v,llm,config,reminders,relation
        identity=self.identity if desktop else v.QQVoiceIdentity('private:12345678',self.identity.persona_id,self.identity.name,self.identity.card)
        data={'status':'已登记','when':'2026-11-14 17:30','target':'本机桌面' if desktop else '当前QQ私聊','task':'合成事项','limit':v.LIMIT}
        request=v.ReceiptRequest('owned',1200,0,data,lambda:None)
        reply=response if response is not None else {'choices':[{'finish_reason':'stop','message':{'content':raw(VALID)}}],'usage':{'prompt_tokens':20,'completion_tokens':20,'total_tokens':40}}
        with patch.multiple(config,API_KEY='SYNTHETIC-NEVER-READ-KEY',MODEL='synthetic-model',BASE_URL='https://owned.invalid',SYSTEM_PROMPT='合成总纲'),patch.object(llm.usage,'over_budget',return_value=False),patch.object(reminders,'enabled',return_value=True),patch.object(relation,'mode_of',return_value='hybrid'),patch.object(llm,'_post',AsyncMock(return_value=reply)) as post:
            self.last_post=post
            result=await v.model_provider(identity,request)
        return result,post

    async def test_actual_prompt_desktop_prose_requirement_and_user_json_coexist(self):
        result,post=await self.capture();self.assertEqual(result,raw(VALID));post.assert_awaited_once()
        messages=post.call_args.args[1]
        self.assertIn('只输出对方能读的正文',messages[0]['content'])
        self.assertIn('仅输出JSON对象',messages[1]['content'])
        self.assertIn('每条最多280字符',messages[1]['content'])
        self.assertNotIn('事实词白名单',messages[1]['content'])
        (Path(os.environ['BOT_DATA_DIR']).parent/'synthetic-desktop-prompt.json').write_text(json.dumps(messages,ensure_ascii=False,indent=2),encoding='utf-8')

    async def test_actual_qq_prompt_allows_markers_while_receipt_contract_rejects_them(self):
        _,post=await self.capture(desktop=False)
        messages=post.call_args.args[1]
        self.assertIn('[表情:',messages[0]['content']);self.assertIn('不写工具标记',messages[1]['content'])
        (Path(os.environ['BOT_DATA_DIR']).parent/'synthetic-qq-prompt.json').write_text(json.dumps(messages,ensure_ascii=False,indent=2),encoding='utf-8')


class DetailedBoundaryChecks(unittest.TestCase):
    def test_finite_causes_without_response_text(self):
        from core import receipt_narration as v
        expected={'markdown_fence':'reply_json','plain_prose':'reply_json','duplicate_json_key':'reply_duplicate_key',
            'extra_json_key':'reply_keys','registered_type':'reply_registered_type','registered_length':'reply_registered_length',
            'registered_controls':'reply_registered_controls','missing_slot':'reply_registered_slots','duplicate_slot':'reply_registered_slots',
            'unknown_slot':'reply_registered_slots','literal_punctuation':'reply_registered_characters','literal_provided_target':'reply_registered_claim',
            'only_due_claim':'reply_due_claim','registered_valid_due_null':'reply_due_type'}
        for name,body,accepted in cases():
            if accepted:continue
            with self.subTest(name=name),self.assertRaises(v.ReplyValidationError) as caught:v.voice_templates(body)
            self.assertEqual(caught.exception.reason,expected[name]);self.assertEqual(str(caught.exception),expected[name])
            self.assertIsNone(caught.exception.__cause__)

    def test_differential_acceptance_same_as_frozen_r41(self):
        import sys,hashlib
        from types import ModuleType
        from core import receipt_narration as v
        before=Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1/candidate-ph1-r41-default-reminder/bundle/win-unpacked/resources/engine/core/receipt_narration.py'
        old=ModuleType('core._frozen_receipt_for_predicate');sys.modules[old.__name__]=old
        exec(compile(before.read_text(encoding='utf-8'),str(before),'exec'),old.__dict__)
        def accepted(module,body,outcome):
            try:return module.voice_templates(body,outcome=outcome)
            except (ValueError,TypeError,KeyError,AttributeError):return None
        probes=[(body,'已登记') for _,body,_ in cases()]
        suffixes=['','好。','\n','我会','提醒你。','到时','已经','明天','今天','桌面','QQ','已读','保证','1','[]','`','{{other}}','{{when}}','\x00','\u202e']
        for outcome in ('已登记','未知'):
            base=VALID if outcome=='已登记' else {'registered':'{{task}}这件事的结果是{{status}}。{{when}}，{{target}}。{{limit}}','due':None}
            for section in ('registered','due'):
                for suffix in suffixes:
                    value={**base,section:(base[section] or DUE)+suffix};probes.append((raw(value),outcome))
                for value in (None,False,42,[],{},'short'):
                    probes.append((raw({**base,section:value}),outcome))
        for body,outcome in probes:self.assertEqual(accepted(v,body,outcome),accepted(old,body,outcome))
        (Path(os.environ['BOT_DATA_DIR']).parent/'acceptance-equivalence.json').write_text(json.dumps({'syntheticCases':len(probes),'differences':0,'oldSourceSha256':hashlib.sha256(before.read_bytes()).hexdigest(),'scope':'finite regression matrix, not a proof for all strings'}),encoding='utf-8')
        (Path(os.environ['BOT_DATA_DIR']).parent/'finite-code-catalog.json').write_text(json.dumps(sorted(v.REPLY_REASONS)),encoding='utf-8')

    def test_unknown_promise_and_due_codes_keep_fail_closed(self):
        from core import receipt_narration as v
        template='{{task}}这件事的结果是{{status}}。{{when}}，{{target}}。{{limit}}'
        for value,reason in [({'registered':template,'due':DUE},'reply_unconfirmed_due'),({'registered':template+'我会','due':None},'reply_registered_promise')]:
            with self.assertRaises(v.ReplyValidationError) as caught:v.voice_templates(raw(value),outcome='未知')
            self.assertEqual(caught.exception.reason,reason)


class DetailedAdapterChecks(AdapterChecks):
    async def test_envelope_rejection_codes_are_finite_and_single_attempt(self):
        from core import receipt_narration as v
        base={'choices':[{'finish_reason':'stop','message':{'content':raw(VALID)}}]}
        rows=[({},'reply_response_shape'),({'choices':[]},'reply_response_shape'),({'choices':[None]},'reply_response_shape')]
        for finish in ('length','content_filter','PRIVATE-FINISH'):
            value=copy.deepcopy(base);value['choices'][0]['finish_reason']=finish;rows.append((value,'reply_finish'))
        value=copy.deepcopy(base);value['choices'][0]['message']['tool_calls']=[{}];rows.append((value,'reply_tools'))
        value=copy.deepcopy(base);value['choices'][0]['message']['content']={};rows.append((value,'reply_content'))
        value=copy.deepcopy(base);value['choices'][0]['message']['content']='SYNTHETIC-NEVER-READ-KEY';rows.append((value,'reply_sensitive_echo'))
        for response,reason in rows:
            with self.subTest(reason=reason),self.assertRaises(v.VoiceUnavailable) as caught:await self.capture(response=response)
            self.assertEqual(caught.exception.reason,reason);self.last_post.assert_awaited_once()
            self.assertNotIn('PRIVATE',str(caught.exception));self.assertNotIn('SYNTHETIC',str(caught.exception))
