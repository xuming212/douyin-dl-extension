'use strict';
// 诊断：验证 chrome.downloads.download 直接带 headers 下载不同 CDN 节点是否可行，以及出错时的表现。
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const EXT = path.resolve(__dirname, '..');
const profile = path.resolve(__dirname, 'tmp', 'profile-native');

async function wait(page, id, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [item] = await page.evaluate(i => chrome.downloads.search({ id: i }), id);
    if (item && item.state !== 'in_progress') return item;
    await new Promise(r => setTimeout(r, 300));
  }
  return null;
}

(async () => {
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
    const plan = (await page.evaluate(() => chrome.storage.session.get('currentPlan'))).currentPlan;
    const orig = plan.rows.find(r => r.role === 'original');
    const r720 = plan.rows.find(r => r.label === '720P');
    for (const [name, row] of [['720P', r720], ['原画', orig]]) {
      const host = new URL(row.url).hostname;
      const result = await page.evaluate(async ({ url, filename }) => {
        try {
          const id = await chrome.downloads.download({
            url, filename, conflictAction: 'uniquify', saveAs: false,
            headers: [{ name: 'Referer', value: 'https://www.douyin.com/' }, { name: 'User-Agent', value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }],
          });
          return { ok: true, id };
        } catch (e) { return { ok: false, error: String(e) }; }
      }, { url: row.url, filename: `diag-native/${name}-${row.extension || 'mp4'}` });
      console.log(name, host, 'start', result);
      if (result.ok) {
        const item = await wait(page, result.id, name === '原画' ? 90000 : 30000);
        console.log(name, 'final', item && { state: item.state, error: item.error, bytes: item.bytesReceived, file: item.filename });
      }
    }
  } finally { await context.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
