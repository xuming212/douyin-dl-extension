'use strict';
// 基准：OPFS FileSystemWritableFileStream 在不同 batch 下写 64MB 的速度（衡量写盘 API 本身开销）。
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../douyin-dl/node_modules/playwright-core');
const EXT = path.resolve(__dirname, '..');
const profile = path.resolve(__dirname, 'tmp', 'profile-fsa-speed');
(async () => {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
    viewport: { width: 800, height: 600 },
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/src/ui/app.html`);
    const result = await page.evaluate(async () => {
      const total = 64 * 1024 * 1024;
      const baseChunk = new Uint8Array(256 * 1024);
      for (let i = 0; i < baseChunk.length; i++) baseChunk[i] = i & 255;
      const root = await navigator.storage.getDirectory();
      const out = [];
      for (const batchBytes of [64 * 1024, 2 * 1024 * 1024, 8 * 1024 * 1024, 32 * 1024 * 1024]) {
        const fh = await root.getFileHandle(`bench-${batchBytes}.bin`, { create: true });
        const w = await fh.createWritable();
        const started = performance.now();
        let written = 0;
        let writeCalls = 0;
        let pending = [];
        let pendingBytes = 0;
        while (written < total) {
          pending.push(baseChunk); pendingBytes += baseChunk.length; written += baseChunk.length;
          if (pendingBytes >= batchBytes) {
            const blob = new Blob(pending); pending = []; pendingBytes = 0;
            const t0 = performance.now();
            await w.write(blob);
            writeCalls++;
            out.push({ batch: batchBytes, writeMs: Math.round(performance.now() - t0) });
            pending = []; pendingBytes = 0;
            // avoid spamming; keep only aggregate below
            out.pop();
          }
        }
        if (pendingBytes) { await w.write(new Blob(pending)); writeCalls++; }
        await w.close();
        const ms = performance.now() - started;
        out.push({ batchBytes, writeCalls, totalMB: total / 1048576, ms: Math.round(ms), mbps: +(total / 1048576 / (ms / 1000)).toFixed(1) });
      }
      return out;
    });
    console.log(result);
  } finally { await context.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
