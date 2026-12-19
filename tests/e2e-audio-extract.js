'use strict';

// MP4 音轨提取端到端验证（真实扩展窗口 + 真实 720P 样本）：
// 打开「从 MP4 提取音轨」卡片 → 选择本地 MP4 → 显示音轨信息（AAC-LC / 44100 Hz / 双声道 / 22.2 秒 / 128 kbps）
// → 点击提取 → 下载 `sample-720p - 音轨.m4a` → 校验结构/大小 → 浏览器解码原 MP4 与 M4A，比较 PCM 哈希完全一致。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const AE = require('../src/lib/audio-extract.js');
const { ensureSampleMp4 } = require('./audio-sample.js');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.join(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-audio-extract');
const shotDir = path.join(tmpRoot, 'shots');

async function main() {
  const samplePath = await ensureSampleMp4();
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });
  const extractedPath = path.join(tmpRoot, 'e2e-extracted-720p.m4a');
  const badPath = path.join(tmpRoot, 'not-media.txt');
  fs.rmSync(extractedPath, { force: true });
  fs.writeFileSync(badPath, 'this is not an mp4 file');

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
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    await page.waitForSelector('#conn.ok', { timeout: 10000 });
    const versionText = (await page.textContent('#versionText')).trim();
    console.log('VERSION', versionText);
    assert.ok(/v0\.3\.\d+/.test(versionText));

    // 默认折叠；点击展开
    assert.strictEqual(await page.evaluate(() => document.getElementById('extractDetails').open), false);
    await page.click('#extractDetails > summary');
    assert.strictEqual(await page.evaluate(() => document.getElementById('extractDetails').open), true);
    await page.waitForSelector('#extractDrop', { timeout: 5000 });

    // 选择真实 720P 样本 MP4
    const started = Date.now();
    await page.setInputFiles('#extractFile', samplePath);
    await page.waitForSelector('#extractActions:not([hidden])', { timeout: 15000 });
    console.log('INSPECT_UI elapsed', Date.now() - started, 'ms');
    const fileName = (await page.textContent('#extractFileName')).trim();
    const fileMeta = (await page.textContent('#extractFileMeta')).trim();
    const cells = await page.$$eval('#extractTrackInfo .extract-cell', nodes => nodes.map(node => node.innerText.replace(/\s+/g, ' ').trim()));
    console.log('FILE', fileName, '|', fileMeta);
    console.log('TRACK_CELLS', cells.join(' | '));
    assert.strictEqual(fileName, 'sample-720p.mp4');
    assert.ok(fileMeta.includes('3.70 MiB') && fileMeta.includes('1 条音轨'));
    const trackText = cells.join(' | ');
    for (const expected of ['AAC-LC', '44100 Hz', '2 声道', '22.2 秒', '128 kbps', '347.9 KiB']) {
      assert.ok(trackText.includes(expected), `音轨信息缺少「${expected}」：${trackText}`);
    }
    assert.strictEqual(await page.evaluate(() => document.getElementById('extractTrackRow').hidden), true, '单音轨不应显示音轨选择框');
    const btnText = (await page.textContent('#btnExtract')).trim();
    assert.strictEqual(btnText, '提取为 M4A（无损）');
    assert.ok(await page.isEnabled('#btnExtract'));
    await page.screenshot({ path: path.join(shotDir, 'extract-info.png'), fullPage: true });

    // 提取并捕获下载
    const downloadPromise = page.waitForEvent('download', { timeout: 30000 });
    await page.click('#btnExtract');
    const download = await downloadPromise;
    console.log('SUGGESTED_FILENAME', download.suggestedFilename());
    assert.strictEqual(download.suggestedFilename(), 'sample-720p - 音轨.m4a');
    await download.saveAs(extractedPath);
    await page.waitForSelector('#extractDone.show', { timeout: 15000 });
    const donePath = (await page.textContent('#extractDonePath')).trim();
    const doneMeta = (await page.textContent('#extractDoneMeta')).trim();
    console.log('DONE', donePath, '|', doneMeta);
    assert.ok(fs.existsSync(donePath), `提取文件落盘路径不存在：${donePath}`);
    assert.ok(doneMeta.includes('AAC-LC') && doneMeta.includes('无损提取'));
    assert.strictEqual((await page.textContent('#extractAlert')).trim(), '');
    await page.screenshot({ path: path.join(shotDir, 'extract-done.png'), fullPage: true });

    // 文件字节结构校验
    const original = fs.readFileSync(samplePath);
    const extracted = fs.readFileSync(extractedPath);
    console.log('EXTRACTED bytes', extracted.length, '/ on-disk', fs.statSync(donePath).size);
    assert.strictEqual(fs.statSync(donePath).size, extracted.length);
    assert.strictEqual(extracted.toString('latin1', 4, 8), 'ftyp');
    assert.strictEqual(extracted.toString('latin1', 8, 12), 'M4A ');
    const inInfo = await AE.inspectMp4(original);
    const outInfo = await AE.inspectMp4(extracted);
    console.log('OUTPUT INFO', outInfo.tracks[0]);
    assert.strictEqual(outInfo.tracks.length, 1);
    assert.strictEqual(outInfo.tracks[0].codecLabel, 'AAC-LC');
    assert.strictEqual(outInfo.tracks[0].sampleRate, inInfo.tracks[0].sampleRate);
    assert.strictEqual(outInfo.tracks[0].channels, inInfo.tracks[0].channels);
    assert.strictEqual(outInfo.tracks[0].audioBytes, inInfo.tracks[0].audioBytes);
    assert.strictEqual(outInfo.tracks[0].sampleCount, inInfo.tracks[0].sampleCount);
    assert.ok(Math.abs(outInfo.tracks[0].durationSec - inInfo.tracks[0].durationSec) < 1e-9);

    // 浏览器实际解码原 MP4 与提取 M4A：采样率/声道/时长/每声道 PCM 字节哈希必须完全一致。
    await page.evaluate(() => {
      for (const id of ['__cmpIn', '__cmpOut']) {
        const input = document.createElement('input');
        input.type = 'file'; input.id = id; input.hidden = true;
        document.body.appendChild(input);
      }
    });
    await page.setInputFiles('#__cmpIn', samplePath);
    await page.setInputFiles('#__cmpOut', extractedPath);
    const cmp = await page.evaluate(async () => {
      async function decodeFile(inputId) {
        const file = document.getElementById(inputId).files[0];
        const buffer = await file.arrayBuffer();
        const ctx = new OfflineAudioContext(2, 44100, 44100);
        const audio = await ctx.decodeAudioData(buffer);
        const hashes = [];
        let max = 0;
        for (let channel = 0; channel < audio.numberOfChannels; channel++) {
          const data = audio.getChannelData(channel);
          const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          let hash = 2166136261 >>> 0;
          for (let i = 0; i < bytes.length; i++) { hash ^= bytes[i]; hash = Math.imul(hash, 16777619) >>> 0; }
          hashes.push(hash);
          for (let i = 0; i < data.length; i += 97) if (Math.abs(data[i]) > max) max = Math.abs(data[i]);
        }
        return { duration: audio.duration, length: audio.length, sampleRate: audio.sampleRate, channels: audio.numberOfChannels, hashes, max };
      }
      return { input: await decodeFile('__cmpIn'), output: await decodeFile('__cmpOut') };
    });
    console.log('DECODE_COMPARE', JSON.stringify(cmp));
    assert.strictEqual(cmp.output.sampleRate, cmp.input.sampleRate);
    assert.strictEqual(cmp.output.channels, cmp.input.channels);
    assert.strictEqual(cmp.output.length, cmp.input.length);
    assert.strictEqual(cmp.output.duration, cmp.input.duration);
    assert.deepStrictEqual(cmp.output.hashes, cmp.input.hashes, '解码后的 PCM 数据应与原 MP4 音轨完全一致');
    assert.strictEqual(cmp.output.length, 978880);

    // 坏文件：给出中文提示，不显示提取按钮
    await page.setInputFiles('#extractFile', badPath);
    await page.waitForSelector('#extractAlert.show', { timeout: 10000 });
    const errorText = (await page.textContent('#extractAlert')).trim();
    console.log('BAD_FILE alert', errorText);
    assert.ok(errorText.length > 0 && /MP4|moov|音轨|文件/.test(errorText));
    assert.ok(!(await page.isVisible('#extractActions')));

    console.log('PAGE_ERRORS', errors);
    assert.deepStrictEqual(errors, []);
    console.log('\nAUDIO EXTRACT E2E PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('\nAUDIO EXTRACT E2E FAILED', error); process.exit(1); });
