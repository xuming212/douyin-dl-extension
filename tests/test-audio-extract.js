'use strict';

// MP4 音轨提取核心测试（纯 Node，真实 720P 样本）：
// 1) inspectMp4 字段；2) 无损提取 M4A 字节大小/结构；3) 重组 moov-at-end 文件提取结果字节完全一致；
// 4) 不支持/损坏文件错误；5) 输出命名。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const http = require('node:http');
const AE = require('../src/lib/audio-extract.js');
const { ensureSampleMp4 } = require('./audio-sample.js');

function topBoxes(buffer) {
  const boxes = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    let header = 8;
    if (size === 1) { size = Number(buffer.readBigUInt64BE(offset + 8)); header = 16; }
    else if (size === 0) size = buffer.length - offset;
    boxes.push({ type, start: offset, end: offset + size, size, header });
    if (size <= 0) break;
    offset += size;
  }
  return boxes;
}

function patchStcoOffsets(moovBuffer, delta) {
  const visit = (start, end) => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = moovBuffer.readUInt32BE(offset);
      const type = moovBuffer.toString('latin1', offset + 4, offset + 8);
      let header = 8;
      if (size === 1) { size = Number(moovBuffer.readBigUInt64BE(offset + 8)); header = 16; }
      else if (size === 0) size = end - offset;
      if (type === 'stco') {
        const count = moovBuffer.readUInt32BE(offset + header + 4);
        for (let i = 0; i < count; i++) {
          const pos = offset + header + 8 + i * 4;
          const value = moovBuffer.readUInt32BE(pos) + delta;
          assert.ok(value > 0 && value < moovBuffer.length + 0x7fffffff);
          moovBuffer.writeUInt32BE(value, pos);
        }
      } else if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) {
        visit(offset + header, offset + size);
      }
      offset += size;
    }
  };
  visit(0, moovBuffer.length);
}

function startRangeServer(buffer, mode = 'range') {
  const stats = { requests: 0, bytes: 0 };
  const server = http.createServer((req, res) => {
    stats.requests++;
    if (mode === 'ignore-range') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': buffer.length });
      res.end(buffer);
      return;
    }
    const match = String(req.headers.range || '').match(/^bytes=(\d+)-(\d+)$/);
    if (!match) { res.writeHead(400); res.end(); return; }
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), buffer.length - 1);
    const body = buffer.subarray(start, end + 1);
    const rangeStart = mode === 'bad-range' ? start + 1 : start;
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Length': body.length,
      'Content-Range': `bytes ${rangeStart}-${end}/${buffer.length}`,
    });
    res.end(body);
    stats.bytes += body.length;
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}/video.mp4`,
      stats,
      close: () => new Promise(done => { server.closeAllConnections?.(); server.close(() => done()); }),
    }));
  });
}

function moveMoovToEnd(buffer) {
  const boxes = topBoxes(buffer);
  const ftyp = buffer.subarray(boxes.find(b => b.type === 'ftyp').start, boxes.find(b => b.type === 'ftyp').end);
  const moovBox = boxes.find(b => b.type === 'moov');
  const mdatBox = boxes.find(b => b.type === 'mdat');
  const moov = Buffer.from(buffer.subarray(moovBox.start, moovBox.end));
  const mdat = Buffer.from(buffer.subarray(mdatBox.start, mdatBox.end));
  const newMdatPayloadStart = ftyp.length + 8;
  const oldMdatPayloadStart = mdatBox.start + mdatBox.header;
  patchStcoOffsets(moov, newMdatPayloadStart - oldMdatPayloadStart);
  return Buffer.concat([ftyp, mdat, moov]);
}

async function main() {
  const samplePath = await ensureSampleMp4();
  const input = fs.readFileSync(samplePath);
  console.log('SAMPLE', samplePath, input.length, 'bytes');

  const info = await AE.inspectMp4(input);
  console.log('INPUT INFO', JSON.stringify({ fileSize: info.fileSize, tracks: info.tracks }));
  assert.strictEqual(info.fileSize, input.length);
  assert.strictEqual(info.tracks.length, 1);
  const track = info.tracks[0];
  assert.strictEqual(track.codec, 'aac');
  assert.strictEqual(track.codecLabel, 'AAC-LC');
  assert.strictEqual(track.sampleRate, 44100);
  assert.strictEqual(track.channels, 2);
  assert.ok(Math.abs(track.durationSec - 22.196825) < 0.001, `时长不符：${track.durationSec}`);
  assert.strictEqual(track.audioBytes, 356278);
  assert.strictEqual(track.bitrateKbps, 128);
  assert.strictEqual(track.supported, true);
  assert.strictEqual(track.outputExtension, 'm4a');
  assert.strictEqual(track.outputMime, 'audio/mp4');

  const result = await AE.extractMp4Audio(input, { trackId: track.id });
  const output = Buffer.from(await result.blob.arrayBuffer());
  console.log('EXTRACTED', output.length, 'bytes; audioBytes', result.audioBytes, 'header', output.subarray(4, 8).toString('latin1'), output.subarray(8, 12).toString('latin1'));
  assert.strictEqual(result.extension, 'm4a');
  assert.strictEqual(result.audioBytes, track.audioBytes);
  assert.strictEqual(output.length, result.blob.size);
  assert.strictEqual(output.toString('latin1', 4, 8), 'ftyp');
  assert.strictEqual(output.toString('latin1', 8, 12), 'M4A ');
  const outBoxes = topBoxes(output);
  console.log('OUTPUT BOXES', outBoxes.map(b => `${b.type}:${b.size}`).join(' '));
  assert.deepStrictEqual(outBoxes.map(b => b.type), ['ftyp', 'moov', 'mdat']);
  const outMdat = outBoxes.find(b => b.type === 'mdat');
  assert.strictEqual(outMdat.size - 8, track.audioBytes, 'mdat 负载应正好等于音频采样字节数');
  const outInfo = await AE.inspectMp4(output);
  const outTrack = outInfo.tracks[0];
  assert.strictEqual(outTrack.codec, 'aac');
  assert.strictEqual(outTrack.codecLabel, 'AAC-LC');
  assert.strictEqual(outTrack.sampleRate, 44100);
  assert.strictEqual(outTrack.channels, 2);
  assert.strictEqual(outTrack.audioBytes, track.audioBytes);
  assert.strictEqual(outTrack.sampleCount, track.sampleCount);
  assert.ok(Math.abs(outTrack.durationSec - track.durationSec) < 1e-9);
  assert.strictEqual(outTrack.bitrateKbps, 128);
  assert.strictEqual(outTrack.supported, true);
  // 输出文件总大小 = ftyp(32) + moov + mdat头(8) + 音频采样字节
  assert.strictEqual(output.length, 32 + outBoxes[1].size + 8 + track.audioBytes);
  const outputPath = path.join(__dirname, 'tmp', 'sample-720p-extracted.m4a');
  fs.writeFileSync(outputPath, output);
  console.log('SAVED', outputPath);

  // moov 在文件尾（抖音下载的 MP4 常见）：把 moov 搬到 mdat 之后并修正 stco，提取结果应与原文件逐字节一致。
  const tail = moveMoovToEnd(input);
  const tailInfo = await AE.inspectMp4(tail);
  assert.strictEqual(tailInfo.tracks.length, 1);
  assert.strictEqual(tailInfo.tracks[0].audioBytes, track.audioBytes);
  assert.ok(Math.abs(tailInfo.tracks[0].durationSec - track.durationSec) < 1e-9);
  const tailResult = await AE.extractMp4Audio(tail, { trackId: 1 });
  const tailOutput = Buffer.from(await tailResult.blob.arrayBuffer());
  assert.ok(tailOutput.equals(output), 'moov-at-end 文件提取结果应与原文件提取结果逐字节一致');
  console.log('MOOV_AT_END OK', tail.length, '->', tailOutput.length);

  // 异常输入
  await assert.rejects(() => AE.inspectMp4(Buffer.from('hello, not an mp4 file')), /文件|MP4|moov/i);
  await assert.rejects(() => AE.extractMp4Audio(input, { trackId: 9 }), /找不到所选音轨/);
  // 只含 ftyp + 空 moov：应报没有音轨
  const emptyMoov = Buffer.alloc(32 + 16);
  emptyMoov.writeUInt32BE(32, 0); emptyMoov.write('ftyp', 4, 'latin1'); emptyMoov.write('isom', 8, 'latin1');
  emptyMoov.writeUInt32BE(16, 32); emptyMoov.write('moov', 36, 'latin1');
  emptyMoov.writeUInt32BE(0, 40);
  await assert.rejects(() => AE.inspectMp4(emptyMoov), /mvhd|音轨/);

  // MP3-in-MP4 分类
  const mp3Class = AE._internal.classifyTrack('mp4a', { esds: { objectType: 0x6B }, asc: null });
  assert.strictEqual(mp3Class.codec, 'mp3');
  assert.strictEqual(mp3Class.outputExtension, 'mp3');
  assert.strictEqual(mp3Class.supported, true);
  const opusClass = AE._internal.classifyTrack('Opus', { esds: null, asc: null });
  assert.strictEqual(opusClass.supported, false);

  // 远程只读 moov（v0.3.1 / v0.3.2）：用本地 HTTP Range 模拟服务离线验证，不依赖真实 CDN。
  const rangeServer = await startRangeServer(input, 'range');
  try {
    const remoteInfo = await AE.inspectMp4FromUrl(rangeServer.url, { timeoutMs: 3000 });
    console.log('REMOTE_INSPECT moov-front', JSON.stringify({ requests: remoteInfo.requests, bytesRead: remoteInfo.bytesRead, serverRequests: rangeServer.stats.requests, serverBytes: rangeServer.stats.bytes }));
    assert.strictEqual(remoteInfo.fileSize, input.length);
    assert.strictEqual(remoteInfo.tracks.length, 1);
    assert.strictEqual(remoteInfo.tracks[0].codecLabel, 'AAC-LC');
    assert.strictEqual(remoteInfo.tracks[0].sampleRate, 44100);
    assert.strictEqual(remoteInfo.tracks[0].channels, 2);
    assert.strictEqual(remoteInfo.tracks[0].audioBytes, track.audioBytes);
    assert.strictEqual(remoteInfo.tracks[0].bitrateKbps, 128);
    assert.strictEqual(remoteInfo.requests, 3, 'moov 在前时远程探测应只需 3 次 Range 请求');
    assert.strictEqual(remoteInfo.requests, rangeServer.stats.requests);
    assert.strictEqual(remoteInfo.bytesRead, rangeServer.stats.bytes);
    assert.ok(remoteInfo.bytesRead < 40000, `远程探测读取了过多字节：${remoteInfo.bytesRead}`);
  } finally { await rangeServer.close(); }

  const tailServer = await startRangeServer(tail, 'range');
  try {
    const tailRemote = await AE.inspectMp4FromUrl(tailServer.url, { timeoutMs: 3000 });
    console.log('REMOTE_INSPECT moov-tail', JSON.stringify({ requests: tailRemote.requests, bytesRead: tailRemote.bytesRead, serverRequests: tailServer.stats.requests, serverBytes: tailServer.stats.bytes }));
    assert.strictEqual(tailRemote.fileSize, tail.length);
    assert.strictEqual(tailRemote.tracks[0].codecLabel, 'AAC-LC');
    assert.strictEqual(tailRemote.tracks[0].audioBytes, track.audioBytes);
    assert.ok(tailRemote.requests >= 4 && tailRemote.requests <= 6, `moov 在尾时 Range 请求数异常：${tailRemote.requests}`);
    assert.ok(tailRemote.bytesRead < 60000, `moov 在尾时读取了过多字节：${tailRemote.bytesRead}`);
  } finally { await tailServer.close(); }

  const badRangeServer = await startRangeServer(input, 'bad-range');
  try {
    await assert.rejects(() => AE.inspectMp4FromUrl(badRangeServer.url, { timeoutMs: 3000 }), /与请求不一致|Content-Range/);
  } finally { await badRangeServer.close(); }

  const ignoreRangeServer = await startRangeServer(input, 'ignore-range');
  try {
    await assert.rejects(() => AE.inspectMp4FromUrl(ignoreRangeServer.url, { timeoutMs: 3000 }), /不支持 MP4 分段读取/);
  } finally { await ignoreRangeServer.close(); }

  // 输出命名
  assert.strictEqual(AE.makeOutputName('sample-720p.mp4', 'm4a'), 'sample-720p - 音轨.m4a');
  assert.strictEqual(AE.makeOutputName('我的视频.MOV', 'mp3'), '我的视频 - 音轨.mp3');
  assert.strictEqual(AE.makeOutputName('CON.mp4', 'm4a'), '_CON - 音轨.m4a');
  assert.strictEqual(AE.makeOutputName('a:b*c?.mp4', 'm4a'), 'a b c - 音轨.m4a');
  console.log('\nAUDIO EXTRACT UNIT TEST PASSED');
}

main().catch(error => { console.error('\nAUDIO EXTRACT UNIT TEST FAILED', error); process.exit(1); });
