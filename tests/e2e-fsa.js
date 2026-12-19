'use strict';

// File System Access API 流式写盘端到端测试（用 mock showSaveFilePicker 捕获写入块，无头环境无法弹真实保存框）。
// 覆盖：流式写入字节数/文件名/进度完成 UI、用户取消保存框、下载中途取消（abort + remove）。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.resolve(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-fsa');
const shotDir = path.join(tmpRoot, 'shots');

function installFakePicker(page) {
  return page.evaluate(() => {
    window.__fsa = { calls: 0, suggestedName: '', written: 0, chunks: 0, closed: false, aborted: false, removed: false, parts: [], mode: 'normal' };
    window.showSaveFilePicker = async options => {
      const fsa = window.__fsa;
      fsa.calls++;
      fsa.suggestedName = options && options.suggestedName || '';
      if (fsa.mode === 'abort') throw new DOMException('用户取消', 'AbortError');
      return {
        name: fsa.suggestedName,
        createWritable: async () => ({
          write: async chunk => {
            const size = chunk && typeof chunk.size === 'number' ? chunk.size : (chunk && chunk.byteLength) || 0;
            fsa.written += size;
            fsa.chunks++;
            if (fsa.mode === 'keepParts') fsa.parts.push(chunk);
            if (fsa.mode === 'cancelTest') await new Promise(r => setTimeout(r, 120));
          },
          close: async () => { fsa.closed = true; },
          abort: async () => { fsa.aborted = true; },
        }),
        remove: async () => { fsa.removed = true; },
      };
    };
  });
}

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true, acceptDownloads: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 560, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN',
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    await page.waitForSelector('#conn.ok', { timeout: 10000 });
    // v0.1.10 起默认使用高速模式；本用例手动勾选流式写盘来验证 FSA 路径
    assert.strictEqual(await page.isChecked('#fsaToggle'), false, '默认应为高速模式（不勾选流式写盘）');
    await page.click('#fsaToggle');
    assert.ok(await page.isChecked('#fsaToggle'), '点击后应勾选流式写盘');
    await page.fill('#input', '7720076653741901275');
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#qualityBody tr').length >= 5, { timeout: 30000 });
    const plan = await page.evaluate(async () => (await chrome.storage.session.get('currentPlan')).currentPlan);
    const row720 = plan.rows.find(r => r.label === '720P');
    const fileName = await page.evaluate(async ({ probeId, index }) => (await chrome.runtime.sendMessage({ type: 'DOWNLOAD', probeId, index })).fileName, { probeId: plan.probeId, index: row720.index });
    console.log('EXPECTED_FILE', fileName);

    // 1) 正常流式写入
    await installFakePicker(page);
    await page.evaluate(() => { window.__fsa.mode = 'keepParts'; });
    await page.locator('#qualityBody tr', { hasText: '720P' }).click();
    await page.waitForFunction(() => document.getElementById('btnDownload').textContent.includes('720P'));
    await page.click('#btnDownload');
    await page.waitForSelector('#doneBox.show', { timeout: 60000 });
    await page.waitForTimeout(250);
    const fsa1 = await page.evaluate(() => {
      const fsa = window.__fsa;
      const blob = new Blob(fsa.parts);
      return { calls: fsa.calls, suggestedName: fsa.suggestedName, written: fsa.written, chunks: fsa.chunks, blobSize: blob.size, closed: fsa.closed, aborted: fsa.aborted, removed: fsa.removed, headHex: '' };
    });
    const donePath = (await page.textContent('#donePath')).trim();
    const doneMeta = (await page.textContent('#doneMeta')).trim();
    console.log('FSA_RESULT', fsa1);
    console.log('DONE_UI', donePath, '|', doneMeta);
    assert.strictEqual(fsa1.suggestedName, fileName);
    assert.strictEqual(fsa1.written, row720.size);
    assert.strictEqual(fsa1.blobSize, row720.size);
    assert.ok(fsa1.chunks > 1, '应分多块流式写入');
    assert.strictEqual(fsa1.closed, true);
    assert.strictEqual(fsa1.aborted, false);
    assert.strictEqual(donePath, fileName);
    assert.ok(doneMeta.includes('流式写盘'));
    assert.strictEqual(await page.isVisible('#progressBox'), false);
    await page.screenshot({ path: path.join(shotDir, 'fsa-done.png'), fullPage: true });

    // 2) 用户取消保存框：不发请求、不报错，仅提示取消
    await page.evaluate(() => { window.__fsa.mode = 'abort'; window.__fsa.calls = 0; });
    await page.locator('#qualityBody tr', { hasText: '720P' }).click();
    await page.click('#btnDownload');
    await page.waitForFunction(() => document.getElementById('alert').textContent.includes('取消选择保存位置'), { timeout: 10000 });
    const fsaAbort = await page.evaluate(() => ({ calls: window.__fsa.calls, written: window.__fsa.written }));
    console.log('PICKER_CANCEL', fsaAbort, 'alert=', (await page.textContent('#alert')).trim());
    assert.strictEqual(fsaAbort.calls, 1);
    assert.strictEqual(await page.isVisible('#progressBox'), false);

    // 3) 下载中途取消：abort 写入并移除文件
    await page.evaluate(() => {
      const fsa = window.__fsa;
      fsa.mode = 'cancelTest'; fsa.calls = 0; fsa.written = 0; fsa.chunks = 0; fsa.closed = false; fsa.aborted = false; fsa.removed = false;
    });
    await page.locator('#qualityBody tr', { hasText: '原画' }).click();
    await page.waitForFunction(() => document.getElementById('btnDownload').textContent.includes('原画'));
    await page.click('#btnDownload');
    await page.waitForSelector('#progressBox:not([hidden])', { timeout: 15000 });
    await page.waitForTimeout(250);
    await page.click('#btnCancel');
    await page.waitForFunction(() => document.getElementById('alert').textContent.includes('已取消'), { timeout: 15000 });
    await page.waitForTimeout(400);
    const fsaCancel = await page.evaluate(() => ({ calls: window.__fsa.calls, written: window.__fsa.written, closed: window.__fsa.closed, aborted: window.__fsa.aborted, removed: window.__fsa.removed }));
    console.log('CANCEL_RESULT', fsaCancel, 'alert=', (await page.textContent('#alert')).trim());
    assert.strictEqual(fsaCancel.calls, 1);
    assert.ok(fsaCancel.aborted || fsaCancel.removed, '取消后应 abort 写入或移除文件');
    assert.strictEqual(fsaCancel.closed, false);
    assert.strictEqual(await page.isVisible('#progressBox'), false);

    if (errors.length) console.log('PAGE ERRORS', errors);
    assert.deepStrictEqual(errors, []);
    console.log('\nFSA STREAMING E2E PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('\nFSA STREAMING E2E FAILED', error); process.exit(1); });
