'use strict';
// 调研图集作品 detail.images[] 结构（图片 URL 列表、尺寸、live video 等）。
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const EXT = path.resolve(__dirname, '..');
const tmp = path.resolve(__dirname, 'tmp');
const profile = path.join(tmp, 'profile-album-diag');
const ids = process.argv.slice(2);
(async () => {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 900, height: 800 },
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    for (const id of ids) {
      const started = Date.now();
      const r = await page.evaluate(input => chrome.runtime.sendMessage({ type: 'CAPTURE_TEST', awemeId: input }), id);
      console.log('\n===', id, 'elapsed', Date.now() - started, 'ok=', r && r.ok, r && r.error || '');
      if (!r || !r.ok) continue;
      const root = r.detail && r.detail.aweme_detail ? r.detail : null;
      if (!root) { console.log('aweme_detail null; keys=', Object.keys(r.detail || {})); continue; }
      const d = root.aweme_detail;
      console.log('desc=', (d.desc || '').slice(0, 50), '| author=', d.author && d.author.nickname, '| aweme_type=', d.aweme_type, '| images=', Array.isArray(d.images) ? d.images.length : d.images, '| video?', Boolean(d.video && d.video.play_addr && d.video.play_addr.uri));
      fs.mkdirSync(tmp, { recursive: true });
      fs.writeFileSync(path.join(tmp, `album-${id}.json`), JSON.stringify(d, null, 2));
      for (const [i, img] of (d.images || []).entries()) {
        if (i > 5) break;
        const urls = img.url_list || [];
        const v = img.video;
        console.log(` img[${i}] keys=`, Object.keys(img).join(','));
        console.log(`   w/h=${img.width}x${img.height} urls=${urls.length} hosts=${[...new Set(urls.map(u => { try { return new URL(u).hostname; } catch { return 'bad'; } }))].join(',')}`);
        console.log('   url0=', (urls[0] || '').slice(0, 160));
        console.log('   url1=', (urls[1] || '').slice(0, 160));
        if (v) {
          const pa = v.play_addr || {};
          console.log('   video keys=', Object.keys(v).join(','), 'play_addr=', { w: pa.width, h: pa.height, size: pa.data_size, uri: pa.uri, url: (pa.url_list || [])[0] && pa.url_list[0].slice(0, 120) });
          console.log('   video.bit_rate=', (v.bit_rate || []).map(b => `${b.gear_name}:${b.play_addr && b.play_addr.data_size}`).slice(0, 4));
        }
      }
    }
  } finally { await context.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
