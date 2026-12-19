'use strict';

// 端到端测试：真实加载扩展 → 扩展窗口页面输入分享文案 → 探测 → 选 720P 下载 → 取消原画 → 截图。
// 用法：node tests/e2e-ui.js

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.resolve(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-e2e');
const shotDir = path.join(tmpRoot, 'shots');
const SAMPLE = '0.23 复制打开抖音，看看【沐 枫的作品】“手牵手一起走在幸福的大街” # 9420 # 麦... https://v.douyin.com/VqrdggkOj5I/ N@W.MW :6pm 12/26 Gvs:/';

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });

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
    viewport: { width: 560, height: 860 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    console.log('EXT_ID', extId);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(String(error)));
    page.on('console', msg => { if (msg.type() === 'error') pageErrors.push(msg.text()); });

    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    await page.waitForSelector('#conn.ok', { timeout: 10000 });
    // 本用例验证“内存 Blob + a[download]”回退路径：关闭流式写盘开关（无头环境无法弹系统保存框）
    if (await page.isChecked('#fsaToggle')) await page.click('#fsaToggle');
    const versionText = await page.textContent('#versionText');
    console.log('VERSION_TEXT', versionText);
    assert.ok(/v0\.3\.\d+/.test(versionText));

    // 1) 无效输入提示
    await page.fill('#input', '没有链接的文字');
    await page.click('#btnProbe');
    await page.waitForSelector('#alert.show', { timeout: 10000 });
    console.log('INVALID_ALERT', (await page.textContent('#alert')).trim());
    assert.ok((await page.textContent('#alert')).includes('链接或作品 ID'));

    // 2) 分享文案（含短链）→ 探测
    await page.fill('#input', SAMPLE);
    const started = Date.now();
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#qualityBody tr').length >= 2, { timeout: 30000 });
    console.log('PROBE_UI elapsed', Date.now() - started, 'ms');
    const rows = await page.$$eval('#qualityBody tr', trs => trs.map(tr => Array.from(tr.cells).map(td => td.innerText.trim().replace(/\s+/g, ' '))));
    console.log('ROWS', rows.map(r => r.slice(1, 5).join(' | ')).join('\n     '));
    assert.strictEqual(rows.length, 5);
    assert.ok(rows[0][1].includes('原画'));
    assert.ok(rows[0][2].includes('2160×2880'));
    assert.ok(await page.isChecked('#qualityBody tr:nth-child(1) input[type=radio]'));
    assert.ok((await page.textContent('#btnDownload')).includes('原画'));

    // 复制直链：验证每行都有按钮，点击后写入当前档位的 CDN 直链
    const copyButtons = await page.locator('.copy-link-btn').count();
    assert.strictEqual(copyButtons, 5);
    const expectedUrl = await page.evaluate(async () => {
      const plan = (await chrome.storage.session.get('currentPlan')).currentPlan;
      return plan.rows.find(r => r.role === 'original').url;
    });
    await page.evaluate(() => {
      window.__copiedText = '';
      const fakeClipboard = { writeText: async text => { window.__copiedText = text; } };
      Object.defineProperty(navigator, 'clipboard', { value: fakeClipboard, configurable: true });
    });
    await page.locator('#qualityBody tr').first().locator('.copy-link-btn').click();
    await page.waitForFunction(() => document.querySelector('#qualityBody tr .copy-link-btn').textContent.includes('已复制'), { timeout: 5000 });
    const copiedText = await page.evaluate(() => window.__copiedText);
    console.log('COPY_LINK ok=', copiedText === expectedUrl, 'prefix=', String(copiedText).slice(0, 90));
    assert.strictEqual(copiedText, expectedUrl);
    // 点击复制不应改变当前选中档位
    assert.ok(await page.isChecked('#qualityBody tr:nth-child(1) input[type=radio]'));

    await page.screenshot({ path: path.join(shotDir, 'probe.png'), fullPage: true });

    // 3) 选 720P 下载
    await page.locator('#qualityBody tr', { hasText: '720P' }).click();
    await page.waitForFunction(() => document.getElementById('btnDownload').textContent.includes('720P'));
    await page.click('#btnDownload');
    await page.waitForSelector('#doneBox.show', { timeout: 60000 });
    await sleep(300);
    const donePath = (await page.textContent('#donePath')).trim();
    const doneMeta = (await page.textContent('#doneMeta')).trim();
    console.log('DONE', donePath, '|', doneMeta);
    assert.ok(donePath.length > 0);
    assert.ok(fs.existsSync(donePath), `下载文件不存在：${donePath}`);
    assert.strictEqual(fs.statSync(donePath).size, 3878506);
    await page.screenshot({ path: path.join(shotDir, 'done.png'), fullPage: true });

    // 4) 下载原画后立即取消
    await page.locator('#qualityBody tr', { hasText: '原画' }).click();
    await page.click('#btnDownload');
    await page.waitForSelector('#progressBox:not([hidden])', { timeout: 15000 });
    await sleep(250);
    await page.click('#btnCancel');
    await page.waitForFunction(() => document.getElementById('alert').textContent.includes('已取消'), { timeout: 15000 });
    await sleep(500);
    const stillActive = await page.evaluate(() => chrome.downloads.search({ state: 'in_progress' }));
    console.log('AFTER_CANCEL in_progress=', stillActive.length, 'alert=', (await page.textContent('#alert')).trim());
    assert.strictEqual(stillActive.length, 0);
    assert.strictEqual(await page.isVisible('#progressBox'), false);

    // 5) 打开文件夹按钮存在且不报错（不真正弹出资源管理器）
    assert.ok(await page.isVisible('#btnOpenDownloads'));

    if (pageErrors.length) console.log('PAGE_ERRORS', pageErrors);
    assert.deepStrictEqual(pageErrors, []);
    console.log('\nEXTENSION UI E2E PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('\nEXTENSION UI E2E FAILED', error); process.exit(1); });
