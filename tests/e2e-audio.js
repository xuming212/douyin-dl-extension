'use strict';

// 音频（原声/配乐）端到端验证：档位表出现音频行 → 复制音频直链 → 下载为 .mp3 → 校验文件头/大小。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.resolve(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-audio');
const shotDir = path.join(tmpRoot, 'shots');

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true, acceptDownloads: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 560, height: 880 }, deviceScaleFactor: 1, locale: 'zh-CN',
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
    if (await page.isChecked('#fsaToggle')) await page.click('#fsaToggle'); // 走内存 Blob 回退路径

    await page.fill('#input', '7720076653741901275');
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#qualityBody tr').length >= 5, { timeout: 30000 });

    const rows = await page.$$eval('#qualityBody tr', trs => trs.map(tr => Array.from(tr.cells).map(td => td.innerText.trim().replace(/\s+/g, ' '))));
    console.log('ROWS\n  ' + rows.map(r => r.slice(1, 5).join(' | ')).join('\n  '));
    assert.strictEqual(rows.length, 5);
    const audioRow = rows[4];
    assert.ok(audioRow[1].includes('原声'), '最后一行应为原声');
    assert.ok(audioRow[2] === '—', `音频分辨率列应显示 —，实际 ${audioRow[2]}`);
    assert.ok(audioRow[4].includes('MP3'));

    const plan = await page.evaluate(async () => (await chrome.storage.session.get('currentPlan')).currentPlan);
    const audio = plan.rows.find(r => r.kind === 'audio' || r.role === 'audio');
    console.log('AUDIO plan:', { label: audio.label, url: audio.url, size: audio.size, contentType: audio.contentType, extension: audio.extension, durationSec: audio.durationSec });
    assert.ok(audio && audio.url.startsWith('https://'));
    assert.ok(/douyinstatic\.com|douyinvod\.com|byte|bsgslb\.cn/.test(new URL(audio.url).hostname));
    assert.ok(audio.size > 100000);
    assert.strictEqual(audio.extension, 'mp3');

    // 文件名应为 .mp3
    const dlPlan = await page.evaluate(async ({ probeId, index }) => chrome.runtime.sendMessage({ type: 'DOWNLOAD', probeId, index }), { probeId: plan.probeId, index: audio.index });
    console.log('AUDIO download plan:', dlPlan.fileName, dlPlan.url.slice(0, 80));
    assert.ok(dlPlan.fileName.endsWith(' - 原声.mp3'), `文件名不对：${dlPlan.fileName}`);

    // 选择原声行并复制直链
    await page.locator('#qualityBody tr', { hasText: '原声' }).click();
    await page.waitForFunction(() => document.getElementById('btnDownload').textContent.includes('原声'));
    await page.evaluate(() => {
      window.__copiedText = '';
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copiedText = t; } }, configurable: true });
    });
    await page.locator('#qualityBody tr', { hasText: '原声' }).locator('.copy-link-btn').click();
    await page.waitForFunction(() => document.querySelector('#qualityBody tr:last-child .copy-link-btn').textContent.includes('已复制'), { timeout: 5000 });
    const copied = await page.evaluate(() => window.__copiedText);
    console.log('AUDIO copy link ok=', copied === audio.url, copied.slice(0, 80));
    assert.strictEqual(copied, audio.url);

    await page.screenshot({ path: path.join(shotDir, 'audio-probe.png'), fullPage: true });

    // 下载原声音频
    await page.click('#btnDownload');
    await page.waitForSelector('#doneBox.show', { timeout: 30000 });
    await page.waitForTimeout(250);
    const donePath = (await page.textContent('#donePath')).trim();
    const doneMeta = (await page.textContent('#doneMeta')).trim();
    console.log('AUDIO DONE', donePath, '|', doneMeta);
    assert.ok(fs.existsSync(donePath), `下载文件不存在：${donePath}`);
    const stat = fs.statSync(donePath);
    console.log('AUDIO SIZE', stat.size, '/', audio.size);
    assert.strictEqual(stat.size, audio.size);
    const head = Buffer.alloc(16);
    const fd = fs.openSync(donePath, 'r');
    fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
    console.log('AUDIO HEAD', head.toString('hex'));
    // ID3 标签（"ID3"）或 MPEG 帧同步（0xFF 0xFx）
    const isMp3 = head.subarray(0, 3).toString('latin1') === 'ID3' || (head[0] === 0xFF && (head[1] & 0xE0) === 0xE0);
    assert.ok(isMp3, '下载的文件不是 MP3 格式');
    await page.screenshot({ path: path.join(shotDir, 'audio-done.png'), fullPage: true });

    if (errors.length) console.log('PAGE_ERRORS', errors);
    assert.deepStrictEqual(errors, []);
    console.log('\nAUDIO E2E PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('\nAUDIO E2E FAILED', error); process.exit(1); });
