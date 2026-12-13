'use strict';

// Both the trusted picker and a native File drop use the original streamed upload.
async function uploadVideoFile(event, payload, filePath, deps) {
  const uploadId = String(payload?.uploadId || '');
  if (!/^[0-9a-f-]{36}$/i.test(uploadId) || deps.activeAttachmentUploads.has(uploadId)) return { ok: false, error: '上传任务标识无效。' };
  if (typeof filePath !== 'string' || !deps.path.isAbsolute(filePath) || filePath.length > 32768) return { ok: false, error: '请拖入本机普通视频文件。' };
  const name = deps.path.basename(filePath);
  if (!/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(name)) return { ok: false, error: '视频格式不受支持。' };
  let stat;
  try { stat = await deps.fs.promises.lstat(filePath); }
  catch { return { ok: false, error: '视频文件已不存在。' }; }
  if (!stat.isFile() || stat.isSymbolicLink()) return { ok: false, error: '请选择普通视频文件。' };
  const existing = Array.isArray(payload?.existing) ? payload.existing : [];
  const error = deps.validateAttachmentCandidate(existing, { kind: 'video', name, size: stat.size });
  if (error) return { ok: false, error };
  const controller = new AbortController();
  const active = { controller, senderId: event.sender.id, cancelRequested: false };
  deps.activeAttachmentUploads.set(uploadId, active);
  const timeout = setTimeout(() => controller.abort(), 30 * 60 * 1000);
  try {
    return await deps.requestVideoUpload(filePath, stat.size, { signal: controller.signal, name,
      onProgress(loaded, total) {
        if (!event.sender.isDestroyed()) event.sender.send('chat:attachment-progress', { uploadId, loaded, total });
      },
    });
  } catch {
    return { ok: false, cancelled: active.cancelRequested,
      error: active.cancelRequested ? '视频上传已取消。' : controller.signal.aborted ? '视频上传超时。' : '视频上传失败，请检查服务状态和磁盘空间。' };
  } finally { clearTimeout(timeout); deps.activeAttachmentUploads.delete(uploadId); }
}
module.exports = { uploadVideoFile };
