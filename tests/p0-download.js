'use strict';

// P0 验证：扩展内完成 输入 → 抓取 detail → 探测原画/档位 → chrome.downloads 下载原画（验证 DNR/Referer）。
// 用法：node tests/p0-download.js

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.resolve(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-p0-download');
const downloadsDir = path.join(tmpRoot, 'downloads-p0');

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(downloadsDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.mkdirSync(downloadsDir, { recursive: true });
  const prefs = {
    download: { default_directory: downloadsDir, prompt_for_download: false, directory_upgrade: true },
    savefile: { default_directory: downloadsDir },
    profile: { default_content_setting_values: { automatic_downloads: 1 } },
  };
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify(prefs));

  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge',
    headless: true,
    acceptDownloads: true,
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
    viewport: { width: 560, height: 800 },
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    console.log('EXT_ID', extId);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);

    const started = Date.now();
    const probe = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'PROBE', input: '7720076653741901275' }));
    console.log('PROBE elapsed', Date.now() - started, 'ms');
    if (!probe || !probe.ok) throw new Error(probe && probe.error || 'probe failed');
    assert.strictEqual(probe.kind, 'video');
    assert.strictEqual(probe.work.awemeId, '7720076653741901275');
    const original = probe.qualities.find(row => row.role === 'original');
    assert.ok(original, '缺少原画档');
    console.log('QUALITIES', probe.qualities.map(row => `${row.index}:${row.label} ${row.width}x${row.height} ${row.sizeText} ${row.codec}`).join(' | '));
    console.log('ERRORS', probe.errors);
    assert.strictEqual(original.width, 2160);
    assert.strictEqual(original.height, 2880);
    assert.strictEqual(original.size, 150999138);
    assert.strictEqual(original.measured, true);
    if (process.argv.includes('--probe-only')) { console.log('P0 PROBE ONLY PASSED'); return; }

    // 原画下载：与 UI 相同的流程 —— 后台返回直链 → 扩展页 fetch（DNR 补 Referer/UA）→ Blob → downloads
    const downloadStarted = Date.now();
    const dl = await page.evaluate(async ({ probeId, index }) => {
      const res = await chrome.runtime.sendMessage({ type: 'DOWNLOAD', probeId, index });
      if (!res || !res.ok) return { ok: false, error: res && res.error };
      try {
        const response = await fetch(res.url, { credentials: 'omit' });
        if (!response.ok) return { ok: false, status: response.status, error: `HTTP ${response.status}` };
        const buffer = await response.arrayBuffer();
        const blob = new Blob([buffer], { type: response.headers.get('content-type') || 'video/mp4' });
        const blobUrl = URL.createObjectURL(blob);
        const id = await chrome.downloads.download({ url: blobUrl, filename: 'douyin-dl/' + res.fileName, conflictAction: 'uniquify', saveAs: false });
        return { ok: true, downloadId: id, bytes: buffer.byteLength, expect: res.size, fileName: res.fileName };
      } catch (error) { return { ok: false, error: String(error) }; }
    }, { probeId: probe.probeId, index: original.index });
    if (!dl || !dl.ok) throw new Error(dl && dl.error || 'download start failed');
    console.log('DOWNLOAD fetched bytes', dl.bytes, '/', dl.expect, 'fileName', dl.fileName);
    assert.strictEqual(dl.bytes, 150999138);

    let item = null;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const [found] = await page.evaluate(id => chrome.downloads.search({ id }), dl.downloadId);
      item = found;
      if (item && (item.state === 'complete' || item.state === 'interrupted')) break;
      await sleep(300);
    }
    console.log('DOWNLOAD state', item && item.state, 'error', item && item.error, 'bytes', item && item.bytesReceived, '/', item && item.totalBytes, 'filename', item && item.filename, 'elapsed', Date.now() - downloadStarted);
    assert.ok(item, '找不到下载记录');
    assert.strictEqual(item.state, 'complete', `下载未完成：state=${item.state} error=${item.error}`);
    assert.strictEqual(item.bytesReceived, 150999138);
    const savedPath = item.filename;
    assert.ok(fs.existsSync(savedPath), `文件不存在：${savedPath}`);
    assert.strictEqual(fs.statSync(savedPath).size, 150999138);
    console.log('SAVED', savedPath);
    console.log('P0 EXTENSION DOWNLOAD PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('P0 EXTENSION DOWNLOAD FAILED', error); process.exit(1); });
