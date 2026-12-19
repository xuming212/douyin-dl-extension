'use strict';

(function () {
  const Core = globalThis.DouyinCore;
  const $ = id => document.getElementById(id);

  let currentWork = null;
  let currentRows = [];
  let currentImages = [];
  let currentProbeId = '';
  let selectedIndex = null;
  let probing = false;
  let downloading = false;
  let cancelling = false;
  let probeTimer = null;
  let pollTimer = null;
  let activeDownloadId = null;
  let fetchController = null;
  let currentWritable = null;
  let currentFileHandle = null;
  let currentObjectUrl = '';
  let currentDownload = null;
  let downloadLabel = '';
  let downloadStartedAt = 0;
  let albumBusy = false;
  let albumZipController = null;
  let albumCancelRequested = false;
  let albumObjectUrls = [];
  let extractFile = null;
  let extractInfo = null;
  let extractSelectedTrackId = null;
  let extractBusy = false;
  let extractDownloadId = null;
  let currentRowAudio = new Map();
  let audioInspectGeneration = 0;
  let rowAudioInspectionDone = false;
  let bestAudioRowIndex = null;

  function humanSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KiB', 'MiB', 'GiB'];
    let value = bytes, index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
    return `${value.toFixed(index >= 2 ? 2 : (index ? 1 : 0))} ${units[index]}`;
  }

  function formatDuration(ms) {
    if (!ms) return '';
    const total = Math.round(ms / 1000);
    const m = Math.floor(total / 60), s = total % 60;
    return `${m ? `${m} 分 ` : ''}${s} 秒`;
  }

  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, response => {
          const error = chrome.runtime.lastError;
          if (error) { reject(new Error(error.message || String(error))); return; }
          resolve(response);
        });
      } catch (error) { reject(error); }
    });
  }

  function downloadsCall(method, arg) {
    return new Promise((resolve, reject) => {
      try {
        const callback = result => {
          const error = chrome.runtime.lastError;
          if (error) { reject(new Error(error.message || String(error))); return; }
          resolve(result);
        };
        if (arg === undefined) chrome.downloads[method](callback);
        else chrome.downloads[method](arg, callback);
      } catch (error) { reject(error); }
    });
  }

  function showAlert(message) {
    const el = $('alert');
    el.textContent = message || '';
    el.classList.toggle('show', Boolean(message));
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* 退回 execCommand */ }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      area.style.top = '0';
      document.body.appendChild(area);
      area.focus();
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch { return false; }
  }

  async function copyDirectLink(row, button) {
    if (!row || !row.url) { showAlert('直链不可用，请重新解析作品。'); return; }
    const ok = await copyText(row.url);
    if (!ok) { showAlert('复制失败：浏览器没有授予剪贴板写入权限。'); return; }
    showAlert('');
    button.textContent = '已复制 ✓';
    button.classList.add('copied');
    clearTimeout(button._copyTimer);
    button._copyTimer = setTimeout(() => {
      button.textContent = '复制直链';
      button.classList.remove('copied');
    }, 1500);
  }

  function setConn(ok, text) {
    const el = $('conn');
    el.classList.toggle('ok', ok);
    el.classList.toggle('down', !ok);
    el.querySelector('span').textContent = text;
  }

  function setProbeBusy(value) {
    probing = value;
    const btn = $('btnProbe');
    btn.disabled = value || downloading;
    btn.classList.toggle('loading', value);
    $('probeText').textContent = value ? '解析中…' : '解析并探测';
    if (value) {
      const steps = ['正在解析输入…', '正在打开官方播放页…', '正在读取作品详情…', '正在探测原画与网页档位…', '正在校验真实分辨率与大小…'];
      let step = 0;
      $('probeHint').textContent = steps[0];
      probeTimer = setInterval(() => {
        step = Math.min(step + 1, steps.length - 1);
        if (probing) $('probeHint').textContent = steps[step];
      }, 1100);
    } else {
      if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
      $('probeHint').textContent = 'Enter 快速解析，Shift+Enter 换行';
    }
    updateAlbumZipButton();
    updateAudioActionButtons();
    updateBestAudioButton();
  }

  function updateAlbumZipButton() {
    const btn = $('btnDownloadZip');
    if (!btn) return;
    btn.disabled = albumBusy || downloading || probing || !currentImages.length;
    btn.textContent = albumBusy ? '正在打包…' : '下载全部为 ZIP';
  }

  function setDownloading(value) {
    downloading = value;
    $('btnProbe').disabled = value || probing;
    updateDownloadButton();
    updateAlbumZipButton();
    updateAudioActionButtons();
    updateBestAudioButton();
  }

  function updateDownloadButton() {
    const row = currentRows.find(item => item.index === selectedIndex);
    const btn = $('btnDownload');
    if (!row) { btn.textContent = '下载选中档位'; btn.disabled = true; return; }
    btn.textContent = `下载${row.label}（${row.sizeText}）`;
    btn.disabled = downloading || probing;
  }

  function renderWork(work) {
    $('workAuthor').textContent = '@' + (work.author || '未知作者');
    $('workTitle').textContent = work.title || work.desc || '（无标题）';
    let meta = `作品 ID：${work.awemeId}`;
    if (work.durationMs) meta += ` · 时长：${formatDuration(work.durationMs)}`;
    if (work.kind === 'album' && work.imageCount) meta += ` · 图集：${work.imageCount} 张`;
    $('workMeta').textContent = meta;
  }

  function selectRow(index) {
    selectedIndex = index;
    for (const tr of $('qualityBody').children) {
      tr.classList.toggle('selected', Number(tr.dataset.index) === index);
    }
    updateDownloadButton();
  }

  function pickBestAudioTrack(info) {
    const tracks = Array.isArray(info && info.tracks) ? info.tracks : [];
    const supported = tracks.filter(track => track.supported);
    if (supported.length) {
      return supported.slice().sort((a, b) => (b.bitrateKbps || 0) - (a.bitrateKbps || 0) || (b.audioBytes || 0) - (a.audioBytes || 0))[0];
    }
    return tracks[0] || null;
  }

  function updateAudioActionButtons() {
    for (const btn of $('qualityBody').querySelectorAll('.audio-only-btn')) {
      const index = Number(btn.dataset.index);
      const state = currentRowAudio.get(index);
      if (!state || state.status === 'loading') { btn.disabled = true; continue; }
      if (state.status === 'error') { btn.disabled = downloading || probing; continue; }
      btn.disabled = downloading || probing || !state.track || !state.track.supported;
    }
  }

  function updateBestAudioButton() {
    const btn = $('btnBestAudio');
    if (!btn) return;
    if (!rowAudioInspectionDone) {
      btn.disabled = true;
      btn.textContent = '等待音轨探测…';
      btn.title = '正在探测各档位内嵌音轨参数…';
      return;
    }
    const row = currentRows.find(item => item.index === bestAudioRowIndex);
    const state = row ? currentRowAudio.get(row.index) : null;
    if (!row || !state || state.status !== 'ok' || !state.track || !state.track.supported) {
      btn.disabled = true;
      btn.textContent = '无可用内嵌音轨';
      btn.title = '所有视频档位的音轨都不可用或当前版本不支持';
      return;
    }
    btn.textContent = `仅存最佳音轨（${row.label} · ${state.track.codecLabel} ${state.track.bitrateKbps}k）`;
    btn.disabled = downloading || probing;
    btn.title = `会先下载 ${row.label} 视频（${row.sizeText || humanSize(row.size)}）到内存，只保存内嵌音轨 ${state.track.outputExtension.toUpperCase()}，不保存视频；多个档位音轨码率并列最高时，优先选视频体积更小的档位`;
  }

  function startBestAudio() {
    if (bestAudioRowIndex === null || downloading || probing) return;
    const row = currentRows.find(item => item.index === bestAudioRowIndex);
    if (!row) return;
    const radio = $('qualityBody').querySelector(`tr[data-index="${row.index}"] input[name="quality"]`);
    if (radio) radio.checked = true;
    selectRow(row.index);
    startDownload({ audioOnly: true });
  }

  function updateAudioRowCell(index) {
    const state = currentRowAudio.get(index);
    const cell = $('qualityBody').querySelector(`.audio-sub[data-index="${index}"]`);
    const btn = $('qualityBody').querySelector(`.audio-only-btn[data-index="${index}"]`);
    if (!cell) return;
    cell.classList.remove('best');
    if (!state || state.status === 'loading') {
      cell.textContent = '音轨探测中…';
      cell.title = '正在通过 Range 只读取 moov 探测内嵌音轨…';
      if (btn) { btn.disabled = true; btn.title = '正在探测内嵌音轨参数…'; }
      return;
    }
    if (state.status === 'error') {
      cell.textContent = '音轨参数未取到';
      cell.title = `内嵌音轨探测失败：${state.error}`;
      if (btn) {
        btn.disabled = downloading || probing;
        btn.title = `参数探测失败（${state.error}）；仍可尝试下载该档位并提取内嵌音轨`;
      }
      return;
    }
    const track = state.track;
    if (!track) {
      cell.textContent = '无音轨';
      cell.title = '该档位没有找到音轨';
      if (btn) { btn.disabled = true; btn.title = '该档位没有音轨'; }
      return;
    }
    cell.textContent = `${track.codecLabel} ${track.bitrateKbps}k · ${humanSize(track.audioBytes)}`;
    cell.title = `内嵌音轨：${track.codecLabel} · ${track.sampleRate} Hz · ${track.channels} 声道 · ${formatSeconds(track.durationSec)} · ${humanSize(track.audioBytes)}（${track.audioBytes} 字节）· 远程只读 moov：${state.requests} 次请求 / ${humanSize(state.bytesRead)}`;
    if (btn) {
      btn.dataset.trackId = String(track.id);
      btn.title = track.supported
        ? `仅保存该档位内嵌音轨（${track.codecLabel} ${track.bitrateKbps}kbps，${track.outputExtension.toUpperCase()}）；会先下载该档位视频到内存提取，不保存视频文件`
        : (track.note || '当前版本不支持该音轨编码');
    }
    updateAudioActionButtons();
  }

  async function inspectRowAudio(row, generation) {
    try {
      const info = await DouyinAudioExtract.inspectMp4FromUrl(row.url);
      if (generation !== audioInspectGeneration) return;
      const track = pickBestAudioTrack(info);
      currentRowAudio.set(row.index, { status: 'ok', info, track, requests: info.requests || 0, bytesRead: info.bytesRead || 0 });
    } catch (error) {
      if (generation !== audioInspectGeneration) return;
      currentRowAudio.set(row.index, { status: 'error', error: error && error.message ? error.message : String(error) });
    }
    updateAudioRowCell(row.index);
  }

  async function startRowAudioInspection(rows, generation) {
    const videos = (rows || []).filter(row => row.kind !== 'audio' && row.role !== 'audio' && row.url);
    let cursor = 0;
    async function worker() {
      while (cursor < videos.length) {
        const row = videos[cursor++];
        if (generation !== audioInspectGeneration) return;
        await inspectRowAudio(row, generation);
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, videos.length) }, () => worker()));
    if (generation !== audioInspectGeneration) return;
    for (const cell of $('qualityBody').querySelectorAll('.audio-sub')) cell.classList.remove('best');
    let maxBitrate = -1;
    for (const state of currentRowAudio.values()) {
      if (state.status !== 'ok' || !state.track || !state.track.supported) continue;
      const bitrate = Number(state.track.bitrateKbps) || 0;
      if (bitrate > maxBitrate) maxBitrate = bitrate;
    }
    const tied = [];
    if (maxBitrate >= 0) {
      for (const [index, state] of currentRowAudio.entries()) {
        if (state.status !== 'ok' || !state.track || !state.track.supported) continue;
        if ((Number(state.track.bitrateKbps) || 0) !== maxBitrate) continue;
        const row = currentRows.find(item => item.index === index);
        if (!row) continue;
        tied.push({ index, row, state });
      }
      // 并列最高：所有并列档位都高亮；快捷按钮选择视频体积更小的档位（体积相同则取靠前行）。
      tied.sort((a, b) => (a.row.size || Number.MAX_SAFE_INTEGER) - (b.row.size || Number.MAX_SAFE_INTEGER) || a.index - b.index);
      bestAudioRowIndex = tied.length ? tied[0].index : null;
      const bestLabel = tied.length ? ` · 该作品实测内嵌音轨码率最高${tied.length > 1 ? `（并列 ${tied.length} 个档位，按实测码率，不代表主观听感）` : '（按实测码率，不代表主观听感）'}` : '';
      for (const item of tied) {
        const cell = $('qualityBody').querySelector(`.audio-sub[data-index="${item.index}"]`);
        if (cell) {
          cell.classList.add('best');
          if (!cell.title.includes('码率最高')) cell.title += bestLabel;
        }
      }
    } else {
      bestAudioRowIndex = null;
    }
    rowAudioInspectionDone = true;
    updateBestAudioButton();
  }

  function makeRowAudioFileName(row, extension) {
    const ext = String(extension || 'm4a').toLowerCase() === 'mp3' ? 'mp3' : 'm4a';
    return Core.makeFileName(currentWork, {
      ...row,
      label: `${row.label || '视频'} - 音轨`,
      kind: 'audio',
      extension: ext,
      contentType: ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4',
    });
  }

  function renderQualities(rows, errors) {
    currentRows = rows || [];
    const generation = ++audioInspectGeneration;
    currentRowAudio = new Map();
    rowAudioInspectionDone = false;
    bestAudioRowIndex = null;
    updateBestAudioButton();
    $('qualityBody').textContent = '';
    $('videoArea').hidden = false;
    $('homeHint').hidden = true;
    $('errorsBox').hidden = !(errors && errors.length);
    $('errorsList').textContent = (errors || []).join('\n');
    selectedIndex = null;

    currentRows.forEach((row, index) => {
      const tr = document.createElement('tr');
      tr.dataset.index = String(row.index);
      const tdSelect = document.createElement('td');
      const radio = document.createElement('input');
      radio.type = 'radio'; radio.name = 'quality'; radio.value = String(row.index);
      radio.checked = row.role === 'original' || (selectedIndex === null && index === 0);
      if (radio.checked) selectedIndex = row.index;
      radio.addEventListener('change', () => selectRow(row.index));
      tdSelect.appendChild(radio);

      const tdLabel = document.createElement('td');
      tdLabel.className = 'label';
      tdLabel.appendChild(document.createTextNode(row.label));
      if (row.role === 'original') {
        const pill = document.createElement('span');
        pill.className = 'pill';
        pill.textContent = '推荐';
        tdLabel.appendChild(pill);
      }
      const subnote = document.createElement('span');
      subnote.className = 'subnote';
      if (row.kind === 'audio') {
        subnote.textContent = `${row.gearName || 'music.play_url'}${row.durationSec ? ` · ${row.durationSec} 秒` : ''}`;
      } else {
        subnote.textContent = row.role === 'original' ? 'play-api ratio=default' : (row.gearName || row.ratio || '');
      }
      tdLabel.appendChild(subnote);

      const tdDims = document.createElement('td');
      tdDims.textContent = row.kind === 'audio'
        ? '—'
        : (row.width && row.height ? `${row.width}×${row.height}${row.measured ? '' : '（标称）'}` : '未知');
      const tdSize = document.createElement('td');
      tdSize.textContent = row.sizeText;
      const isAudioRow = row.kind === 'audio' || row.role === 'audio';
      const tdCodec = document.createElement('td');
      tdCodec.className = 'muted';
      tdCodec.appendChild(document.createTextNode(row.codec || '-'));
      if (!isAudioRow) {
        const audioSub = document.createElement('span');
        audioSub.className = 'subnote audio-sub';
        audioSub.dataset.index = String(row.index);
        audioSub.textContent = '音轨探测中…';
        audioSub.title = '正在通过 Range 只读取 moov 探测内嵌音轨…';
        tdCodec.appendChild(audioSub);
      }

      const tdAction = document.createElement('td');
      tdAction.className = 'action';
      const actionWrap = document.createElement('div');
      actionWrap.className = 'row-actions';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'ghost copy-link-btn';
      copyBtn.textContent = '复制直链';
      copyBtn.title = '复制该档位的 CDN 直链（带临时签名，外部下载器需 Referer: https://www.douyin.com/）';
      copyBtn.addEventListener('click', event => {
        event.stopPropagation();
        copyDirectLink(row, copyBtn);
      });
      actionWrap.appendChild(copyBtn);
      if (!isAudioRow) {
        const audioBtn = document.createElement('button');
        audioBtn.type = 'button';
        audioBtn.className = 'ghost audio-only-btn';
        audioBtn.textContent = '仅存音轨';
        audioBtn.dataset.index = String(row.index);
        audioBtn.disabled = true;
        audioBtn.title = '正在探测内嵌音轨参数…';
        audioBtn.addEventListener('click', event => {
          event.stopPropagation();
          if (downloading || probing) return;
          radio.checked = true;
          selectRow(row.index);
          startDownload({ audioOnly: true });
        });
        actionWrap.appendChild(audioBtn);
      }
      tdAction.appendChild(actionWrap);

      tr.append(tdSelect, tdLabel, tdDims, tdSize, tdCodec, tdAction);
      tr.addEventListener('click', event => {
        if (event.target !== radio) { radio.checked = true; selectRow(row.index); }
      });
      $('qualityBody').appendChild(tr);
      if (radio.checked) tr.classList.add('selected');
    });
    updateDownloadButton();
    startRowAudioInspection(currentRows, generation).catch(() => {});
  }

  function revokeObjectUrl() {
    if (!currentObjectUrl) return;
    try { URL.revokeObjectURL(currentObjectUrl); } catch { /* 忽略 */ }
    currentObjectUrl = '';
  }

  // 用 a[download] 保存任意 Blob（单张图片 / 实况 / ZIP）。Edge 下只有 anchor 会严格采用我们指定的中文文件名。
  function triggerAnchorDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    albumObjectUrls.push(url);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => {
      const index = albumObjectUrls.indexOf(url);
      if (index >= 0) albumObjectUrls.splice(index, 1);
      try { URL.revokeObjectURL(url); } catch { /* 忽略 */ }
    }, 180000);
    return url;
  }

  function setAlbumBusy(value) {
    albumBusy = value;
    updateAlbumZipButton();
    const cancelBtn = $('btnCancelAlbum');
    if (cancelBtn) { cancelBtn.hidden = !value; cancelBtn.disabled = !value; }
    for (const btn of $('albumGrid').querySelectorAll('button')) btn.disabled = value;
  }

  function resetAlbumUi() {
    if (albumZipController) {
      try { albumZipController.abort(); } catch { /* 忽略 */ }
      albumZipController = null;
    }
    albumCancelRequested = false;
    albumBusy = false;
    $('albumProgress').hidden = true;
    $('albumDone').classList.remove('show');
    $('albumPercent').textContent = '0%';
    $('albumFill').style.width = '0%';
    $('albumLoaded').textContent = '0 B / 0 B';
    $('albumStepName').textContent = '正在准备…';
    const cancelBtn = $('btnCancelAlbum');
    if (cancelBtn) { cancelBtn.hidden = true; cancelBtn.disabled = false; }
    const zipBtn = $('btnDownloadZip');
    if (zipBtn) { zipBtn.disabled = false; zipBtn.textContent = '下载全部为 ZIP'; }
  }

  function setAlbumProgress(loaded, total, stepName) {
    $('albumProgress').hidden = false;
    if (stepName) $('albumStepName').textContent = stepName;
    const percent = total > 0 ? Math.min(100, loaded / total * 100) : 0;
    $('albumPercent').textContent = `${percent.toFixed(1)}%`;
    $('albumFill').style.width = `${percent}%`;
    $('albumLoaded').textContent = `${humanSize(loaded)} / ${total > 0 ? humanSize(total) : '未知'}`;
  }

  function renderAlbum(work, images, errors) {
    currentImages = Array.isArray(images) ? images : [];
    const liveCount = currentImages.filter(image => image.liveVideo).length;
    const grid = $('albumGrid');
    grid.textContent = '';
    $('albumHint').textContent = `共 ${currentImages.length} 张原图${liveCount ? ` · 含 ${liveCount} 张实况` : ''} · 可单张保存或一键打包`;
    $('albumErrorsBox').hidden = !(errors && errors.length);
    $('albumErrorsList').textContent = (errors || []).join('\n');
    resetAlbumUi();
    $('albumArea').hidden = false;
    $('videoArea').hidden = true;

    for (const image of currentImages) {
      const card = document.createElement('div');
      card.className = 'img-card';
      card.dataset.index = String(image.index);

      const thumb = document.createElement('div');
      thumb.className = 'thumb-wrap';
      const img = document.createElement('img');
      img.src = image.url;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = `图片 ${image.index}`;
      img.addEventListener('error', () => card.classList.add('thumb-failed'));
      const indexBadge = document.createElement('span');
      indexBadge.className = 'img-index';
      indexBadge.textContent = String(image.index);
      thumb.append(img, indexBadge);
      if (image.live) {
        const badge = document.createElement('span');
        badge.className = 'live-badge';
        badge.textContent = '实况';
        thumb.appendChild(badge);
      }

      const meta = document.createElement('div');
      meta.className = 'img-meta';
      const dims = document.createElement('div');
      dims.className = 'img-dims';
      const parts = [];
      if (image.width && image.height) parts.push(`${image.width}×${image.height}`);
      parts.push(image.sizeText || humanSize(image.size));
      parts.push(String(image.extension || 'jpg').toUpperCase());
      dims.textContent = parts.join(' · ');

      const actions = document.createElement('div');
      actions.className = 'img-actions';
      const imageBtn = document.createElement('button');
      imageBtn.type = 'button';
      imageBtn.className = 'ghost';
      imageBtn.dataset.action = 'image';
      imageBtn.textContent = '下载图片';
      imageBtn.addEventListener('click', () => downloadAlbumAsset(
        image.url, Core.makeAlbumImageName(currentWork || work, image.index, image.extension), imageBtn, '下载图片', '图片'));
      actions.appendChild(imageBtn);
      if (image.liveVideo && image.liveVideo.url) {
        const liveBtn = document.createElement('button');
        liveBtn.type = 'button';
        liveBtn.className = 'ghost';
        liveBtn.dataset.action = 'live';
        liveBtn.textContent = '下载实况';
        liveBtn.addEventListener('click', () => downloadAlbumAsset(
          image.liveVideo.url, Core.makeAlbumLiveName(currentWork || work, image.index, image.liveVideo.extension), liveBtn, '下载实况', '实况'));
        actions.appendChild(liveBtn);
      }

      meta.append(dims, actions);
      card.append(thumb, meta);
      grid.appendChild(card);
    }
    setAlbumBusy(false);
  }

  async function downloadAlbumAsset(url, fileName, button, idleText, typeLabel) {
    if (!url || albumBusy) return;
    showAlert('');
    const original = idleText || button.textContent;
    button.disabled = true;
    button.textContent = '下载中…';
    try {
      const response = await fetch(url, { credentials: 'omit' });
      if (![200, 206].includes(response.status)) {
        throw new Error(`${typeLabel}服务器返回 HTTP ${response.status}${response.status === 403 ? '（直链可能已失效，请重新解析）' : ''}`);
      }
      const contentType = response.headers.get('content-type') || '';
      if (/^(?:text\/|application\/(?:json|xml|xhtml))/i.test(contentType)) {
        throw new Error(`${typeLabel}地址返回的不是媒体内容，直链可能已失效，请重新解析。`);
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error(`${typeLabel}文件为空，直链可能已失效，请重新解析。`);
      triggerAnchorDownload(blob, fileName);
      button.textContent = '已保存 ✓';
      button.classList.add('saved');
      setTimeout(() => {
        if (!button.isConnected) return;
        button.textContent = original;
        button.classList.remove('saved');
        button.disabled = albumBusy;
      }, 1800);
    } catch (error) {
      button.disabled = albumBusy;
      button.textContent = original;
      showAlert(`${typeLabel}保存失败：${error.message || error}`);
    }
  }

  async function fetchAlbumTaskBytes(task, signal, onBytes) {
    const response = await fetch(task.url, { credentials: 'omit', signal });
    if (![200, 206].includes(response.status)) {
      throw new Error(`HTTP ${response.status}${response.status === 403 ? '（直链可能已失效）' : ''}`);
    }
    const contentType = response.headers.get('content-type') || '';
    if (/^(?:text\/|application\/(?:json|xml|xhtml))/i.test(contentType)) throw new Error('返回了非媒体内容');
    if (!response.body) throw new Error('响应没有内容');
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        if (albumCancelRequested || signal.aborted) throw new DOMException('操作已取消', 'AbortError');
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.length;
        onBytes(value.length);
      }
    } catch (error) {
      reader.cancel().catch(() => {});
      throw error;
    }
    if (!total) throw new Error('文件为空');
    const data = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    return data;
  }

  async function startAlbumZip() {
    if (!currentWork || !currentImages.length || albumBusy || downloading || probing) return;
    showAlert('');
    resetAlbumUi();
    const controller = new AbortController();
    albumZipController = controller;
    albumCancelRequested = false;
    setAlbumBusy(true);
    const work = { ...currentWork, desc: currentWork.desc || currentWork.title || '' };
    const tasks = [];
    for (const image of currentImages) {
      tasks.push({
        url: image.url,
        name: Core.makeAlbumImageName(work, image.index, image.extension),
        size: image.size || 0,
        label: `图片 ${image.index}`,
        kind: 'image',
      });
      if (image.liveVideo && image.liveVideo.url) {
        tasks.push({
          url: image.liveVideo.url,
          name: Core.makeAlbumLiveName(work, image.index, image.liveVideo.extension),
          size: image.liveVideo.size || 0,
          label: `实况 ${image.index}`,
          kind: 'live',
        });
      }
    }
    const totalBytes = tasks.reduce((sum, task) => sum + (task.size || 0), 0);
    const entries = [];
    const failed = [];
    let doneBytes = 0;
    let finished = 0;

    try {
      setAlbumProgress(0, totalBytes, `正在下载 ${tasks[0].label}（1/${tasks.length}）`);
      for (const task of tasks) {
        if (albumCancelRequested) throw new DOMException('操作已取消', 'AbortError');
        setAlbumProgress(doneBytes, totalBytes, `正在下载 ${task.label}（${finished + 1}/${tasks.length}）`);
        try {
          const data = await fetchAlbumTaskBytes(task, controller.signal, delta => {
            setAlbumProgress(doneBytes + delta, totalBytes, `正在下载 ${task.label}（${finished + 1}/${tasks.length}）`);
          });
          if (task.size && data.length !== task.size) {
            throw new Error(`大小不一致（预期 ${humanSize(task.size)}，实际 ${humanSize(data.length)}）`);
          }
          entries.push({ name: task.name, data });
          doneBytes += data.length;
          finished++;
          setAlbumProgress(doneBytes, totalBytes, `正在下载 ${task.label}（${finished}/${tasks.length}）`);
        } catch (error) {
          if (error && error.name === 'AbortError') throw error;
          if (albumCancelRequested) throw new DOMException('操作已取消', 'AbortError');
          failed.push(`${task.label}：${error.message || error}`);
          finished++;
        }
      }
      if (albumCancelRequested) throw new DOMException('操作已取消', 'AbortError');
      if (!entries.length) throw new Error(`所有文件都下载失败：${failed[0] || '未知原因'}`);

      $('albumProgress').hidden = false;
      $('albumStepName').textContent = `正在生成 ZIP（${entries.length} 个文件）…`;
      $('albumPercent').textContent = '100%';
      $('albumFill').style.width = '100%';
      $('albumLoaded').textContent = `${entries.length} 个文件 · ${humanSize(doneBytes)}`;
      await new Promise(resolve => setTimeout(resolve, 0));
      const zipBlob = Core.buildZip(entries);
      if (albumCancelRequested) throw new DOMException('操作已取消', 'AbortError');

      const zipName = Core.makeAlbumZipName(work);
      const previous = await downloadsCall('search', { orderBy: ['-startTime'], limit: 30 }).catch(() => []);
      const previousIds = new Set((previous || []).map(item => item.id));
      triggerAnchorDownload(zipBlob, zipName);
      const item = await waitForNewDownload(previousIds);
      $('albumProgress').hidden = true;
      $('albumDone').classList.add('show');
      $('albumDonePath').textContent = (item && item.filename) || zipName;
      $('albumDoneMeta').textContent = `${entries.length} 个文件 · ${humanSize(doneBytes)}${failed.length ? ` · ${failed.length} 个失败已跳过` : ''}`;
      if (failed.length) showAlert(`打包完成，但有 ${failed.length} 个文件失败：\n${failed.join('\n')}`);
      else showAlert('');
    } catch (error) {
      $('albumProgress').hidden = true;
      if ((error && error.name === 'AbortError') || albumCancelRequested) showAlert('已取消打包下载。');
      else showAlert(`打包失败：${error.message || error}`);
    } finally {
      if (albumZipController === controller) albumZipController = null;
      albumCancelRequested = false;
      setAlbumBusy(false);
    }
  }

  function cancelAlbumZip() {
    if (!albumBusy) return;
    albumCancelRequested = true;
    if (albumZipController) {
      try { albumZipController.abort(); } catch { /* 忽略 */ }
    }
  }

  function resetDownloadUi() {
    clearTimeout(pollTimer); pollTimer = null;
    $('progressBox').hidden = true;
    $('doneBox').classList.remove('show');
    revokeObjectUrl();
  }

  async function probe() {
    const input = $('input').value.trim();
    if (!input) { showAlert('请先粘贴抖音分享文案、链接或作品 ID。'); $('input').focus(); return; }
    if (probing || downloading) return;
    showAlert('');
    resetDownloadUi();
    resetAlbumUi();
    activeDownloadId = null;
    currentDownload = null;
    currentImages = [];
    $('albumArea').hidden = true;
    $('albumGrid').textContent = '';
    setProbeBusy(true);

    try {
      const data = await sendMessage({ type: 'PROBE', input });
      if (!data || !data.ok) throw new Error((data && data.error) || '解析失败，请稍后重试。');
      currentWork = data.work;
      currentProbeId = data.probeId || '';
      currentRows = [];
      renderWork(data.work);
      $('result').hidden = false;
      $('homeHint').hidden = true;
      if (data.kind === 'album') {
        selectedIndex = null;
        renderAlbum(data.work, data.images, data.errors);
      } else {
        $('albumArea').hidden = true;
        $('albumGrid').textContent = '';
        currentImages = [];
        renderQualities(data.qualities, data.errors);
      }
    } catch (error) {
      showAlert(error.message || '解析失败，请稍后重试。');
    } finally {
      setProbeBusy(false);
      updateDownloadButton();
    }
  }

  function pickerTypes(fileName) {
    const ext = String(fileName || '').split('.').pop().toLowerCase();
    const map = {
      mp4: { description: 'MP4 视频', accept: { 'video/mp4': ['.mp4'] } },
      mov: { description: 'QuickTime 视频', accept: { 'video/quicktime': ['.mov'] } },
      m4a: { description: 'M4A 音频', accept: { 'audio/mp4': ['.m4a'] } },
      mp3: { description: 'MP3 音频', accept: { 'audio/mpeg': ['.mp3'] } },
      wav: { description: 'WAV 音频', accept: { 'audio/wav': ['.wav'] } },
      ogg: { description: 'OGG 音频', accept: { 'audio/ogg': ['.ogg'] } },
      aac: { description: 'AAC 音频', accept: { 'audio/aac': ['.aac'] } },
      flac: { description: 'FLAC 音频', accept: { 'audio/flac': ['.flac'] } },
    };
    return map[ext] ? [map[ext]] : undefined;
  }

  // 在点击下载的用户手势内弹出系统保存框，返回 FileSystemFileHandle。
  // AbortError = 用户取消；其他错误（不支持/被策略禁止等）则返回 null，自动回退到内存 Blob + a[download]。
  async function chooseSaveFile(fileName) {
    if (typeof window.showSaveFilePicker !== 'function') return { handle: null, aborted: false };
    const options = { suggestedName: fileName, startIn: 'downloads' };
    const types = pickerTypes(fileName);
    if (types) options.types = types;
    try {
      const handle = await window.showSaveFilePicker(options);
      return { handle, aborted: false };
    } catch (error) {
      if (error && error.name === 'AbortError') return { handle: null, aborted: true };
      return { handle: null, aborted: false, error };
    }
  }

  function updateFetchProgress(loaded, total, speedOverride, statusText) {
    const percent = total > 0 ? Math.min(100, loaded / total * 100) : 0;
    $('progressBox').hidden = false;
    $('dlName').textContent = (currentDownload && currentDownload.fileName) || downloadLabel;
    $('dlPercent').textContent = `${percent.toFixed(1)}%`;
    $('dlFill').style.width = `${percent}%`;
    $('dlLoaded').textContent = `${humanSize(loaded)} / ${total > 0 ? humanSize(total) : '未知'}`;
    const elapsedMs = Date.now() - downloadStartedAt;
    const speed = speedOverride !== undefined ? speedOverride : (elapsedMs > 0 ? loaded / (elapsedMs / 1000) : 0);
    $('dlSpeed').textContent = statusText || (speed > 0 ? `${humanSize(speed)}/s` : '连接中…');
    $('btnCancel').hidden = false;
    $('btnCancel').disabled = false;
    $('dlBar').classList.toggle('active', !statusText);
  }

  async function startDownload(options = {}) {
    const audioOnly = Boolean(options && options.audioOnly === true);
    if (!currentWork || !currentProbeId || selectedIndex === null || downloading || probing) return;
    showAlert('');
    resetDownloadUi();
    activeDownloadId = null;
    currentDownload = null;
    const row = currentRows.find(item => item.index === selectedIndex) || {};
    if (audioOnly && row.size > 50 * 1024 * 1024) {
      const bestRow = currentRows.find(item => item.index === bestAudioRowIndex);
      const bestState = bestRow ? currentRowAudio.get(bestRow.index) : null;
      let recommend = '';
      if (bestRow && bestState && bestState.status === 'ok' && bestState.track && bestState.track.supported) {
        recommend = bestRow.index !== row.index
          ? `\n推荐选择 ${bestRow.label}（${bestRow.sizeText || humanSize(bestRow.size)}，内嵌音轨 ${bestState.track.codecLabel} ${bestState.track.bitrateKbps}kbps）。`
          : `\n该档位实测内嵌音轨码率为 ${bestState.track.bitrateKbps}kbps。`;
      }
      const ok = window.confirm(`该档位视频为 ${row.sizeText || humanSize(row.size)}，仅存音轨会先完整下载到内存再提取音频。${recommend}\n是否继续？`);
      if (!ok) return;
    }
    downloadLabel = audioOnly ? `${row.label || '视频'} 内嵌音轨` : (row.label || '视频');
    downloadStartedAt = Date.now();
    setDownloading(true);
    fetchController = new AbortController();

    try {
      if (audioOnly) {
        const audioState = currentRowAudio.get(row.index);
        if (audioState && audioState.status === 'ok') {
          if (!audioState.track) throw new Error('该档位没有找到内嵌音轨');
          if (!audioState.track.supported) throw new Error(audioState.track.note || '当前版本不支持该档位的内嵌音轨编码');
        }
      }
      // 1) 向后台要所选档位的 CDN 直链与文件名（后台不再直接调用 chrome.downloads 请求 CDN）
      const res = await sendMessage({ type: 'DOWNLOAD', probeId: currentProbeId, index: selectedIndex });
      if (!res || !res.ok) throw new Error((res && res.error) || '下载启动失败。');
      const initialFileName = audioOnly ? makeRowAudioFileName(row, 'm4a') : res.fileName;
      const initialAudioState = audioOnly ? currentRowAudio.get(row.index) : null;
      currentDownload = {
        fileName: initialFileName,
        url: res.url,
        size: res.size || row.size || 0,
        label: row.label || '视频',
        audioOnly,
        audioTrackId: initialAudioState && initialAudioState.track ? initialAudioState.track.id : undefined,
      };
      $('dlName').textContent = initialFileName || downloadLabel;
      $('progressBox').hidden = false;
      $('btnCancel').hidden = false;
      $('btnCancel').disabled = false;
      $('btnOpenFolder').textContent = '打开所在文件夹';
      updateFetchProgress(0, currentDownload.size);

      // 1.5) 流式写盘模式：先在用户手势内弹出系统保存框，拿到目标文件句柄
      currentFileHandle = null;
      currentWritable = null;
      let fileHandle = null;
      if (!audioOnly && $('fsaToggle').checked) {
        const choice = await chooseSaveFile(res.fileName);
        if (choice.aborted) {
          resetDownloadUi();
          setDownloading(false);
          showAlert('已取消选择保存位置。');
          return;
        }
        fileHandle = choice.handle;
        currentFileHandle = fileHandle;
        if (!fileHandle && choice.error) console.warn('showSaveFilePicker 不可用，回退到内存 Blob 下载：', choice.error);
      }

      // 2) 扩展窗口内 fetch：带 host_permissions + DNR 会话规则，自动补 Referer/UA，不走 chrome.downloads 直链
      const response = await fetch(res.url, { credentials: 'omit', signal: fetchController.signal });
      if (![200, 206].includes(response.status)) {
        throw new Error(`视频服务器返回 HTTP ${response.status}${response.status === 403 ? '（直链可能已失效，请重新解析）' : ''}`);
      }
      const contentType = response.headers.get('content-type') || '';
      if (/^(?:text\/|application\/(?:json|xml|xhtml))/i.test(contentType)) {
        throw new Error('下载地址返回的不是视频内容，直链可能已失效，请重新解析。');
      }
      const contentLength = Number(response.headers.get('content-length'));
      const total = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : currentDownload.size;
      currentDownload.size = total || currentDownload.size;
      if (!response.body) throw new Error('视频服务器没有返回内容。');

      const reader = response.body.getReader();
      const chunks = [];
      let writable = null;
      if (fileHandle) {
        try {
          writable = await fileHandle.createWritable();
          currentWritable = writable;
        } catch (error) {
          // 文件句柄不可写/权限被拒：清理后回退到内存 Blob 方式
          console.warn('createWritable 失败，回退到内存 Blob 下载：', error);
          writable = null; fileHandle = null; currentFileHandle = null; currentWritable = null;
        }
      }
      // 流式写盘性能：
      // 1) 不要每个 64 KiB 网络块都 await writable.write（上千次 IPC 会非常慢）→ 攒 2 MiB 批写；
      // 2) 写盘与网络读取不互相等待：批量写通过 Promise 链异步排队，网络继续读；
      //    只有待写队列达到 32 MiB 时才做背压等待，整体速度由「网络/磁盘较慢者」决定而不是两者相加。
      const WRITE_BATCH_BYTES = 2 * 1024 * 1024;
      const MAX_PENDING_WRITE_BYTES = 32 * 1024 * 1024;
      let writeBatch = [];
      let writeBatchBytes = 0;
      let pendingWriteBytes = 0;
      let writeError = null;
      let writeChain = Promise.resolve();
      const queueBlobWrite = blob => {
        pendingWriteBytes += blob.size;
        writeChain = writeChain.then(async () => {
          if (writeError || !writable) return;
          try { await writable.write(blob); } catch (error) { writeError = error; throw error; }
        }).finally(() => { pendingWriteBytes -= blob.size; });
        writeChain.catch(() => {});
      };
      const flushWriteBatch = async () => {
        if (!writeBatchBytes || !writable) return;
        const blob = new Blob(writeBatch);
        writeBatch = [];
        writeBatchBytes = 0;
        queueBlobWrite(blob);
        while (pendingWriteBytes >= MAX_PENDING_WRITE_BYTES && !writeError) {
          if (cancelling || !downloading) throw new DOMException('操作已取消', 'AbortError');
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (writeError) throw writeError;
      };

      let loaded = 0;
      let lastUpdate = 0;
      while (true) {
        if (cancelling || !downloading) throw new DOMException('操作已取消', 'AbortError');
        const { done, value } = await reader.read();
        if (done) break;
        if (writable) {
          writeBatch.push(value);
          writeBatchBytes += value.length;
          if (writeBatchBytes >= WRITE_BATCH_BYTES) await flushWriteBatch();
        } else {
          chunks.push(value);
        }
        if (cancelling || !downloading) throw new DOMException('操作已取消', 'AbortError');
        loaded += value.length;
        const now = performance.now();
        if (now - lastUpdate >= 110) {
          lastUpdate = now;
          updateFetchProgress(loaded, currentDownload.size, loaded / Math.max(0.001, (Date.now() - downloadStartedAt) / 1000));
        }
      }
      if (!loaded) throw new Error('下载到的文件为空，直链可能已失效，请重新解析。');
      if (currentDownload.size && loaded !== currentDownload.size) {
        throw new Error(`下载不完整：预期 ${humanSize(currentDownload.size)}，实际 ${humanSize(loaded)}`);
      }
      fetchController = null;
      if (audioOnly) {
        updateFetchProgress(loaded, currentDownload.size, 0, `正在提取内嵌音轨（${row.label || '视频'}）…`);
        await new Promise(resolve => setTimeout(resolve, 0));
        if (cancelling || !downloading) throw new DOMException('操作已取消', 'AbortError');
        const videoBlob = new Blob(chunks, { type: contentType || 'video/mp4' });
        chunks.length = 0;
        const audioState = currentRowAudio.get(row.index);
        const trackId = audioState && audioState.status === 'ok' && audioState.track ? audioState.track.id : undefined;
        let extracted;
        try {
          extracted = await DouyinAudioExtract.extractMp4Audio(videoBlob, trackId ? { trackId } : {});
        } catch (error) {
          throw new Error(`提取内嵌音轨失败：${error && error.message ? error.message : String(error)}`);
        }
        if (cancelling || !downloading) throw new DOMException('操作已取消', 'AbortError');
        // 提取结果 Blob 仍引用视频 Blob 的 slice 片段；拷贝成紧凑音频 Blob，使整段视频能尽快被回收。
        const compactAudio = new Blob([new Uint8Array(await extracted.blob.arrayBuffer())], {
          type: extracted.blob.type || (extracted.extension === 'mp3' ? 'audio/mpeg' : 'audio/mp4'),
        });
        extracted = { ...extracted, blob: compactAudio };
        const audioFileName = makeRowAudioFileName(row, extracted.extension || 'm4a');
        currentDownload.fileName = audioFileName;
        currentDownload.audioOnly = true;
        currentDownload.audioTrack = extracted.track;
        currentDownload.audioBytes = extracted.audioBytes;
        $('dlName').textContent = audioFileName;
        updateFetchProgress(loaded, currentDownload.size, 0, '正在保存音轨到下载目录…');
        currentDownload.size = extracted.blob.size;
        const previous = await downloadsCall('search', { orderBy: ['-startTime'], limit: 30 }).catch(() => []);
        const previousIds = new Set((previous || []).map(item => item.id));
        // 使用 currentObjectUrl，下载完成/取消/回退时由现有 revokeObjectUrl() 立即释放，不再等待 180 秒。
        currentObjectUrl = URL.createObjectURL(extracted.blob);
        const anchor = document.createElement('a');
        anchor.href = currentObjectUrl;
        anchor.download = audioFileName;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        const item = await waitForNewDownload(previousIds);
        if (item) {
          activeDownloadId = item.id;
          pollTimer = setTimeout(pollDownload, 100);
        } else {
          $('progressBox').hidden = true;
          $('doneBox').classList.add('show');
          $('donePath').textContent = audioFileName;
          $('doneMeta').textContent = `${downloadLabel} · ${extracted.track.codecLabel} ${extracted.track.bitrateKbps}kbps · ${humanSize(extracted.blob.size)} · 仅保存音轨`;
          $('btnOpenFolder').textContent = '打开所在文件夹';
          revokeObjectUrl();
          setDownloading(false);
        }
        return;
      }
      updateFetchProgress(loaded, currentDownload.size, 0, writable ? '正在完成写入…' : '正在保存到下载目录…');
      if (writable) {
        await flushWriteBatch();
        await writeChain.catch(() => {});
        if (writeError) throw writeError;
      }

      // 3a) 流式写盘完成：数据已经边下边写进用户选择的文件，全程不囤整文件
      if (writable) {
        await writable.close();
        writable = null;
        currentWritable = null;
        currentFileHandle = null;
        const elapsedMs = Math.max(1, Date.now() - downloadStartedAt);
        $('progressBox').hidden = true;
        $('doneBox').classList.add('show');
        $('donePath').textContent = (fileHandle && fileHandle.name) || res.fileName;
        $('doneMeta').textContent = `${downloadLabel} · ${humanSize(loaded)} · 用时 ${(elapsedMs / 1000).toFixed(1)} 秒 · 流式写盘`;
        $('btnOpenFolder').textContent = '打开默认下载目录';
        activeDownloadId = null;
        setDownloading(false);
        return;
      }

      // 3b) 回退：组装 Blob → blob: URL → <a download="文件名"> 触发浏览器原生保存
      // 注意：Edge 的 chrome.downloads.download 对 blob: URL 会忽略 filename 选项，直接以 blob 的 UUID 命名落盘
      //（实测保存为 e5b9cbfb-….mp4）；用 a[download] 才会真正使用我们指定的中文文件名。
      const blob = new Blob(chunks, { type: contentType || 'video/mp4' });
      chunks.length = 0;
      currentObjectUrl = URL.createObjectURL(blob);

      const previous = await downloadsCall('search', { orderBy: ['-startTime'], limit: 30 }).catch(() => []);
      const previousIds = new Set((previous || []).map(item => item.id));
      const anchor = document.createElement('a');
      anchor.href = currentObjectUrl;
      anchor.download = res.fileName;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      const item = await waitForNewDownload(previousIds);
      if (item) {
        activeDownloadId = item.id;
        pollTimer = setTimeout(pollDownload, 100);
      } else {
        // 极少数情况下 downloads.search 尚未列出新条目：仍显示目标文件名，不阻塞保存
        $('progressBox').hidden = true;
        $('doneBox').classList.add('show');
        $('donePath').textContent = res.fileName;
        $('doneMeta').textContent = `${downloadLabel} · ${humanSize(loaded)} · 已保存到浏览器下载目录`;
        revokeObjectUrl();
        setDownloading(false);
      }
    } catch (error) {
      if (currentWritable) {
        const writable = currentWritable;
        currentWritable = null;
        try { await writable.abort(); } catch { /* 忽略 */ }
      }
      if (currentFileHandle) {
        const handle = currentFileHandle;
        currentFileHandle = null;
        try { if (typeof handle.remove === 'function') await handle.remove(); } catch { /* 忽略 */ }
      }
      fetchController = null;
      if (error && error.name === 'AbortError') return; // 取消流程已负责清理 UI
      resetDownloadUi();
      setDownloading(false);
      showAlert(error.message || '下载失败，请重试。');
    }
  }

  async function waitForNewDownload(previousIds) {
    const deadline = Date.now() + 5000;
    const selfPrefix = 'blob:chrome-extension://' + chrome.runtime.id;
    while (Date.now() < deadline) {
      try {
        const list = await downloadsCall('search', { orderBy: ['-startTime'], limit: 30 });
        const found = (list || []).find(item => !previousIds.has(item.id) &&
          (String(item.url || '').startsWith(selfPrefix) || String(item.url || '').startsWith('blob:') || item.byExtensionId === chrome.runtime.id));
        if (found) { activeDownloadId = found.id; return found; }
      } catch { /* 继续轮询 */ }
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    return null;
  }

  async function pollDownload() {
    if (activeDownloadId === null || cancelling) return;
    const id = activeDownloadId;
    let item = null;
    try {
      const list = await downloadsCall('search', { id });
      item = list && list[0];
    } catch { item = null; }
    if (!item) { pollTimer = setTimeout(pollDownload, 250); return; }
    if (item.state === 'in_progress') { pollTimer = setTimeout(pollDownload, 200); return; }
    if (item.state === 'complete') {
      const size = item.fileSize > 0 ? item.fileSize : (currentDownload ? currentDownload.size : item.bytesReceived);
      const elapsedMs = Math.max(1, Date.now() - downloadStartedAt);
      $('progressBox').hidden = true;
      $('doneBox').classList.add('show');
      $('donePath').textContent = item.filename || '';
      const audioTrack = currentDownload && currentDownload.audioOnly ? currentDownload.audioTrack : null;
      $('doneMeta').textContent = audioTrack
        ? `${downloadLabel} · ${audioTrack.codecLabel} ${audioTrack.bitrateKbps}kbps · ${humanSize(size)} · 用时 ${(elapsedMs / 1000).toFixed(1)} 秒 · 仅保存音轨`
        : `${downloadLabel} · ${humanSize(size)} · 用时 ${(elapsedMs / 1000).toFixed(1)} 秒`;
      $('btnOpenFolder').textContent = '打开所在文件夹';
      revokeObjectUrl();
      activeDownloadId = item.id;
      setDownloading(false);
      return;
    }
    if (cancelling) return;
    $('progressBox').hidden = true;
    revokeObjectUrl();
    setDownloading(false);
    showAlert(item.error === 'USER_CANCELED' ? '下载已取消。' : `保存失败（${item.error || '未知原因'}），请重试。`);
  }

  async function cancelDownload() {
    if (!downloading) return;
    cancelling = true;
    if (fetchController) {
      try { fetchController.abort(); } catch { /* 忽略 */ }
      fetchController = null;
    }
    if (currentWritable) {
      const writable = currentWritable;
      currentWritable = null;
      try { await writable.abort(); } catch { /* 忽略 */ }
    }
    if (currentFileHandle) {
      const handle = currentFileHandle;
      currentFileHandle = null;
      try { if (typeof handle.remove === 'function') await handle.remove(); } catch { /* 忽略 */ }
    }
    if (activeDownloadId !== null) {
      const id = activeDownloadId;
      clearTimeout(pollTimer); pollTimer = null;
      try { await downloadsCall('cancel', id); } catch { /* 可能刚好完成 */ }
      try { await downloadsCall('erase', { id }); } catch { /* 忽略 */ }
      activeDownloadId = null;
    }
    resetDownloadUi();
    setDownloading(false);
    showAlert('下载已取消。');
    cancelling = false;
  }

  function openFolder() {
    try {
      if (activeDownloadId !== null) chrome.downloads.show(activeDownloadId);
      else chrome.downloads.showDefaultFolder();
    } catch { /* 忽略 */ }
  }

  // ---------- 从 MP4 提取音轨（本地离线） ----------
  function formatSeconds(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '—';
    if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)} 分 ${total % 60} 秒`;
  }

  function showExtractAlert(message) {
    const el = $('extractAlert');
    el.textContent = message || '';
    el.classList.toggle('show', Boolean(message));
  }

  function renderExtractTrack() {
    if (!extractInfo) return;
    const requested = $('extractTrack').value || String(extractSelectedTrackId || '');
    const track = extractInfo.tracks.find(item => String(item.id) === requested) || extractInfo.tracks[0];
    if (!track) return;
    extractSelectedTrackId = track.id;
    const cells = [
      ['编码', track.codecLabel],
      ['采样率', track.sampleRate ? `${track.sampleRate} Hz` : '—'],
      ['声道', track.channels ? `${track.channels} 声道` : '—'],
      ['时长', formatSeconds(track.durationSec)],
      ['音频码率', track.bitrateKbps ? `${track.bitrateKbps} kbps` : '—'],
      ['音轨大小', humanSize(track.audioBytes)],
    ];
    const box = $('extractTrackInfo');
    box.textContent = '';
    for (const [label, value] of cells) {
      const cell = document.createElement('div');
      cell.className = 'extract-cell';
      const name = document.createElement('span');
      name.textContent = label;
      const val = document.createElement('b');
      val.textContent = value;
      cell.append(name, val);
      box.appendChild(cell);
    }
    const btn = $('btnExtract');
    const hint = $('extractActionHint');
    if (track.supported) {
      btn.textContent = `提取为 ${track.outputExtension.toUpperCase()}（无损）`;
      btn.disabled = extractBusy;
      btn.title = track.outputExtension === 'mp3'
        ? '源文件内是 MP3 音轨，直接提取原始 MPEG 帧'
        : '无损提取：不重新编码，保留原始音质与采样字节';
      hint.textContent = track.outputExtension === 'mp3'
        ? '源文件内是 MP3 音轨，直接提取原始 MPEG 帧'
        : '不重新编码，保留原始音质与采样字节';
    } else {
      btn.textContent = '暂不支持该音轨';
      btn.disabled = true;
      btn.title = track.note || '';
      hint.textContent = track.note || '';
    }
  }

  async function handleExtractFile(file) {
    if (!file || extractBusy) return;
    extractFile = file;
    extractInfo = null;
    extractSelectedTrackId = null;
    extractDownloadId = null;
    $('extractDetails').open = true;
    $('extractDone').classList.remove('show');
    showExtractAlert('');
    $('extractInfo').hidden = true;
    $('extractActions').hidden = true;
    $('extractTrackRow').hidden = true;
    $('extractFileBox').hidden = false;
    $('extractFileName').textContent = file.name || '（未命名文件）';
    $('extractFileMeta').textContent = `${humanSize(file.size)} · 正在解析音轨…`;
    $('extractDrop').classList.add('has-file');
    $('extractDropTitle').textContent = '点击更换其它文件';
    $('extractDropHint').textContent = '也可以把新的 MP4 / MOV 拖到这里';
    try {
      const info = await DouyinAudioExtract.inspectMp4(file);
      if (extractFile !== file) return;
      extractInfo = info;
      if (!info.tracks.length) throw new Error('这个文件里没有找到音轨');
      const firstSupported = info.tracks.find(track => track.supported) || info.tracks[0];
      extractSelectedTrackId = firstSupported.id;
      $('extractFileMeta').textContent = `${humanSize(file.size)} · 共 ${info.tracks.length} 条音轨`;
      const select = $('extractTrack');
      select.textContent = '';
      for (const track of info.tracks) {
        const option = document.createElement('option');
        option.value = String(track.id);
        option.textContent = `音轨 ${track.id} · ${track.codecLabel}${track.supported ? '' : '（不支持）'}`;
        select.appendChild(option);
      }
      select.value = String(extractSelectedTrackId);
      select.disabled = false;
      $('extractTrackRow').hidden = info.tracks.length < 2;
      $('extractInfo').hidden = false;
      $('extractActions').hidden = false;
      renderExtractTrack();
    } catch (error) {
      if (extractFile !== file) return;
      $('extractInfo').hidden = true;
      $('extractActions').hidden = true;
      $('extractTrackRow').hidden = true;
      $('extractFileMeta').textContent = `${humanSize(file.size)} · 解析失败`;
      showExtractAlert(error && error.message ? error.message : String(error));
    }
  }

  async function startExtract() {
    if (extractBusy || !extractFile || !extractInfo) return;
    const track = extractInfo.tracks.find(item => String(item.id) === String(extractSelectedTrackId));
    if (!track || !track.supported) return;
    extractBusy = true;
    extractDownloadId = null;
    showExtractAlert('');
    $('extractDone').classList.remove('show');
    const btn = $('btnExtract');
    btn.disabled = true;
    btn.textContent = '正在提取…';
    $('extractTrack').disabled = true;
    try {
      const result = await DouyinAudioExtract.extractMp4Audio(extractFile, { trackId: track.id });
      const fileName = DouyinAudioExtract.makeOutputName(extractFile.name, result.extension);
      const previous = await downloadsCall('search', { orderBy: ['-startTime'], limit: 30 }).catch(() => []);
      const previousIds = new Set((previous || []).map(item => item.id));
      triggerAnchorDownload(result.blob, fileName);
      const item = await waitForNewDownload(previousIds);
      extractDownloadId = item ? item.id : null;
      $('extractDone').classList.add('show');
      $('extractDonePath').textContent = (item && item.filename) || fileName;
      $('extractDoneMeta').textContent = `${result.track.codecLabel} · ${result.track.sampleRate || '—'} Hz · ${formatSeconds(result.track.durationSec)} · ${humanSize(result.blob.size)} · ${result.extension === 'mp3' ? '直接提取 MP3 帧' : '无损提取'}`;
    } catch (error) {
      showExtractAlert(`提取失败：${error && error.message ? error.message : String(error)}`);
    } finally {
      extractBusy = false;
      $('extractTrack').disabled = false;
      renderExtractTrack();
    }
  }

  function openExtractFolder() {
    try {
      if (extractDownloadId !== null) chrome.downloads.show(extractDownloadId);
      else chrome.downloads.showDefaultFolder();
    } catch { /* 忽略 */ }
  }

  // ---------- 事件绑定 ----------
  $('btnProbe').addEventListener('click', probe);
  $('input').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); probe(); }
  });
  $('btnPaste').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) { $('input').value = text; $('input').focus(); showAlert(''); }
      else showAlert('剪贴板是空的，请先在手机抖音里复制分享链接。');
    } catch {
      $('input').focus();
      showAlert('扩展没有剪贴板读取权限，请在输入框里直接按 Ctrl+V 粘贴。');
    }
  });
  $('btnDownload').addEventListener('click', startDownload);
  $('btnBestAudio').addEventListener('click', startBestAudio);
  $('btnCancel').addEventListener('click', cancelDownload);
  $('btnOpenFolder').addEventListener('click', openFolder);
  $('btnDownloadZip').addEventListener('click', startAlbumZip);
  $('btnCancelAlbum').addEventListener('click', cancelAlbumZip);
  $('albumOpenFolder').addEventListener('click', openFolder);
  $('btnOpenDownloads').addEventListener('click', openFolder);
  $('btnClose').addEventListener('click', () => window.close());
  $('extractDrop').addEventListener('click', event => {
    if (event.target === $('extractFile') || extractBusy) return;
    $('extractFile').click();
  });
  $('extractDrop').addEventListener('keydown', event => {
    if ((event.key === 'Enter' || event.key === ' ') && !extractBusy) {
      event.preventDefault();
      $('extractFile').click();
    }
  });
  $('extractFile').addEventListener('change', () => {
    const file = $('extractFile').files && $('extractFile').files[0];
    $('extractFile').value = '';
    if (file) handleExtractFile(file);
  });
  $('extractDrop').addEventListener('dragenter', event => {
    event.preventDefault();
    if (!extractBusy) $('extractDrop').classList.add('dragging');
  });
  $('extractDrop').addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    if (!extractBusy) $('extractDrop').classList.add('dragging');
  });
  $('extractDrop').addEventListener('dragleave', event => {
    if (!event.currentTarget.contains(event.relatedTarget)) $('extractDrop').classList.remove('dragging');
  });
  $('extractDrop').addEventListener('drop', event => {
    event.preventDefault();
    event.stopPropagation();
    $('extractDrop').classList.remove('dragging');
    if (extractBusy) return;
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) handleExtractFile(file);
  });
  window.addEventListener('dragover', event => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault();
  });
  window.addEventListener('drop', event => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault();
  });
  $('extractTrack').addEventListener('change', () => {
    extractSelectedTrackId = Number($('extractTrack').value);
    $('extractDone').classList.remove('show');
    showExtractAlert('');
    renderExtractTrack();
  });
  $('btnExtract').addEventListener('click', startExtract);
  $('extractOpenFolder').addEventListener('click', openExtractFolder);
  $('fsaToggle').addEventListener('change', () => {
    try { chrome.storage.local.set({ fsaStreaming: $('fsaToggle').checked }).catch(() => {}); } catch { /* 忽略 */ }
  });

  (async function init() {
    try {
      const pref = await chrome.storage.local.get({ fsaStreaming: false });
      $('fsaToggle').checked = pref.fsaStreaming === true;
      if (typeof window.showSaveFilePicker !== 'function') {
        $('fsaToggle').checked = false;
        $('fsaToggle').disabled = true;
      }
    } catch { /* 使用默认勾选 */ }
    try {
      const ping = await sendMessage({ type: 'PING' });
      if (ping && ping.ok) {
        setConn(true, '扩展已连接');
        $('versionText').textContent = `v${ping.version} · 本地扩展运行 · 免登录`;
      }
    } catch (error) {
      setConn(false, '扩展连接异常');
      showAlert(`无法连接扩展后台：${error.message || error}`);
    }
  })();
})();
