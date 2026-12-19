'use strict';

// 测试样本准备：优先使用 tests/tmp/sample-720p.mp4，其次环境变量 SAMPLE_MP4，最后从公开播放接口拉取 3.70 MiB 样本。
const fs = require('node:fs');
const path = require('node:path');

const tmpRoot = path.join(__dirname, 'tmp');

async function ensureSampleMp4() {
  const target = path.join(tmpRoot, 'sample-720p.mp4');
  if (fs.existsSync(target)) {
    const stat = fs.statSync(target);
    if (stat.size > 100000) return target;
  }
  fs.mkdirSync(tmpRoot, { recursive: true });
  const envPath = process.env.SAMPLE_MP4;
  if (envPath && fs.existsSync(envPath)) {
    fs.copyFileSync(envPath, target);
    return target;
  }
  const url = 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0d00fg10000dchjhvnog65p7rvgfarg&ratio=720p&line=0&aid=6383';
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Referer': 'https://www.douyin.com/',
      'Accept': '*/*',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok || !/video\//i.test(response.headers.get('content-type') || '')) {
    throw new Error(`无法获取测试样本 MP4（HTTP ${response.status}）；可设置 SAMPLE_MP4 指向本地 MP4`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 100000 || buffer.toString('latin1', 4, 8) !== 'ftyp') {
    throw new Error('测试样本不是有效的 MP4');
  }
  fs.writeFileSync(target, buffer);
  return target;
}

module.exports = { ensureSampleMp4 };
