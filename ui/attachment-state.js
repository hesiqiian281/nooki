'use strict';

async function removeAttachmentWithRollback(items, index, deleteAttachment) {
  if (!Number.isInteger(index) || index < 0 || index >= items.length) {
    return { ok: false, error: '附件已不存在。' };
  }
  const previous = items[index - 1] || null;
  const next = items[index + 1] || null;
  const [removed] = items.splice(index, 1);
  if (!removed) return { ok: false, error: '附件已不存在。' };
  if (!removed.attachment_id) return { ok: true, removed };

  let result;
  try {
    result = await deleteAttachment(removed.attachment_id);
  } catch (error) {
    result = { ok: false, error: error?.message || '本地附件删除失败。' };
  }
  if (result?.ok) return { ok: true, removed };

  // Restore relative to surviving neighbors; indices may have shifted while
  // another attachment was added or removed concurrently.
  if (!items.includes(removed)) {
    const nextIndex = next ? items.indexOf(next) : -1;
    const previousIndex = previous ? items.indexOf(previous) : -1;
    const restoreAt = nextIndex >= 0 ? nextIndex
      : previousIndex >= 0 ? previousIndex + 1
        : Math.min(index, items.length);
    items.splice(restoreAt, 0, removed);
  }
  return { ok: false, removed, error: result?.error || '本地附件删除失败。' };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { removeAttachmentWithRollback };
}
if (typeof window !== 'undefined') {
  window.whaleAttachmentState = { removeAttachmentWithRollback };
}
