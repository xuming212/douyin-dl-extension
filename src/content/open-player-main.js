// MAIN world content script：在 open.douyin.com 播放页里截获页面自己带签名请求的 aweme/detail 响应。
// 只读响应副本，不改变原函数行为；通过 window.postMessage 交给 ISOLATED world 的桥接脚本。
(() => {
  'use strict';
  if (window.__douyinDlMainHooked) return;
  window.__douyinDlMainHooked = true;

  const DETAIL_RE = /\/aweme\/v[12]\/web\/aweme\/detail\/?(?:\?|$)/;

  function post(message) {
    try { window.postMessage(Object.assign({ source: 'douyin-dl-main' }, message), '*'); } catch { /* 忽略 */ }
  }

  function handleDetail(json, url) {
    if (!json || typeof json !== 'object') return;
    const idMatch = String(url || '').match(/[?&]aweme_id=(\d{10,25})/);
    const awemeId = (json.aweme_detail && json.aweme_detail.aweme_id) || (idMatch ? idMatch[1] : '');
    post({ type: 'detail', awemeId: String(awemeId || ''), detail: json });
  }

  // 1) hook fetch
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (...args) {
      const input = args[0];
      const url = typeof input === 'string' ? input : (input && input.url) || String(input || '');
      const result = Reflect.apply(originalFetch, this, args);
      if (DETAIL_RE.test(url)) {
        Promise.resolve(result).then(response => {
          if (!response || !response.ok) return;
          try { response.clone().json().then(json => handleDetail(json, url)).catch(() => {}); } catch { /* 忽略 */ }
        }).catch(() => {});
      }
      return result;
    };
  }

  // 2) hook XMLHttpRequest
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__douyinDlUrl = typeof url === 'string' ? url : String(url || '');
    return Reflect.apply(originalOpen, this, [method, url, ...rest]);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const url = this.__douyinDlUrl || '';
    if (DETAIL_RE.test(url)) {
      this.addEventListener('load', () => {
        try {
          if (this.status !== 200) return;
          const json = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
          handleDetail(json, url);
        } catch { /* 忽略 */ }
      });
    }
    return Reflect.apply(originalSend, this, args);
  };

  // 3) DOM 兜底：页面 <video> 的直链（detail 抓不到时至少能告知失败位置或作为备用）
  window.addEventListener('load', () => {
    setTimeout(() => {
      try {
        const video = document.querySelector('video');
        const source = video && video.querySelector('source');
        const src = video ? (video.currentSrc || video.src || (source && source.src) || '') : '';
        post({ type: 'dom', videoSrc: src, href: location.href, title: document.title || '' });
      } catch { /* 忽略 */ }
    }, 1200);
  });
})();
