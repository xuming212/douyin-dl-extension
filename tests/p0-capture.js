'use strict';

// P0 验证：加载扩展，调用后台 CAPTURE_TEST 抓取样本作品 detail，确认 content script + hook 通路。
// 用法：node tests/p0-capture.js [--headed]

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = process.env.EXT_DIR ? path.resolve(process.env.EXT_DIR) : path.resolve(__dirname, '..');
const tmpProfile = path.resolve(__dirname, 'tmp', 'profile-p0');
const headed = process.argv.includes('--headed');

async function main() {
  fs.rmSync(tmpProfile, { recursive: true, force: true });
  fs.mkdirSync(tmpProfile, { recursive: true });
  const context = await chromium.launchPersistentContext(tmpProfile, {
    channel: 'msedge',
    headless: !headed,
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
    const ping = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'PING' }));
    console.log('PING', ping);
    const started = Date.now();
    const result = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'CAPTURE_TEST', awemeId: '7720076653741901275' }));
    console.log('CAPTURE elapsed', Date.now() - started, 'ms ok=', result && result.ok, result && result.error || '');
    if (!result || !result.ok) throw new Error(result && result.error || 'capture failed');
    const detail = result.detail.detail || result.detail;
    fs.mkdirSync(path.join(__dirname, 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'tmp', 'p0-detail.json'), JSON.stringify(detail, null, 2));
    const d = detail && detail.aweme_detail;
    console.log('status_code', detail.status_code, 'desc', d && d.desc, 'author', d && d.author && d.author.nickname);
    console.log('uri', d && d.video && d.video.play_addr && d.video.play_addr.uri);
    console.log('bit_rate count', d && d.video && d.video.bit_rate && d.video.bit_rate.length);
    if (!d || !d.video || !d.video.play_addr || !d.video.play_addr.uri) throw new Error('detail missing uri');
    fs.mkdirSync(path.dirname(path.join(__dirname, 'tmp', 'p0-detail.json')), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'tmp', 'p0-detail.json'), JSON.stringify(detail, null, 2));
    console.log('P0 CAPTURE PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('P0 CAPTURE FAILED', error); process.exit(1); });
