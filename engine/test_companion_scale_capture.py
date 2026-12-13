"""Capture fixed system templates via actual QQ handlers; no model generation."""
import copy
from contextlib import ExitStack
import json
from pathlib import Path
import sys
from unittest.mock import AsyncMock,patch

import companion_ab_experiment as ab
import companion_on1_review as package_review
import companion_scale_materials as materials
from core import chatlog,config,known,memory,personas,prompt,relation,runtime
from test_companion_media_feedback import MediaWireTests
from test_companion_sync import ChannelWireTests
from test_desktop_relation import A

ROOT=Path(__file__).resolve().parents[1]
PERSONAS=ROOT/'.runtime-cache/companion-controlled-review/dsh-persona-offline-rkcconfb/persona-cards.synthetic.json'
FIXED_TIME=1794299400
PENDING='__PENDING_SCALE_ASSISTANT_NOT_A_MODEL_REPLY__'


class ScaleCaptureTests(MediaWireTests):
    async def test_frozen_templates_actual_handlers_and_persona_packages(self):
        self.records=[];self.routes=[];self.active_turn=None;self.pair_audits=[]
        cards=json.loads(PERSONAS.read_text(encoding='utf-8'))
        texts={arm:personas.render(cards[arm]) for arm in ('O','N1')}
        self.assertEqual(ab.hashlib.sha256(texts['O'].encode()).hexdigest(),
            '7e67054956676331a4de1fed36f506f36f2d74c6ab4e89f4a827fa3a50ce0511')
        self.assertEqual(ab.hashlib.sha256(texts['N1'].encode()).hexdigest(),
            '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2')
        self.cards=cards
        original_context=ChannelWireTests.context
        def context(case,group=False,to_me=True):
            ctx=original_context(case,group,to_me)
            ctx.event.time=FIXED_TIME+self.turn_index*60
            if group:
                uid,name={'甲':('12345','阿砾'),'乙':('23456','阿遥')}[self.active_turn['speaker']]
                ctx.user_id=uid;ctx.hist_key=ctx.key+':'+uid
                ctx.event.user_id=int(uid);ctx.event.sender.user_id=int(uid)
                ctx.event.sender.nickname=name;ctx.event.sender.card=name
            return ctx
        async def capture(url,**kw):
            frames=[];frame=sys._getframe()
            while frame:
                name=Path(frame.f_code.co_filename).name
                if name in ('deepseek_chat.py','chat_service.py','llm.py'):
                    frames.append(dict(file=name,function=frame.f_code.co_name))
                frame=frame.f_back
            self.routes.append(dict(endpoint=url,frames=frames))
            self.captured.append(copy.deepcopy(kw['json']))
            raise self.Captured()
        with ExitStack() as stack:
            for manager in (
                patch.multiple(config,MODEL=materials.MODEL,MAX_TOKENS=1200,TEMPERATURE=1.05,
                    SAMPLING_EXTRAS=True,TOP_P=.92,FREQUENCY_PENALTY=.35,PRESENCE_PENALTY=.2,
                    LLM_RETRIES=0,BOT_ADMINS={'12345'}),
                patch.object(ChannelWireTests,'context',context),
                patch.object(self.http.post,'side_effect',capture),
                patch.object(relation,'_sync_life'),patch.object(relation,'group_mood',return_value=None),
                patch.object(self.qq.prompt_context.life,'compact_context',return_value=''),
                patch.object(self.qq.prompt_context.life,'context',return_value=''),
                patch.object(self.qq.FEATURE,'setting',side_effect=lambda k:2 if k=='PERSONA_ANCHOR_EVERY' else 0),
                patch.object(self.qq.names,'member_name',AsyncMock(side_effect=lambda *a,**kw:
                    {'12345':'阿砾','23456':'阿遥','99999':'鲸鱼娘'}.get(str(a[-1]),'合成群友'))),
                patch.object(known,'member',side_effect=lambda scope,uid:
                    dict(id=str(uid),name={'12345':'阿砾','23456':'阿遥','99999':'鲸鱼娘'}.get(str(uid),''))),
                patch.object(known,'members',return_value=[
                    dict(id='12345',name='阿砾'),dict(id='23456',name='阿遥'),dict(id='99999',name='鲸鱼娘')]),
                patch.object(known,'name_collisions',return_value={})):
                stack.enter_context(manager)
            data=materials.source_inputs(ROOT)
            for kind in ('continuous','fixed'):
                for case in data[kind]:
                    for index,current in enumerate(case['turns']):
                        self.turn_index=index;self.active_turn=current
                        if kind=='continuous':
                            prefix=[]
                            for previous in case['turns'][:index]:
                                prefix.extend([dict(role='user',content=previous['text']),
                                               dict(role='assistant',content=PENDING)])
                        else:prefix=copy.deepcopy(case['prefix'])
                        for arm in ('O','N1'):
                            group=case['channel']=='qq_group'
                            uid={'甲':'12345','乙':'23456'}[current['speaker']]
                            scope='group:77777' if group else 'private:12345'
                            hist_scope=scope+':'+uid if group else scope
                            personas._cache=dict(current=A,bindings={scope:A},items=[copy.deepcopy(cards[arm])])
                            runtime._cache={'relation_inject':True}
                            relation._cache={'records':[],'modes':{},'group_moods':{}}
                            relation._record_index_source=None;relation._record_index={};relation._record_index_size=-1
                            memory._cache={'facts':[]};memory._RECALL_STATE={}
                            rows=[dict(row,ts=FIXED_TIME-120+n,kind='text',meta={'persona_id':A})
                                  for n,row in enumerate(prefix)]
                            # Native QQ groups summarize history inside system. Capture their
                            # history-free branch, then add full experiment role history later.
                            # The production timeline projection is not changed or simulated as full.
                            chatlog._cache={hist_scope:dict(messages=[] if group else copy.deepcopy(rows),
                                user_turns=sum(x['role']=='user' for x in prefix))}
                            with patch('time.time',return_value=FIXED_TIME+index*60):
                                request=await self.wire(case['channel'],current['text'],image=False,mode='hybrid',
                                    persona_name=cards[arm]['name'])
                            self.assertEqual(request['messages'][-1],dict(role='user',content=current['text']))
                            self.assertEqual(request['messages'][1:-1],[] if group else prefix)
                            system=request['messages'][0]['content']
                            if group:
                                self.assertIn('【群聊时间线】',system)
                                self.assertIn(current['text'].replace('\n',' ')[:200],system)
                                self.assertIn('群名片「鲸鱼娘」',system)
                            self.assertEqual(system.count(texts[arm]),1)
                            self.assertNotIn(PENDING,system)
                            for name in ('_SOCIAL_CONTRACT','_SOCIAL_EXAMPLES','_RESPONSE_PURPOSE',
                                         '_TASK_CONTENT_GUIDE','_PRACTICAL_SAFETY','_KNOWLEDGE_BOUNDARY'):
                                self.assertEqual(system.count(getattr(prompt,name)),1)
                            self.assertEqual(prompt._GROUP_STYLE_GUIDE in system,group)
                            self.assertTrue({'_handle_chat_turn','generate','chat_with_history','_post'}
                                            <= {x['function'] for x in self.routes[-1]['frames']})
                            self.records.append(dict(id=case['id']+f'/t{index+1}/'+arm,kind=kind,
                                channel=case['channel'],scene=case['id'],turn=index+1,arm=arm,
                                system=copy.deepcopy(request['messages'][0]),current=copy.deepcopy(request['messages'][-1]),
                                fixedPrefix=prefix if kind=='fixed' else None,
                                historyPlaceholderRows=len(prefix),rawHandlerRequest=request,
                                nativeCapturedHistoryRows=0 if group else len(prefix),
                                experimentalGroupFullRoleHistory=group,
                                actualRoute=self.routes[-1],futureHistoryNotFrozen=kind=='continuous' and index>0,
                                personaSHA256=ab.hashlib.sha256(texts[arm].encode()).hexdigest(),
                                sampleBlock=personas.example_reminder(scope,current['text']),
                                anchorBlock=personas.anchor_block(scope,chatlog.turn_count(hist_scope),2,text=current['text']),
                                groupStyleBlock=('【当前人设的群聊行为】'+personas.group_style(scope,current['text']))
                                    if group and personas.group_style(scope,current['text']) else '',
                                publicRulesVerifiedOnce=True,samplingEnvelopeWillBeProjected=True))
                            self.bot.call_api.assert_not_awaited()
                        o,n=self.records[-2:]
                        old=copy.deepcopy(o['rawHandlerRequest']);group_old=o['groupStyleBlock'];group_new=n['groupStyleBlock']
                        if group_old:
                            self.assertIn(group_old,old['messages'][0]['content'])
                            old['messages'][0]['content']=old['messages'][0]['content'].replace(
                                group_old,group_new,1) if group_new else old['messages'][0]['content'].replace(group_old+'\n\n','',1)
                        else:self.assertFalse(group_new)
                        audit=package_review.audit_pair(old,n['rawHandlerRequest'],texts['O'],texts['N1'],
                            o['sampleBlock'],n['sampleBlock'],o['anchorBlock'],n['anchorBlock'])
                        self.pair_audits.append(dict(scene=case['id'],turn=index+1,
                            groupStyleDifference=group_old!=group_new,**audit))
        self.assertEqual(len(self.records),192)
        self.assertEqual(len(self.pair_audits),96)
