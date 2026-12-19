'use strict';

// 后台 Service Worker：
//  - 用隐藏标签页打开 open.douyin.com/player/video，由 content script 截获带签名的 aweme/detail；
//  - 用 DNR 会话规则给扩展请求/CDN 请求补 Referer 与桌面 UA；
//  - 移植后的 core.js 负责输入解析、档位探测、真实分辨率与文件名；
//  - chrome.downloads 负责真正落盘，UI 页面通过 downloads API 查询进度/取消/打开文件夹。

importScripts('../lib/core.js');
const Core = globalThis.DouyinCore;

const APP_URL = chrome.runtime.getURL('src/ui/app.html');
const DNR_RULE_ID = 9001;
const pendingTabs = new Map();

// ---------- 网络请求头规则 ----------
async function ensureNetworkRules() {
  if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) return;
  const rule = {
    id: DNR_RULE_ID,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'Referer', operation: 'set', value: Core.REFERER },
        { header: 'User-Agent', operation: 'set', value: Core.UA },
      ],
    },
    condition: {
      requestDomains: Core.DNR_REQUEST_DOMAINS,
      resourceTypes: ['xmlhttprequest', 'other', 'media', 'object', 'image'],
    },
  };
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [DNR_RULE_ID], addRules: [rule] });
}

chrome.runtime.onInstalled.addListener(() => { ensureNetworkRules().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { ensureNetworkRules().catch(() => {}); });

// ---------- 界面窗口 ----------
async function openAppWindow() {
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
    const existing = contexts.find(item => item.documentUrl && item.documentUrl.startsWith(APP_URL));
    if (existing) {
      await chrome.windows.update(existing.windowId, { focused: true });
      return;
    }
  } catch { /* 旧版本不支持 getContexts 时直接新建 */ }
  await chrome.windows.create({ url: APP_URL, type: 'popup', width: 560, height: 820 });
}

chrome.action.onClicked.addListener(() => { openAppWindow().catch(() => {}); });

// ---------- 隐藏标签页抓取 detail ----------
function settle(tabId, error, value) {
  const entry = pendingTabs.get(tabId);
  if (!entry) return;
  pendingTabs.delete(tabId);
  clearTimeout(entry.timer);
  chrome.tabs.remove(tabId).catch(() => {});
  if (error) entry.reject(error); else entry.resolve(value);
}

chrome.tabs.onRemoved.addListener(tabId => {
  const entry = pendingTabs.get(tabId);
  if (entry) {
    pendingTabs.delete(tabId);
    clearTimeout(entry.timer);
    entry.reject(new Error('播放页标签页在抓取完成前被关闭'));
  }
});

async function createHiddenCaptureTab(url) {
  try {
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const normal = windows && windows.find(item => typeof item.id === 'number');
    if (normal) return await chrome.tabs.create({ url, active: false, windowId: normal.id });
  } catch { /* 忽略，退回默认窗口 */ }
  return chrome.tabs.create({ url, active: false });
}

async function captureDetail(awemeId, timeoutMs = 28000) {
  const url = `https://open.douyin.com/player/video?vid=${encodeURIComponent(awemeId)}`;
  const tab = await createHiddenCaptureTab(url);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const entry = pendingTabs.get(tab.id);
      const hint = entry && entry.dom && entry.dom.videoSrc ? '（页面有 video 直链但未捕获到 detail）' : '';
      settle(tab.id, new Error(`等待作品详情超时${hint}`));
    }, timeoutMs);
    pendingTabs.set(tab.id, { awemeId, resolve, reject, timer, dom: null });
  });
}

// ---------- 探测 / 下载业务 ----------
async function handleProbe(message) {
  await ensureNetworkRules();
  const resolved = await Core.resolveInput(message.input);
  const captured = await captureDetail(resolved.awemeId);
  const detailJson = captured.detail;
  const work = Core.parseWork(detailJson, resolved.awemeId);

  if (work.kind === 'album') {
    const { rows, errors } = await Core.probeAlbum(work);
    if (!rows.length) throw new Error(`图集图片全部探测失败：${errors[0] || '未知原因'}`);
    const probeId = crypto.randomUUID();
    await chrome.storage.session.set({
      currentPlan: {
        probeId, kind: 'album',
        work: { awemeId: work.awemeId, author: work.author, desc: work.desc, kind: 'album', durationMs: work.durationMs },
        rows, errors, createdAt: Date.now(),
      },
    });
    return {
      ok: true, kind: 'album', probeId,
      work: { awemeId: work.awemeId, title: work.desc, desc: work.desc, author: work.author, kind: 'album', imageCount: work.imageCount },
      images: rows.map(Core.publicImageRow),
      errors,
    };
  }

  const { rows, errors } = await Core.probeCandidates(work);
  if (!rows.length) throw new Error(`所有档位探测均失败：${errors[0] || '未知原因'}`);

  const probeId = crypto.randomUUID();
  await chrome.storage.session.set({
    currentPlan: { probeId, work: { awemeId: work.awemeId, author: work.author, desc: work.desc, kind: work.kind, durationMs: work.durationMs }, rows, errors, createdAt: Date.now() },
  });

  return {
    ok: true, kind: 'video', probeId,
    work: { awemeId: work.awemeId, title: work.desc, author: work.author, durationMs: work.durationMs, kind: 'video' },
    qualities: rows.map(Core.publicRow),
    errors,
  };
}

async function handleDownload(message) {
  await ensureNetworkRules();
  const stored = await chrome.storage.session.get('currentPlan');
  const plan = stored && stored.currentPlan;
  if (!plan || plan.probeId !== message.probeId || plan.kind === 'album') throw new Error('探测结果已过期，请重新解析作品。');
  const row = plan.rows.find(item => item.index === Number(message.index));
  if (!row) throw new Error('所选档位不存在，请重新解析作品。');

  // 不把 CDN 直链直接交给 chrome.downloads：downloads API 的请求不经过 DNR 规则，
  // 部分 Edge/Chrome 版本还会忽略 headers 选项，导致 CDN 返回 403（SERVER_FORBIDDEN / 下载.htm）。
  // 改为把直链返回给扩展窗口，由窗口内 fetch（经过 DNR 自动补 Referer/UA）读取字节，
  // 再以 Blob URL 交给 chrome.downloads 落盘，既不触发 403 也不需要额外权限。
  return {
    ok: true,
    url: row.url,
    fileName: Core.makeFileName(plan.work, row),
    size: row.size,
    label: row.label,
    extension: row.extension || 'mp4',
  };
}

// ---------- 消息入口 ----------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'PING') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }

  if (message.type === 'CAPTURE_TEST') {
    captureDetail(message.awemeId)
      .then(captured => sendResponse({ ok: true, detail: captured.detail }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === 'PROBE') {
    handleProbe(message)
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'DOWNLOAD') {
    handleDownload(message)
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'OPEN_APP_WINDOW') {
    openAppWindow().then(() => sendResponse({ ok: true })).catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === 'OPEN_PLAYER_DETAIL' && sender.tab) {
    const entry = pendingTabs.get(sender.tab.id);
    if (entry) {
      entry.dom = entry.dom || null;
      settle(sender.tab.id, null, { detail: message.detail, awemeIdFromPage: message.awemeId || '', dom: entry.dom });
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'OPEN_PLAYER_DOM' && sender.tab) {
    const entry = pendingTabs.get(sender.tab.id);
    if (entry) entry.dom = { videoSrc: message.videoSrc || '', href: message.href || '', title: message.title || '' };
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
