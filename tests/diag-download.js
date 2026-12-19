'use strict';

// 诊断：定位 chrome.downloads 403 的原因，并验证扩展页面 fetch+DNR / blob 下载是否可行。
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const profile = path.resolve(__dirname, 'tmp', 'profile-diag');

async function waitDownload(page, id, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [item] = await page.evaluate(i => chrome.downloads.search({ id: i }), id);
    if (item && item.state !== 'in_progress') return item;
    await new Promise(r => setTimeout(r, 300));
  }
  return null;
}

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true, acceptDownloads: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 560, height: 860 },
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    const probe = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'PROBE', input: '7720076653741901275' }));
    console.log('PROBE', probe.ok, probe.qualities && probe.qualities.map(q => q.label + ':' + q.sizeText));
    const plan = await page.evaluate(() => chrome.storage.session.get('currentPlan'));
    const rows = plan.currentPlan.rows;
    const row720 = rows.find(r => r.label === '720P');
    const rowOrig = rows.find(r => r.role === 'original');
    console.log('URL720', row720.url.slice(0, 120), 'ext', row720.extension);
    console.log('URLORIG', rowOrig.url.slice(0, 120), 'ext', rowOrig.extension);

    // A: 扩展页面 fetch Range（验证 DNR 是否对扩展页面生效）
    const fetchTest = await page.evaluate(async url => {
      try {
        const r = await fetch(url, { headers: { Range: 'bytes=0-1023' }, credentials: 'omit' });
        const len = (await r.arrayBuffer()).byteLength;
        return { ok: true, status: r.status, type: r.headers.get('content-type'), len, final: r.url.slice(0, 100) };
      } catch (e) { return { ok: false, error: String(e) }; }
    }, row720.url);
    console.log('PAGE_FETCH_RANGE', fetchTest);

    // B: downloads.download 不带 headers（仅 DNR）
    try {
      const id = await page.evaluate(url => chrome.downloads.download({ url, filename: 'diag-nohdr/test.mp4', conflictAction: 'uniquify' }), row720.url);
      const item = await waitDownload(page, id);
      console.log('DL_NO_HEADERS', item && { state: item.state, error: item.error, bytes: item.bytesReceived, file: item.filename });
    } catch (e) { console.log('DL_NO_HEADERS_ERR', e.message); }

    // C: 扩展页面 fetch 全量 720P → blob → downloads
    const blobTest = await page.evaluate(async ({ url, size }) => {
      try {
        const r = await fetch(url, { credentials: 'omit' });
        if (!r.ok) return { ok: false, status: r.status, type: r.headers.get('content-type') };
        const buf = await r.arrayBuffer();
        const blob = new Blob([buf], { type: r.headers.get('content-type') || 'video/mp4' });
        const blobUrl = URL.createObjectURL(blob);
        const id = await chrome.downloads.download({ url: blobUrl, filename: 'diag-blob/test.mp4', conflictAction: 'uniquify', saveAs: false });
        return { ok: true, status: r.status, bytes: buf.byteLength, expect: size, id, blobUrl };
      } catch (e) { return { ok: false, error: String(e) }; }
    }, { url: row720.url, size: row720.size });
    console.log('BLOB_FETCH', blobTest);
    if (blobTest && blobTest.ok) {
      const item = await waitDownload(page, blobTest.id);
      console.log('BLOB_DL', item && { state: item.state, error: item.error, bytes: item.bytesReceived, file: item.filename });
    }
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(e => { console.error(e); process.exit(1); });
