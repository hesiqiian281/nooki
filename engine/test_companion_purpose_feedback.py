"""R5 experience feedback: assembly properties, never model-quality acceptance.

Only supplied dialogue fragments, a synthetic persona, and fake HTTP are used.
Inherited handler fixtures also recheck the original history/media boundaries.
"""
import copy
import json
import time
import unittest
from unittest.mock import patch

from core import behavior, chat_presentation, chatlog, config, personas, prompt, relation, runtime
import test_companion_feedback as text_fixture
import test_companion_media_feedback as media_fixture
from test_desktop_relation import A, Request


CARD = {
    'id': A, 'name': '合成偏好角色',
    'prompt_text': '喜欢白米饭。你吃的是饭，不是鱼。有人说鲸鱼吃鱼要纠正。',
    'card': {'identity': '合成角色，不是真实人设', 'examples': [
        {'user': '我有点累', 'her': '先休息，再继续做。'}]},
}
PURPOSE_HEADER = '【本轮回应目的】'
TASK_HEADER = '【工作内容完整性】'
INPUTS = (
    '今天老师讲课又像开了倍速，我脑子还停在上一页。',
    '不用帮我想办法，我就是想吐槽一下。',
    '刚看完题，我现在就是这个表情',
    '不用解题，我只是被题目吓了一跳。',
    '给我解释 Python 的列表和元组有什么区别，给个能运行的例子。',
    '中午吃鱼还是吃米饭？你自己选一个。',
    '你怎么看终末地？说说你自己的看法。',
    '这匹配真像抽签，刚开局就全跑了。我就抱怨一下。',
    '先这样，我去忙啦。',
)
OLD_ADVICE = '先缓一缓，再把题拍下来，下课补。'


class PurposePolicyTests(unittest.TestCase):
    def test_care_is_not_an_unconditional_next_step_and_work_names_input_limits(self):
        with patch.object(config, 'SYSTEM_PROMPT', ''), patch.object(prompt.memes, 'tags', return_value=[]):
            for desktop, group in ((True, False), (False, False), (False, True)):
                for mode in ('hybrid', 'companion'):
                    system = prompt.system_prompt(mode=mode, desktop=desktop, is_group=group, persona_snapshot=CARD)
                    self.assertNotIn('直接说明尚未执行，并给出用户可以自行采取的下一步', system)
                    self.assertIn('没有请求处理办法的日常小事，默认不追加处置步骤或检查式追问', system)
                    self.assertIn('迫近的严重危险', system)
                    self.assertIn('输入前提和限制', system)
            system = prompt.system_prompt(mode='work', desktop=True, persona_snapshot=CARD)
            self.assertIn('必要的下一步', system)
            self.assertIn('输入前提和限制', system)

    def test_local_topic_shape_does_not_decide_help_or_force_social_length(self):
        for mode in ('hybrid', 'companion'):
            for kind in ('chat', 'complaint', 'joke', 'question', 'media', 'attachment'):
                with self.subTest(mode=mode, kind=kind):
                    plan = behavior.response_plan(kind, mode=mode)
                    self.assertEqual(plan['length'], 'adaptive')
                    self.assertNotEqual(plan['tone'], '先接住情绪')
                    state = dict(mode=mode, event_kind=kind, reply_plan=plan)
                    block = behavior.prompt_block(state)
                    self.assertIn('不判断是否求助', block)
                    self.assertNotIn('客服式解决方案清单', block)
                    self.assertNotIn('半句即可', block)
        self.assertEqual(behavior.response_plan('question', mode='work')['length'], 'conclusion')

    def test_shared_purpose_once_no_mutation_of_persona_or_rewriting_old_advice(self):
        before = copy.deepcopy(CARD)
        with patch.object(config, 'SYSTEM_PROMPT', '合成总纲'), patch.object(prompt.memes, 'tags', return_value=[]):
            for desktop, group in ((True, False), (False, False), (False, True)):
                for mode in ('work', 'hybrid', 'companion'):
                    with self.subTest(desktop=desktop, group=group, mode=mode):
                        view = prompt.source_of(mode=mode, desktop=desktop, is_group=group,
                                                persona_snapshot=CARD)
                        system = prompt.with_turn_context(view['system'], '旧回复只作经过：' + OLD_ADVICE)
                        self.assertEqual(view['system'], prompt.system_prompt(mode=mode, desktop=desktop,
                            is_group=group, persona_snapshot=CARD))
                        self.assertEqual(system.count(PURPOSE_HEADER), int(mode != 'work'))
                        self.assertEqual(system.count(TASK_HEADER), 1)
                        self.assertIn(CARD['prompt_text'], system)
                        self.assertIn(CARD['card']['examples'][0]['her'], system)  # Original sample retained.
                        self.assertIn(OLD_ADVICE, system)  # No deletion/filtering of history to game the test.
                        self.assertIn('明确的身份与偏好约束不被旧回复或样例改写', system)
                        self.assertTrue(system.endswith(prompt._STYLE_GATE))
        self.assertEqual(CARD, before)

    def test_runnable_example_contract_and_channel_format_remain_distinct(self):
        with patch.object(prompt.memes, 'tags', return_value=[]), patch.object(config, 'SYSTEM_PROMPT', ''):
            for desktop in (False, True):
                for mode in ('work', 'hybrid', 'companion'):
                    system = prompt.system_prompt(mode=mode, desktop=desktop, persona_snapshot=CARD)
                    self.assertIn(TASK_HEADER, system)
                    self.assertIn('用捕获处理或注释隔离', system)
                    self.assertIn('不要声称运行过未实际运行的代码', system)
                    self.assertEqual('桌面代码请用带语言名的独立围栏' in system, desktop)
        # Synthetic illustrative output only. We do not run user or model code.
        example = ('列表可修改，元组元素不可替换。\n\n```python\nitems = [1, 2]\n'
                   'items[0] = 3\npoint = (1, 2)\ntry:\n    point[0] = 3\n'
                   'except TypeError:\n    print("元组元素不可替换")\nprint(items, point)\n```')
        self.assertEqual(chat_presentation.desktop_messages(example), [example])
        self.assertEqual(chat_presentation.paragraph_messages(example, mode='hybrid'), [example])


class PurposeWireTests(media_fixture.MediaWireTests):
    async def test_real_relationship_tiers_and_settled_boundary_reach_all_channels(self):
        """Use actual relationship context, not a mocked behavior tone alone."""
        self.purpose_review = []
        inputs = ('刚路过一家旧书店，闻到纸张的味道，心情突然好了点。',
                  '没事，后来找到了，我只是觉得刚才那一幕挺好笑。',
                  '认真帮我写列表去重函数，支持不可哈希元素，给完整例子和复杂度。')
        number = 1100
        with patch.object(relation, '_sync_life'), \
             patch.object(self.qq.prompt_context.life, 'compact_context', return_value=''), \
             patch.object(self.qq.prompt_context.life, 'context', return_value=''):
            for score in (35, 65, 90):
                for channel in ('desktop', 'qq_private', 'qq_group'):
                    for mode in ('hybrid', 'companion', 'work'):
                        runtime._cache['relation_default_mode'] = mode
                        scope = ('desktop:local-user:persona:' + A if channel == 'desktop' else
                                 'group:77777' if channel == 'qq_group' else 'private:12345')
                        who = A if channel == 'desktop' else '小鲸'
                        row = dict(conv=scope, persona=who,
                            user='local-user' if channel == 'desktop' else '12345',
                            affection=score, trust=score, mood=0, arousal=25, history=[])
                        relation._cache = dict(records=[row], modes={}, group_moods={})
                        relation._record_index_source = None
                        for text in inputs:
                            number += 1
                            with self.subTest(score=score, channel=channel, mode=mode, text=text):
                                chatlog._cache = {}
                                wire = await self.wire(channel, text, image=False, mode=mode, number=number)
                                self.purpose_review.append(dict(score=score, channel=channel,
                                    mode=mode, text=text, request=wire))
                                system = wire['messages'][0]['content']
                                self.assertEqual(wire['messages'][-1]['content'], text)
                                self.assertIn('输入前提和限制', system)
                                self.assertEqual((row['affection'], row['trust']), (score, score))
                                if mode == 'work':
                                    self.assertNotIn(PURPOSE_HEADER, system)
                                    self.assertNotIn(relation.tone_of(score), system)
                                else:
                                    # Ensure the formerly uncovered real tier actually reached HTTP.
                                    self.assertIn(relation.tone_of(score), system)
                                    for old in ('会主动关心两句', '主动找话题', '偶尔主动搭话'):
                                        self.assertNotIn(old, system)
                                    self.assertIn('已说明事情解决', system)
                                    self.assertIn('不再补预防办法', system)
                                    self.assertIn('不把未提供的原因、比较或近况补成事实', system)
                                    self.assertEqual(system.count(PURPOSE_HEADER), 1)
                                    self.assertTrue(system.endswith(prompt._RESPONSE_PURPOSE + prompt._STYLE_GATE))
        self.assertEqual(self.http.post.await_count, 81)
        self.bot.call_api.assert_not_awaited()

    async def test_shared_experience_and_close_relationship_do_not_create_a_question_task(self):
        self.purpose_review = []
        inputs = ('翻出以前的旧车票，一下想起那趟旅行了。',
                  '排了很久刚到我就卖完，后来吃上了，还是觉得这运气离谱。',
                  '路还在，放学路边那个小摊已经不见了。',
                  '认真求助：写 Python 列表去重函数，说明元素限制和空列表结果。')
        with patch.object(behavior.relation, 'get', return_value=dict(affection=80, trust=80)), \
             patch.object(behavior.relation, 'effective_mood', return_value=dict(mood=0, arousal=0)):
            for number, (channel, mode, text) in enumerate(
                    (channel, mode, text) for channel in ('desktop', 'qq_private', 'qq_group')
                    for mode in ('hybrid', 'companion', 'work') for text in inputs):
                with self.subTest(channel=channel, mode=mode, text=text):
                    wire = await self.wire(channel, text, image=False, mode=mode, number=900 + number)
                    self.purpose_review.append(dict(channel=channel, mode=mode, text=text, request=wire))
                    self.assertEqual(wire['messages'][-1]['content'], text)
                    system = wire['messages'][0]['content']
                    self.assertNotIn('可以主动追问或分享', system)
                    self.assertIn('输入前提和限制', system)
                    if mode != 'work':
                        self.assertEqual(system.count(PURPOSE_HEADER), 1)
                        self.assertIn('具体体验与变化', system)
                        self.assertIn('真实好奇', system)
                        self.assertIn('不必靠索取细节来维持对话', system)
                        self.assertTrue(system.endswith(prompt._RESPONSE_PURPOSE + prompt._STYLE_GATE))
                    else:
                        self.assertNotIn(PURPOSE_HEADER, system)
        self.assertEqual(self.http.post.await_count, 36)
        self.bot.call_api.assert_not_awaited()

    async def test_r11_new_complaint_preference_and_work_stay_one_call_in_all_channels(self):
        self.purpose_review = []
        inputs = ('刚买的奶茶洒了一桌，今天真是倒霉透了。',
                  '你更喜欢下雨天还是大晴天？说说你的看法。',
                  '去掉列表重复元素并保留顺序，元素可能是列表，说明限制。',
                  '明白了，谢谢，这个话题先到这里。')
        for index, (channel, text) in enumerate((channel, text)
                for channel in ('desktop', 'qq_private', 'qq_group') for text in inputs):
            wire = await self.wire(channel, text, image=False, mode='hybrid', number=750 + index)
            self.purpose_review.append(dict(channel=channel, text=text, request=wire))
            self.assertEqual(wire['messages'][-1]['content'], text)
            system = wire['messages'][0]['content']
            self.assertEqual(system.count(PURPOSE_HEADER), 1)
            self.assertIn('没有请求处理办法的日常小事，默认不追加处置步骤或检查式追问', system)
            self.assertIn('输入前提和限制', system)
            self.assertNotIn('直接说明尚未执行，并给出用户可以自行采取的下一步', system)
            self.assertTrue(system.endswith(prompt._RESPONSE_PURPOSE + prompt._STYLE_GATE))
        self.assertEqual(self.http.post.await_count, 12)
        self.bot.call_api.assert_not_awaited()

    async def test_new_topics_put_current_purpose_after_old_context_in_all_channels(self):
        self.purpose_review = []
        inputs = ('宿舍的门又吱呀响，听着像在给自己配音。',
                  '你怎么看收集旧车票这件事？我只问你的看法。',
                  '明白了，这个话题先到这里。',
                  '其实不用帮忙，我只是随口说说。',
                  '认真问：Python 怎么统计整数列表频次？给完整例子。')
        for index, (channel, mode, text) in enumerate(
                (channel, mode, text) for channel in ('desktop', 'qq_private', 'qq_group')
                for mode in ('hybrid', 'companion', 'work') for text in inputs):
            with self.subTest(channel=channel, mode=mode, text=text):
                scope = ('desktop:local-user:persona:' + A if channel == 'desktop' else
                         'group:77777' if channel == 'qq_group' else 'private:12345')
                old = [dict(role='assistant', content=OLD_ADVICE, ts=time.time() - 600,
                            kind='text', meta={'persona_id': A})]
                chatlog._cache = {scope: {'messages': copy.deepcopy(old)}}
                wire = await self.wire(channel, text, image=False, mode=mode, number=600 + index)
                self.purpose_review.append(dict(channel=channel, mode=mode, text=text, request=wire))
                system = wire['messages'][0]['content']
                self.assertEqual(system.count(PURPOSE_HEADER), int(mode != 'work'))
                self.assertEqual(wire['messages'][-1]['content'], text)
                self.assertEqual(chatlog._cache[scope]['messages'][:1], old)
                if mode != 'work':
                    self.assertTrue(system.endswith(prompt._RESPONSE_PURPOSE + prompt._STYLE_GATE))
                    self.assertIn('明确结束话题也是当前边界', system)
        self.assertEqual(self.http.post.await_count, 45)
        self.bot.call_api.assert_not_awaited()

    async def test_old_advice_and_current_boundary_reach_same_single_request_in_all_channels(self):
        self.purpose_review = []
        personas._cache['items'][0].update(copy.deepcopy(CARD))
        original = copy.deepcopy(personas._cache['items'][0])
        number = 200
        for channel in ('desktop', 'qq_private', 'qq_group'):
            for mode in ('hybrid', 'companion', 'work'):
                for text in INPUTS:
                    with self.subTest(channel=channel, mode=mode, text=text):
                        number += 1
                        scope = ('desktop:local-user:persona:' + A if channel == 'desktop' else
                                 'group:77777' if channel == 'qq_group' else 'private:12345')
                        stamp = time.time() - 60
                        rows = [dict(role='user', content='刚才在聊题目。', ts=stamp, kind='text', meta={'persona_id': A}),
                                dict(role='assistant', content=OLD_ADVICE, ts=stamp + 1,
                                     kind='text', meta={'persona_id': A})]
                        chatlog._cache = {scope: {'messages': copy.deepcopy(rows)}}
                        wire = await self.wire(channel, text, image=False, mode=mode, number=number)
                        self.purpose_review.append(dict(channel=channel, mode=mode, text=text, request=wire))
                        self.assertEqual(wire['messages'][-1]['content'], text)
                        system = wire['messages'][0]['content']
                        self.assertEqual(system.count(PURPOSE_HEADER), int(mode != 'work'))
                        self.assertIn(TASK_HEADER, system)
                        self.assertIn(CARD['prompt_text'], system)
                        self.assertIn(OLD_ADVICE, str(wire['messages']))
                        if mode != 'work':
                            self.assertIn('当前边界优先于历史', system)
                            self.assertIn('不以建议、安慰或追问作为必需的收尾', system)
                        self.assertEqual(wire['model'], 'fixture')
                        self.assertEqual(chatlog._cache[scope]['messages'][:2], rows)
        self.assertEqual(self.http.post.await_count, 81)
        self.bot.call_api.assert_not_awaited()
        self.assertEqual(personas._cache['items'][0], original)


class PurposeNaturalWireTests(text_fixture.RequestWireTests):
    async def test_desktop_natural_memory_protocol_keeps_purpose_without_new_authority(self):
        self.purpose_review = []
        text = INPUTS[1]
        chatlog._cache = {text_fixture.SCOPE: {'messages': copy.deepcopy(self.rows)}}
        with self.assertRaises(self.Captured):
            await self.app._send_chat(Request(dict(persona_id=A, text=text, mode='hybrid',
                                                   request_id='purpose-natural-wire')))
        self.assertEqual(len(self.captured), 1)
        wire = self.captured[0]
        self.purpose_review.append(dict(channel='desktop-natural', text=text, request=wire))
        self.assertEqual(wire['response_format'], {'type': 'json_object'})
        self.assertEqual(wire['messages'][0]['content'].count(PURPOSE_HEADER), 1)
        payload = json.loads(wire['messages'][-1]['content'])
        self.assertEqual(payload['sources'][-1]['text'], text)
        self.assertNotIn(PURPOSE_HEADER, str(payload['sources']))
        self.assertEqual(text_fixture.natural.pending._rows, {})
        self.assertEqual(chatlog._cache[text_fixture.SCOPE]['messages'][:2], self.rows)
