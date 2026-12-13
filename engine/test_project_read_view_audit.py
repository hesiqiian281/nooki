"""Separate post-capture in-memory operations; no source or native OS access."""
import copy
import unittest
from core import project_read_copy_audit as api
from test_project_read_copy_audit import record

VERSION = 'local-copy-parent-view-audit-v1'


def sequence(captured=True):
    rows = [record(), record(2, 'reserved', 'select_scope', 1), record(3, 'settled', 'select_scope', 1, 'b'*64),
            record(4, 'reserved', 'body_consent', 2, 'b'*64), record(5, 'settled', 'body_consent', 2, 'b'*64),
            record(6, 'reserved', 'body_capture', 3, 'b'*64), record(7, 'settled' if captured else 'withheld', 'body_capture', 3, 'b'*64)]
    for i, row in enumerate(rows):
        row.update(version=VERSION, bodyDigest='c'*64 if i >= 3 else None)
        if i >= 6:
            row['io'].update(readBytes=25, physicalReadUpperBound=25, readCalls=1)
    return rows


class ViewAuditTests(unittest.TestCase):
    def test_rounding_tolerance_shortens_effective_end_without_renewing_original(self):
        now = 1900000000000
        for remaining in (1, 59999, 60000, 60001):
            end = api.initial_view_expiry(now+remaining, now)
            self.assertEqual(end, min(now+remaining, now+60000))
            self.assertLessEqual(end, now+remaining)
            self.assertLessEqual(end-now, 60000)

    def test_rounding_never_admits_two_extra_ms_expired_or_untyped_deadlines(self):
        now = 1900000000000
        for end in (now, now-1, now+60002, True, float(now+100), 'later'):
            with self.subTest(end=end), self.assertRaises(ValueError):
                api.initial_view_expiry(end, now)

    def accept(self, rows):
        previous = state = None
        for row in rows:
            state = api.validate_view_record(row, previous, state)
            previous = row
        return previous, state

    def next(self, previous, op, stage='reserved'):
        row = copy.deepcopy(previous)
        row.update(sequence=row['sequence']+1, operation=op, stage=stage,
                   actionsUsed=row['actionsUsed']+(stage == 'reserved'))
        return row

    def test_default_off_does_not_open_an_audit(self):
        self.assertIsNone(api.capture_copy_view_audit(host_path=object()))

    def test_three_view_operations_require_original_capture_and_unchanged_io(self):
        previous, state = self.accept(sequence())
        for op in ('view_list', 'view_read', 'view_search'):
            reserved = self.next(previous, op)
            state = api.validate_view_record(reserved, previous, state)
            settled = self.next(reserved, op, 'settled')
            state = api.validate_view_record(settled, reserved, state)
            previous = settled
        closing = self.next(previous, 'lifecycle', 'closing')
        api.validate_view_record(closing, previous, state)

    def test_old_capture_only_validator_still_rejects_post_capture_view(self):
        previous = state = None
        for row in sequence():
            row['version'] = 'local-copy-parent-body-audit-v1'
            state = api.validate_body_record(row, previous, state)
            previous = row
        with self.assertRaises(ValueError):
            api.validate_body_record(self.next(previous, 'view_list'), previous, state)

    def test_view_before_capture_and_after_withheld_capture_are_rejected(self):
        for rows in (sequence()[:3], sequence(False)):
            previous, state = self.accept(rows)
            with self.assertRaises(ValueError):
                api.validate_view_record(self.next(previous, 'view_read'), previous, state)

    def test_view_cannot_claim_additional_physical_io_or_unknown_reads(self):
        previous, state = self.accept(sequence())
        for key, value in [('readBytes', 26), ('readCalls', 2), ('openAttempts', 1), ('physicalReadUpperBound', 26), ('readBytesUnknown', True)]:
            with self.subTest(key=key):
                row = self.next(previous, 'view_search')
                row['io'][key] = value
                with self.assertRaises(ValueError):
                    api.validate_view_record(row, previous, state)

    def test_view_digest_identity_order_and_budget_changes_fail_closed(self):
        previous, state = self.accept(sequence())
        for key, value in [('bodyDigest', 'd'*64), ('scopeDigest', 'd'*64), ('runId', 'd'*48), ('expiresAtMs', 1900000000010), ('sequence', 99), ('actionsUsed', 31)]:
            row = self.next(previous, 'view_list')
            row[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                api.validate_view_record(row, previous, state)

    def test_second_capture_metadata_and_second_consent_after_capture_are_rejected(self):
        previous, state = self.accept(sequence())
        for op in ('body_capture', 'body_consent', 'metadata', 'select_scope'):
            with self.subTest(op=op), self.assertRaises(ValueError):
                api.validate_view_record(self.next(previous, op), previous, state)

    def test_pending_view_must_settle_same_operation_before_closing(self):
        previous, state = self.accept(sequence())
        reserved = self.next(previous, 'view_read')
        state = api.validate_view_record(reserved, previous, state)
        for op, stage in [('view_search', 'settled'), ('lifecycle', 'closing'), ('view_list', 'reserved')]:
            with self.subTest(op=op), self.assertRaises(ValueError):
                api.validate_view_record(self.next(reserved, op, stage), reserved, state)


if __name__ == '__main__':
    unittest.main()
