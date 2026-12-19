'use strict';

// 真实 Edge（CDP 连接 + 覆盖下载目录）下测试 blob 下载的 filename 选项行为，定位 UUID 文件名原因。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmp = path.resolve(__dirname, 'tmp');
const profile = path.join(tmp, 'profile-realname2');
const downloadsDir = path.join(tmp, 'dl-real2');
const port = 9335;

const sleep = ms => new Promise(r => setTimeout(r, ms));
function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(full, base, out);
    else out.push({ rel: path.relative(base, full), size: stat.size });
  }
  return out;
}

(async () => {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(downloadsDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.mkdirSync(downloadsDir, { recursive: true });
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
    download: { default_directory: downloadsDir, prompt_for_download: false, directory_upgrade: true },
    savefile: { default_directory: downloadsDir },
  }));
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const proc = spawn(edge, [
    '--headless=new', `--user-data-dir=${profile}`,
    `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
    '--no-first-run', '--no-default-browser-check', '--disable-features=msEdgeFirstRunExperience',
    `--remote-debugging-port=${port}`, 'about:blank',
  ], { stdio: 'ignore' });
  let browser;
  try {
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) break; } catch { /* wait */ }
      await sleep(300);
    }
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = browser.contexts()[0];
    await sleep(800);
    let sw = context.serviceWorkers().find(item => item.url().endsWith('/src/background/service-worker.js'));
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadsDir, eventsEnabled: true });
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    await page.waitForSelector('#conn.ok', { timeout: 10000 });

    const results = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      async function waitItem(id) {
        for (let i = 0; i < 100; i++) {
          const [x] = await chrome.downloads.search({ id });
          if (x && x.state !== 'in_progress') return x;
          await sleep(100);
        }
        return null;
      }
      async function run(name, options, addSuggest) {
        let listener;
        if (addSuggest) {
          listener = (item, suggest) => {
            if (item.url && item.url.startsWith('blob:chrome-extension://')) suggest({ filename: addSuggest, conflictAction: 'uniquify' });
            else suggest();
          };
          chrome.downloads.onDeterminingFilename.addListener(listener);
        }
        try {
          const blob = new Blob(['hello-' + name], { type: 'video/mp4' });
          const url = URL.createObjectURL(blob);
          const id = await chrome.downloads.download({ url, ...options });
          const item = await waitItem(id);
          return { name, state: item && item.state, error: item && item.error, filename: item && item.filename };
        } catch (e) {
          return { name, error: String(e) };
        } finally {
          if (listener) chrome.downloads.onDeterminingFilename.removeListener(listener);
        }
      }
      return [
        await run('A-ascii-subdir', { filename: 'douyin-dl/test-ascii.mp4', conflictAction: 'uniquify', saveAs: false }),
        await run('B-cn-subdir', { filename: 'douyin-dl/沐 枫 - 测试 - 720P.mp4', conflictAction: 'uniquify', saveAs: false }),
        await run('C-root', { filename: 'test-root.mp4', conflictAction: 'uniquify', saveAs: false }),
        await run('D-cn-root', { filename: '测试中文.mp4', conflictAction: 'uniquify', saveAs: false }),
        await run('E-suggest-only', {}, 'douyin-dl/suggest-ascii.mp4'),
        await run('F-suggest-cn', { filename: 'douyin-dl/ignored.mp4' }, 'douyin-dl/沐 枫 - 建议 - 720P.mp4'),
      ];
    });
    console.log('RESULTS', JSON.stringify(results, null, 2));
    const anchor = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const before = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 });
      const blob = new Blob(['hello-anchor'], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '沐 枫 - 手牵手一起走在幸福的大街 - 720P.mp4';
      document.body.appendChild(a);
      a.click();
      a.remove();
      await sleep(1200);
      const latest = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 3 });
      return latest.map(item => ({ id: item.id, state: item.state, filename: item.filename, url: item.url.slice(0, 50) }));
    });
    console.log('ANCHOR', JSON.stringify(anchor, null, 2));
    await sleep(800);
    console.log('FILES', JSON.stringify(walk(downloadsDir), null, 2));
  } finally {
    await browser?.close().catch(() => {});
    try { proc.kill(); } catch { /* 忽略 */ }
  }
})().catch(e => { console.error('DIAG FAILED', e); process.exit(1); });
