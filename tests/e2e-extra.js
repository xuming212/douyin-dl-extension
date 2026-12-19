'use strict';

// 额外验证：图集作品识别、不可用作品错误、点击扩展图标打开/复用独立窗口（openAppWindow）。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const profile = path.resolve(__dirname, 'tmp', 'profile-extra');

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 560, height: 860 },
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);

    // 图集识别
    const album = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'PROBE', input: '7637834768147645108' }));
    console.log('ALBUM', album && album.ok, album && album.kind, album && album.work && album.work.imageCount, album && album.message);
    assert.ok(album && album.ok && album.kind === 'album');
    assert.ok(album.work.imageCount >= 1);

    const rules = await page.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
    console.log('DNR_RULES', rules.length, JSON.stringify(rules[0] && rules[0].action && rules[0].action.requestHeaders));
    assert.ok(rules.some(rule => rule.id === 9001));

    // 不可用作品
    const missing = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'PROBE', input: '7364265076712312127' }));
    console.log('MISSING', missing && missing.ok, missing && missing.error);
    assert.ok(missing && missing.ok === false && /作品不可用/.test(missing.error));

    // 点击图标打开窗口逻辑：先关闭测试页，再调用 service worker 的 openAppWindow
    await page.close();
    const pagePromise = context.waitForEvent('page', { timeout: 10000 });
    const opened = await sw.evaluate(async () => {
      if (typeof openAppWindow !== 'function') return 'missing-function';
      await openAppWindow();
      return 'called';
    });
    console.log('OPEN_APP_WINDOW', opened);
    assert.strictEqual(opened, 'called');
    const appPage = await pagePromise;
    await appPage.waitForLoadState('domcontentloaded');
    console.log('APP_PAGE', appPage.url());
    assert.ok(appPage.url().startsWith(`chrome-extension://${extId}/src/ui/app.html`));
    await appPage.waitForSelector('#conn.ok', { timeout: 10000 });

    // 再次调用应复用已有窗口而不是新建
    const before = context.pages().length;
    await sw.evaluate(async () => { await openAppWindow(); });
    await new Promise(r => setTimeout(r, 600));
    const after = context.pages().length;
    console.log('REUSE_WINDOW pages', before, '->', after);
    assert.strictEqual(after, before);
    console.log('EXTRA TESTS PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('EXTRA TESTS FAILED', error); process.exit(1); });
