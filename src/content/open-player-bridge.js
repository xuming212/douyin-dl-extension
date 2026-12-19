// ISOLATED world content script：把 MAIN world 截获的 detail 转发给扩展后台。
(() => {
  'use strict';
  window.addEventListener('message', event => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'douyin-dl-main') return;
    if (data.type === 'detail') {
      try {
        chrome.runtime.sendMessage({ type: 'OPEN_PLAYER_DETAIL', awemeId: data.awemeId || '', detail: data.detail })
          .catch(() => {});
      } catch { /* 扩展上下文失效时忽略 */ }
    } else if (data.type === 'dom') {
      try {
        chrome.runtime.sendMessage({ type: 'OPEN_PLAYER_DOM', videoSrc: data.videoSrc || '', href: data.href || '', title: data.title || '' })
          .catch(() => {});
      } catch { /* 忽略 */ }
    }
  });
})();
