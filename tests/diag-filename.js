'use strict';

// 诊断：不用 Playwright 的下载拦截，真实启动 Edge（CDP 连接）加载扩展，观察 chrome.downloads 实际落盘文件名。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');

const EXT = path.resolve(__dirname, '..');
const tmp = path.resolve(__dirname, 'tmp');
const profile = path.join(tmp, 'profile-realname');
const downloadsDir = path.join(tmp, 'dl-real');
const port = 9333;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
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
    '--headless=new',
    `--user-data-dir=${profile}`,
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-first-run', '--no-default-browser-check', '--disable-features=msEdgeFirstRunExperience',
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: 'ignore' });
  let browser;
  try {
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) break; } catch { /* wait */ }
      await sleep(300);
    }
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = browser.contexts()[0];
    await sleep(1000);
    console.log('SERVICE_WORKERS', context.serviceWorkers().map(item => item.url()));
    let sw = context.serviceWorkers().find(item => item.url().endsWith('/src/background/service-worker.js'));
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    console.log('EXT_ID', extId);
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadsDir, eventsEnabled: true });
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    await page.waitForSelector('#conn.ok', { timeout: 10000 });
    if (await page.isChecked('#fsaToggle')) await page.click('#fsaToggle');
    await page.fill('#input', '7720076653741901275');
    await page.click('#btnProbe');
    await page.waitForFunction(() => document.querySelectorAll('#qualityBody tr').length >= 2, { timeout: 30000 });
    await page.locator('#qualityBody tr', { hasText: '720P' }).click();
    await page.waitForFunction(() => document.getElementById('btnDownload').textContent.includes('720P'));
    await page.click('#btnDownload');
    await page.waitForSelector('#doneBox.show', { timeout: 60000 });
    await sleep(1500);
    console.log('DONE_PATH', await page.textContent('#donePath'));
    console.log('DONE_META', await page.textContent('#doneMeta'));
    console.log('FILES', JSON.stringify(walk(downloadsDir), null, 2));
  } finally {
    await browser?.close().catch(() => {});
    try { proc.kill(); } catch { /* 忽略 */ }
  }
})().catch(e => { console.error('DIAG FAILED', e); process.exit(1); });
