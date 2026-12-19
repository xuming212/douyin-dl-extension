'use strict';

// 本地 MP4 / MOV 音轨提取（纯 JavaScript，无 WASM、无服务端）。
// 设计目标：把 MP4 容器里的 AAC / ALAC 音轨无损 remux 成单音轨 M4A；MP3-in-MP4 直接拼帧输出 MP3。
// 不重新编码，保留原始 esds / sample entry / 采样字节 / stts / edit list，因此音质与时长不变。
(function (global) {
  const FREQ_TABLE = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const SUPPORTED_LABELS = new Set(['AAC', 'AAC-LC', 'HE-AAC', 'ALAC', 'MP3']);

  function ascii(bytes, start, length) {
    let out = '';
    for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[start + i]);
    return out;
  }

  function writeAscii(target, start, text) {
    for (let i = 0; i < text.length; i++) target[start + i] = text.charCodeAt(i) & 0xFF;
  }

  function concatBytes(list) {
    let total = 0;
    for (const part of list) total += part.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of list) { out.set(part, offset); offset += part.length; }
    return out;
  }

  function makeBox(type, payload) {
    const out = new Uint8Array(8 + payload.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, out.length, false);
    writeAscii(out, 4, type);
    out.set(payload, 8);
    return out;
  }

  function makeFullBox(type, version, flags, body) {
    const payload = new Uint8Array(4 + body.length);
    payload[0] = version & 0xFF;
    payload[1] = (flags >>> 16) & 0xFF;
    payload[2] = (flags >>> 8) & 0xFF;
    payload[3] = flags & 0xFF;
    payload.set(body, 4);
    return makeBox(type, payload);
  }

  // 解析从 offset 开始的一个 box 头（需要 bytes 中至少包含该 box 的头）。
  function parseBoxAt(bytes, offset, limit) {
    if (offset + 8 > limit) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, Math.min(limit - offset, 16));
    const size32 = dv.getUint32(0);
    const type = ascii(bytes, offset + 4, 4);
    let size = size32;
    let headerSize = 8;
    if (size32 === 1) {
      if (offset + 16 > limit) throw new Error(`MP4 文件损坏：${type} box 头部不完整`);
      size = Number(dv.getBigUint64(8));
      headerSize = 16;
    } else if (size32 === 0) {
      size = limit - offset;
    }
    if (!Number.isSafeInteger(size) || size < headerSize) throw new Error(`MP4 文件损坏：${type} box 大小无效`);
    if (offset + size > limit) throw new Error(`MP4 文件损坏：${type} box 超出文件范围`);
    return { type, size, headerSize, start: offset, payloadStart: offset + headerSize, end: offset + size };
  }

  function childBoxes(bytes, start, end) {
    const boxes = [];
    let offset = start;
    while (offset + 8 <= end) {
      const box = parseBoxAt(bytes, offset, end);
      if (!box) break;
      boxes.push(box);
      if (box.size <= 0) break;
      offset = box.end;
    }
    return boxes;
  }

  function findChild(boxes, type) { return boxes.find(box => box.type === type) || null; }

  function findChildBytes(bytes, start, end, type, depth = 0) {
    if (depth > 6) return null;
    for (const box of childBoxes(bytes, start, end)) {
      if (box.type === type) return box;
      if (['wave', 'sinf', 'schi', 'stbl', 'minf'].includes(box.type)) {
        const found = findChildBytes(bytes, box.payloadStart, box.end, type, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }

  function makeSource(input) {
    if (typeof Blob !== 'undefined' && input instanceof Blob) {
      return {
        kind: 'blob',
        size: input.size,
        read: async (offset, length) => new Uint8Array(await input.slice(offset, offset + length).arrayBuffer()),
        slice: (offset, length) => input.slice(offset, offset + length),
      };
    }
    let bytes;
    if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
    else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else throw new Error('不支持的文件类型');
    return {
      kind: 'memory',
      size: bytes.byteLength,
      read: async (offset, length) => bytes.slice(offset, offset + length),
      slice: (offset, length) => bytes.slice(offset, offset + length),
    };
  }

  // 顶层顺序扫描 box 头（不把 mdat 读入内存），定位 moov。
  async function scanTopLevel(source) {
    if (!source.size || source.size < 16) throw new Error('文件为空或不是有效的 MP4/MOV');
    const boxes = [];
    let offset = 0;
    let guard = 0;
    while (offset + 8 <= source.size && guard < 10000) {
      guard++;
      const header = await source.read(offset, 16);
      if (header.length < 8) throw new Error('MP4 文件头部不完整');
      if (offset === 0) {
        const firstType = ascii(header, 4, 4);
        if (!['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'styp', 'pnot', 'uuid'].includes(firstType)) {
          throw new Error('不是有效的 MP4/MOV 文件（缺少 ftyp/moov 文件头）');
        }
      }
      const box = parseBoxAt(header, 0, source.size - offset);
      if (!box) break;
      boxes.push({
        type: box.type, size: box.size, headerSize: box.headerSize,
        start: offset + box.start, payloadStart: offset + box.payloadStart, end: offset + box.end,
      });
      // 只需要定位 moov；找到后立即停止，避免对 mdat 等后续 box 做多余读取（远程 Range 尤其重要）。
      if (box.type === 'moov' || box.size <= 0) break;
      offset += box.size;
    }
    return boxes;
  }

  // ---------- esds / AudioSpecificConfig ----------
  function readDescriptorLength(bytes, cursor, end) {
    let length = 0;
    let pos = cursor;
    for (let i = 0; i < 4; i++) {
      if (pos >= end) throw new Error('esds 描述子长度字段不完整');
      const value = bytes[pos++];
      length = (length << 7) | (value & 0x7F);
      if (!(value & 0x80)) return { length, next: pos };
    }
    throw new Error('esds 描述子长度字段无效');
  }

  function parseEsdsPayload(payload) {
    // payload 从 esds 的 payload 开始（包含 4 字节 version/flags）。
    const end = payload.length;
    let pos = 4;
    let objectType = 0;
    let decoderSpecific = null;
    let maxBitrate = 0;
    let avgBitrate = 0;
    if (pos >= end || payload[pos] !== 0x03) {
      // 少数文件不是以 ES_Descriptor 开头：在附近查找 0x03。
      for (let i = pos; i < Math.min(end, 32); i++) if (payload[i] === 0x03) { pos = i; break; }
    }
    if (payload[pos] !== 0x03) throw new Error('esds 缺少 ES_Descriptor');
    pos++;
    const esLen = readDescriptorLength(payload, pos, end);
    pos = esLen.next;
    const esEnd = Math.min(end, pos + esLen.length);
    if (pos + 3 > esEnd) throw new Error('esds ES_Descriptor 不完整');
    const flags = payload[pos + 2];
    pos += 3;
    if (flags & 0x80) pos += 2; // dependsOn_ES_ID
    if (flags & 0x40) { if (pos >= esEnd) throw new Error('esds URL 字段不完整'); pos += 1 + payload[pos]; }
    if (flags & 0x20) pos += 2; // OCR_ES_Id
    while (pos + 2 <= esEnd) {
      const tag = payload[pos++];
      const desc = readDescriptorLength(payload, pos, esEnd);
      pos = desc.next;
      const descEnd = Math.min(esEnd, pos + desc.length);
      if (tag === 0x04) {
        if (pos + 13 > descEnd) throw new Error('esds DecoderConfigDescriptor 不完整');
        objectType = payload[pos];
        maxBitrate = new DataView(payload.buffer, payload.byteOffset + pos + 5, 4).getUint32(0, false);
        avgBitrate = new DataView(payload.buffer, payload.byteOffset + pos + 9, 4).getUint32(0, false);
        let inner = pos + 13;
        while (inner + 2 <= descEnd) {
          const innerTag = payload[inner++];
          const innerDesc = readDescriptorLength(payload, inner, descEnd);
          inner = innerDesc.next;
          const innerEnd = Math.min(descEnd, inner + innerDesc.length);
          if (innerTag === 0x05) decoderSpecific = payload.slice(inner, innerEnd);
          inner = innerEnd;
        }
      } else if (tag === 0x05 && !decoderSpecific) {
        decoderSpecific = payload.slice(pos, descEnd);
      }
      pos = descEnd;
    }
    return { objectType, decoderSpecific, maxBitrate, avgBitrate };
  }

  function parseAsc(asc) {
    if (!asc || asc.length < 2) return null;
    let bit = 0;
    const readBits = count => {
      let value = 0;
      for (let i = 0; i < count; i++) {
        const byte = asc[bit >> 3];
        if (byte === undefined) throw new Error('AudioSpecificConfig 过短');
        value = (value << 1) | ((byte >> (7 - (bit & 7))) & 1);
        bit++;
      }
      return value;
    };
    let audioObjectType = readBits(5);
    if (audioObjectType === 31) audioObjectType = 32 + readBits(6);
    const freqIndex = readBits(4);
    let sampleRate = freqIndex === 15 ? readBits(24) : (FREQ_TABLE[freqIndex] || 0);
    const channelConfig = readBits(4);
    const channelMap = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 8 };
    return {
      audioObjectType, sampleRate,
      channels: channelMap[channelConfig] || 0,
      sbr: audioObjectType === 5 || audioObjectType === 29,
      ps: audioObjectType === 29,
    };
  }

  // ---------- 音频 sample entry ----------
  function parseSampleEntry(entryBytes, entryType) {
    const length = entryBytes.length;
    const dv = new DataView(entryBytes.buffer, entryBytes.byteOffset, length);
    let entryVersion = 0;
    let channelCount = 0;
    let sampleSize = 0;
    let sampleRate = 0;
    if (length >= 36) {
      entryVersion = dv.getUint16(16);
      channelCount = dv.getUint16(24);
      sampleSize = dv.getUint16(26);
      sampleRate = dv.getUint32(32) / 65536;
    }
    let childStart = length >= 36 ? 36 : length;
    if (entryVersion === 1) childStart = Math.min(length, 52);
    else if (entryVersion === 2) childStart = Math.min(length, 72);
    let esdsBox = null;
    if (childStart + 8 <= length) {
      esdsBox = findChildBytes(entryBytes, childStart, length, 'esds');
      if (!esdsBox) esdsBox = findChildBytes(entryBytes, 36, length, 'esds');
    } else if (length > 36) {
      esdsBox = findChildBytes(entryBytes, 36, length, 'esds');
    }
    let esds = null;
    if (esdsBox) {
      try { esds = parseEsdsPayload(entryBytes.subarray(esdsBox.payloadStart, esdsBox.end)); }
      catch (error) { esds = { error: error.message, objectType: 0, decoderSpecific: null }; }
    }
    let asc = null;
    if (esds && esds.decoderSpecific) {
      try { asc = parseAsc(esds.decoderSpecific); } catch { asc = null; }
    }
    return { entryType, entryVersion, channelCount, sampleSize, sampleRate, esds, asc };
  }

  function classifyTrack(entryType, entry) {
    const type = String(entryType || '').trim();
    const oti = entry.esds ? entry.esds.objectType : 0;
    let codec = 'unknown';
    let codecLabel = type || '未知';
    let supported = false;
    let container = 'm4a';
    if (type === 'mp4a' && [0x6B, 0x69].includes(oti)) {
      codec = 'mp3'; codecLabel = 'MP3'; supported = true; container = 'mp3';
    } else if (type === 'mp4a' && (oti === 0x40 || oti === 0 || (oti >= 0x66 && oti <= 0x68))) {
      codec = 'aac';
      const aot = entry.asc ? entry.asc.audioObjectType : 0;
      codecLabel = aot === 2 ? 'AAC-LC' : ((aot === 5 || aot === 29) ? 'HE-AAC' : 'AAC');
      supported = true; container = 'm4a';
    } else if (type === 'alac') {
      codec = 'alac'; codecLabel = 'ALAC'; supported = true; container = 'm4a';
    } else if (type === 'mp3' || type === '.mp3' || type === 'mp3 ') {
      codec = 'mp3'; codecLabel = 'MP3'; supported = true; container = 'mp3';
    } else if (type === 'Opus') { codec = 'opus'; codecLabel = 'Opus'; }
    else if (type === 'ac-3') { codec = 'ac3'; codecLabel = 'AC-3'; }
    else if (type === 'ec-3') { codec = 'eac3'; codecLabel = 'E-AC-3'; }
    else if (type === 'fLaC') { codec = 'flac'; codecLabel = 'FLAC'; }
    else if (['sowt', 'twos', 'lpcm', 'raw '].includes(type)) { codec = 'pcm'; codecLabel = 'PCM'; }
    else if (type === 'samr') { codec = 'amr'; codecLabel = 'AMR-NB'; }
    else if (type === 'sawb') { codec = 'amr'; codecLabel = 'AMR-WB'; }
    return {
      codec, codecLabel, supported, container,
      outputExtension: supported ? (container === 'mp3' ? 'mp3' : 'm4a') : '',
      outputMime: supported ? (container === 'mp3' ? 'audio/mpeg' : 'audio/mp4') : '',
      note: supported ? '' : `当前版本暂不支持 ${codecLabel} 音轨（支持 AAC / ALAC / MP3）`,
    };
  }

  // ---------- trak 解析 ----------
  function parseTrak(moovBytes, trakBox, fileSize, order) {
    const children = childBoxes(moovBytes, trakBox.payloadStart, trakBox.end);
    const tkhdBox = findChild(children, 'tkhd');
    if (!tkhdBox) throw new Error('音轨缺少 tkhd');
    const edtsBox = findChild(children, 'edts');
    const mdiaBox = findChild(children, 'mdia');
    if (!mdiaBox) return null;
    const mdiaChildren = childBoxes(moovBytes, mdiaBox.payloadStart, mdiaBox.end);
    const hdlrBox = findChild(mdiaChildren, 'hdlr');
    if (!hdlrBox) return null;
    const hdlrPayload = moovBytes.subarray(hdlrBox.payloadStart, hdlrBox.end);
    if (hdlrPayload.length < 12 || ascii(hdlrPayload, 8, 4) !== 'soun') return null;

    const mdhdBox = findChild(mdiaChildren, 'mdhd');
    const minfBox = findChild(mdiaChildren, 'minf');
    if (!mdhdBox || !minfBox) throw new Error('音轨缺少 mdhd 或 minf');
    const mdhdPayload = moovBytes.subarray(mdhdBox.payloadStart, mdhdBox.end);
    const mdhdView = new DataView(mdhdPayload.buffer, mdhdPayload.byteOffset, mdhdPayload.byteLength);
    const mdhdVersion = mdhdPayload[0];
    const timescale = mdhdVersion === 1 ? mdhdView.getUint32(20, false) : mdhdView.getUint32(12, false);
    const duration = mdhdVersion === 1 ? Number(mdhdView.getBigUint64(24, false)) : mdhdView.getUint32(16, false);
    if (!timescale) throw new Error('音轨时间刻度为 0');

    const minfChildren = childBoxes(moovBytes, minfBox.payloadStart, minfBox.end);
    const smhdBox = findChild(minfChildren, 'smhd');
    const dinfBox = findChild(minfChildren, 'dinf');
    const stblBox = findChild(minfChildren, 'stbl');
    if (!stblBox) throw new Error('音轨缺少 stbl');
    const stblChildren = childBoxes(moovBytes, stblBox.payloadStart, stblBox.end);
    const stsdBox = findChild(stblChildren, 'stsd');
    const sttsBox = findChild(stblChildren, 'stts');
    const stscBox = findChild(stblChildren, 'stsc');
    const stszBox = findChild(stblChildren, 'stsz');
    const stcoBox = findChild(stblChildren, 'stco');
    const co64Box = findChild(stblChildren, 'co64');
    if (!stsdBox || !sttsBox || !stscBox || !stszBox || (!stcoBox && !co64Box)) {
      throw new Error('音轨缺少必要的 stbl 表（stsd/stts/stsc/stsz/stco）');
    }

    // stsd：只保留第一个 sample entry 原样复制，确保 esds/AudioSpecificConfig 不丢失。
    const stsdView = new DataView(moovBytes.buffer, moovBytes.byteOffset + stsdBox.payloadStart, stsdBox.end - stsdBox.payloadStart);
    if (stsdBox.end - stsdBox.payloadStart < 16) throw new Error('stsd 不完整');
    const entryCount = stsdView.getUint32(4, false);
    if (!entryCount) throw new Error('stsd 中没有编码描述');
    const firstEntryStart = stsdBox.payloadStart + 8;
    const firstEntrySize = stsdView.getUint32(8, false);
    if (firstEntrySize < 8 || firstEntryStart + firstEntrySize > stsdBox.end) throw new Error('stsd sample entry 无效');
    const entryType = ascii(moovBytes, firstEntryStart + 4, 4);
    const entryBytes = moovBytes.slice(firstEntryStart, firstEntryStart + firstEntrySize);
    const entryInfo = parseSampleEntry(entryBytes, entryType);
    const classified = classifyTrack(entryType, entryInfo);

    // stts（原样复制，保留每帧时长/encoder delay）。
    const sttsRaw = moovBytes.slice(sttsBox.start, sttsBox.end);

    // stsc
    const stscView = new DataView(moovBytes.buffer, moovBytes.byteOffset + stscBox.payloadStart, stscBox.end - stscBox.payloadStart);
    if (stscBox.end - stscBox.payloadStart < 8) throw new Error('stsc 不完整');
    const stscCount = stscView.getUint32(4, false);
    if (!stscCount || stscBox.payloadStart + 8 + stscCount * 12 > stscBox.end) throw new Error('stsc 条目无效');
    const stscEntries = [];
    for (let i = 0; i < stscCount; i++) {
      const offset = 8 + i * 12;
      stscEntries.push({
        firstChunk: stscView.getUint32(offset, false),
        samplesPerChunk: stscView.getUint32(offset + 4, false),
        sampleDescriptionIndex: stscView.getUint32(offset + 8, false),
      });
    }
    if (stscEntries[0].firstChunk !== 1) throw new Error('stsc 第一个条目不是从 chunk 1 开始');
    if (stscEntries.some(item => item.sampleDescriptionIndex !== 1)) {
      throw new Error('该音轨使用了多个编码描述，当前仅支持单编码描述音轨');
    }

    // stsz
    const stszView = new DataView(moovBytes.buffer, moovBytes.byteOffset + stszBox.payloadStart, stszBox.end - stszBox.payloadStart);
    if (stszBox.end - stszBox.payloadStart < 12) throw new Error('stsz 不完整');
    const defaultSampleSize = stszView.getUint32(4, false);
    const sampleCount = stszView.getUint32(8, false);
    if (!sampleCount) throw new Error('音轨没有任何采样');
    let sampleSizes = null;
    let audioBytes = 0;
    if (defaultSampleSize) {
      audioBytes = defaultSampleSize * sampleCount;
    } else {
      if (stszBox.payloadStart + 12 + sampleCount * 4 > stszBox.end) throw new Error('stsz 采样表不完整');
      sampleSizes = new Uint32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        const size = stszView.getUint32(12 + i * 4, false);
        sampleSizes[i] = size;
        audioBytes += size;
      }
    }
    if (!Number.isSafeInteger(audioBytes) || audioBytes <= 0) throw new Error('音轨采样数据为空');
    const stszRaw = moovBytes.slice(stszBox.start, stszBox.end);

    // chunk offsets
    const offsetBox = stcoBox || co64Box;
    const offsetView = new DataView(moovBytes.buffer, moovBytes.byteOffset + offsetBox.payloadStart, offsetBox.end - offsetBox.payloadStart);
    if (offsetBox.end - offsetBox.payloadStart < 8) throw new Error('stco/co64 不完整');
    const chunkCount = offsetView.getUint32(4, false);
    if (!chunkCount) throw new Error('音轨没有 chunk 偏移表');
    const is64 = offsetBox.type === 'co64';
    const entrySize = is64 ? 8 : 4;
    if (offsetBox.payloadStart + 8 + chunkCount * entrySize > offsetBox.end) throw new Error('stco/co64 条目不完整');
    const chunkOffsets = new Array(chunkCount);
    for (let i = 0; i < chunkCount; i++) {
      let value;
      if (is64) {
        value = Number(offsetView.getBigUint64(8 + i * 8, false));
        if (!Number.isSafeInteger(value)) throw new Error('co64 偏移超出 JavaScript 安全整数范围');
      } else value = offsetView.getUint32(8 + i * 4, false);
      chunkOffsets[i] = value;
    }

    const durationSec = duration / timescale;
    const bitrateKbps = durationSec > 0 ? Math.round(audioBytes * 8 / durationSec / 1000) : 0;
    const ascSampleRate = entryInfo.asc && entryInfo.asc.sampleRate ? entryInfo.asc.sampleRate : 0;
    let sampleRate = Math.round(ascSampleRate || entryInfo.sampleRate || 0);
    let channels = entryInfo.channelCount || (entryInfo.asc && entryInfo.asc.channels) || 0;
    // HE-AAC（SBR / PS）的 AudioSpecificConfig 记录的是核心采样率，播放输出是两倍；
    // 展示时以 sample entry / 实际输出采样率为准（如 1080P 样本 ASC=22050、输出 44100）。
    if (entryInfo.asc && entryInfo.asc.sbr && ascSampleRate) {
      const outputRate = ascSampleRate * 2;
      if (entryInfo.sampleRate && Math.abs(entryInfo.sampleRate - outputRate) < 2) sampleRate = Math.round(entryInfo.sampleRate);
      else sampleRate = outputRate;
      if (entryInfo.asc.ps && channels < 2) channels = 2;
    }

    const rawTkhd = moovBytes.slice(tkhdBox.start, tkhdBox.end);
    const rawEdts = edtsBox ? moovBytes.slice(edtsBox.start, edtsBox.end) : null;
    const rawMdhd = moovBytes.slice(mdhdBox.start, mdhdBox.end);
    const rawHdlr = moovBytes.slice(hdlrBox.start, hdlrBox.end);
    const rawSmhd = smhdBox ? moovBytes.slice(smhdBox.start, smhdBox.end) : null;
    const rawDinf = dinfBox ? moovBytes.slice(dinfBox.start, dinfBox.end) : null;

    return {
      order,
      handlerType: 'soun',
      entryType, entryBytes, classified,
      timescale, duration, durationSec,
      sampleRate, channels, sampleCount, defaultSampleSize, sampleSizes, audioBytes, bitrateKbps,
      stscEntries, chunkOffsets,
      sttsRaw, stszRaw, stsdBox,
      rawTkhd, rawEdts, rawMdhd, rawHdlr, rawSmhd, rawDinf,
      internal: true,
    };
  }

  // 远程 HTTP Range 数据源：只读取顶层 box 头和 moov，不拉取 mdat；供视频档位表探测内嵌音轨参数。
  function combineSignals(signal, timeoutMs) {
    const timeout = timeoutMs && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs) : null;
    if (signal && timeout) {
      if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
      return timeout;
    }
    return signal || timeout || undefined;
  }

  async function createHttpSource(url, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const timeoutMs = options.timeoutMs || 20000;
    const stats = { requests: 0, bytesRead: 0 };

    async function fetchRange(offset, length) {
      const signal = combineSignals(options.signal, timeoutMs);
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { Range: `bytes=${offset}-${offset + length - 1}`, Accept: '*/*' },
        credentials: 'omit',
        redirect: 'follow',
        cache: 'no-store',
        signal,
      });
      if (response.status !== 206) {
        response.body?.cancel?.().catch?.(() => {});
        throw new Error(`服务器不支持 MP4 分段读取（HTTP ${response.status}）`);
      }
      const contentRange = response.headers.get('content-range') || '';
      const match = contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
      if (!match) {
        response.body?.cancel?.().catch?.(() => {});
        throw new Error('服务器返回的 Content-Range 无效');
      }
      const start = Number(match[1]);
      const total = Number(match[3]);
      if (start !== offset || !Number.isSafeInteger(total) || total <= 0) {
        response.body?.cancel?.().catch?.(() => {});
        throw new Error('服务器返回的分段范围与请求不一致');
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const expected = Math.min(length, total - offset);
      stats.requests++;
      stats.bytesRead += bytes.length;
      if (expected <= 0 || bytes.length !== expected) {
        throw new Error(`MP4 分段响应长度不匹配（预期 ${expected} 字节，实际 ${bytes.length} 字节）`);
      }
      return { bytes, total };
    }

    const initial = await fetchRange(0, 16);
    if (initial.total < 16) throw new Error('文件过小，不是有效的 MP4/MOV');
    const totalSize = initial.total;
    const firstBytes = initial.bytes;
    return {
      kind: 'http',
      size: totalSize,
      stats,
      read: async (offset, length) => {
        if (length <= 0) return new Uint8Array(0);
        if (offset < 0 || offset + length > totalSize) throw new Error('MP4 读取范围超出文件大小');
        if (offset === 0 && length <= firstBytes.length) return firstBytes.slice(0, length);
        const result = await fetchRange(offset, Math.min(length, totalSize - offset));
        if (result.total !== totalSize) throw new Error('远程文件大小在读取期间发生变化');
        return result.bytes;
      },
    };
  }

  async function parseStructureFromSource(source) {
    const top = await scanTopLevel(source);
    const moov = top.find(box => box.type === 'moov');
    if (!moov) throw new Error('没有找到 moov，可能不是有效的 MP4/MOV 文件');
    const moovBytes = await source.read(moov.payloadStart, moov.size - moov.headerSize);
    const moovChildren = childBoxes(moovBytes, 0, moovBytes.length);
    const mvhdBox = findChild(moovChildren, 'mvhd');
    if (!mvhdBox) throw new Error('moov 缺少 mvhd');
    const trakBoxes = moovChildren.filter(box => box.type === 'trak');
    const audioTracks = [];
    let order = 0;
    for (const trakBox of trakBoxes) {
      const parsed = parseTrak(moovBytes, trakBox, source.size, order);
      if (parsed) { order++; audioTracks.push(parsed); }
    }
    if (!audioTracks.length) throw new Error('这个 MP4/MOV 文件里没有找到音轨');
    const mvhdRaw = moovBytes.slice(mvhdBox.start, mvhdBox.end);
    return { source, fileSize: source.size, mvhdRaw, tracks: audioTracks };
  }

  async function parseStructure(input) {
    return parseStructureFromSource(makeSource(input));
  }

  function toPublicTrack(track, index) {
    return {
      id: index + 1,
      codec: track.classified.codec,
      codecLabel: track.classified.codecLabel,
      sampleEntryType: track.entryType,
      sampleRate: track.sampleRate,
      channels: track.channels,
      durationSec: track.durationSec,
      sampleCount: track.sampleCount,
      audioBytes: track.audioBytes,
      bitrateKbps: track.bitrateKbps,
      supported: track.classified.supported,
      outputExtension: track.classified.outputExtension,
      outputMime: track.classified.outputMime,
      note: track.classified.note,
    };
  }

  async function inspectMp4(input) {
    const structure = await parseStructure(input);
    const tracks = structure.tracks.map(toPublicTrack);
    return { fileSize: structure.fileSize, tracks };
  }

  // 只通过 HTTP Range 读取顶层 box 头与 moov，不下载音频/视频采样数据；用于档位表预探测。
  async function inspectMp4FromUrl(url, options = {}) {
    if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('远程 MP4 地址无效');
    const source = await createHttpSource(url, options);
    const structure = await parseStructureFromSource(source);
    const tracks = structure.tracks.map(toPublicTrack);
    return {
      fileSize: structure.fileSize,
      tracks,
      requests: source.stats.requests,
      bytesRead: source.stats.bytesRead,
    };
  }

  // ---------- 采样范围与输出构建 ----------
  function collectSampleRanges(structure, track) {
    const { fileSize } = structure;
    const ranges = [];
    const { sampleCount, defaultSampleSize, sampleSizes, stscEntries, chunkOffsets } = track;
    let sampleIndex = 0;
    let entryIndex = 0;
    for (let chunkIndex = 0; chunkIndex < chunkOffsets.length && sampleIndex < sampleCount; chunkIndex++) {
      const chunkNumber = chunkIndex + 1;
      while (entryIndex + 1 < stscEntries.length && stscEntries[entryIndex + 1].firstChunk <= chunkNumber) entryIndex++;
      const entry = stscEntries[entryIndex];
      let offset = chunkOffsets[chunkIndex];
      for (let i = 0; i < entry.samplesPerChunk && sampleIndex < sampleCount; i++) {
        const size = defaultSampleSize || sampleSizes[sampleIndex];
        if (offset < 0 || size < 0 || offset + size > fileSize) {
          throw new Error(`音轨采样数据超出文件范围（第 ${sampleIndex + 1} 个采样）`);
        }
        if (size > 0) {
          const last = ranges[ranges.length - 1];
          if (last && last.offset + last.size === offset) last.size += size;
          else ranges.push({ offset, size });
        }
        offset += size;
        sampleIndex++;
      }
    }
    if (sampleIndex !== sampleCount) {
      throw new Error(`音轨 chunk 表与采样数不一致（${sampleIndex}/${sampleCount}）`);
    }
    return ranges;
  }

  function patchUint32(bytes, offset, value) {
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(offset, value, false);
  }

  function readUint32(bytes, offset) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
  }

  function buildDefaultDinf() {
    const url = makeFullBox('url ', 0, 1, new Uint8Array(0));
    const drefBody = new Uint8Array(8 + url.length);
    const dv = new DataView(drefBody.buffer);
    dv.setUint32(4, 1, false);
    drefBody.set(url, 8);
    return makeBox('dinf', makeFullBox('dref', 0, 0, drefBody.subarray(4)));
  }

  function buildDefaultSmhd() {
    return makeFullBox('smhd', 0, 0, new Uint8Array(4));
  }

  function buildM4a(structure, track, parts) {
    const ftypBody = new Uint8Array(4 + 4 + 16);
    writeAscii(ftypBody, 0, 'M4A ');
    new DataView(ftypBody.buffer).setUint32(4, 0x00000200, false);
    writeAscii(ftypBody, 8, 'M4A ');
    writeAscii(ftypBody, 12, 'isom');
    writeAscii(ftypBody, 16, 'mp42');
    writeAscii(ftypBody, 20, 'iso2');
    const ftyp = makeBox('ftyp', ftypBody);

    const mvhd = structure.mvhdRaw.slice();
    patchUint32(mvhd, mvhd.length - 4, 2); // next_track_id = 2

    const tkhd = track.rawTkhd.slice();
    const tkhdBox = parseBoxAt(tkhd, 0, tkhd.length);
    const tkhdVersion = tkhd[tkhdBox.headerSize];
    const trackIdOffset = tkhdBox.headerSize + (tkhdVersion === 1 ? 20 : 12);
    patchUint32(tkhd, trackIdOffset, 1);

    const stsdPayload = new Uint8Array(8 + track.entryBytes.length);
    const stsdView = new DataView(stsdPayload.buffer);
    stsdView.setUint32(4, 1, false);
    stsdPayload.set(track.entryBytes, 8);
    const stsd = makeBox('stsd', stsdPayload);

    const stscPayload = new Uint8Array(8 + 12);
    const stscView = new DataView(stscPayload.buffer);
    stscView.setUint32(4, 1, false);
    stscView.setUint32(8, 1, false);
    stscView.setUint32(12, track.sampleCount, false);
    stscView.setUint32(16, 1, false);
    const stsc = makeBox('stsc', stscPayload);

    function makeStco(dataOffset) {
      const body = new Uint8Array(8);
      const view = new DataView(body.buffer);
      view.setUint32(0, 1, false);
      view.setUint32(4, dataOffset, false);
      return makeFullBox('stco', 0, 0, body);
    }

    function buildMoov(dataOffset) {
      const stco = makeStco(dataOffset);
      const stbl = makeBox('stbl', concatBytes([stsd, track.sttsRaw, stsc, track.stszRaw, stco]));
      const smhd = track.rawSmhd || buildDefaultSmhd();
      const dinf = track.rawDinf || buildDefaultDinf();
      const minf = makeBox('minf', concatBytes([smhd, dinf, stbl]));
      const mdia = makeBox('mdia', concatBytes([track.rawMdhd, track.rawHdlr, minf]));
      const trakPayload = [];
      trakPayload.push(tkhd);
      if (track.rawEdts) trakPayload.push(track.rawEdts);
      trakPayload.push(mdia);
      const trak = makeBox('trak', concatBytes(trakPayload));
      return makeBox('moov', concatBytes([mvhd, trak]));
    }

    const moovProbe = buildMoov(0);
    const dataOffset = ftyp.length + moovProbe.length + 8;
    if (dataOffset >= 0x100000000) throw new Error('提取后的文件超过 4 GiB，无法使用当前 M4A 输出');
    const moov = buildMoov(dataOffset);
    const mdatPayloadLength = parts.reduce((sum, part) => sum + (part.size !== undefined ? part.size : part.byteLength), 0);
    if (mdatPayloadLength + 8 >= 0x100000000) throw new Error('音轨超过 4 GiB，无法打包为 M4A');
    const mdatHeader = new Uint8Array(8);
    const mdatView = new DataView(mdatHeader.buffer);
    mdatView.setUint32(0, mdatPayloadLength + 8, false);
    writeAscii(mdatHeader, 4, 'mdat');
    return new Blob([ftyp, moov, mdatHeader, ...parts], { type: track.classified.outputMime || 'audio/mp4' });
  }

  async function extractMp4Audio(input, options = {}) {
    const structure = await parseStructure(input);
    const trackIndex = options.trackId ? structure.tracks.findIndex((_, index) => index + 1 === Number(options.trackId)) : 0;
    if (trackIndex < 0 || trackIndex >= structure.tracks.length) throw new Error('找不到所选音轨');
    const track = structure.tracks[trackIndex];
    if (!track.classified.supported) {
      throw new Error(track.classified.note || '当前版本不支持该音轨编码');
    }
    if (track.classified.container === 'mp3') {
      // MP3-in-MP4：采样数据本身就是 MPEG 音频帧，直接拼接成 .mp3。
      const ranges = collectSampleRanges(structure, track);
      const parts = ranges.map(range => structure.source.slice(range.offset, range.size));
      return {
        blob: new Blob(parts, { type: 'audio/mpeg' }),
        track: toPublicTrack(track, trackIndex),
        audioBytes: track.audioBytes,
        extension: 'mp3',
      };
    }
    const ranges = collectSampleRanges(structure, track);
    const parts = ranges.map(range => structure.source.slice(range.offset, range.size));
    const blob = buildM4a(structure, track, parts);
    return {
      blob,
      track: toPublicTrack(track, trackIndex),
      audioBytes: track.audioBytes,
      extension: 'm4a',
    };
  }

  function makeOutputName(originalName, extension) {
    let base = String(originalName || '').replace(/^.*[\\/]/, '');
    base = base.replace(/\.[^.]+$/, '').trim();
    if (!base) base = 'audio';
    let clean = base.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    clean = clean.replace(/^[ ._-]+|[ ._-]+$/g, '') || 'audio';
    if (/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(clean)) clean = '_' + clean;
    const ext = String(extension || 'm4a').toLowerCase() === 'mp3' ? 'mp3' : 'm4a';
    return `${clean} - 音轨.${ext}`;
  }

  const api = {
    inspectMp4,
    inspectMp4FromUrl,
    extractMp4Audio,
    makeOutputName,
    // 暴露给测试/调试的底层辅助函数
    _internal: { parseBoxAt, parseEsdsPayload, parseAsc, parseSampleEntry, classifyTrack },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DouyinAudioExtract = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
