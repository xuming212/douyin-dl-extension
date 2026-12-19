// 共享核心逻辑（经典脚本）：后台 service worker 用 importScripts 加载，扩展窗口页面用 <script> 加载。
// 只依赖 fetch / TextEncoder / TextDecoder / AbortSignal 等浏览器标准 API，不依赖 Node。
(function (global) {
  'use strict';

  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const REFERER = 'https://www.douyin.com/';
  const CDN_SUFFIXES = [
    'douyinvod.com', 'bytecdn.cn', 'ibytedtos.com', 'byteimg.com', 'douyinpic.com',
    'zjcdn.com', 'amemv.com', 'snssdk.com', 'pstatp.com', 'bytedance.com', 'douyinstatic.com',
    'bsgslb.cn',
  ];
  const DNR_REQUEST_DOMAINS = [
    'aweme.snssdk.com', 'douyinvod.com', 'bytecdn.cn', 'ibytedtos.com', 'byteimg.com',
    'douyinpic.com', 'zjcdn.com', 'amemv.com', 'snssdk.com', 'pstatp.com', 'bytedance.com', 'douyinstatic.com', 'bsgslb.cn',
  ];
  const RATIOS = ['default', '1080p', '2k', '4k', '720p', '540p', '360p'];

  // ---------- 基础工具 ----------
  function humanSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '未知';
    const units = ['B', 'KiB', 'MiB', 'GiB'];
    let value = bytes, index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
    return `${value.toFixed(index >= 2 ? 2 : (index ? 1 : 0))} ${units[index]}`;
  }

  function asNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function isAllowedMediaUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) return false;
      return CDN_SUFFIXES.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
    } catch { return false; }
  }

  function mediaKey(value) {
    try {
      const url = new URL(value);
      const marker = url.pathname.indexOf('/video/tos/');
      return marker >= 0 ? url.pathname.slice(marker) : `${url.hostname}${url.pathname}`;
    } catch { return String(value); }
  }

  // ---------- 输入解析 ----------
  const URL_RE = /https?:\/\/[^\s<>"'`）)】\]，。；、]+/i;
  const ID_PATTERNS = [
    /\/(?:share\/)?(?:video|note|slides)\/(\d{10,25})/i,
    /[?&](?:modal_id|aweme_id|vid|video_id)=(\d{10,25})/i,
    /(?:aweme_id|作品ID|作品id|ID)[:：=\s]*(\d{10,25})/,
  ];

  function trimUrl(value) {
    return String(value || '').trim().replace(/[.,;:!?。，；：！？）)】\]}>"'`]+$/u, '');
  }

  function extractUrl(raw) {
    const match = String(raw || '').match(URL_RE);
    return match ? trimUrl(match[0]) : '';
  }

  function extractAwemeIdFromUrl(value) {
    const text = String(value || '');
    for (const pattern of ID_PATTERNS) {
      const match = text.match(pattern);
      if (match) return match[1];
    }
    return '';
  }

  async function resolveInput(raw) {
    const text = String(raw || '').trim();
    if (!text) throw new Error('没有输入内容。请粘贴抖音分享文案、链接或作品 ID。');
    if (/^\d{10,25}$/.test(text)) return { awemeId: text, inputUrl: '', source: 'id' };

    const url = extractUrl(text);
    if (!url) {
      const idMatch = text.match(/(?:aweme_id|作品ID|作品id|ID)[:：=\s]*(\d{10,25})/);
      if (idMatch) return { awemeId: idMatch[1], inputUrl: '', source: 'text-id' };
      throw new Error('没有在输入里找到抖音链接或作品 ID。');
    }

    let parsed;
    try { parsed = new URL(url); } catch { throw new Error(`链接格式无效：${url}`); }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error(`不支持的链接协议：${parsed.protocol}`);

    const direct = extractAwemeIdFromUrl(parsed.toString());
    if (direct) return { awemeId: direct, inputUrl: url, source: 'url' };
    if (!/(?:^|\.)douyin\.com$/i.test(parsed.hostname)) throw new Error(`不是抖音链接：${parsed.hostname}`);

    // 短链：跟随重定向拿到最终地址，从最终 URL 里取 aweme_id（不读取落地页正文）。
    let response;
    try {
      response = await fetch(url, { redirect: 'follow', headers: { Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(15000) });
    } catch (error) {
      throw new Error(`短链解析失败：${error.message}`);
    }
    const finalUrl = response.url || url;
    response.body?.cancel?.().catch?.(() => {});
    const id = extractAwemeIdFromUrl(finalUrl);
    if (id) return { awemeId: id, inputUrl: url, finalUrl, source: 'short-link' };
    throw new Error(`短链没有跳转到作品地址：${finalUrl}`);
  }

  // ---------- 抓取到的 detail JSON 解析 ----------
  function cleanUrlList(list) {
    return Array.isArray(list) ? list.filter(value => typeof value === 'string' && /^https?:\/\//i.test(value)) : [];
  }

  function pickPlayUrl(address) {
    const list = cleanUrlList(address && address.url_list);
    if (!list.length && address && typeof address.uri === 'string' && /^https?:\/\//i.test(address.uri)) list.push(address.uri);
    return list.find(url => /(?:douyinvod|bytecdn|ibytedtos|byteimg|douyinpic|zjcdn|amemv|snssdk|douyinstatic)\.com\//i.test(url))
      || list.find(url => !/\/\/(?:www\.)?douyin\.com\//i.test(url)) || '';
  }

  function imageExtensionFromUrl(value) {
    try {
      const pathname = new URL(value).pathname.toLowerCase();
      const match = pathname.match(/\.(jpe?g|png|webp|gif|avif|heic|heif)$/);
      if (match) return match[1] === 'jpeg' ? 'jpg' : match[1];
    } catch { /* 忽略 */ }
    return '';
  }

  function pickImageUrls(image) {
    if (!image || typeof image !== 'object') return [];
    // 只取 url_list（无水印原图），严禁使用 download_url_list（带抖音号角标的水印版）。
    const clean = cleanUrlList(image.url_list).filter(isAllowedMediaUrl);
    const jpegs = clean.filter(url => /\.jpe?g$/i.test((() => { try { return new URL(url).pathname; } catch { return ''; } })()));
    return [...new Set([...jpegs, ...clean])];
  }

  function pickLiveVideoUrl(video) {
    if (!video || typeof video !== 'object') return '';
    const addresses = [];
    for (const key of ['play_addr', 'play_addr_h264', 'play_addr_265']) if (video[key]) addresses.push(video[key]);
    if (Array.isArray(video.bit_rate)) for (const rate of video.bit_rate) if (rate && rate.play_addr) addresses.push(rate.play_addr);
    addresses.push(video);
    for (const address of addresses) {
      const url = pickPlayUrl(address);
      if (url) return url;
    }
    return '';
  }

  function tierFromGear(gearName, address) {
    const match = String(gearName || '').match(/(\d{3,4})/);
    if (match) return Number(match[1]);
    const w = asNumber(address && address.width);
    const h = asNumber(address && address.height);
    return w && h ? Math.min(w, h) : 0;
  }

  function parseWork(rawDetail, expectedId = '') {
    const detail = rawDetail && rawDetail.aweme_detail ? rawDetail : null;
    const root = detail ? detail.aweme_detail : null;
    if (!root) {
      const filter = (rawDetail && rawDetail.filter_detail) || {};
      const id = filter.aweme_id || expectedId;
      const reason = filter.filter_reason || '';
      throw new Error(`作品不可用（ID ${id || '未知'}）：可能已删除、设为私密、仅粉丝可见或地区受限${reason ? `（${reason}）` : ''}。`);
    }

    const awemeId = String(root.aweme_id || expectedId || '');
    const author = (root.author && root.author.nickname) || '未知作者';
    const desc = String(root.desc || '').replace(/\s+/g, ' ').trim()
      .replace(/[\s.…．·]*版本过低[，,]?\s*升级后可展示全部信息\s*$/u, '').trim();
    const images = Array.isArray(root.images) ? root.images : [];
    const isAlbum = images.length > 0 || Number(root.aweme_type) === 68;
    const work = {
      awemeId, author, desc, kind: isAlbum ? 'album' : 'video',
      durationMs: asNumber(root.video && root.video.duration),
      imageCount: images.length,
      images: [],
      video: null,
    };
    if (isAlbum) {
      work.images = images.map((image, index) => {
        const urls = pickImageUrls(image);
        const liveUrl = pickLiveVideoUrl(image && image.video);
        return {
          index: index + 1,
          width: asNumber(image && image.width),
          height: asNumber(image && image.height),
          url: urls[0] || '',
          urls,
          live: Boolean(liveUrl),
          liveUrl,
        };
      }).filter(image => image.url || image.liveUrl);
      work.imageCount = work.images.length;
      return work;
    }

    const video = root.video;
    if (!video) throw new Error('作品里没有视频信息（可能是图集或特殊作品）。');
    const playAddr = video.play_addr || {};
    const uri = typeof playAddr.uri === 'string' ? playAddr.uri : '';
    if (!uri && !pickPlayUrl(playAddr)) throw new Error('作品视频信息里没有播放标识（uri），无法探测原画。');

    const declaredWidth = asNumber(video.width) || asNumber(playAddr.width);
    const declaredHeight = asNumber(video.height) || asNumber(playAddr.height);
    const originalCodec = Number(video.is_h265) === 1 || Number(video.is_bytevc1) === 1 ? 'H.265' : 'H.264';
    const candidates = [];
    if (uri) {
      candidates.push({
        role: 'original', label: '原画', ratio: 'default', uri,
        width: declaredWidth, height: declaredHeight,
        declaredWidth, declaredHeight,
        size: asNumber(playAddr.data_size), codec: originalCodec,
        gearName: 'default', note: 'play-api ratio=default',
      });
    }

    const byTier = new Map();
    const extraAudioCandidates = [];
    const bitRates = Array.isArray(video.bit_rate) ? video.bit_rate : [];
    for (const entry of bitRates) {
      if (!entry || typeof entry !== 'object') continue;
      const address = entry.play_addr || {};
      const w = asNumber(address.width);
      const h = asNumber(address.height);
      // 宽度或高度为 0 的 bit_rate 条目是 DASH 纯音轨（没有画面），不能当成视频档位下载。
      if (!w || !h) {
        const urls = [];
        for (const u of cleanUrlList(address.url_list)) if (isAllowedMediaUrl(u) && !urls.includes(u)) urls.push(u);
        const url = pickPlayUrl(address) || urls[0] || '';
        if (url) {
          if (!urls.includes(url)) urls.unshift(url);
          const kbps = Math.round(asNumber(entry.bit_rate) / 1000);
          extraAudioCandidates.push({
            role: 'audio', kind: 'audio', label: kbps ? `音频 ${kbps}kbps` : `音频 ${extraAudioCandidates.length + 1}`,
            url, urls, width: 0, height: 0, declaredWidth: 0, declaredHeight: 0,
            size: asNumber(address.data_size), codec: 'AAC', extension: 'm4a',
            gearName: `DASH 音轨${kbps ? ` · ${kbps} kbps` : ''}`,
            note: `bit_rate:${entry.gear_name || 'audio'}`, durationSec: 0,
          });
        }
        continue;
      }
      const gearName = String(entry.gear_name || '');
      if (!gearName || gearName.startsWith('adapt_')) continue;
      const url = pickPlayUrl(address);
      if (!url) continue;
      const tier = tierFromGear(gearName, address);
      const size = asNumber(address.data_size);
      const codec = Number(entry.is_h265) === 1 || Number(entry.is_bytevc1) === 1 ? 'H.265' : 'H.264';
      const candidate = {
        role: 'tier', label: tier ? `${tier}P` : gearName, tier, gearName,
        url, width: w, height: h, declaredWidth: w, declaredHeight: h,
        size, codec, note: gearName,
      };
      const key = tier || `${w}x${h}` || gearName;
      const previous = byTier.get(key);
      if (!previous || size > previous.size) byTier.set(key, candidate);
    }
    if (!byTier.size && pickPlayUrl(playAddr)) {
      const url = pickPlayUrl(playAddr);
      const w = asNumber(playAddr.width);
      const h = asNumber(playAddr.height);
      byTier.set(w && h ? Math.min(w, h) : 'default', {
        role: 'tier', label: '网页最高档', tier: w && h ? Math.min(w, h) : 0, gearName: 'play_addr',
        url, width: w, height: h, declaredWidth: w, declaredHeight: h,
        size: asNumber(playAddr.data_size), codec: originalCodec, note: 'video.play_addr',
      });
    }

    // 开放播放页返回的 detail 可能只带最低档 bit_rate（例如只有 540P），
    // 此时再用 play-api 的 ratio 补齐 1080P / 720P / 540P 档位，保证档位表完整。
    const ratioCandidates = [];
    if (uri) {
      for (const ratio of ['1080p', '720p', '540p']) {
        const tier = Number(ratio.replace(/p$/, ''));
        if (byTier.has(tier)) continue;
        ratioCandidates.push({
          role: 'ratio', label: `${tier}P`, tier, ratio, ratioValue: ratio,
          uri, width: 0, height: 0, declaredWidth: 0, declaredHeight: 0,
          size: 0, codec: 'H.264', gearName: `ratio:${ratio}`, note: `play-api ratio=${ratio}`,
        });
      }
    }
    // 音频：详情顶层 music.play_url 是原声 / 配乐的 MP3（或 M4A）直链；备用 strong_beat_url。
    const music = root.music && typeof root.music === 'object' ? root.music : null;
    const audioUrls = [];
    if (music) {
      for (const addr of [music.play_url, music.strong_beat_url]) {
        for (const u of cleanUrlList(addr && addr.url_list)) {
          if (isAllowedMediaUrl(u) && !audioUrls.includes(u)) audioUrls.push(u);
        }
        if (addr && typeof addr.uri === 'string' && /^https?:\/\//i.test(addr.uri) && isAllowedMediaUrl(addr.uri) && !audioUrls.includes(addr.uri)) audioUrls.push(addr.uri);
      }
    }
    const audioCandidates = [];
    if (audioUrls.length) {
      const rawDuration = asNumber(music.duration);
      const durationSec = rawDuration > 0 ? Math.round(rawDuration > 1000 ? rawDuration / 1000 : rawDuration) : 0;
      const isOriginalSound = Boolean(music.is_original_sound || music.is_original);
      audioCandidates.push({
        role: 'audio', kind: 'audio', label: isOriginalSound ? '原声' : '配乐',
        url: audioUrls[0], urls: audioUrls, width: 0, height: 0, declaredWidth: 0, declaredHeight: 0,
        size: 0, codec: 'MP3', extension: 'mp3', gearName: 'music.play_url',
        note: music.title || '音频', durationSec,
      });
    }

    // 详情里的 video.bit_rate_audio[]：与视频档位对应的独立 DASH 音轨（音频 MP4/AAC），通常有多个音质档。
    const bitRateAudio = Array.isArray(video.bit_rate_audio) ? video.bit_rate_audio : [];
    for (let index = 0; index < bitRateAudio.length; index++) {
      const track = bitRateAudio[index];
      if (!track || typeof track !== 'object') continue;
      const meta = track.audio_meta && typeof track.audio_meta === 'object' ? track.audio_meta : {};
      const urlList = meta.url_list;
      const urls = [];
      const pushUrl = value => { if (typeof value === 'string' && isAllowedMediaUrl(value) && !urls.includes(value)) urls.push(value); };
      if (Array.isArray(urlList)) {
        for (const item of urlList) pushUrl(typeof item === 'string' ? item : (item && item.url));
      } else if (urlList && typeof urlList === 'object') {
        for (const key of ['main_url', 'backup_url', 'fallback_url']) pushUrl(urlList[key]);
      }
      if (!urls.length) continue;
      let sub = {};
      try { sub = typeof meta.sub_info === 'string' ? JSON.parse(meta.sub_info) : (meta.sub_info || {}); } catch { sub = {}; }
      const bitrate = asNumber(meta.bitrate);
      const target = asNumber(sub.audio_bitrate_target);
      const kbps = bitrate ? Math.round(bitrate / 1000) : (target || 0);
      const quality = String(meta.quality || track.audio_quality || '');
      extraAudioCandidates.push({
        role: 'audio', kind: 'audio',
        label: kbps ? `音频 ${kbps}kbps` : `音频 ${index + 1}`,
        url: urls[0], urls, width: 0, height: 0, declaredWidth: 0, declaredHeight: 0,
        size: asNumber(meta.size), codec: 'AAC', extension: 'm4a',
        gearName: `AAC 音轨${kbps ? ` · ${kbps} kbps` : ''}`,
        note: quality || 'video.bit_rate_audio', durationSec: 0,
      });
    }

    // 多个音频候选时保证 label 唯一（同名时追加序号）
    const seenAudioLabels = new Set();
    const allAudioCandidates = [...audioCandidates, ...extraAudioCandidates];
    for (const item of allAudioCandidates) {
      let label = item.label;
      let suffix = 2;
      while (seenAudioLabels.has(label)) label = `${item.label} (${suffix++})`;
      seenAudioLabels.add(label);
      item.label = label;
    }

    work.video = {
      uri, declaredWidth, declaredHeight, isH265: originalCodec === 'H.265', bitRateCount: bitRates.length,
      bitRateAudioCount: bitRateAudio.length,
      candidates: [
        ...candidates,
        ...[...byTier.values()].sort((a, b) => (b.tier || 0) - (a.tier || 0)).slice(0, 4),
        ...ratioCandidates,
        ...allAudioCandidates,
      ],
    };
    return work;
  }

  // ---------- 网络探测 ----------
  function request(url, { headers = {}, signal, timeoutMs = 20000 } = {}) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    return fetch(url, { headers, redirect: 'follow', signal: combined, credentials: 'omit' });
  }

  function parseSize(response) {
    const range = String(response.headers.get('content-range') || '').match(/^bytes\s+\d+-\d+\/(\d+)$/i);
    const value = range ? range[1] : (response.status === 200 ? response.headers.get('content-length') : '');
    const size = Number(value);
    return Number.isSafeInteger(size) && size > 0 ? size : 0;
  }

  async function probeRange(url, { signal } = {}) {
    if (!isAllowedMediaUrl(url)) throw new Error('地址不属于允许的媒体 CDN');
    const response = await request(url, { headers: { Range: 'bytes=0-0', Accept: '*/*' }, signal });
    const status = response.status;
    const finalUrl = response.url || url;
    const contentType = response.headers.get('content-type') || '';
    const size = parseSize(response);
    response.body?.cancel?.().catch?.(() => {});
    if (![200, 206].includes(status)) throw new Error(`服务器返回 HTTP ${status}`);
    if (/^(?:text\/|application\/(?:json|javascript|xml|xhtml))/i.test(contentType)) {
      throw new Error(`返回了非视频内容（${contentType.split(';')[0] || '未知类型'}）`);
    }
    if (!isAllowedMediaUrl(finalUrl)) throw new Error('重定向后的地址不属于允许的媒体 CDN');
    if (!size) throw new Error('响应头里没有可用的文件大小');
    return { url: finalUrl, size, contentType, status };
  }

  async function readJsonLimited(response, limit = 262144) {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > limit) throw new Error('JSON 响应过大');
        chunks.push(value);
      }
    } finally { reader.cancel().catch(() => {}); }
    const data = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    return JSON.parse(new TextDecoder().decode(data));
  }

  async function probePlayRatioOnce(uri, ratio, signal) {
    const endpoint = `https://aweme.snssdk.com/aweme/v1/play/?video_id=${encodeURIComponent(uri)}&ratio=${ratio}&line=0&aid=6383`;
    const response = await request(endpoint, { headers: { Accept: '*/*', Range: 'bytes=0-0' }, signal });
    const status = response.status;
    const finalUrl = response.url;
    const contentType = response.headers.get('content-type') || '';

    if ([200, 206].includes(status) && isAllowedMediaUrl(finalUrl) && /^video\//i.test(contentType)) {
      const size = parseSize(response);
      response.body?.cancel?.().catch?.(() => {});
      if (!size) throw new Error('播放接口重定向后的响应没有文件大小');
      return { url: finalUrl, size, contentType, status };
    }
    if (status === 200 && /json/i.test(contentType)) {
      const json = await readJsonLimited(response);
      if (json && json.status_code === 0) {
        const list = (json.play_addr && json.play_addr.url_list) || [];
        for (const candidate of list) {
          if (!isAllowedMediaUrl(candidate)) continue;
          try { return await probeRange(candidate, { signal }); } catch { /* 试下一个节点 */ }
        }
      }
      throw new Error(`播放接口 ${ratio} 返回 JSON 但没有可用视频地址（status_code=${json && json.status_code}）`);
    }
    response.body?.cancel?.().catch?.(() => {});
    throw new Error(`播放接口 ${ratio} 未返回视频（HTTP ${status}${contentType ? `，${contentType.split(';')[0]}` : ''}）`);
  }

  // ---------- MP4/MOV tkhd ----------
  function mp4Info(input) {
    const buffer = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (buffer.byteLength < 16) return { dimensions: null, nextOffset: null };
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const text = offset => String.fromCharCode(buffer[offset], buffer[offset + 1], buffer[offset + 2], buffer[offset + 3]);
    let best = null;
    let nextOffset = null;
    const scan = (start, end, depth) => {
      for (let offset = start; offset + 8 <= end;) {
        const type = text(offset + 4);
        let size = view.getUint32(offset);
        let head = 8;
        if (size === 1) {
          if (offset + 16 > end) break;
          size = Number(view.getBigUint64(offset + 8));
          head = 16;
        }
        if (size === 0) size = end - offset;
        if (!Number.isSafeInteger(size) || size < head) break;
        if (offset + size > end) {
          if (depth === 0 && type === 'mdat') nextOffset = offset + size;
          else if (['moov', 'trak'].includes(type) && depth < 3) scan(offset + head, end, depth + 1);
          break;
        }
        if (type === 'tkhd' && size >= head + 84) {
          let width = Math.round(view.getUint32(offset + size - 8) / 65536);
          let height = Math.round(view.getUint32(offset + size - 4) / 65536);
          const matrix = offset + size - 44;
          if (view.getInt32(matrix) === 0 && view.getInt32(matrix + 16) === 0 && view.getInt32(matrix + 4) !== 0) {
            [width, height] = [height, width];
          }
          if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) best = { width, height };
        } else if (['moov', 'trak'].includes(type) && depth < 3) {
          scan(offset + head, offset + size, depth + 1);
        }
        offset += size;
      }
    };
    scan(0, buffer.byteLength, 0);
    return { dimensions: best, nextOffset };
  }

  async function fetchRangeBuffer(url, range, limit, signal) {
    const response = await request(url, { headers: { Range: range, Accept: '*/*' }, signal, timeoutMs: 30000 });
    if (response.status !== 206) {
      response.body?.cancel?.().catch?.(() => {});
      return { status: response.status, buffer: null };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > limit) { await reader.cancel().catch(() => {}); return { status: 206, buffer: null, tooLarge: true }; }
        chunks.push(value);
      }
    } catch (error) {
      reader.cancel().catch(() => {});
      throw error;
    }
    const buffer = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.length; }
    return { status: 206, buffer };
  }

  async function dimensions(url, size, { signal } = {}) {
    if (!isAllowedMediaUrl(url)) return null;
    const first = await fetchRangeBuffer(url, 'bytes=0-262143', 262145, signal);
    if (first.status !== 206 || !first.buffer) return null;
    const info = mp4Info(first.buffer);
    if (info.dimensions) return info.dimensions;
    if (info.nextOffset && size && info.nextOffset < size) {
      const end = Math.min(size - 1, info.nextOffset + 262143);
      const tail = await fetchRangeBuffer(url, `bytes=${info.nextOffset}-${end}`, 262145, signal);
      if (tail.status === 206 && tail.buffer) return mp4Info(tail.buffer).dimensions;
    }
    return null;
  }

  async function probeOriginal(uri, { signal } = {}) {
    try {
      return await probePlayRatioOnce(uri, 'default', signal);
    } catch (firstError) {
      // 有些环境 range 重定向会被剥掉，退回试一次不带 Range 的 HEAD 语义 GET（只读头后立即取消）。
      const endpoint = `https://aweme.snssdk.com/aweme/v1/play/?video_id=${encodeURIComponent(uri)}&ratio=default&line=0&aid=6383`;
      try {
        const response = await request(endpoint, { headers: { Accept: '*/*' }, signal });
        const size = parseSize(response);
        const type = response.headers.get('content-type') || '';
        response.body?.cancel?.().catch?.(() => {});
        if ([200, 206].includes(response.status) && isAllowedMediaUrl(response.url) && /^video\//i.test(type) && size) {
          return { url: response.url, size, contentType: type, status: response.status };
        }
      } catch { /* 使用原始错误 */ }
      throw firstError;
    }
  }

  async function probeCandidates(work, { signal } = {}) {
    if (!work || !work.video || !work.video.candidates || !work.video.candidates.length) throw new Error('作品里没有可探测的视频档位');
    const errors = [];
    const rows = [];
    const seen = new Map();
    for (const candidate of work.video.candidates) {
      let resolved;
      try {
        if (candidate.role === 'original') resolved = await probeOriginal(candidate.uri, { signal });
        else if (candidate.role === 'ratio') resolved = await probePlayRatioOnce(candidate.uri, candidate.ratioValue || String(candidate.tier) + 'p', signal);
        else if (candidate.role === 'audio' && Array.isArray(candidate.urls) && candidate.urls.length > 1) {
          let lastAudioError = null;
          for (const candidateUrl of candidate.urls) {
            try { resolved = await probeRange(candidateUrl, { signal }); lastAudioError = null; break; }
            catch (error) { lastAudioError = error; }
          }
          if (!resolved) throw lastAudioError || new Error('音频地址均不可用');
        } else resolved = await probeRange(candidate.url, { signal });
      } catch (error) {
        errors.push(`${candidate.label}：${error.message}`);
        continue;
      }
      const isAudio = candidate.role === 'audio' || candidate.kind === 'audio';
      let dims = null;
      if (!isAudio) {
        try { dims = await dimensions(resolved.url, resolved.size, { signal }); } catch { /* 用标称尺寸 */ }
      }
      const width = isAudio ? 0 : ((dims && dims.width) || candidate.declaredWidth || candidate.width || 0);
      const height = isAudio ? 0 : ((dims && dims.height) || candidate.declaredHeight || candidate.height || 0);
      const row = {
        role: candidate.role === 'ratio' ? 'tier' : candidate.role,
        kind: isAudio ? 'audio' : 'video',
        label: candidate.label, gearName: candidate.gearName || '', ratio: candidate.ratio || candidate.ratioValue || '',
        url: resolved.url, size: resolved.size || candidate.size || 0,
        width, height, measured: Boolean(dims),
        declaredWidth: candidate.declaredWidth || 0, declaredHeight: candidate.declaredHeight || 0,
        codec: candidate.codec || '', contentType: resolved.contentType || '',
        extension: isAudio ? audioExtension(resolved.contentType, candidate.extension) : (/quicktime/i.test(resolved.contentType || '') ? 'mov' : 'mp4'),
        durationSec: candidate.durationSec || 0,
        note: candidate.note || candidate.gearName || '',
      };
      if (isAudio) {
        const type = String(resolved.contentType || '').toLowerCase();
        if (/mpeg|mp3/.test(type)) row.codec = 'MP3';
        else if (/mp4|m4a/.test(type)) row.codec = 'AAC';
        else if (/wav/.test(type)) row.codec = 'WAV';
        else if (/ogg/.test(type)) row.codec = 'OGG';
        else if (/aac/.test(type)) row.codec = 'AAC';
        else if (/flac/.test(type)) row.codec = 'FLAC';
      }
      const key = mediaKey(row.url);
      const existing = seen.get(key);
      if (existing) {
        if (!existing.size) existing.size = row.size;
        if (!existing.width || !existing.height) { existing.width = row.width; existing.height = row.height; }
        if (!existing.codec) existing.codec = row.codec;
        continue;
      }
      seen.set(key, row);
      rows.push(row);
    }
    if (!work.video.candidates.some(candidate => candidate.role === 'audio')) {
      errors.push('音频：该作品详情没有提供独立的原声/配乐文件（music.play_url 为空），原声只包含在视频音轨中，暂不支持单独提取。');
    }
    rows.sort((a, b) => Number(b.role === 'original') - Number(a.role === 'original')
      || Number(a.role === 'audio') - Number(b.role === 'audio')
      || (b.width * b.height) - (a.width * a.height) || b.size - a.size);
    rows.forEach((row, index) => { row.index = index + 1; });
    return { rows, errors };
  }

  // ---------- 图集 / 图文探测 ----------
  function imageExtension(contentType, fallbackUrl = '') {
    const type = String(contentType || '').toLowerCase();
    if (/jpeg|jpg/.test(type)) return 'jpg';
    if (/png/.test(type)) return 'png';
    if (/webp/.test(type)) return 'webp';
    if (/gif/.test(type)) return 'gif';
    if (/avif/.test(type)) return 'avif';
    if (/hei[cf]/.test(type)) return 'heic';
    return imageExtensionFromUrl(fallbackUrl) || 'jpg';
  }

  async function probeAlbum(work, { signal } = {}) {
    if (!work || !Array.isArray(work.images) || !work.images.length) throw new Error('作品里没有可探测的图集图片');
    const errors = [];
    const results = new Array(work.images.length).fill(null);
    let cursor = 0;
    async function worker() {
      while (true) {
        const slot = cursor++;
        if (slot >= work.images.length) return;
        const image = work.images[slot];
        const urls = Array.isArray(image.urls) && image.urls.length ? image.urls : [image.url].filter(Boolean);
        let resolved = null;
        let lastError = null;
        for (const url of urls) {
          try { resolved = await probeRange(url, { signal }); lastError = null; break; }
          catch (error) { lastError = error; }
        }
        if (!resolved) {
          errors.push(`图片 ${image.index}：${lastError ? lastError.message : '没有可用地址'}`);
          continue;
        }
        let liveVideo = null;
        if (image.liveUrl) {
          try {
            const live = await probeRange(image.liveUrl, { signal });
            const liveExt = /quicktime/i.test(live.contentType || '') ? 'mov' : (/webm/i.test(live.contentType || '') ? 'webm' : 'mp4');
            liveVideo = { url: live.url, size: live.size, contentType: live.contentType || '', extension: liveExt };
          } catch (error) {
            errors.push(`实况 ${image.index}：${error.message}`);
          }
        }
        results[slot] = {
          index: image.index, kind: 'image', role: 'image',
          label: `图片 ${String(image.index).padStart(3, '0')}`,
          width: image.width || 0, height: image.height || 0,
          url: resolved.url, size: resolved.size,
          contentType: resolved.contentType || '',
          extension: imageExtension(resolved.contentType, resolved.url || image.url),
          live: Boolean(liveVideo), liveVideo,
        };
      }
    }
    const concurrency = Math.min(4, work.images.length);
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    const rows = results.filter(Boolean);
    return { rows, errors };
  }

  function publicImageRow(row) {
    const live = row.liveVideo || null;
    return {
      index: row.index, label: row.label,
      width: row.width, height: row.height,
      size: row.size, sizeText: humanSize(row.size),
      contentType: row.contentType || '', extension: row.extension || 'jpg',
      url: row.url, live: Boolean(live),
      liveVideo: live ? {
        url: live.url, size: live.size, sizeText: humanSize(live.size),
        contentType: live.contentType || '', extension: live.extension || 'mp4',
      } : null,
    };
  }

  function audioExtension(contentType, fallback = 'mp3') {
    const type = String(contentType || '').toLowerCase();
    if (/mpeg|mp3/.test(type)) return 'mp3';
    if (/mp4|x-m4a|m4a/.test(type)) return 'm4a';
    if (/wav/.test(type)) return 'wav';
    if (/ogg/.test(type)) return 'ogg';
    if (/aac/.test(type)) return 'aac';
    if (/flac/.test(type)) return 'flac';
    return fallback || 'mp3';
  }

  function publicRow(row) {
    return {
      index: row.index, label: row.label, role: row.role, kind: row.kind || 'video',
      width: row.width, height: row.height, measured: row.measured,
      size: row.size, sizeText: humanSize(row.size), codec: row.codec,
      gearName: row.gearName, ratio: row.ratio, extension: row.extension || 'mp4',
      durationSec: row.durationSec || 0,
      url: row.url,
    };
  }

  // ---------- 文件名 ----------
  const encoder = new TextEncoder();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  function cleanFilenamePart(value) {
    return String(value || '').normalize('NFC')
      .replace(/[\\/:*?"<>|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|\p{Surrogate}/gu, ' ')
      .replace(/\s+/g, ' ').trim().replace(/^[ ._-]+|[ ._-]+$/g, '');
  }

  function clipFilename(value, maxUnits, maxBytes) {
    let result = '';
    let bytes = 0;
    for (const { segment } of segmenter.segment(String(value || ''))) {
      const size = encoder.encode(segment).length;
      if (result.length + segment.length > maxUnits || bytes + size > maxBytes) break;
      result += segment;
      bytes += size;
    }
    return result.replace(/[ .]+$/g, '');
  }

  function cleanTitle(value) {
    return cleanFilenamePart(String(value || '')
      .replace(/[\s.…．·]*版本过低[，,]?\s*升级后可展示全部信息\s*$/u, '')
      .replace(/#[^\s#]+/g, ' ')
      .replace(/[@#]/g, ' ')
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
      .replace(/[“”‘’"]/g, ''))
      .replace(/[，。！？、；：,.!?;:]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function baseName(work, fallback) {
    const author = clipFilename(cleanFilenamePart(work && work.author), 16, 48).replace(/[ ._-]+$/g, '');
    const title = clipFilename(cleanTitle(work && (work.desc || work.title)), 36, 90);
    let base = author && title ? `${author} - ${title}` : title || author || fallback;
    base = base.replace(/^[ ._-]+|[ ._-]+$/g, '');
    if (/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(base)) base = `_${base}`;
    return base;
  }

  function makeFileName(work, row) {
    const isAudio = row.kind === 'audio' || row.role === 'audio';
    const label = cleanFilenamePart(row.label || (isAudio ? '原声' : '视频')).replace(/\s+/g, ' ') || (isAudio ? '原声' : '视频');
    const extension = isAudio
      ? (/^(?:mp3|m4a|m4v|wav|ogg|aac|flac)$/i.test(row.extension || '') ? row.extension.toLowerCase() : audioExtension(row.contentType, 'mp3'))
      : (/^(?:mp4|mov|webm|m4v)$/i.test(row.extension || '') ? row.extension.toLowerCase() : 'mp4');
    // 干净稳定的命名：`作者 - 标题 - 档位.扩展名`（如 `沐 枫 - 手牵手一起走在幸福的大街 - 原画.mp4`）
    const suffix = ` - ${label}.${extension}`;
    const suffixBytes = encoder.encode(suffix).length;
    const fallback = `douyin_${(work && work.awemeId) || 'video'}`;
    const base = clipFilename(baseName(work, fallback), Math.max(1, 100 - suffix.length), Math.max(1, 160 - suffixBytes)) || fallback;
    return base + suffix;
  }

  function makeAlbumBase(work, suffix, fallback) {
    const suffixBytes = encoder.encode(suffix).length;
    const base = clipFilename(baseName(work, fallback), Math.max(1, 100 - suffix.length), Math.max(1, 160 - suffixBytes)) || fallback;
    return base + suffix;
  }

  function makeAlbumImageName(work, index, extension = 'jpg') {
    let ext = String(extension || 'jpg').toLowerCase();
    if (ext === 'jpeg') ext = 'jpg';
    if (!/^(?:jpg|png|webp|gif|avif|heic|heif)$/.test(ext)) ext = 'jpg';
    const number = String(index).padStart(3, '0');
    const fallback = `douyin_${(work && work.awemeId) || 'album'}`;
    return makeAlbumBase(work, ` - 图片${number}.${ext}`, fallback);
  }

  function makeAlbumLiveName(work, index, extension = 'mp4') {
    const ext = /^(?:mp4|mov|webm)$/i.test(extension || '') ? extension.toLowerCase() : 'mp4';
    const number = String(index).padStart(3, '0');
    const fallback = `douyin_${(work && work.awemeId) || 'album'}`;
    return makeAlbumBase(work, ` - 实况${number}.${ext}`, fallback);
  }

  function makeAlbumZipName(work) {
    const fallback = `douyin_${(work && work.awemeId) || 'album'}`;
    return makeAlbumBase(work, ' - 图集.zip', fallback);
  }

  // ---------- Store ZIP（不压缩，UTF-8 文件名）----------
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

  function buildZip(entries) {
    if (!Array.isArray(entries) || !entries.length) throw new Error('没有可打包的文件');
    if (entries.length > 0xFFFF) throw new Error('文件数量超过 ZIP 上限（65535），无法打包');
    const textEncoder = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((Math.max(0, now.getFullYear() - 1980) & 0x7F) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const chunks = [];
    const central = [];
    let offset = 0;
    let centralSize = 0;
    const push = bytes => { chunks.push(bytes); offset += bytes.length; };
    for (const entry of entries) {
      const name = textEncoder.encode(String(entry.name || ''));
      if (!name.length || name.length > 0xFFFF) throw new Error('文件名无效或过长，无法打包');
      const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
      const size = data.length;
      if (size >= 0xFFFFFFFF) throw new Error('单个文件超过 4 GiB，无法打包');
      const crc = crc32(data);
      const headerOffset = offset;
      const local = new Uint8Array(30 + name.length);
      const view = new DataView(local.buffer);
      view.setUint32(0, 0x04034B50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 0x0800, true);
      view.setUint16(10, dosTime, true);
      view.setUint16(12, dosDate, true);
      view.setUint32(14, crc, true);
      view.setUint32(18, size, true);
      view.setUint32(22, size, true);
      view.setUint16(26, name.length, true);
      local.set(name, 30);
      push(local); push(data);
      if (offset >= 0xFFFFFFFF) throw new Error('总大小超过 ZIP 上限（4 GiB），无法打包');
      const directory = new Uint8Array(46 + name.length);
      const dir = new DataView(directory.buffer);
      dir.setUint32(0, 0x02014B50, true);
      dir.setUint16(4, 20, true);
      dir.setUint16(6, 20, true);
      dir.setUint16(8, 0x0800, true);
      dir.setUint16(12, dosTime, true);
      dir.setUint16(14, dosDate, true);
      dir.setUint32(16, crc, true);
      dir.setUint32(20, size, true);
      dir.setUint32(24, size, true);
      dir.setUint16(28, name.length, true);
      dir.setUint32(42, headerOffset, true);
      directory.set(name, 46);
      central.push(directory);
      centralSize += directory.length;
    }
    const centralOffset = offset;
    for (const record of central) push(record);
    const end = new Uint8Array(22);
    const footer = new DataView(end.buffer);
    footer.setUint32(0, 0x06054B50, true);
    footer.setUint16(8, entries.length, true);
    footer.setUint16(10, entries.length, true);
    footer.setUint32(12, centralSize, true);
    footer.setUint32(16, centralOffset, true);
    push(end);
    return new Blob(chunks, { type: 'application/zip' });
  }

  global.DouyinCore = {
    UA, REFERER, CDN_SUFFIXES, DNR_REQUEST_DOMAINS, RATIOS,
    humanSize, asNumber, isAllowedMediaUrl, mediaKey,
    resolveInput, extractUrl, extractAwemeIdFromUrl,
    parseWork, probeRange, probeOriginal, probePlayRatioOnce, probeCandidates,
    probeAlbum, publicImageRow, imageExtension, imageExtensionFromUrl,
    dimensions, mp4Info, fetchRangeBuffer, parseSize,
    publicRow, cleanFilenamePart, clipFilename, baseName, makeFileName,
    makeAlbumImageName, makeAlbumLiveName, makeAlbumZipName,
    crc32, buildZip,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
