'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const EXT = path.resolve(__dirname, '..');
const profile = path.resolve(__dirname, 'tmp', 'profile-suggest');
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
    page.on('download', async d => {
      console.log('PLAYWRIGHT_DOWNLOAD suggestedFilename =', JSON.stringify(d.suggestedFilename()));
    });
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    await page.waitForSelector('#conn.ok', { timeout: 10000 });
    await page.fill('#input', '7720076653741901275');
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#qualityBody tr').length >= 2, { timeout: 30000 });
    // 尝试直接通过 downloads API 指定不同文件名，观察 Edge/Playwright 的 suggestedFilename 与 sanitize 行为
    const tests = await page.evaluate(async () => {
      const names = [
        'douyin-dl/沐 枫 - “手牵手一起走在幸福的大街” - 720P 720x960 H.264.mp4',
        'douyin-dl/测试中文名字.mp4',
        'douyin-dl/a b c.mp4',
      ];
      const out = [];
      // 用 1x1 文本 blob 测试下载命名，不依赖 CDN
      for (const filename of names) {
        const blob = new Blob(['x'], { type: 'video/mp4' });
        const url = URL.createObjectURL(blob);
        const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
        let item;
        for (let i = 0; i < 30; i++) {
          const [x] = await chrome.downloads.search({ id });
          if (x && x.state !== 'in_progress') { item = x; break; }
          await new Promise(r => setTimeout(r, 100));
        }
        out.push({ filename, item: item && { state: item.state, filename: item.filename } });
      }
      return out;
    });
    console.log(JSON.stringify(tests, null, 2));
  } finally { await context.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
