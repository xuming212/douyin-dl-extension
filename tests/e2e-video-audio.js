'use strict';

// v0.3.1 视频档位内嵌音轨：探测每个档位的音轨参数（只读 moov）→ 720P 行点击「仅存音轨」
// → 下载该档位视频到内存 → 提取 M4A → 只保存 `作者 - 标题 - 720P - 音轨.m4a`，不保存视频。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const AE = require('../src/lib/audio-extract.js');
const { ensureSampleMp4 } = require('./audio-sample.js');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.join(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-video-audio');
const shotDir = path.join(tmpRoot, 'shots');
const SAMPLE_ID = '7720076653741901275';

async function main() {
  const localSamplePath = await ensureSampleMp4();
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });
  const savedPath = path.join(tmpRoot, 'video-720p-audio.m4a');
  fs.rmSync(savedPath, { force: true });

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
    const downloads = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('download', download => downloads.push(download));
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    await page.waitForSelector('#conn.ok', { timeout: 10000 });
    if (await page.isChecked('#fsaToggle')) await page.click('#fsaToggle'); // 高速路径

    const started = Date.now();
    await page.fill('#input', SAMPLE_ID);
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#qualityBody tr').length >= 5, null, { timeout: 30000 });
    console.log('PROBE_ROWS elapsed', Date.now() - started, 'ms');
    const audioCells = await page.locator('.audio-sub').count();
    assert.strictEqual(audioCells, 4, '应只为 4 个视频档位显示内嵌音轨（音频行不显示）');
    const audioButtons = await page.locator('.audio-only-btn').count();
    assert.strictEqual(audioButtons, 4, '4 个视频档位应各有一个「仅存音轨」按钮');

    // 等待 4 个视频档位的远程 moov 音轨探测全部完成
    const inspectStarted = Date.now();
    await page.waitForFunction(() => {
      const cells = Array.from(document.querySelectorAll('.audio-sub'));
      return cells.length === 4 && cells.every(cell => cell.textContent && !cell.textContent.includes('探测中'));
    }, null, { timeout: 40000 });
    console.log('AUDIO_INSPECT elapsed', Date.now() - inspectStarted, 'ms');

    const rowAudio = await page.$$eval('#qualityBody tr', trs => trs.map(tr => {
      const label = tr.querySelector('td.label')?.childNodes[0]?.textContent?.trim() || '';
      const codecCell = tr.children[4];
      const audioSub = tr.querySelector('.audio-sub');
      const audioBtn = tr.querySelector('.audio-only-btn');
      return {
        label,
        codec: codecCell?.childNodes[0]?.textContent?.trim() || '',
        audioText: audioSub ? audioSub.textContent.trim() : '',
        audioTitle: audioSub ? audioSub.title : '',
        best: audioSub ? audioSub.classList.contains('best') : false,
        hasAudioButton: Boolean(audioBtn),
        audioButtonDisabled: audioBtn ? audioBtn.disabled : null,
        audioButtonTitle: audioBtn ? audioBtn.title : '',
        rowIndex: Number(tr.dataset.index),
      };
    }));
    console.log('ROW_AUDIO', JSON.stringify(rowAudio, null, 2));

    const byLabel = Object.fromEntries(rowAudio.map(row => [row.label, row]));
    assert.ok(byLabel['原画'], '缺少原画行');
    assert.ok(/AAC-LC/.test(byLabel['原画'].audioText) && /126k(?:bps)?\b/.test(byLabel['原画'].audioText), `原画音轨参数不对：${byLabel['原画'].audioText}`);
    assert.ok(/341\.9 KiB/.test(byLabel['原画'].audioText));
    assert.ok(/AAC-LC/.test(byLabel['720P'].audioText) && /128k(?:bps)?\b/.test(byLabel['720P'].audioText), `720P 音轨参数不对：${byLabel['720P'].audioText}`);
    assert.ok(/347\.9 KiB/.test(byLabel['720P'].audioText));
    assert.ok(/AAC-LC/.test(byLabel['540P'].audioText) && /128k(?:bps)?\b/.test(byLabel['540P'].audioText));
    assert.ok(/HE-AAC/.test(byLabel['1080P'].audioText) && /63k(?:bps)?\b/.test(byLabel['1080P'].audioText), `1080P 音轨参数不对：${byLabel['1080P'].audioText}`);
    assert.ok(/171\.9 KiB/.test(byLabel['1080P'].audioText));
    const originalRow = rowAudio.find(row => row.label === '原声');
    assert.ok(originalRow && originalRow.codec === 'MP3' && originalRow.audioText === '' && !originalRow.hasAudioButton);

    // 远程探测只读 moov：每行应只有个位数 Range 请求、读取量远小于视频（几 KB ~ 几十 KB）
    for (const label of ['原画', '1080P', '720P', '540P']) {
      const row = byLabel[label];
      assert.ok(row.audioTitle.includes('远程只读 moov'), `音轨标题缺少远程探测说明：${row.audioTitle}`);
      const match = row.audioTitle.match(/远程只读 moov：(\d+) 次请求 \/ ([\d.]+) (B|KiB|MiB)/);
      assert.ok(match, `无法解析请求统计：${row.audioTitle}`);
      assert.ok(Number(match[1]) >= 3 && Number(match[1]) <= 8, `${label} Range 请求数异常：${match[1]}`);
      const unit = match[3]; const amount = Number(match[2]);
      const bytes = unit === 'KiB' ? amount * 1024 : unit === 'MiB' ? amount * 1024 * 1024 : amount;
      assert.ok(bytes < 100 * 1024, `${label} 读取量异常：${match[0]}`);
      assert.strictEqual(row.hasAudioButton, true);
      assert.strictEqual(row.audioButtonDisabled, false, `${label} 仅存音轨按钮应可用`);
    }
    const bestRows = rowAudio.filter(row => row.best);
    assert.strictEqual(bestRows.length, 2, '720P 与 540P 的 128kbps 并列最高，应同时高亮');
    assert.deepStrictEqual(bestRows.map(row => row.label).sort(), ['540P', '720P'].sort());
    assert.ok(bestRows.every(row => /128k(?:bps)?\b/.test(row.audioText)), '并列最佳音轨应为 128kbps 档位');
    assert.ok(bestRows.every(row => row.audioTitle.includes('并列 2 个档位') && row.audioTitle.includes('不代表主观听感')), `并列高亮说明不完整：${bestRows.map(row => row.audioTitle).join(' | ')}`);

    // v0.3.2 快捷按钮：仅存最佳音轨（并列 128kbps 中选视频体积更小的 720P）
    await page.waitForFunction(() => {
      const btn = document.getElementById('btnBestAudio');
      return btn && !btn.disabled && btn.textContent.includes('仅存最佳音轨');
    }, null, { timeout: 10000 });
    const bestBtnText = (await page.textContent('#btnBestAudio')).trim();
    const bestBtnTitle = await page.getAttribute('#btnBestAudio', 'title');
    console.log('BEST_AUDIO_BTN', bestBtnText, '|', bestBtnTitle);
    assert.strictEqual(bestBtnText, '仅存最佳音轨（720P · AAC-LC 128k）');
    assert.ok(bestBtnTitle.includes('3.70 MiB') && bestBtnTitle.includes('体积更小'));
    await page.screenshot({ path: path.join(shotDir, 'video-audio-info.png'), fullPage: true });

    // 大文件防呆：点击原画行（144 MiB > 50 MiB）的「仅存音轨」应先弹确认框，取消后不开始下载。
    let confirmMessage = '';
    page.once('dialog', async dialog => { confirmMessage = dialog.message(); await dialog.dismiss(); });
    await page.locator('#qualityBody tr', { hasText: '原画' }).locator('.audio-only-btn').click();
    await page.waitForFunction(() => true);
    await new Promise(resolve => setTimeout(resolve, 400));
    console.log('LARGE_CONFIRM', confirmMessage.replace(/\n/g, ' / '));
    assert.ok(confirmMessage.includes('144.00 MiB'), `确认框应提示视频体积：${confirmMessage}`);
    assert.ok(confirmMessage.includes('仅存音轨会先完整下载到内存再提取音频'));
    assert.ok(confirmMessage.includes('推荐选择 720P') && confirmMessage.includes('AAC-LC 128kbps'), `确认框应推荐更佳音轨档位：${confirmMessage}`);
    assert.strictEqual(await page.isVisible('#progressBox'), false, '取消确认后不应开始下载');
    assert.strictEqual(await page.isVisible('#doneBox'), false);
    assert.strictEqual((await page.textContent('#alert')).trim(), '');

    // 点击「仅存最佳音轨」快捷按钮 → 自动选择 720P 并只保存音轨
    const downloadPromise = page.waitForEvent('download', { timeout: 60000 });
    await page.click('#btnBestAudio');
    await page.waitForFunction(() => {
      const row = Array.from(document.querySelectorAll('#qualityBody tr')).find(tr => tr.textContent.includes('720P'));
      const radio = row && row.querySelector('input[name="quality"]');
      return radio && radio.checked && row.classList.contains('selected');
    }, null, { timeout: 5000 });
    assert.strictEqual(await page.isChecked('#qualityBody tr:has-text("720P") input[name="quality"]'), true);
    const download = await downloadPromise;
    console.log('SUGGESTED_FILENAME', download.suggestedFilename());
    assert.strictEqual(download.suggestedFilename(), '沐 枫 - 手牵手一起走在幸福的大街 - 720P - 音轨.m4a');
    await download.saveAs(savedPath);
    await page.waitForSelector('#doneBox.show', { timeout: 30000 });
    const donePath = (await page.textContent('#donePath')).trim();
    const doneMeta = (await page.textContent('#doneMeta')).trim();
    console.log('DONE', donePath, '|', doneMeta);
    assert.ok(fs.existsSync(donePath), `音轨落盘文件不存在：${donePath}`);
    assert.ok(doneMeta.includes('720P 内嵌音轨'), `完成信息应标明档位音轨：${doneMeta}`);
    assert.ok(doneMeta.includes('AAC-LC 128kbps'), `完成信息应包含音轨参数：${doneMeta}`);
    assert.ok(doneMeta.includes('仅保存音轨'), `完成信息应标明仅保存音轨：${doneMeta}`);
    assert.strictEqual((await page.textContent('#alert')).trim(), '');
    await page.screenshot({ path: path.join(shotDir, 'video-audio-done.png'), fullPage: true });

    // 只产生了一个 m4a 下载（没有视频文件）
    assert.strictEqual(downloads.length, 1, `应只产生一个下载：${downloads.map(item => item.suggestedFilename()).join(', ')}`);
    assert.ok(download.suggestedFilename().endsWith('.m4a'), '不应保存视频文件');
    const saved = fs.readFileSync(savedPath);
    console.log('SAVED bytes', saved.length, '/ on-disk', fs.statSync(donePath).size);
    assert.strictEqual(fs.statSync(donePath).size, saved.length);
    assert.strictEqual(saved.length, 360778);
    assert.strictEqual(saved.toString('latin1', 4, 8), 'ftyp');
    assert.strictEqual(saved.toString('latin1', 8, 12), 'M4A ');

    // 结果应与本地 720P 样本的提取结果逐字节一致（证明是同一 MP4 内嵌音轨的无损提取）
    const outInfo = await AE.inspectMp4(saved);
    console.log('OUTPUT TRACK', outInfo.tracks[0]);
    assert.strictEqual(outInfo.tracks.length, 1);
    assert.strictEqual(outInfo.tracks[0].codecLabel, 'AAC-LC');
    assert.strictEqual(outInfo.tracks[0].sampleRate, 44100);
    assert.strictEqual(outInfo.tracks[0].channels, 2);
    assert.strictEqual(outInfo.tracks[0].bitrateKbps, 128);
    assert.strictEqual(outInfo.tracks[0].audioBytes, 356278);
    assert.strictEqual(outInfo.tracks[0].sampleCount, 958);
    const localBuffer = fs.readFileSync(localSamplePath);
    const localExtract = await AE.extractMp4Audio(localBuffer, { trackId: 1 });
    const localExtracted = Buffer.from(await localExtract.blob.arrayBuffer());
    assert.ok(saved.equals(localExtracted), '远程「仅存音轨」结果应与本地 720P 样本提取结果逐字节一致');

    // 浏览器解码验证
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file'; input.id = '__m4aCheck'; input.hidden = true;
      document.body.appendChild(input);
    });
    await page.setInputFiles('#__m4aCheck', savedPath);
    const decoded = await page.evaluate(async () => {
      const file = document.getElementById('__m4aCheck').files[0];
      const ctx = new OfflineAudioContext(2, 44100, 44100);
      const audio = await ctx.decodeAudioData(await file.arrayBuffer());
      return { duration: audio.duration, length: audio.length, sampleRate: audio.sampleRate, channels: audio.numberOfChannels };
    });
    console.log('DECODED', JSON.stringify(decoded));
    assert.strictEqual(decoded.sampleRate, 44100);
    assert.strictEqual(decoded.channels, 2);
    assert.strictEqual(decoded.length, 978880);
    assert.ok(Math.abs(decoded.duration - 22.196825396825396) < 1e-9);

    console.log('PAGE_ERRORS', errors);
    assert.deepStrictEqual(errors, []);
    console.log('\nVIDEO EMBEDDED AUDIO E2E PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('\nVIDEO EMBEDDED AUDIO E2E FAILED', error); process.exit(1); });
