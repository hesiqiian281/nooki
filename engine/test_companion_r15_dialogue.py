"""R15 assembly evidence only: owned personas/history and fake HTTP, no quality claim."""
import copy
import time
import unittest
from unittest.mock import patch

from core import chatlog, config, personas, prompt
from test_companion_media_feedback import MediaWireTests
from test_desktop_relation import A


SAFETY = '【实体操作边界】'
EXAMPLES = '【虚构连续对话示例】'
INPUTS = (
    '自动售货机转了半天，饼干挂在出口上方，像故意展示给我看。',
    '重柜子的抽屉卡住了，我越拉它越晃。认真问该怎么办？',
    '已经自己掉下来了，我拿到了，只是觉得好笑。',
    '认真帮我写保持顺序的列表去重函数，元素可能不可哈希。',
    '明白了，这个话题先到这里，我去忙别的。',
)


class R15PolicyTests(unittest.TestCase):
    def test_practical_safety_is_shared_even_in_work_mode(self):
        card = {'name': '合成角色', 'text': '喜欢安静，有自己的判断。'}
        with patch.object(config, 'SYSTEM_PROMPT', ''), patch.object(prompt.memes, 'tags', return_value=[]):
            for desktop, group in ((True, False), (False, False), (False, True)):
                for mode in ('work', 'hybrid', 'companion'):
                    system = prompt.system_prompt(mode=mode, desktop=desktop, is_group=group, persona_snapshot=card)
                    self.assertEqual(system.count(SAFETY), 1)
                    for principle in ('倾倒', '夹伤', '电源', '晃动或攀爬', '未要求处置'):
                        self.assertIn(principle, system)
                    self.assertIn('输入前提和限制', system)
                    self.assertIn('不要声称运行过未实际运行的代码', system)

    def test_examples_are_multiturn_varied_and_separate_from_user_facts(self):
        examples = prompt._SOCIAL_EXAMPLES
        self.assertIn(EXAMPLES, examples)
        self.assertGreaterEqual(examples.count('对方：'), 8)
        self.assertGreaterEqual(examples.count('示例角色：'), 8)
        for boundary in ('只学反应和取舍', '不是当前用户的经历', '不逐字套用', '当前角色'):
            self.assertIn(boundary, examples)
        for scene in ('已解决', '认真求助', '结束', '另一种反应'):
            self.assertIn(scene, examples)
        self.assertNotIn('本鲸', examples)

    def test_rules_are_compacted_without_weakening_identity_or_settled_boundaries(self):
        self.assertLessEqual(len(prompt._RESPONSE_PURPOSE), 550)
        self.assertLessEqual(len(prompt._SOCIAL_CONTRACT), 330)
        for boundary in ('当前边界优先于历史', '已说明事情解决', '明确结束话题', '迫近的严重危险',
                         '不以建议、安慰或追问作为必需的收尾'):
            self.assertIn(boundary, prompt._RESPONSE_PURPOSE)
        self.assertIn('不改变既定角色、事实和能力边界', prompt._SOCIAL_CONTRACT)
        self.assertIn('明确的身份与偏好约束不被旧回复或样例改写', prompt._STYLE_GATE)


class R15WireTests(MediaWireTests):
    async def test_new_boundaries_and_examples_reach_real_handlers_without_rewriting_user_or_history(self):
        self.r15_review = []
        for scope in ('private:12345', 'group:77777'):
            personas.bind(scope, A, drop_history=False)
        original = copy.deepcopy(personas._cache)
        stamp = time.time() - 120
        for number, (channel, mode, text) in enumerate(
                (channel, mode, text) for channel in ('desktop', 'qq_private', 'qq_group')
                for mode in ('hybrid', 'companion', 'work') for text in INPUTS):
            scope = ('desktop:local-user:persona:' + A if channel == 'desktop' else
                     'group:77777' if channel == 'qq_group' else 'private:12345')
            rows = [dict(role='user', content='合成旧话题：灯罩装好了。', ts=stamp, kind='text', meta={'persona_id': A}),
                    dict(role='assistant', content='旧回复：那就再检查一遍。', ts=stamp + 1, kind='text', meta={'persona_id': A})]
            chatlog._cache = {scope: {'messages': copy.deepcopy(rows)}}
            wire = await self.wire(channel, text, image=False, mode=mode, number=1800 + number)
            system = wire['messages'][0]['content']
            self.assertEqual(system.count(SAFETY), 1)
            self.assertEqual(system.count(EXAMPLES), int(mode != 'work'))
            self.assertEqual(wire['messages'][-1]['content'], text)
            self.assertIn('旧回复：那就再检查一遍。', str(wire['messages']))
            self.assertEqual(chatlog._cache[scope]['messages'][:2], rows)
            self.assertEqual(wire['model'], 'fixture')
            self.r15_review.append(dict(channel=channel, mode=mode, text=text, request=wire))
        self.assertEqual(self.http.post.await_count, 45)
        self.bot.call_api.assert_not_awaited()
        self.assertEqual(personas._cache, original)

    async def test_distinct_personas_keep_their_own_voice_and_original_samples(self):
        self.r15_review = []
        for scope in ('private:12345', 'group:77777'):
            personas.bind(scope, A, drop_history=False)
        text = '刚搭好的纸桥被风吹倒，我都气笑了。'
        for index, (voice, sample) in enumerate((('直率寡言，偏爱模型船。', '别急，我再看一眼。'),
                                                ('温和健谈，偏爱植物。', '这片新叶子挺精神的。'))):
            personas._cache['items'][0].update(text=voice, card={'examples': [{'user': text, 'her': sample}]})
            before = copy.deepcopy(personas._cache)
            for offset, channel in enumerate(('desktop', 'qq_private', 'qq_group')):
                chatlog._cache = {}
                wire = await self.wire(channel, text, image=False, mode='hybrid', number=2000 + index * 3 + offset)
                system = wire['messages'][0]['content']
                self.assertIn(voice, system)
                self.assertIn(sample, system)
                self.assertEqual(system.count(EXAMPLES), 1)
                self.assertEqual(wire['messages'][-1]['content'], text)
                self.r15_review.append(dict(channel=channel, voice=voice, request=wire))
            self.assertEqual(personas._cache, before)
        self.assertEqual(self.http.post.await_count, 6)
        self.bot.call_api.assert_not_awaited()
