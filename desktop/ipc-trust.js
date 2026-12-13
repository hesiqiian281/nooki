'use strict';

function isTrustedWebContentsFrame(event, window) {
  const contents = window?.webContents;
  const sender = event?.sender;
  const frame = event?.senderFrame;
  if (!contents || !sender || !frame || window.isDestroyed?.()) return false;
  if (sender.isDestroyed?.() || sender.id !== contents.id) return false;
  // A same-origin iframe shares the WebContents id; only its top-level frame
  // is allowed to use the privileged preload bridge.
  if (frame.parent != null) return false;
  return frame.url === contents.getURL();
}

module.exports = { isTrustedWebContentsFrame };
