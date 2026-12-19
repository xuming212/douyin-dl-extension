'use strict';

// 多音轨验证：视频 7691265107007866250 的 video.bit_rate_audio[] 含多个 AAC 音轨，测试展示与下载 .m4a。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.resolve(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-audio-tracks');
const shotDir = path.join(tmpRoot, 'shots');

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true, acceptDownloads: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 560, height: 960 }, deviceScaleFactor: 1, locale: 'zh-CN',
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
    await page.fill('#input', '7691265107007866250');
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#qualityBody tr').length >= 6, { timeout: 40000 });
    const rows = await page.$$eval('#qualityBody tr', trs => trs.map(tr => Array.from(tr.cells).map(td => td.innerText.trim().replace(/\s+/g, ' '))));
    console.log('ROWS\n  ' + rows.map(r => r.slice(1, 5).join(' | ')).join('\n  '));
    const plan = await page.evaluate(async () => (await chrome.storage.session.get('currentPlan')).currentPlan);
    const audioRows = plan.rows.filter(r => r.kind === 'audio' || r.role === 'audio');
    console.log('AUDIO ROWS', audioRows.map(r => ({ label: r.label, codec: r.codec, ext: r.extension, size: r.size, contentType: r.contentType, gearName: r.gearName, host: new URL(r.url).hostname })));
    assert.strictEqual(audioRows.length, 3, '应有 1 个原声 MP3 + 2 个 AAC 音轨');
    const tracks = audioRows.filter(r => r.gearName.startsWith('AAC 音轨'));
    assert.strictEqual(tracks.length, 2);
    for (const track of tracks) {
      assert.strictEqual(track.codec, 'AAC');
      assert.strictEqual(track.extension, 'm4a');
      assert.ok(track.size > 1000000);
    }
    audioRows.sort((a, b) => b.size - a.size);
    const target = tracks.sort((a, b) => b.size - a.size)[0];
    console.log('TARGET TRACK', target.label, target.size, target.url.slice(0, 100));

    // 文件名
    const dlPlan = await page.evaluate(async ({ probeId, index }) => chrome.runtime.sendMessage({ type: 'DOWNLOAD', probeId, index }), { probeId: plan.probeId, index: target.index });
    console.log('TRACK FILE', dlPlan.fileName);
    assert.ok(dlPlan.fileName.endsWith(' - ' + target.label + '.m4a'), `文件名应以 .m4a 结尾：${dlPlan.fileName}`);

    // 选择音频轨并下载
    const rowLoc = page.locator('#qualityBody tr', { hasText: target.label });
    await rowLoc.click();
    await page.waitForFunction(label => document.getElementById('btnDownload').textContent.includes(label), target.label);
    await page.screenshot({ path: path.join(shotDir, 'audio-tracks-probe.png'), fullPage: true });
    await page.click('#btnDownload');
    await page.waitForSelector('#doneBox.show', { timeout: 60000 });
    await page.waitForTimeout(250);
    const donePath = (await page.textContent('#donePath')).trim();
    const doneMeta = (await page.textContent('#doneMeta')).trim();
    console.log('TRACK DONE', donePath, '|', doneMeta);
    assert.ok(fs.existsSync(donePath));
    assert.strictEqual(fs.statSync(donePath).size, target.size);
    const head = Buffer.alloc(32);
    const fd = fs.openSync(donePath, 'r');
    fs.readSync(fd, head, 0, 32, 0);
    fs.closeSync(fd);
    console.log('TRACK HEAD', head.toString('hex'), head.toString('latin1').replace(/[^ -~]/g, '.'));
    assert.strictEqual(head.toString('latin1', 4, 8), 'ftyp', '应为 MP4/M4A 容器');
    if (errors.length) console.log('PAGE ERRORS', errors);
    assert.deepStrictEqual(errors, []);
    console.log('\nAUDIO TRACKS E2E PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('\nAUDIO TRACKS E2E FAILED', error); process.exit(1); });
