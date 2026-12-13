import unittest
from pathlib import Path

from core.computer_agent_prompt import computer_agent_prompt


class ComputerPromptAlignmentTests(unittest.TestCase):
    def test_active_targeting_and_editing_are_not_confused_with_commit_permission(self):
        prompt = computer_agent_prompt(['computer_hotkey', 'computer_zoom'])
        for rule in ['DELETE只是清理文字', '由主机按实际焦点判断', '密集目标看不清先zoom',
                     '多个同名联系人', '闪烁或动画不是目标进展', '输入回执不代表已经发送']:
            self.assertIn(rule, prompt)

    def test_no_duplicate_questions_or_old_click_replay_after_native_confirmation(self):
        prompt = computer_agent_prompt(['computer_type_text', 'computer_ask_user'])
        for rule in ['不要重放旧坐标点击', '恢复失败就停止', '输入回执不代表已经发送',
                     '多个同名联系人需要澄清', 'Ctrl+F不是所有应用的搜索入口',
                     '不要重复询问是否搜索或是否输入', '选择取消任务由主机立即停止']:
            self.assertIn(rule, prompt)

    def test_ordinary_fields_and_query_enter_are_not_blanket_confirmed(self):
        prompt = computer_agent_prompt(["computer_type_text", "computer_hotkey"])
        self.assertIn("明确搜索用途的 ENTER 可用于查询", prompt)
        self.assertIn("聊天发送/提交的 ENTER", prompt)
        self.assertIn("同一步只在本机弹窗确认一次", prompt)
        self.assertIn("工作区核对信息只读", prompt)
        self.assertNotIn("【确认机制】Enter、", prompt)

    def test_purpose_authorization_never_approves_sends_or_unknown_evidence(self):
        prompt = computer_agent_prompt([])
        self.assertIn("用途授权也不能代替发送或保存确认", prompt)
        self.assertIn("上下文变化即作废", prompt)
        self.assertIn("缺少证据不能猜测许可", prompt)
        self.assertIn("不先 ask_user", prompt)
        self.assertIn("密码/口令/验证码", prompt)
        self.assertIn("不换工具绕过", prompt)

    def test_new_observation_and_uncertain_input_still_require_stop(self):
        prompt = computer_agent_prompt(["computer_ask_user"])
        self.assertIn("主机新帧", prompt)
        self.assertIn("输入结果不确定立即停止", prompt)
        self.assertIn("input_sent 只表示输入投递", prompt)
        self.assertIn("只有目标/收件人确实歧义", prompt)



class NativeRefIdentityAnchorRuleTests(unittest.TestCase):
    def test_the_model_is_told_the_host_re_measures_a_ref_by_control_identity(self):
        # 2026-10-21 真机 run 9f5f5d6c3f9b：ref=21 的矩形 15 秒后压在消息列表行上，主机照着矩形落点，
        # 模型只收到 target_role_mismatch（字段策略），steps=0 就放弃了。现在主机先按控件身份重量。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('按 ref 瞄准时主机会先按控件身份在目标窗口里把那个控件重新量一次', source)
        self.assertIn('ref 认的是控件不是像素', source)
        self.assertIn('ref_target_missing 表示这个 ref 指的控件这次根本没量到', source)
        self.assertIn('不要第三次重提同一个 ref', source)

    def test_a_ref_the_host_cannot_re_find_is_a_zero_input_refusal_and_a_named_status(self):
        from core import computer_assist_agent
        from core import computer_diagnostics
        # 退还步数靠这张表：漏登记就等于白烧一步。
        self.assertIn('ref_target_missing', computer_assist_agent._REFUSED_WITHOUT_INPUT)
        row = computer_diagnostics.format_diagnostic('a' * 48, 'tool_result', status='ref_target_missing', ok=False)
        self.assertIn('ref_target_missing', row)


if __name__ == "__main__":
    unittest.main()


class NativeSearchRowRuleTests(unittest.TestCase):
    def test_the_model_is_told_navigation_rows_are_never_clicked(self):
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('搜索面板顶部的「搜索聊天记录」「搜一搜」「查看更多」这类导航行主机一律不点', source)
        self.assertIn('只有与名字同名或更靠后的结果行才算候选', source)


class NativeTypingPointRuleTests(unittest.TestCase):
    def test_the_model_is_told_the_bottom_strip_is_a_toolbar_not_the_input_box(self):
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('打字的点要落在输入框里：微信主窗口最底部那一条是工具栏', source)
        self.assertIn('打到那里会被拒（text_target_not_safe，零输入）', source)
        self.assertIn('被拒时这一步会退回并重拍，先 computer_inspect_ui 再重新对准输入框中心', source)

class NativeScrollRuleTests(unittest.TestCase):
    def test_the_model_is_told_one_named_click_beats_scrolling_for_a_row(self):
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('要找的是会话行、列表项、菜单项或文件列表里的一行时，默认就用这一次按名字点击定位：'
                      '允许最多滚 1 次确认位置，禁止「滚一段看一次」地找目标', source)
        self.assertIn('同一轮里连续滚动两次还没点到目标行就该改用 target_text，主机也只允许连续滚两次，'
                      '第三次会被直接拒绝而且不消耗步骤；', source)
        self.assertIn('找会话行、列表项、菜单项或文件列表里的某一行时不要靠滚动逐段找', source)

    def test_the_tool_receipt_still_counts_only_what_really_ran_and_the_hint_is_gone(self):
        # 提示器已退役：同一件事现在由主机侧的 ComputerScrollGuard 直接拒绝，且拒绝不花步数。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn("result.get('stepConsumed') is not False", source)
        self.assertNotIn('computer_scroll_hint', source)
        self.assertNotIn('scroll_hint', source)


class NativeScrollBudgetGuardTests(unittest.TestCase):
    def test_the_model_is_told_the_third_scroll_in_a_row_is_refused(self):
        # 原生应用的系统提示是在 run_computer_assist 里拼的（不在 computer_agent_prompt），
        # 和同文件既有的滚动规则一样按源码断言。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('寻找会话/联系人按这个顺序：先 computer_click{target_text:"名字"} 一次', source)
        self.assertIn('只有确认列表里没有这个名字才考虑滚动，而且滚完必须立刻按名字点', source)
        self.assertIn('连续两次动作没换来新画面或新控件，就换方法（ref / target_text / 换坐标）', source)
        # 工具说明先说清次数上限，模型在挑工具时就能看见，不必等被拒一次才知道。
        self.assertIn('主机只允许连续滚动两次，第三次会被拒绝且不消耗步骤', source)

    def test_the_guard_is_wired_as_a_zero_input_refusal_with_its_own_phase(self):
        from core import computer_assist_agent
        from core.computer_scroll_guard import SCROLL_BUDGET_EXHAUSTED
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('from .computer_scroll_guard import SCROLL_BUDGET_EXHAUSTED, ComputerScrollGuard', source)
        self.assertIn('scroll_guard = ComputerScrollGuard()', source)
        self.assertIn('scroll_stop = scroll_guard.before_input(call.name, call.arguments)', source)
        self.assertIn('scroll_guard.after_tool(call.name, progressed)', source)
        self.assertIn("phase='scroll_without_progress'", source)
        self.assertIn('已经连续滚动两次还没点到目标行', source)
        # 退还步数靠这张表：漏登记就等于白烧一步。
        self.assertIn(SCROLL_BUDGET_EXHAUSTED, computer_assist_agent._REFUSED_WITHOUT_INPUT)


class NativeRefAimRuleTests(unittest.TestCase):
    def test_the_model_is_told_a_measured_ref_beats_an_eyeballed_point(self):
        prompt = computer_agent_prompt(['computer_click', 'computer_type_text'])
        self.assertIn('优先传这个 ref', prompt)
        self.assertIn('矩形中心', prompt)

    def test_a_second_identical_input_reaches_the_model_instead_of_being_dropped(self):
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        # 旧写法把返回值直接和停止码比较，第 2 次的提示句被丢掉，等于没接线。
        self.assertNotIn("before_input(generation, call.name, call.arguments) == 'no_progress'", source)
        self.assertIn('repeat_reason = repeat_progress.before_input(', source)
        self.assertIn('if isinstance(repeat_reason, str):', source)
        self.assertIn('repeat_hint = repeat_reason', source)
        self.assertIn('repeat_hint = None', source)
        self.assertIn('tool_note = "\\n".join(part for part in (repeat_hint, uncertain_note) if part) or None', source)
        self.assertIn('note=tool_note', source)


class RunValueErrorEvidenceTests(unittest.TestCase):
    def test_a_run_time_value_error_is_logged_before_the_400(self):
        # 2026-10-20 真机 T2：引擎在 run 末尾抛 ValueError → 400，日志一行不留，
        # 用户只看到一句短话，复盘全靠猜。这条钉住「先记证据，再回 400」。
        source = Path(__file__).with_name('plugins').joinpath('desktop_app.py').read_text(encoding='utf-8')
        lines = source.split('\n')
        marks = [i for i, line in enumerate(lines) if '电脑协助运行期拒绝 400' in line]
        self.assertEqual(len(marks), 1, '运行期 ValueError 只应有一处记录点')
        line = lines[marks[0]].strip()
        self.assertTrue(line.startswith('logger.warning('), line)
        self.assertIn('model_budget_diagnostics()', line)
        self.assertIn('%s', line)
        self.assertEqual(lines[marks[0] + 1].strip(), 'return _error(str(exc), 400)')



class NativeNamedClickRuleTests(unittest.TestCase):
    def test_a_name_alone_is_told_to_be_a_complete_aim(self):
        # 2026-10-21 真机 e26f25e428bc：工具说明写着「三种至少给一种」，模型只给 target_text，
        # 主机却按缺坐标拒绝，模型于是改去盲点搜索框。说明和原生提示都必须写明名字自己就够。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('并点在那个控件的中心，所以单独给 target_text 就够了、不需要 x/y', source)
        self.assertIn('按名字点只需要 target_text 一次，主机自己算出那个控件中心并点在那里，不需要 x/y', source)
        # ref / x/y 的路没收窄：三种瞄准方式仍然都在说明里。
        self.assertIn('三种至少给一种', source)

    def test_a_search_box_click_without_typing_is_told_it_is_not_a_search(self):
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('点了搜索框却没跟一次 computer_type_text 把名字写进去，等于没搜', source)
        # 两处：工具说明（挑工具时就能看见）与原生系统提示（执行时再提醒一次）。
        self.assertEqual(source.count('不要反复点同一个搜索框'), 2)


class NativeTypingEvidenceRuleTests(unittest.TestCase):
    def test_the_model_is_told_typed_text_needs_a_real_input_receipt(self):
        # 只有 computer_type_text 这类写类工具的成功回执才算输入证据；看画面、截图都不算。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('没有真正调用过电脑输入工具并拿到 status=input_sent 的成功回执', source)
        self.assertIn('只看到画面、只截了图都不算输入证据', source)

    def test_a_claim_without_input_is_nudged_once_and_then_closed_as_unfinished(self):
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('claim_without_input_nudged', source)
        self.assertIn('return end("未完成：" + blocked_note)', source)
        self.assertIn('一次电脑输入工具都没有成功发出', source)


class NativeNoRepeatTypingRuleTests(unittest.TestCase):
    def test_the_model_is_told_not_to_retype_the_same_text_or_reuse_a_dead_ref(self):
        # 2026-10-21 真机 run a7ab335c64fd：同一个 ref 被 element_ref_missing 退款两次，模型还在重提旧 ref。
        # 提示词里只能加一句，所以断言这两半都必须原样在原生提示里。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('同一段文字不要对同一个输入框重复输入', source)
        self.assertIn('不要继续用旧 ref，先用 computer_inspect_ui 拿最新快照，再用新 ref 或直接给坐标', source)


class NativeStaleRefRuleTests(unittest.TestCase):
    def test_the_model_is_told_a_stale_ref_is_a_reason_to_look_again(self):
        # 2026-10-21 真机 run 377589a5c1d8：ref=21 的矩形已经过期，那个点上现在是一条列表行，
        # 主机却照样往那里输入。现在主机先比对控件身份，提示词必须说清这个新状态该怎么处理。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('element_ref_stale 表示这个 ref 指的那个控件已经不在那个坐标上了', source)
        self.assertIn('同一个 ref 连续被拒两次就换打法', source)
        # 这段原生系统提示由 computer_assist_agent 自己拼（computer_agent_prompt 里没有），
        # 所以照同文件既有写法按源码断言。
        self.assertIn('不要再用旧 ref，先 computer_inspect_ui 重新取快照，或改用坐标 / target_text 按名字点', source)

    def test_the_inspect_tool_says_the_list_can_be_truncated_and_keeps_the_edits(self):
        # 截断原本是静默的：微信控件超过 40 条时模型看不到输入框，只能照脱敏的 Edit 去猜。
        source = Path(__file__).with_name('core').joinpath('computer_assist_agent.py').read_text(encoding='utf-8')
        self.assertIn('输出可能被截断：elements_truncated 为 true 时这份列表只列出了部分控件', source)
        self.assertIn('elements_total 是控件总数', source)
        self.assertIn('可写的输入框一定会出现在列表里（位置不够时追加在末尾）', source)

    def test_a_stale_ref_is_a_zero_input_refusal_so_the_step_is_refunded(self):
        from core import computer_assist_agent
        # 退还步数靠这张表：漏登记就等于白烧一步。
        self.assertIn('element_ref_stale', computer_assist_agent._REFUSED_WITHOUT_INPUT)
