'use strict';

// 图集/图文端到端验证：13 张样本图集 → 缩略图网格 → 单张下载 → 一键 Store ZIP 打包下载 → 字节/CRC/命名校验。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmpRoot = path.resolve(__dirname, 'tmp');
const profile = path.join(tmpRoot, 'profile-album');
const shotDir = path.join(tmpRoot, 'shots');
const SAMPLE_ID = '7590345629243874235';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1;
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(data) {
  let crc = -1;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function parseStoreZip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i--) {
    if (buffer.readUInt32LE(i) === 0x06054B50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, 'ZIP 缺少 EOCD');
  const total = buffer.readUInt16LE(eocd + 10);
  assert.strictEqual(buffer.readUInt16LE(eocd + 8), total, 'ZIP 条目数字段不一致');
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  assert.ok(cdOffset + cdSize <= eocd, 'ZIP 中央目录越界');
  let p = cdOffset;
  const entries = [];
  for (let i = 0; i < total; i++) {
    assert.strictEqual(buffer.readUInt32LE(p), 0x02014B50, `第 ${i + 1} 条中央目录签名错误`);
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const crc = buffer.readUInt32LE(p + 16);
    const compressed = buffer.readUInt32LE(p + 20);
    const uncompressed = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    assert.strictEqual(buffer.readUInt32LE(localOffset), 0x04034B50, `${name} 的 local header 签名错误`);
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buffer.subarray(dataStart, dataStart + compressed);
    entries.push({ name, flags, method, crc, compressed, uncompressed, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  assert.strictEqual(p, cdOffset + cdSize, 'ZIP 中央目录长度不一致');
  return entries;
}

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });
  const singlePath = path.join(tmpRoot, 'album-single.jpg');
  const zipPath = path.join(tmpRoot, 'album.zip');
  fs.rmSync(singlePath, { force: true });
  fs.rmSync(zipPath, { force: true });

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
    if (await page.isChecked('#fsaToggle')) await page.click('#fsaToggle');

    const started = Date.now();
    await page.fill('#input', SAMPLE_ID);
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#albumGrid .img-card').length >= 13, null, { timeout: 45000 });
    console.log('ALBUM_PROBE elapsed', Date.now() - started, 'ms');
    assert.ok(await page.isVisible('#albumArea'));
    assert.ok(!(await page.isVisible('#videoArea')));
    const alertText = (await page.textContent('#alert')).trim();
    assert.strictEqual(alertText, '', `探测后不应有错误提示：${alertText}`);

    const plan = await page.evaluate(async () => (await chrome.storage.session.get('currentPlan')).currentPlan);
    assert.strictEqual(plan.kind, 'album');
    assert.strictEqual(plan.rows.length, 13);
    const albumWork = plan.work;
    console.log('ALBUM_WORK', albumWork.author, '|', albumWork.desc);
    assert.ok(albumWork.author && albumWork.desc);
    for (const row of plan.rows) {
      assert.ok(row.url.startsWith('https://'));
      assert.ok(!/tplv-dy-water|watermark/i.test(row.url), `不应使用水印图地址：${row.url}`);
      assert.ok(row.size > 0);
      assert.strictEqual(row.extension, 'jpg');
      assert.ok(/image\/jpe?g/i.test(row.contentType), `应为 JPEG：${row.contentType}`);
    }
    const cardCount = await page.locator('#albumGrid .img-card').count();
    assert.strictEqual(cardCount, 13);
    const firstCardText = (await page.locator('#albumGrid .img-card').first().innerText()).replace(/\s+/g, ' ');
    console.log('FIRST_CARD', firstCardText);
    assert.ok(firstCardText.includes('JPG'));

    // 缩略图应全部真实加载成功（验证 DNR 对 image 资源类型的 Referer/UA 规则 + host_permissions）。
    const thumbs = await page.evaluate(() => Promise.all(Array.from(document.querySelectorAll('#albumGrid img')).map(img => {
      if (img.complete && img.naturalWidth > 0) return true;
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), 15000);
        img.addEventListener('load', () => { clearTimeout(timer); resolve(img.naturalWidth > 0); }, { once: true });
        img.addEventListener('error', () => { clearTimeout(timer); resolve(false); }, { once: true });
      });
    })));
    console.log('THUMBS loaded', thumbs.filter(Boolean).length, '/', thumbs.length);
    assert.ok(thumbs.every(Boolean), '存在缩略图加载失败');
    await page.screenshot({ path: path.join(shotDir, 'album-probe.png'), fullPage: true });

    // 单张下载：第一张图片
    const firstRow = plan.rows[0];
    const expectedSingleName = await page.evaluate(({ work, row }) => DouyinCore.makeAlbumImageName(work, row.index, row.extension), { work: albumWork, row: firstRow });
    assert.ok(expectedSingleName.startsWith(albumWork.author + ' - '), `单张命名缺少作者前缀：${expectedSingleName}`);
    assert.ok(expectedSingleName.endsWith(' - 图片001.jpg'), `单张命名后缀不对：${expectedSingleName}`);
    const downloadPromise = page.waitForEvent('download', { timeout: 30000 });
    await page.locator('#albumGrid .img-card').first().locator('[data-action=image]').click();
    const download = await downloadPromise;
    console.log('SINGLE suggestedFilename', download.suggestedFilename());
    assert.strictEqual(download.suggestedFilename(), expectedSingleName);
    await download.saveAs(singlePath);
    await page.waitForFunction(() => document.querySelector('#albumGrid .img-card [data-action=image]').textContent.includes('已保存'), null, { timeout: 5000 });
    assert.ok(fs.existsSync(singlePath));
    const singleStat = fs.statSync(singlePath);
    console.log('SINGLE saved bytes', singleStat.size, 'expected', firstRow.size);
    assert.strictEqual(singleStat.size, firstRow.size);
    const singleHead = Buffer.alloc(3);
    const fd = fs.openSync(singlePath, 'r'); fs.readSync(fd, singleHead, 0, 3, 0); fs.closeSync(fd);
    assert.strictEqual(singleHead.toString('hex'), 'ffd8ff', '单张下载不是 JPEG');
    await page.screenshot({ path: path.join(shotDir, 'album-single-saved.png'), fullPage: true });

    // 一键 ZIP 打包下载
    const expectedZipName = await page.evaluate(work => DouyinCore.makeAlbumZipName(work), albumWork);
    assert.ok(expectedZipName.endsWith(' - 图集.zip'), `ZIP 命名不对：${expectedZipName}`);
    assert.ok(await page.isEnabled('#btnDownloadZip'));
    const zipPromise = page.waitForEvent('download', { timeout: 120000 });
    await page.click('#btnDownloadZip');
    const zipDownload = await zipPromise;
    console.log('ZIP suggestedFilename', zipDownload.suggestedFilename());
    assert.strictEqual(zipDownload.suggestedFilename(), expectedZipName);
    await zipDownload.saveAs(zipPath);
    await page.waitForSelector('#albumDone.show', { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById('albumProgress').hidden === true, null, { timeout: 10000 });
    const donePath = (await page.textContent('#albumDonePath')).trim();
    const doneMeta = (await page.textContent('#albumDoneMeta')).trim();
    console.log('ZIP DONE', donePath, '|', doneMeta);
    assert.ok(fs.existsSync(donePath), `ZIP 落盘文件不存在：${donePath}`);
    const zipBuffer = fs.readFileSync(zipPath);
    assert.strictEqual(fs.statSync(donePath).size, zipBuffer.length, '落盘 ZIP 与下载文件大小不一致');
    assert.strictEqual((await page.textContent('#alert')).trim(), '');

    const entries = parseStoreZip(zipBuffer);
    console.log('ZIP entries', entries.length, entries.map(e => e.name.split(' - ').slice(1).join(' - ')).join(', '));
    assert.strictEqual(entries.length, 13);
    for (let i = 0; i < plan.rows.length; i++) {
      const row = plan.rows[i];
      const entry = entries[i];
      const expectedName = await page.evaluate(({ work, row }) => DouyinCore.makeAlbumImageName(work, row.index, row.extension), { work: albumWork, row });
      assert.strictEqual(entry.name, expectedName, `ZIP 第 ${i + 1} 个文件名不匹配`);
      assert.ok(entry.name.endsWith(` - 图片${String(i + 1).padStart(3, '0')}.jpg`));
      assert.strictEqual(entry.method, 0, 'ZIP 应为 Store（不压缩）');
      assert.ok((entry.flags & 0x0800) !== 0, 'ZIP 文件名应带 UTF-8 标志位');
      assert.strictEqual(entry.uncompressed, row.size);
      assert.strictEqual(entry.compressed, row.size);
      assert.strictEqual(entry.data.length, row.size);
      assert.strictEqual(crc32(entry.data), entry.crc, `${entry.name} CRC32 不匹配`);
      assert.strictEqual(entry.data.subarray(0, 3).toString('hex'), 'ffd8ff', `${entry.name} 不是 JPEG`);
    }
    await page.screenshot({ path: path.join(shotDir, 'album-zip-done.png'), fullPage: true });

    // 取消打包（重新点击后立刻取消）：应回到可用状态且不保存 ZIP。
    const cancelPromise = page.waitForEvent('download', { timeout: 1500 }).catch(() => null);
    await page.click('#btnDownloadZip');
    await page.waitForSelector('#btnCancelAlbum:not([hidden])', { timeout: 10000 });
    await page.click('#btnCancelAlbum');
    await page.waitForFunction(() => document.getElementById('alert').textContent.includes('已取消打包'), null, { timeout: 15000 });
    assert.ok(!(await page.isVisible('#btnCancelAlbum')));
    assert.ok(await page.isEnabled('#btnDownloadZip'));
    await cancelPromise;

    console.log('PAGE_ERRORS', errors);
    assert.deepStrictEqual(errors, []);
    console.log('\nALBUM E2E PASSED');
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch(error => { console.error('\nALBUM E2E FAILED', error); process.exit(1); });
