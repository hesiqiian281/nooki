'use strict';

function shouldFollowChatAppend({ scrollTop, clientHeight, scrollHeight }, threshold = 64) {
  return Number(scrollHeight) - Number(clientHeight) - Number(scrollTop) <= threshold;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { shouldFollowChatAppend };
}
if (typeof window !== 'undefined') {
  window.whaleChatScroll = { shouldFollowChatAppend };
}
