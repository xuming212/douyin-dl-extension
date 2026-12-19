# 抖音原画下载器（浏览器扩展）v0.3.2

> **v0.3.2 新增：音轨体验打磨（不改权限、不加新依赖）。**
> 1) **并列最高音轨全部高亮**：样本中 720P 与 540P 内嵌音轨同为 `AAC-LC 128kbps`，现在两行都会标绿；悬停说明「并列 N 个档位，按实测码率，不代表主观听感」。并列时快捷按钮优先选**视频体积更小**的档位（本样本选 720P：3.70 MiB，而 540P 为 4.01 MiB）。
> 2) **快捷按钮「仅存最佳音轨」**：视频下载区新增按钮，探测完成后自动显示 `仅存最佳音轨（720P · AAC-LC 128k）`，点击即自动选中最优档位并执行「仅存音轨」，无需手动找行。
> 3) **大档位防呆确认**：当所选档位视频 > 50 MiB 时点击「仅存音轨」先弹确认框，提示 `该档位视频为 144.00 MiB，仅存音轨会先完整下载到内存再提取音频` 并推荐最佳音轨档位（如 `推荐选择 720P（3.70 MiB，内嵌音轨 AAC-LC 128kbps）`）；取消后不开始下载。
> 4) **内存及时释放**：仅存音轨提取完成后把音频拷贝为紧凑 Blob（不再引用整段视频的 slice），视频 Blob 可在流程返回后回收；音频 Blob URL 改用 `currentObjectUrl`，在下载完成/取消/回退时立即 `revokeObjectURL`，不再等 180 秒。
> 5) **远程 moov 探测离线单测**：`test-audio-extract.js` 新增本地 HTTP Range 模拟服务测试——moov 在前为 3 次请求 / 25,188 字节，moov 在尾为 4 次请求 / 25,204 字节；服务器忽略 Range（200）或 Content-Range 不匹配都会正确报错，不再完全依赖真实 CDN。
>
> **v0.3.1：视频档位内嵌音轨参数探测 +「仅存音轨」。**
> 1) 视频解析完成后，档位表每个视频档位（原画 / 1080P / 720P / 540P）会自动探测该档位 MP4 的内嵌音轨参数：编码、码率、音轨大小；鼠标悬停可看采样率、声道、时长、精确字节数。探测**只通过 HTTP Range 读取顶层 box 头与 `moov`**，不下载任何音视频采样数据——实测 720P 仅 3 次请求 / 24.6 KiB，原画（`moov` 在文件尾）5 次请求 / 25.8 KiB，4 个档位合计约 0.2 秒。
> 2) 档位表「编码 / 音轨」列显示如 `AAC-LC 128k · 347.9 KiB`；按实测音频码率把最高的一行标为绿色。样本 `7720076653741901275`：原画 `AAC-LC 126k · 341.9 KiB`、1080P `HE-AAC 63k · 171.9 KiB`、720P `AAC-LC 128k · 347.9 KiB`、540P `AAC-LC 128k · 347.9 KiB`——最高画质不等于最好音质，按数据选档位。
> 3) 每个视频档位行新增「仅存音轨」：按现有高速模式把该档位视频下载到内存 → 下载完成后调用 v0.3.0 的 `extractMp4Audio` 无损提取内嵌音轨 → 只保存 `作者 - 标题 - 档位 - 音轨.m4a`（MP3-in-MP4 为 `.mp3`），**不保存视频文件**。实测 720P：下载 3,878,506 字节视频并在内存中提取，保存 `沐 枫 - 手牵手一起走在幸福的大街 - 720P - 音轨.m4a`（360,778 字节），与本地 720P 样本提取结果逐字节一致，浏览器解码 978,880 采样 / 44100 Hz / 双声道。
> 4) 注意：v0.3.1 的「仅存音轨」仍然完整下载所选档位的视频数据（只是不落盘视频）；720P/540P 这类 3~4 MiB 档位很快，原画 144 MiB 则流量与内存开销较大。真正的“只取音频块、不下载视频”的远程分片提取继续作为可选增强，等实际需求再评估。
>
> 历史版本：v0.3.0 新增本地 MP4/MOV 无损提取音轨（纯 JS，无 ffmpeg.wasm）；v0.2.0 新增图集/图文原图单张与 Store ZIP 打包；v0.1.10 加入可选 FSA 流式写盘、原声 MP3 与多 AAC 音轨下载、干净文件名。

Chrome / Edge（Manifest V3）扩展：**免登录**，粘贴抖音分享文案 / 链接 / 作品 ID，自动探测视频各档的**真实分辨率与真实文件大小**并默认下载**原画**；可直接查看各档位内嵌音轨码率并「仅存音轨」；图集/图文可浏览无水印原图、单张下载或一键打包 ZIP；本地 MP4/MOV 可离线无损提取音轨。

整个扩展只有几十 KB：无 Node、无本地 HTTP 服务、无端口/token、无后台常驻进程，完全在浏览器内运行。

---

## 1. 安装（开发者模式加载）

1. 下载 `douyin-dl-extension-0.3.2.zip`（GitHub Releases：`https://github.com/xuming212/douyin-dl-extension/releases/latest/download/douyin-dl-extension-0.3.2.zip`）并解压，或直接使用本目录（`manifest.json` 在根目录；仓库源码从源码运行前可用 `python scripts/gen-icons.py` 重新生成 icons）；
2. 打开微软 Edge：地址栏输入 `edge://extensions/`；Chrome：`chrome://extensions/`；
3. 打开「开发人员模式 / 开发者模式」；
4. 点「加载解压缩的扩展 / 加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹；
5. 建议把扩展图标固定到工具栏，点图标即可打开约 560×820 的独立窗口（再次点击复用已有窗口）。

---

## 2. 使用

1. 点工具栏的「抖音原画下载器」图标，打开独立小窗口；
2. 粘贴手机抖音「分享 → 复制链接」得到的整段口令、短链、长链或纯作品 ID；
3. 按 **Enter** 或点「解析并探测」：
   - 后台打开隐藏标签页 `open.douyin.com/player/video?vid=<作品ID>`，抄下页面自带的签名 `aweme/v1/web/aweme/detail` 响应后立即关闭（超时 28 秒自动清理）；
   - **视频作品**：`video.play_addr.uri` 走 `aweme.snssdk.com/aweme/v1/play/?ratio=default` 取原画，补齐 1080P/720P/540P；`Range: bytes=0-0` 测真实大小，读取头/尾 256 KiB 解析 MP4/MOV `tkhd` 得真实分辨率；
   - **图集/图文作品**：解析 `images[]`，并发 4 路探测每张原图真实大小/Content-Type，前端显示缩略图网格。

### 2.1 视频 / 音频：内嵌音轨参数与「仅存音轨」（v0.3.1 / v0.3.2）

解析出视频档位后，会异步探测每个视频档位 MP4 的内嵌音轨（只读 `moov`，不读采样数据）：

- 档位表「编码 / 音轨」列的视频编码下方显示实测内嵌音轨，例如：
  - `原画` → `AAC-LC 126k · 341.9 KiB`
  - `1080P` → `HE-AAC 63k · 171.9 KiB`
  - `720P` → `AAC-LC 128k · 347.9 KiB`（绿色高亮，并列最高）
  - `540P` → `AAC-LC 128k · 347.9 KiB`（绿色高亮，并列最高）
  - 音频行（原声 / AAC 音轨）本身已是独立音频，不显示音轨子行；
- 鼠标悬停音轨文字可看：编码、采样率、声道、时长、精确字节数、远程 Range 请求统计；并列最高时提示「并列 N 个档位，按实测码率，不代表主观听感」；
- 下载区按钮：「下载选中档位」旁新增快捷按钮 `仅存最佳音轨（720P · AAC-LC 128k）`（探测完成前显示「等待音轨探测…」，无可用音轨时禁用）；点击会自动选中最优档位并执行「仅存音轨」。并列最高码率时优先选视频体积更小的档位；
- 大档位防呆：所选档位视频 > 50 MiB 时点击「仅存音轨」先弹浏览器确认框，显示视频体积并推荐最佳音轨档位；点取消不会发起下载；
- 每个视频档位行有「复制直链」和「仅存音轨」两个按钮：
  - 「复制直链」复制该档位的 CDN 直链（带临时签名，外部下载器通常需 `Referer: https://www.douyin.com/` 与桌面 UA）；
  - 「仅存音轨」会按现有高速模式下载该档位视频到内存（复用 DNR 自动补 Referer/UA、进度/速度、取消按钮），下载完成后在内存中无损提取内嵌音轨，**只保存音频文件** `作者 - 标题 - 档位 - 音轨.m4a`（如 `沐 枫 - 手牵手一起走在幸福的大街 - 720P - 音轨.m4a`），不落盘视频。完成卡片显示 `720P 内嵌音轨 · AAC-LC 128kbps · 352.3 KiB · 用时 … · 仅保存音轨`；
  - 「仅存音轨」固定走内存 Blob 路径，忽略「流式写盘」勾选（因需要在内存中解析视频并提取音频）；取消在下载阶段有效；若该档位音轨编码不支持（如 Opus/AC-3 等）按钮会被禁用并提示原因；提取完成后音频会拷贝为紧凑新 Blob 并立即用 `currentObjectUrl` 保存，下载完成/取消时马上释放 URL 与视频内存；
  - 如果远程音轨参数探测失败（例如直链已过期/服务器不支持 Range），音轨列显示「音轨参数未取到」，但「仅存音轨」按钮仍可用——它会完整下载视频再尝试提取。
- 普通「下载选中档位」仍按原逻辑下载视频文件（默认高速 Blob + `<a download>`；勾选「流式写盘」时先弹系统保存框再边下边写盘，2 MiB 批写 + Promise 链异步排队 + 32 MiB 背压，取消会 abort 并删除半成品）；
- 视频作品附带的音频行（`music.play_url` 原声 MP3、`video.bit_rate_audio[]` 的 AAC `.m4a`）依然可直接下载；样本多音轨作品有 `音频 65kbps` 与 `音频 52kbps`，码率通常低于内嵌音轨，可结合档位表音轨参数选择。

为什么做「内嵌音轨参数」：抖音不同档位 MP4 的音轨并不相同，最高画质档未必音质最好。实测样本中 1080P 内嵌音轨只有 63 kbps HE-AAC，而 720P/540P 是 128 kbps AAC-LC，原画是 126 kbps AAC-LC。直接看码率选最合适的档位，再点「仅存音轨」，比盲目下 144 MiB 原画更划算。

### 2.2 图集 / 图文

- 解析完成后显示三列缩略图网格：序号、`标称分辨率 · 实测大小 · 格式`，实况照片带「实况」标记；
- 每张可「下载图片」，实况照片另有「下载实况」；顶部「下载全部为 ZIP」把原图（及实况视频）打成 **Store 不压缩 ZIP**（UTF-8 文件名、CRC32），带进度条与取消；
- 原图只取 `images[].url_list`（无水印）并优先 JPEG，不使用 `download_url_list` 水印版；
- 命名：`作者 - 标题 - 图片001.jpg`、`… - 实况001.mp4`、`… - 图集.zip`；
- 图集单张/ZIP 始终走内存 Blob + `<a download>`，不受「流式写盘」勾选影响。

### 2.3 从 MP4 提取音轨（v0.3.0，本地离线）

在输入卡片下方展开「从 MP4 提取音轨」：

1. 点「选择 MP4 / MOV 文件」，或直接把本地文件拖进虚线区域；
2. 约 50 ms 内显示文件信息与音轨信息：编码（AAC-LC / HE-AAC / ALAC / MP3 等）、采样率、声道、时长、音频码率、音轨字节数；多音轨可下拉选择；
3. 点「提取为 M4A（无损）」（MP3-in-MP4 显示「提取为 MP3（无损）」）；
4. 浏览器通过 `<a download="原文件名 - 音轨.m4a">` 保存到默认下载目录，卡片显示「提取完成」、落盘路径与音轨信息，可「打开所在文件夹」。

实现细节：纯 JS 解析 ISOBMFF（`ftyp/moov/trak/mdia/minf/stbl`、`stsd/esds/AudioSpecificConfig`、`stts/stsc/stsz/stco/co64`），把原 AAC/HE-AAC/ALAC 的 sample entry、采样字节、`stts`、`edts` 原样搬进新单音轨 M4A（不重编码，音质/时长不变）；`moov` 在前或在后都支持；`File.slice()` 按需读取，不把整个视频读进内存。支持 AAC / HE-AAC / ALAC → `.m4a`、MP3-in-MP4 → `.mp3`；Opus / AC-3 / E-AC-3 / FLAC / PCM / AMR 等仅识别并提示不支持，不提供有损 MP3 重编码。

### 实测样本（真实输出）

```
视频：@沐 枫 ｜ “手牵手一起走在幸福的大街” #9420 #麦小兜
ID：7720076653741901275 ｜ 时长：22 秒
档位    实测分辨率     实测大小     视频编码   内嵌音轨（v0.3.1 / v0.3.2）
原画    2160×2880     144.00 MiB   H.264      AAC-LC 126k · 341.9 KiB（350,079 B）
1080P   1080×1440       4.77 MiB   H.264      HE-AAC 63k · 171.9 KiB（176,067 B）
720P    720×960        3.70 MiB   H.264      AAC-LC 128k · 347.9 KiB（356,278 B）★ 并列最高
540P    576×768        4.01 MiB   H.264      AAC-LC 128k · 347.9 KiB（356,242 B）★ 并列最高
原声    —              922.6 KiB   MP3        music.play_url · 58 秒

v0.3.2：720P 与 540P 同时绿色高亮；快捷按钮：仅存最佳音轨（720P · AAC-LC 128k）
点击原画行「仅存音轨」→ 确认框：该档位视频为 144.00 MiB，仅存音轨会先完整下载到内存再提取音频。
推荐选择 720P（3.70 MiB，内嵌音轨 AAC-LC 128kbps）。是否继续？→ 取消后不开始下载
```

```
720P「仅存音轨」（v0.3.1 / v0.3.2）：
  视频下载：3,878,506 字节（内存，不落盘）
  保存文件：沐 枫 - 手牵手一起走在幸福的大街 - 720P - 音轨.m4a
  输出大小：360,778 字节（音轨采样 356,278 字节 + 4,500 字节 M4A 容器）
  完成信息：720P 内嵌音轨 · AAC-LC 128kbps · 352.3 KiB · 用时 0.7~0.8 秒 · 仅保存音轨
  一致性：与本地 720P 样本提取结果逐字节相同；解码 978,880 采样 / 44100 Hz / 双声道 / 22.196825 秒
  仅产生 1 个 m4a 下载，没有任何视频下载项；音轨探测 4 个档位总耗时约 0.2 秒
```

```
图集（v0.2.0）：@刘顺儿妞 ｜ ID 7590345629243874235 ｜ 13 张
图片001  1920×3200  694.4 KiB (711,109 B) JPG ｜ 缩略图 13/13
ZIP：13 个 Store 条目 · 10,727,201 字节（10.23 MiB）· UTF-8 文件名 · CRC32 全部通过
```

```
本地 MP4 提取（v0.3.0）：
720P 样本 AAC-LC 44100 Hz 2 声道 22.2 秒 128 kbps 356,278 B → 360,778 B，解码 PCM 哈希与原 MP4 一致
1080P 样本 HE-AAC 44100 Hz 2 声道 63 kbps 176,067 B → 178,665 B，解码 PCM 哈希一致
```

---

## 3. 权限说明

| 权限 | 用途 |
|---|---|
| `downloads` | 查询 `<a download>` 触发的下载任务状态/实际路径、取消、打开所在文件夹 |
| `storage` | `storage.session` 暂存最近一次探测计划与直链；`storage.local` 只记「流式写盘」开关 |
| `clipboardWrite` | 「复制直链」按钮把档位 CDN 直链写入剪贴板 |
| `scripting` / 内容脚本 | 在 `open.douyin.com/player/video` 页面注入 MAIN world 脚本截获 detail 响应（只读副本） |
| `declarativeNetRequestWithHostAccess` | 会话规则 9001 给 `aweme.snssdk.com` 与媒体 CDN 补 `Referer: https://www.douyin.com/` 与桌面 UA；`resourceTypes` 为 `xmlhttprequest`、`other`、`media`、`object`、`image` |
| `host_permissions` | 仅抖音相关域名：`douyin.com`、`open.douyin.com`、`v.douyin.com`、`www.iesdouyin.com`、`aweme.snssdk.com`、`douyinvod.com`、`bytecdn.cn`、`ibytedtos.com`、`byteimg.com`、`douyinpic.com`、`zjcdn.com`、`amemv.com`、`snssdk.com`、`pstatp.com`、`bytedance.com`、`douyinstatic.com`、`bsgslb.cn` |

v0.3.1 / v0.3.2 未新增任何权限：档位内嵌音轨参数探测复用扩展页对上述抖音 CDN 的 `Range` fetch（经 DNR 自动补 Referer/UA）；本地 MP4 提取只读取用户主动选择的本地文件，不上传、不联网。

不读取其它网站数据、不请求远程代码、不连接任何第三方服务器。

---

## 4. 架构

```
[工具栏图标点击] → service-worker.js openAppWindow()
        │ chrome.windows.create({ type:'popup', width:560, height:820 })
        ▼
[src/ui/app.html + app.css + app.js]
   ├─ 共享 src/lib/core.js（视频/图集探测、命名、Store ZIP）
   ├─ 共享 src/lib/audio-extract.js（MP4/MOV 音轨解析、无损 M4A 重组、远程只读 moov）
   │
   ├─ 链接解析：sendMessage({type:'PROBE', input}) → service-worker.js handleProbe
   │    ├─ Core.resolveInput：短链 fetch 重定向取 aweme_id
   │    ├─ captureDetail：隐藏标签页 + MAIN world hook 抄 detail 响应副本
   │    ├─ 视频：Core.parseWork → Core.probeCandidates → currentPlan(kind:'video')
   │    ├─ 图集：Core.parseWork images[] → Core.probeAlbum（4 路并发）→ currentPlan(kind:'album')
   │    └─ UI：视频档位表 / 图集三列缩略图网格
   │
   ├─ 视频档位内嵌音轨（v0.3.1）：
   │    renderQualities() 完成后 → startRowAudioInspection(rows, generation)（2 路并发）
   │      → DouyinAudioExtract.inspectMp4FromUrl(row.url)
   │          createHttpSource(url)：fetch Range: bytes=0-15 → 206 + Content-Range 得到 fileSize
   │          scanTopLevel(source)：依次 Range 读顶层 box 头（16 B），找到 moov 即停止
   │          source.read(moov.payloadStart, moovPayloadSize)：仅读取 moov（如 24~26 KiB）
   │          parseStructureFromSource → parseTrak → public tracks
   │          stats：requests 次数 / bytesRead 读取字节，随结果返回
   │      → 档位表「编码 / 音轨」显示 codec + bitrateKbps + audioBytes；title 显示完整参数
   │      → 全部完成时找最高 bitrateKbps：所有并列档位都加 .audio-sub.best
   │      → 并列时按视频体积升序选最小档位作为 bestAudioRowIndex；更新下载区快捷按钮
   │         「仅存最佳音轨（720P · AAC-LC 128k）」
   │      → 失败时音轨列「音轨参数未取到」，「仅存音轨」按钮保留可用
   │
   ├─ 视频档位「仅存音轨」（v0.3.1 / v0.3.2）：
   │    点击 .audio-only-btn 或 #btnBestAudio（startBestAudio 自动选中最佳档位）
   │      → 若所选档位视频 > 50 MiB：window.confirm 提示体积并推荐最佳音轨档位，取消则直接返回
   │      → selectRow → startDownload({audioOnly:true})
   │      → 后台 DOWNLOAD 返回该档位 CDN 直链与视频大小
   │      → 扩展页 fetch 视频（DNR 补 Referer/UA）→ 内存 chunks，复用现有进度/速度/取消
   │      → new Blob(chunks) → DouyinAudioExtract.extractMp4Audio(videoBlob, {trackId})
   │      → 拷贝紧凑音频 Blob（释放对视频 Blob 的 slice 引用）
   │      → makeRowAudioFileName()：核心 Core.makeFileName(work, {...row, label:`档位 - 音轨`, kind:'audio', extension})
   │      → currentObjectUrl = URL.createObjectURL(compactAudioBlob) → <a download="作者 - 标题 - 档位 - 音轨.m4a">
   │      → waitForNewDownload + pollDownload → 完成卡片显示音轨参数/大小/耗时/仅保存音轨
   │      → 完成/取消/回退时 revokeObjectUrl() 立即释放；视频数据不落盘；取消在下载阶段 abort fetch 并重置 UI
   │
   ├─ 图集：单张/实况 fetch → Blob → a[download]；ZIP：顺序 fetch → Core.buildZip(Store) → a[download]
   │
   └─ 本地 MP4/MOV 提取音轨（v0.3.0，不经过 service-worker）：
        input[type=file] / drop → File
             │ DouyinAudioExtract.inspectMp4(file) → tracks[{codec, codecLabel, sampleRate, channels, durationSec, audioBytes, bitrateKbps, supported, outputExtension}]
             ▼
        UI 渲染音轨信息 / 多音轨下拉 / 「提取为 M4A（无损）」
             │ DouyinAudioExtract.extractMp4Audio(file, {trackId})
             │   collectSampleRanges() → 合并连续采样区间
             │   AAC/HE-AAC/ALAC：buildM4a() → ftyp(M4A) + moov（复制 mvhd/tkhd/edts/mdhd/hdlr/smhd/dinf/first stsd/stts/stsz，重建 stsc/stco）+ mdat
             │   MP3-in-MP4：直接拼接采样片段为 audio/mpeg Blob
             ▼
        triggerAnchorDownload(blob, "原文件名 - 音轨.m4a") → 显示「提取完成」/ 落盘路径 / 打开所在文件夹
```

关键实现细节：

- `src/lib/audio-extract.js`（UMD 风格，供扩展页 `<script>` 与 Node 测试共用）：
  - `inspectMp4(input)`：本地 `Blob/File` 或 `Uint8Array/ArrayBuffer`，返回 `{fileSize, tracks}`；
  - `inspectMp4FromUrl(url, options)`（v0.3.1 新增）：`createHttpSource` 使用 `fetch(url, { headers:{Range:'bytes=start-end', Accept:'*/*'}, credentials:'omit', redirect:'follow', cache:'no-store', signal })`，强制要求 `206 Partial Content` 且校验 `Content-Range` 的 start/total；首次 `0-15` 拿总大小并缓存，之后顶层扫描只请求 16 字节头，读到 `moov` 后停止扫描；返回 `{fileSize, tracks, requests, bytesRead}`；不下载 `mdat` 或采样数据；超时默认 20 s，支持外部 `AbortSignal`；
  - `extractMp4Audio(input, {trackId})`：`collectSampleRanges()` 按 `stsc/stco/stsz` 收集并合并连续区间；`buildM4a()` 复制原始音轨编码/时序元数据并重建单 chunk 布局，`stco` 指向新 `mdat` 起点；输出 > 4 GiB 抛错；
  - `parseSampleEntry` / `parseEsdsPayload` / `parseAsc`：AAC-LC、HE-AAC（SBR/PS 输出采样率处理）、ALAC、MP3-in-MP4 识别与 `supported/outputExtension` 判断；
  - `makeOutputName(originalName, extension)`：本地提取输出 `原文件名 - 音轨.m4a/.mp3`。
- `src/ui/app.js`（v0.3.1 / v0.3.2）：
  - `currentRowAudio` Map 保存每行 `{status, info, track, requests, bytesRead}`；`audioInspectGeneration` 防止重新解析后旧请求写回过期结果；`startRowAudioInspection` 限制 2 路并发；`pickBestAudioTrack` 选择支持编码中 `bitrateKbps` 最高的音轨（多音轨视频 MP4 也按最高码率提取）；
  - v0.3.2：`startRowAudioInspection` 结束后找最高 `bitrateKbps`，所有并列档位加 `.audio-sub.best` 并追加「并列 N 个档位，按实测码率，不代表主观听感」提示；`bestAudioRowIndex` 取并列档位中 `row.size` 最小者；`updateBestAudioButton`/`startBestAudio` 驱动「仅存最佳音轨」快捷按钮；`startDownload({audioOnly:true})` 在所选视频 > 50 MiB 时先 `window.confirm`（含最佳音轨档位推荐），提取后构造紧凑音频 Blob，并用 `currentObjectUrl` + 现有 `revokeObjectUrl()` 立即释放；
  - `updateAudioActionButtons` 在探测中/下载中/编码不支持时禁用「仅存音轨」；`updateAudioRowCell` 渲染音轨子行与 title 统计；
  - `startDownload({audioOnly:true})` 复用高速下载流程，在 `audioOnly` 分支忽略 FSA 开关；提取后 `makeRowAudioFileName` 使用 `Core.makeFileName` 的音频命名预算输出 `… - 档位 - 音轨.m4a`；`pollDownload` 对 `audioOnly` 完成信息追加音轨参数与「仅保存音轨」。
- `Core.buildZip`：纯 JS Store ZIP（CRC32、UTF-8 标志 `0x0800`）；图集 ZIP 使用。
- `Core.parseWork` / `Core.probeAlbum` / `Core.publicImageRow`：图集解析、并发探测与公共行结构。
- `Core.cleanTitle` / `parseWork.desc`：清理尾部「版本过低，升级后可展示全部信息」提示及话题标签/emoji/非法字符。

### 目录结构

```
douyin-dl-extension/
├─ manifest.json                    # v0.3.2（权限未新增）
├─ icons/ (16/32/48/128 PNG)
├─ src/
│  ├─ background/service-worker.js  # DNR / 隐藏标签页抓 detail / handleProbe / handleDownload
│  ├─ content/
│  │  ├─ open-player-main.js        # MAIN world：hook fetch/XHR
│  │  └─ open-player-bridge.js      # ISOLATED：转发到后台
│  ├─ lib/
│  │  ├─ core.js                    # 输入解析/parseWork/probe/图集探测/ZIP/文件名
│  │  └─ audio-extract.js           # 本地/远程 Range moov 解析 + 无损 M4A 重组（v0.3.0/v0.3.1）
│  └─ ui/
│     ├─ app.html / app.css / app.js # 扩展独立窗口（输入 + MP4 提取卡片 + 视频档位表/音轨 + 图集网格）
├─ scripts/gen-icons.py             # 生成图标（开发用）
├─ scripts/pack.py                  # 打包 manifest/README/LICENSE/icons/src 到 dist/
├─ tests/
│  ├─ audio-sample.js               # 获取/缓存 3.70 MiB 测试 MP4 样本
│  ├─ test-audio-extract.js         # 纯 Node 核心测试：字段/字节/moov-at-end/远程 Range 模拟服务/错误/命名
│  ├─ e2e-audio-extract.js          # 本地 MP4 提取 E2E：选择文件→信息→提取下载→PCM 哈希对比
│  ├─ e2e-video-audio.js            # v0.3.2 E2E：档位音轨/并列高亮/快捷按钮/大文件确认/720P 仅存音轨
│  ├─ e2e-album.js                  # 图集 13 张：缩略图/单张/ZIP/CRC32/取消
│  ├─ e2e-ui.js                     # 视频完整 UI 流程并截图
│  ├─ e2e-audio.js / e2e-audio-tracks.js / e2e-extra.js / e2e-fsa.js
│  ├─ test-filename.js              # 文件名规则单元测试
│  └─ p0-capture.js / p0-download.js / diag-*.js
├─ docs/
│  ├─ screenshot-probe.png / screenshot-done.png
│  ├─ screenshot-video-audio-info.png / screenshot-video-audio-done.png
│  ├─ screenshot-album.png / screenshot-album-zip.png
│  ├─ screenshot-extract.png / screenshot-extract-done.png
│  └─ screenshot-audio*.png
├─ dist/douyin-dl-extension-0.3.2.zip
├─ README.md
└─ LICENSE
```

---

## 5. 开发与测试

测试脚本用 Playwright 驱动系统 Edge 加载扩展（不需要下载浏览器内核）；`playwright-core` 默认取同级 `douyin-dl/node_modules/playwright-core`，也可设置 `PLAYWRIGHT_CORE` 指定路径。测试产物在 `tests/tmp/`，可随时删除。音轨测试首次运行会拉取 3.70 MiB 的 720P 样本 MP4（或设置环境变量 `SAMPLE_MP4` 指向本地文件）；纯 Node 核心测试不需要浏览器。

```powershell
node tests/test-audio-extract.js   # 音轨核心测试（Node）：字段/字节/M4A/moov-at-end/离线 Range 模拟服务/错误/命名
node tests/e2e-audio-extract.js    # 本地 MP4 提取 E2E：选文件 → 信息 → 提取下载 → 解码 PCM 哈希一致
node tests/e2e-video-audio.js      # 视频档位音轨 E2E：音轨参数/并列高亮/快捷按钮/大文件确认/720P 仅存音轨
node tests/e2e-album.js            # 图集 13 张：缩略图/单张下载/一键 Store ZIP/CRC32/取消打包
node tests/e2e-ui.js               # 视频完整窗口流程：无效输入、短链、探测、720P 下载、取消原画
node tests/e2e-extra.js            # 图集识别、已删除作品错误、DNR 规则、打开并复用独立窗口
node tests/e2e-audio.js            # 原声 MP3 识别、复制直链、下载并校验 ID3 文件头
node tests/e2e-audio-tracks.js     # 多音轨：AAC 音轨展示、复制/下载 .m4a 并校验 ftyp 头
node tests/test-filename.js        # 文件名规则：视频/音频/图集/实况/ZIP/长标题/保留名
node tests/e2e-fsa.js              # FSA 流式写盘（mock）：批量写入/取消保存框/中途取消
node tests/p0-capture.js           # 隐藏标签页抓 detail
node tests/p0-download.js          # 探测 + 原画下载（DNR / downloads API）
```

### 已完成实测（Edge / MV3 无头加载，v0.3.2）

| 用例 | 结果 |
|---|---|
| 档位音轨参数探测（`e2e-video-audio.js`，样本 `7720076653741901275`） | 4 个视频档位并行（2 路）探测；探测总耗时约 196 ms；原画 `AAC-LC 126k · 341.9 KiB`（5 次请求 / 25.8 KiB，moov 在文件尾）；1080P `HE-AAC 63k · 171.9 KiB`（3 次 / 19.1 KiB）；720P `AAC-LC 128k · 347.9 KiB`（3 次 / 24.6 KiB）；540P `AAC-LC 128k · 347.9 KiB`（3 次 / 24.4 KiB）；每行 title 含采样率/声道/时长/精确字节/请求统计 |
| 并列最佳音轨高亮（v0.3.2，`e2e-video-audio.js`） | `.audio-sub.best` 共 2 行，分别落在 720P 与 540P（均为 `AAC-LC 128k · 347.9 KiB`）；两行 title 均追加「并列 2 个档位，按实测码率，不代表主观听感」；原画（126k）与 1080P（63k）不高亮；4 个「仅存音轨」按钮探测完成后均可用；音频行「原声 MP3」不显示音轨子行/按钮 |
| 快捷按钮「仅存最佳音轨」（v0.3.2） | 按钮文案 `仅存最佳音轨（720P · AAC-LC 128k）`（并列 128kbps 中选视频体积更小的 720P：3.70 MiB vs 540P 4.01 MiB）；title 含「3.70 MiB」「体积更小」；点击后自动选中 720P 行并只保存 `… - 720P - 音轨.m4a`，无视频下载项 |
| 大档位确认框（v0.3.2） | 点击原画行「仅存音轨」弹 confirm：`该档位视频为 144.00 MiB，仅存音轨会先完整下载到内存再提取音频。\n推荐选择 720P（3.70 MiB，内嵌音轨 AAC-LC 128kbps）。\n是否继续？`；点取消后无进度框/无完成框/无 alert、未发起下载 |
| 720P「仅存音轨」（`e2e-video-audio.js`） | 下载文件名 `沐 枫 - 手牵手一起走在幸福的大街 - 720P - 音轨.m4a`；落盘 360,778 字节与内存提取一致；完成卡片 `720P 内嵌音轨 · AAC-LC 128kbps · 352.3 KiB · 用时约 0.7~1.1 秒 · 仅保存音轨`；整次流程只产生 1 个 m4a 下载，没有视频下载项；v0.3.2 提取后紧凑拷贝音频 Blob 并改用 `currentObjectUrl`，下载完成/取消/回退立即 `revokeObjectUrl` |
| 仅存音轨一致性 | 与本地 720P 样本 `extractMp4Audio` 结果逐字节相同；`inspectMp4`：AAC-LC、44100 Hz、2 声道、128 kbps、采样 958 个、音频 356,278 字节；浏览器解码 978,880 采样 / 44100 Hz / 双声道 / 22.196825 秒 |
| 本地音轨核心（`test-audio-extract.js`，720P 样本） | AAC-LC、44100 Hz、2 声道、22.196825 秒、128 kbps、958 采样、356,278 字节；提取 M4A 360,778 字节（`ftyp:32 + moov:4460 + mdat:356286`）；`moov` 重排到文件尾后提取结果逐字节相同；坏文件/越界/命名断言通过 |
| 远程 Range 探测离线单测（v0.3.2，`test-audio-extract.js`） | 本地 Node HTTP Range 模拟服务：moov 在前 3 次请求 / 25,188 字节（服务端统计与 `inspectMp4FromUrl` 返回值一致，远小于视频 3,878,506 字节）；重排 moov-at-end 文件 4 次请求 / 25,204 字节；服务器忽略 Range 返回 200 → 报「不支持 MP4 分段读取」；Content-Range 起始不匹配 → 报「与请求不一致」 |
| 本地提取 E2E（`e2e-audio-extract.js`） | 文件选择 → 约 55 ms 解析 → 信息 `AAC-LC · 44100 Hz · 2 声道 · 22.2 秒 · 128 kbps · 347.9 KiB` → 下载 `sample-720p - 音轨.m4a` 360,778 字节；原 MP4 与 M4A 解码 PCM 哈希（`3948160848` / `354529147`）完全一致；坏文件提示「不是有效的 MP4/MOV 文件（缺少 ftyp/moov 文件头）」 |
| 1080P 样本 HE-AAC（`test-audio-extract` 诊断） | HE-AAC、44100 Hz（ASC 核心 22050 + SBR）、2 声道、63 kbps、176,067 字节 → 178,665 字节；解码 PCM 哈希与原 MP4 一致（978,844 采样） |
| 图集（`e2e-album.js`，v0.2.0 回归） | 13 张样本探测约 2.6~4.0 秒、缩略图 13/13；单张 `… - 图片001.jpg` 711,109 字节 JPEG 头正确；ZIP `… - 图集.zip` 13 个 Store 条目、UTF-8 标志、CRC32/JPEG 头全部通过（10,727,201 字节）；取消打包提示正常 |
| 视频完整流程（`e2e-ui.js`，回归） | 版本 `v0.3.2`；短链解析 `7720076653741901275`；5 行档位（原画 2160×2880 / 144.00 MiB、1080P、720P、540P、原声 MP3）；复制直链一致；720P 下载 3,878,506 字节；取消原画后 `in_progress=0`、提示「下载已取消。」 |
| 原声与多音轨（`e2e-audio.js` / `e2e-audio-tracks.js`，回归） | 原声 `… - 原声.mp3` 944,701 字节、ID3 头；多音轨样本原声 + 音频 65kbps 2.68 MiB + 音频 52kbps 2.17 MiB；`… - 音频 65kbps.m4a` 2,808,373 字节、`ftypisom…mp41` |
| FSA 流式写盘（`e2e-fsa.js`，回归） | 默认不勾选；勾选后 720P 2 批写 3,878,506 字节并 `closed=true`；取消保存框提示「已取消选择保存位置」；中途取消 `aborted=true`、`removed=true`、提示「下载已取消。」 |
| 其它回归（`e2e-extra.js` / `test-filename.js` / `p0-capture.js`） | 图集识别/已删除作品错误/DNR 规则含 `image`/窗口复用通过；文件名单测通过；隐藏标签页抓 detail 约 2 秒成功，PING 版本 `0.3.2` |

---

## 6. 当前限制与后续

- **「仅存音轨」仍会下载所选档位完整视频到内存**（只是不保存视频文件）：720P/540P 3~4 MiB 很快；原画 144 MiB 会占用对应内存与流量。v0.3.2 对 > 50 MiB 的大档位增加了确认框与最佳音轨推荐，并在提取后拷贝紧凑音频 Blob、下载完成/取消立即释放对象 URL，避免视频内存长期滞留。真正的“只取音频采样块、不下载视频”的远程 Range 提取（v0.3.3+ 可选增强）尚未实现，评估标准是：实际常用作品里最高音轨是否经常只存在于大文件档位且码率明显更高；当前样本 720P/540P 已有 128 kbps AAC-LC，高于原画的 126 kbps，因此暂时不需要。
- 档位内嵌音轨参数探测只读取 `moov`，依赖 CDN 支持 `Range`（实测 douyinvod / 原始播放重定向节点返回 206 且要求带 Referer/UA，DNR 已处理；离线单测覆盖 206/Content-Range/忽略 Range 等分支）；若直链过期或服务器不支持 Range，音轨列显示「音轨参数未取到」，但不影响完整下载后提取。「最佳音轨」按 `bitrateKbps` 数值比较，不区分 AAC-LC 与 HE-AAC 的感知差异；码率并列最高时所有并列档位都会高亮，快捷按钮优先选视频体积更小的档位，标题注明不代表主观听感，请结合编码与码率自行选择。
- **本地 MP4 提取音轨**：支持 AAC / HE-AAC / ALAC → `.m4a`、MP3-in-MP4 → `.mp3`；不提供有损 MP3 重编码（不引入 `lamejs` / `ffmpeg.wasm`）；Opus / AC-3 / E-AC-3 / FLAC / PCM / AMR 等仅识别并提示不支持。真实样本端到端已验证 AAC-LC（720P）与 HE-AAC（1080P）；ALAC 与 MP3-in-MP4 走通用 remux / 直接拼帧路径，目前由分类单测覆盖，未找到真实样本做端到端解码验证。
- 远程 `inspectMp4FromUrl` 只用于读 `moov` 参数，不读取采样；MP4 提取仍只支持单编码描述音轨；`stz2` 等少见结构不支持；输出 > 4 GiB 会提示超限。
- 图集 / 图文：支持 `images[]` 图片原图、单张与 ZIP；不导出文案正文；图集单张/ZIP 始终走内存 Blob + `<a download>`，不受「流式写盘」影响。实况逻辑有合成单测，真实实况样本尚未验证。
- 视频 / 音频：支持原画/档位/原声/多 AAC 音轨；无 `music.play_url` 且无 `bit_rate_audio` 时不显示音频行；FSA 为可选模式，默认高速 Blob 模式；「仅存音轨」固定走内存 Blob 路径，忽略 FSA 勾选；FSA 完成后浏览器不暴露绝对路径。
- 保存位置：默认高速模式、图集、本地 MP4 提取与「仅存音轨」均保存到浏览器默认下载目录根下（`a[download]` 不能指定子目录，重名自动追加 ` (1)`）；视频/音频勾选 FSA 可经系统保存框选任意目录。
- 仅 Chromium 系（Chrome / Edge，`minimum_chrome_version` 111）；下载/提取期间请保持扩展窗口打开。
- 抖音接口改版时需同步调整 `open-player-main.js` 的 URL 匹配或 `core.js` 的 `parseWork` / `probeAlbum` 字段；直链均带临时签名，解析后请尽快使用。

---

## 7. 许可

MIT，见 `LICENSE`。实现思路参考了 `nowatermark`（Android 原生 UI + 系统 WebView 隐藏抓 detail）和原有油猴脚本（`ratio=default` 原画、`tkhd` 解析、文件名预算、Store ZIP 打包）。
