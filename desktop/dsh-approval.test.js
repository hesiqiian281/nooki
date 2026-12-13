'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  dshApprovalDialogOptions,
  normalizeDshApprovalRequest,
  shouldApproveDshRequest,
} = require('./dsh-approval');

test('DSH approval dialog defaults to reject and only offers a one-time approval', () => {
  const request = normalizeDshApprovalRequest({
    request_id: 'a'.repeat(32),
    details: '{\n  "tool": "read_file"\n}',
    can_approve: true,
  });
  assert.ok(request);
  const options = dshApprovalDialogOptions(request);
  assert.deepEqual(options.buttons, ['拒绝', '允许这一次']);
  assert.equal(options.defaultId, 0);
  assert.equal(options.cancelId, 0);
  assert.equal(shouldApproveDshRequest(request, 1, false), true);
  assert.equal(shouldApproveDshRequest(request, 0, false), false);
  assert.equal(shouldApproveDshRequest(request, 1, true), false);
});

test('missing, oversized, or malformed requests cannot be approved', () => {
  assert.equal(normalizeDshApprovalRequest({ request_id: 'bad', can_approve: true }), null);
  const request = normalizeDshApprovalRequest({
    request_id: 'b'.repeat(32), details: 'truncated details', can_approve: false,
  });
  assert.ok(request);
  assert.deepEqual(dshApprovalDialogOptions(request).buttons, ['关闭（自动拒绝）']);
  assert.equal(shouldApproveDshRequest(request, 1, false), false);
});
