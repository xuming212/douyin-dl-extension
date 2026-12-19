'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const EXT = path.resolve(__dirname, '..');
const profile = path.resolve(__dirname, 'tmp', 'profile-audio-ids');
const ids = process.argv.slice(2);
(async () => {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 560, height: 880 },
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    for (const id of ids) {
      const r = await page.evaluate(input => chrome.runtime.sendMessage({ type: 'PROBE', input }), id);
      if (!r || !r.ok) { console.log(id, 'ERROR', r && r.error); continue; }
      if (r.kind === 'album') { console.log(id, 'ALBUM', r.work); continue; }
      console.log(id, '|', r.work.title && r.work.title.slice(0, 30), '| rows=', r.qualities.map(q => `${q.label}:${q.kind}:${q.codec}:${q.sizeText}`).join(' / '));
      const audio = r.qualities.find(q => q.kind === 'audio');
      console.log('   audio=', audio ? audio.url.slice(0, 100) : null, 'errors=', r.errors);
    }
  } finally { await context.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
