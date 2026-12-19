'use strict';

// 文件名规则单元测试：通过扩展页加载 core.js 直接调用 Core.makeFileName。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const EXT = path.resolve(__dirname, '..');
const profile = path.resolve(__dirname, 'tmp', 'profile-filename');

(async () => {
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
    const out = await page.evaluate(() => {
      const Core = globalThis.DouyinCore;
      const work = { awemeId: '7720076653741901275', author: '沐 枫', desc: '“手牵手一起走在幸福的大街” #9420 #麦小兜' };
      const longWork = { awemeId: '7691265107007866250', author: '雷哥咨询视界', desc: '罗永浩四面楚歌，舆论流量回旋镖终究反噬！ 老罗的十字路口，真的迎来了十字路口！ 表情😀😀 #热点 #大嘴 标题里的“引号”与 非法/字符:*?"<>|' };
      const reserved = { awemeId: '1234567890123456789', author: 'CON', desc: '###' };
      const albumWork = { awemeId: '7590345629243874235', author: '刘顺儿妞', desc: '我收集了十二个月的风景，融进这份山河月历……版本过低，升级后可展示全部信息' };
      const synthetic = Core.parseWork({ aweme_detail: {
        aweme_id: '1234567890123456789', aweme_type: 0,
        author: { nickname: '作者' }, desc: '实况样本',
        images: [
          { width: 1080, height: 1920,
            url_list: [
              'https://p3-pc-sign.douyinpic.com/a~tplv-dy-aweme-images:q75.webp?x=1',
              'https://p9-pc-sign.douyinpic.com/b~tplv-dy-aweme-images:q75.jpeg?x=2',
            ],
            download_url_list: ['https://p3-pc-sign.douyinpic.com/water~tplv-dy-water-v2.jpeg'] },
          { width: 1080, height: 1920,
            url_list: ['https://p3-pc-sign.douyinpic.com/c~tplv-dy-aweme-images:q75.jpeg?x=3'],
            video: { play_addr: { url_list: ['https://v3-web.douyinvod.com/live.mp4'] } } },
        ],
      } });
      return {
        original: Core.makeFileName(work, { label: '原画', extension: 'mov', kind: 'video' }),
        q720: Core.makeFileName(work, { label: '720P', extension: 'mp4', kind: 'video' }),
        audio: Core.makeFileName(work, { label: '原声', extension: 'mp3', kind: 'audio' }),
        track: Core.makeFileName(work, { label: '音频 65kbps', extension: 'm4a', kind: 'audio' }),
        long: Core.makeFileName(longWork, { label: '原画', extension: 'mp4', kind: 'video' }),
        reserved: Core.makeFileName(reserved, { label: '720P', extension: 'mp4', kind: 'video' }),
        albumImage: Core.makeAlbumImageName(albumWork, 1, 'jpeg'),
        albumLive: Core.makeAlbumLiveName(albumWork, 2, 'mp4'),
        albumZip: Core.makeAlbumZipName(albumWork),
        synthetic: {
          kind: synthetic.kind, imageCount: synthetic.imageCount,
          firstUrl: synthetic.images[0] && synthetic.images[0].url,
          firstUrls: synthetic.images[0] && synthetic.images[0].urls,
          secondLive: synthetic.images[1] && synthetic.images[1].live,
          secondLiveUrl: synthetic.images[1] && synthetic.images[1].liveUrl,
        },
      };
    });
    console.log(out);
    assert.strictEqual(out.original, '沐 枫 - 手牵手一起走在幸福的大街 - 原画.mov');
    assert.strictEqual(out.q720, '沐 枫 - 手牵手一起走在幸福的大街 - 720P.mp4');
    assert.strictEqual(out.audio, '沐 枫 - 手牵手一起走在幸福的大街 - 原声.mp3');
    assert.strictEqual(out.track, '沐 枫 - 手牵手一起走在幸福的大街 - 音频 65kbps.m4a');
    assert.ok(!/[😀“”#/*?"<>|]/.test(out.long), '长标题应清理 emoji/引号/特殊字符');
    assert.ok(out.long.endsWith(' - 原画.mp4'));
    assert.ok(out.long.length <= 80, '长标题应被截断');
    assert.strictEqual(out.reserved, '_CON - 720P.mp4');
    assert.strictEqual(out.albumImage, '刘顺儿妞 - 我收集了十二个月的风景 融进这份山河月历 - 图片001.jpg');
    assert.strictEqual(out.albumLive, '刘顺儿妞 - 我收集了十二个月的风景 融进这份山河月历 - 实况002.mp4');
    assert.strictEqual(out.albumZip, '刘顺儿妞 - 我收集了十二个月的风景 融进这份山河月历 - 图集.zip');
    assert.strictEqual(out.synthetic.kind, 'album');
    assert.strictEqual(out.synthetic.imageCount, 2);
    assert.ok(/b~tplv-dy-aweme-images:q75\.jpeg/.test(out.synthetic.firstUrl), '应优先选取 JPEG 原图');
    assert.ok(out.synthetic.firstUrls.every(url => !/tplv-dy-water|watermark/.test(url)), '不应使用水印版 download_url_list');
    assert.strictEqual(out.synthetic.secondLive, true);
    assert.strictEqual(out.synthetic.secondLiveUrl, 'https://v3-web.douyinvod.com/live.mp4');
    console.log('FILENAME TEST PASSED');
  } finally {
    await context.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(e => { console.error('FILENAME TEST FAILED', e); process.exit(1); });
