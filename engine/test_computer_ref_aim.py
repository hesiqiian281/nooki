import unittest

from core import computer_assist_agent, desktop_tool_broker


def valid(tool_name, arguments):
    return desktop_tool_broker._valid_request_fields('run', 'step', tool_name, arguments)


class RefAimToolSchemaTests(unittest.TestCase):
    def setUp(self):
        self.tools = {row['function']['name']: row['function'] for row in computer_assist_agent._TOOLS}

    def test_click_and_type_text_offer_ref_beside_the_point(self):
        click = self.tools['computer_click']['parameters']
        self.assertEqual(click['properties']['ref'], {'type': 'integer', 'minimum': 1, 'maximum': 250})
        self.assertEqual(set(click['properties']), {'ref', 'x', 'y', 'target_text'})
        self.assertEqual(click['required'], [])
        self.assertIs(click['additionalProperties'], False)
        type_text = self.tools['computer_type_text']['parameters']
        self.assertEqual(type_text['properties']['ref'], {'type': 'integer', 'minimum': 1, 'maximum': 250})
        self.assertEqual(set(type_text['properties']), {'ref', 'x', 'y', 'text', 'target_role'})
        self.assertEqual(type_text['required'], ['text'])
        self.assertIs(type_text['additionalProperties'], False)

    def test_both_descriptions_name_the_ref_and_forbid_two_aims(self):
        for name in ('computer_click', 'computer_type_text'):
            description = self.tools[name]['description']
            with self.subTest(tool=name):
                self.assertIn('ref', description)
                self.assertIn('1–250', description)
                self.assertIn('不能同时给', description)
                self.assertIn('computer_inspect_ui', description)

    def test_a_conflicting_ref_costs_the_step_instead_of_the_run(self):
        self.assertIn('element_ref_conflict', computer_assist_agent._REFUSED_WITHOUT_INPUT)
        self.assertNotIn('element_ref_missing', computer_assist_agent._REFUSED_WITHOUT_INPUT)


class RefAimBrokerValidationTests(unittest.TestCase):
    def test_click_accepts_a_ref_alone_and_leaves_the_conflict_to_the_host(self):
        for arguments in ({'ref': 1}, {'ref': 250}, {'x': 10, 'y': 20},
                          {'ref': 7, 'x': 10, 'y': 20}, {'ref': 7, 'target_text': '文件传输助手'},
                          {'ref': 7, 'x': 10, 'y': 20, 'target_text': '文件传输助手'}):
            with self.subTest(arguments=arguments):
                self.assertTrue(valid('computer_click', arguments))

    def test_click_still_refuses_a_broken_ref_or_a_half_point(self):
        for arguments in ({'ref': 0}, {'ref': 251}, {'ref': True}, {'ref': '7'}, {'ref': 7.0},
                          {'x': 10}, {'y': 10}, {'x': 1001, 'y': 10}, {},
                          {'x': 10, 'y': 10, 'ref': 300}, {'ref': 7, 'x': -1, 'y': 10},
                          {'ref': 7, 'risk': 'safe'}):
            with self.subTest(arguments=arguments):
                self.assertFalse(valid('computer_click', arguments))

    def test_type_text_accepts_a_ref_without_a_point(self):
        for arguments in ({'ref': 3, 'text': '草稿'}, {'ref': 3, 'text': '草稿', 'target_role': 'draft'},
                          {'ref': 3, 'text': '草稿', 'target_role': 'any'},
                          {'x': 1, 'y': 2, 'text': '草稿'}, {'ref': 3, 'x': 1, 'y': 2, 'text': '草稿'}):
            with self.subTest(arguments=arguments):
                self.assertTrue(valid('computer_type_text', arguments))

    def test_type_text_still_requires_text_and_one_usable_aim(self):
        for arguments in ({'ref': 3}, {'text': '草稿'}, {'ref': 3, 'text': ' '}, {'ref': 0, 'text': '草稿'},
                          {'ref': 3, 'text': 'x' * 281}, {'w': 1, 'text': '草稿'},
                          {'ref': 3, 'text': '草稿', 'target_role': 'clipboard'},
                          {'ref': 3, 'text': '草稿', 'extra': 1}):
            with self.subTest(arguments=arguments):
                self.assertFalse(valid('computer_type_text', arguments))

    def test_double_click_stays_coordinate_only(self):
        self.assertTrue(valid('computer_double_click', {'x': 5, 'y': 6}))
        self.assertFalse(valid('computer_double_click', {'ref': 5}))
        self.assertFalse(valid('computer_double_click', {'ref': 5, 'x': 5, 'y': 6}))



class RefAimNameOnlyTests(unittest.TestCase):
    def test_click_accepts_the_name_alone(self):
        # The host resolves the name itself (Find-UiaNamedTarget), so a list row the model can
        # already name never needs an invented point. Refusing it here made that capability
        # unreachable for the one shape the schema recommends.
        for arguments in ({'target_text': '文件传输助手'}, {'target_text': '发送', 'x': 10, 'y': 20}):
            with self.subTest(arguments=arguments):
                self.assertTrue(valid('computer_click', arguments))

    def test_a_computer_tool_without_a_value_branch_is_refused(self):
        desktop_tool_broker._TOOL_ARGUMENTS['computer_unchecked'] = {'x', 'y'}
        try:
            self.assertFalse(valid('computer_unchecked', {'x': 1, 'y': 2}))
        finally:
            del desktop_tool_broker._TOOL_ARGUMENTS['computer_unchecked']

    def test_a_clipboard_refusal_is_refundable(self):
        self.assertIn('clipboard_scope_required', computer_assist_agent._REFUSED_WITHOUT_INPUT)

if __name__ == '__main__':
    unittest.main()
