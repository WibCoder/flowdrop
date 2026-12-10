# FlowDrop 完整使用指南

本指南面向第一次使用 **FlowDrop** 的用户，带你从安装扩展、批量下载 **Google Flow Music（WAV / MP3）** 与 **Google Flow（720p MP4）**，到可选配置本机自动搬运与 MP4 抽纯 WAV，一步步跑通完整流程。

> 完整流程均在你**平时已登录 Google 账号的常规 Chrome 或 Edge 浏览器**中本地运行，无需第三方服务器，不上传任何账号信息或素材。

---

## 目录

1. [安装扩展（30 秒）](#1-安装扩展30-秒)
2. [在 Flow Music 批量下载音频（WAV / MP3）](#2-在-flow-music-批量下载音频wav--mp3)
3. [在 Google Flow 批量下载视频（720p MP4 等）](#3-在-google-flow-批量下载视频720p-mp4-等)
4. [按项目自动分目录归类](#4-按项目自动分目录归类)
5. [网址或域名变化时如何继续自动下载](#5-网址或域名变化时如何继续自动下载)
6. [可选：本机自动搬运 + Google Flow MP4 自动抽 WAV](#6-可选本机自动搬运--google-flow-mp4-自动抽-wav)
7. [常见问题排查（FAQ）](#7-常见问题排查faq)

---

## 1. 安装扩展（30 秒）

FlowDrop 为纯原生 Manifest V3 扩展，无需 Node.js、无需编译构建。

### 方式 A：直接下载 Releases 安装包（推荐普通用户）
1. 打开 [Releases 页面](https://github.com/WibCoder/flowdrop/releases)，下载最新版的 `flowdrop-v*.zip`。
2. 将压缩包解压到一个**不会被误删的固定文件夹**（例如 `D:\Tools\flowdrop`）。
3. 打开 Chrome，在地址栏输入 `chrome://extensions` 回车（Edge 用户输入 `edge://extensions`）。
4. 打开右上角的 **「开发者模式（Developer mode）」** 开关。
5. 点击左上角 **「加载已解压的扩展程序（Load unpacked）」**，选择刚才解压出来的目录（目录内应直接包含 `manifest.json`）。

### 方式 B：克隆源码加载（适合开发者或同步使用 `sync/` 脚本）
```bash
git clone https://github.com/WibCoder/flowdrop.git
```
在 `chrome://extensions` 开启开发者模式后，点击「加载已解压的扩展程序」，选择仓库中的 **`flowdrop/extension`** 文件夹。

> **小建议**：安装完成后，点击浏览器地址栏右侧的拼图图标，将 **FlowDrop** 固定（Pin）到工具栏，方便后续一键切换面板或为新域名授权。

---

## 2. 在 Flow Music 批量下载音频（WAV / MP3）

1. 在已登录的 Chrome / Edge 中打开任意 Flow Music 页面：
   - 会话页：`https://www.flowmusic.app/session/<id>`
   - 我的歌曲库：`https://www.flowmusic.app/library/my-songs`
   - 单曲页：`https://www.flowmusic.app/song/<id>`
2. 页面右下角会自动出现 **「FlowDrop · N 项」** 黑色悬浮胶囊，点击展开面板。
3. 确认面板顶部设置：
   - **格式**：默认为 **`WAV 无损`**（也可切换为 `MP3`）。
   - **间隔**：默认 `1.8s`，曲目特别多或网速较慢时可适当调大到 `2.8s` / `4.0s`。
   - **分目录归类**：默认勾选。
4. 筛选并选择要下载的曲目：
   - 可在搜索框输入关键词（例如 `bgm`、`battle`）快速筛选；
   - 点击 **「全选」** / **「仅未下」** / **「清空」**，或单独勾选某几首；
   - 想只试下 1 首，可直接点该条目最右侧的 **`⬇`** 按钮。
5. 点击 **「一键下载 (N)」**，插件会按顺序逐首下载，并自动把 Flow Music 原始的 `UUID.AudioFormat.WAV` 文件名整理为清晰的 `<曲名>_<8位ID>.wav`。

### 三层自动兜底机制
Flow Music 下载内置了三层降级策略，保证长期可用：
1. 优先通过扩展 `chrome.downloads` 同源直连下载（不占标签页内存、无需反复弹出菜单）；
2. 若直连受限，自动切换为页内 `fetch` 流下载；
3. 若未来接口路径变动，自动降级为模拟点击页面上的 `More options → Download → WAV/MP3` 菜单。

---

## 3. 在 Google Flow 批量下载视频（720p MP4 等）

1. 在已登录的 Chrome / Edge 中打开你的 Google Flow 项目页：
   - `https://flow.google.com/project/<project-id>`
   - 也兼容单条编辑页 `/project/<project-id>/edit/<clip-id>` 与旧入口 `https://labs.google/fx/tools/flow`
2. 点击页面右下角 **「FlowDrop」** 展开面板。
3. **如果项目内卡片较多，先点一次「滚动扫全页」**：
   - Google Flow 会对视口外的卡片做懒加载；点一次「滚动扫全页」会自动滚动扫描整页并识别出所有卡片。
   - 同一提示词生成多版（如 `x2` / `x4`）时，面板会自动以 `(#1)`、`(#2)` 区分，不会漏下也不会重复点同一张卡。
4. 确认画质与音频导出设置：
   - **画质**：默认锁定 **`720p 原始尺寸 (免点数)`**，代码层已显式避开消耗点数的 4K 超分选项，防止误扣点数；如需其他格式，可按需手动切换 `1080p 高清` 或 `270p GIF`。
   - **自动抽 WAV（v2.0 内置，无需 FFmpeg）**：默认 **`导出：MP4 + 自动抽 WAV`**（同时保留原视频并直接在浏览器内解码输出 16-bit PCM `.wav`），也可切换为 **`仅保存 WAV`** 或 **`仅保存原 MP4`**；勾选 **`裁静音`** 可自动温和裁掉头尾空白静音。
5. 勾选需要下载的片段，点击 **「一键下载 (N)」**（面板会显示顶部总进度条与单条实时进度条）。

> **首次批量下载提示**：第一次在 Google Flow 连续下载多个文件时，Chrome 地址栏右侧可能会弹出 **「此网站尝试下载多个文件」**，点击一次 **「始终允许」** 即可，后续批量下载不会再被拦截。

---

## 4. 自选本地项目目录与分目录归类

FlowDrop v2.0 支持**两种保存目的地**，面板下方会实时预览最终保存路径：

### 方式 A：直写硬盘任意项目目录（推荐，无需跑搬运脚本）
1. 点击面板中的 **「📁 选择本地保存目录（可选）」**，在系统对话框里直接挑目标工程目录（例如 `D:\workspaces\MyGame\assets\sfx-raw`）。
2. **默认平铺直写**：选好自定义目录后，会自动取消勾选「分目录」，文件直接落进你选中的文件夹（所见即所得）；如果你选的是项目总目录，想自动区分 `FlowMusic/` 和 `GoogleFlow/`，手动重新勾选「分目录」即可。
3. **自动记住目录**：每个会话 / 项目页都会在本地 IndexedDB 中记住上次绑定的目录（重启浏览器后首次点击下载会弹一次 Chrome 原生授权确认，点一次「允许」后本轮全部静默直写）。点击目录右侧的 **`✕`** 可随时恢复回默认的 `Downloads` 目录。

### 方式 B：使用默认 `Downloads` 目录（不选自定义目录时）

| 模式 | 操作方式 | Flow Music 保存位置 | Google Flow 保存位置 |
| --- | --- | --- | --- |
| **按自定义项目归类** | 在面板「项目文件夹」填入项目名（如 `MyGame`） | `Downloads/MyGame/FlowMusic/` | `Downloads/MyGame/GoogleFlow/` |
| **自动按页面标题归类** | 「项目文件夹」留空 | `Downloads/FlowMusic/<会话名>/` | `Downloads/GoogleFlow/<项目名>/` |
| **平铺保存** | 取消勾选「分目录」 | `Downloads/` | `Downloads/` |

- **自动记忆绑定**：你为某个会话或项目页填过一次「项目文件夹」后，扩展会按 URL 记住绑定，下次再打开该页面会自动回填。
- **跨站一键复用**：在 Flow Music 填完 `MyGame` 后，切到 Google Flow 页面时，输入框右侧会出现 **「用『MyGame』」** 快捷按钮，点一下即可把 BGM 和 SFX 归到同一个项目目录。

---

## 5. 网址或域名变化时如何继续自动下载

FlowDrop 从设计上避免写死任何具体项目或会话链接：

- **同域名下切换不同会话 / 项目 / 单曲页**：内置 SPA 路由监听器，切换项目无需刷新页面，自动重新扫描新页面内容。
- **如果未来 Google 更换了全新域名**：
  1. 在浏览器中打开新域名页面；
  2. 点击浏览器右上角工具栏中的 **FlowDrop 图标**；
  3. 点击 **「在当前域名启用并记住」**，在 Chrome 弹出的授权框点击允许；
  4. 扩展会永久记住该域名并立即注入悬浮面板（站点识别优先基于页面 DOM 特征而非仅靠域名，并内置通用按钮兜底模式）。
  - 如果只想临时用一次而不记住域名，可点 **「仅本次在当前页启动面板」**。
  - 后续不需要某个自定义域名时，可在工具栏弹窗的「已记住的自定义域名」列表中点击 **「移除」**。

---

## 6. 可选：本机自动搬运 + Google Flow MP4 自动抽 WAV

如果你希望下载后的文件**自动搬进硬盘上对应的游戏/媒体工程目录**（突破 `Downloads` 目录限制），并顺手把 Google Flow 的 MP4 拟音视频**自动抽成 48kHz 纯 WAV 音效**，可以使用仓库内置的 `sync/flow_sync.py`。

### 环境要求
- Python 3.9+（仅用标准库，**无需 `pip install` 任何第三方包**）
- 若启用 MP4 自动抽 WAV：需本机安装 `ffmpeg` 并加入系统 `PATH`（或在配置中通过 `ffmpeg_path` 指定完整路径）

### 配置步骤
1. 将模板文件 `sync/routes.example.json` 复制一份并命名为 **`sync/routes.local.json`**（该文件名已加入 `.gitignore`，不会误提交到 Git）。
2. 编辑 `sync/routes.local.json`，填入你的项目映射：
   ```json
   {
     "downloads_dir": "~/Downloads",
     "mode": "move",
     "poll_interval_sec": 2.0,
     "stable_wait_sec": 1.5,
     "ffmpeg_path": "ffmpeg",
     "mp4_to_wav": {
       "enabled": true,
       "sample_rate": 48000,
       "channels": 2,
       "trim_silence": false,
       "keep_original_mp4": true,
       "wav_subfolder": "wav"
     },
     "projects": {
       "MyGame": {
         "aliases": ["MyGame-SFX"],
         "flow_music_dest": "D:/workspaces/MyGame/assets/audio/bgm-raw",
         "google_flow_dest": "D:/workspaces/MyGame/assets/audio/sfx-raw",
         "wav_dest": "D:/workspaces/MyGame/assets/audio/sfx-raw/wav",
         "generic_dest": "D:/workspaces/MyGame/assets/downloads"
       }
     }
   }
   ```
   - `mode`：`"move"`（搬运后清空 Downloads）或 `"copy"`（保留 Downloads 备份）。
   - `aliases`：项目别名。即使你在 Google Flow 面板留空项目名（使用了 Google Flow 自己的项目标题如 `MyGame-SFX`），只要配进 `aliases` 也能自动命中归类。
   - `mp4_to_wav.trim_silence`：设为 `true` 可自动温和裁掉头尾空白静音；默认 `false` 保留完整原始时长。
   - `mp4_to_wav.keep_original_mp4`：默认 `true` 保留源 MP4；设为 `false` 则仅保留抽出的 WAV。

### 运行方式（两种模式任选）
- **预览模式（先看会搬哪些文件，不做任何修改）**：
  ```bash
  python sync/flow_sync.py --dry-run
  ```
- **推荐：单次手动搬运（零常驻，下完一批跑一次）**：
  - 命令行：`python sync/flow_sync.py`
  - Windows 直接双击：`sync/run_once.bat`
- **持续后台监听（适合长时间集中高频生成素材）**：
  - 命令行：`python sync/flow_sync.py --watch`（支持修改 `routes.local.json` 热重载，按 `Ctrl+C` 退出）
  - Windows 直接双击：`sync/run_watch.bat`

### 内置安全保护
- 自动忽略 `.crdownload`、`.part`、`.tmp` 等未下载完的临时文件，并等待文件大小与修改时间稳定后再移动；
- 按内容 SHA-256 去重：遇到完全相同的文件自动跳过，遇到同名但内容不同的文件自动追加 `_2`、`_3`，绝不覆盖旧资产；
- WAV 抽取先写入 `.tmp.wav` 临时文件，成功后原子重命名为 `.wav`，避免下游引擎读到半截文件。

---

## 7. 常见问题排查（FAQ）

### Q1：打开页面后右下角没出现「FlowDrop」胶囊？
- 确认扩展在 `chrome://extensions` 中处于开启状态，且当前页面已经加载完成（可刷新一次页面）。
- 如果网站启用了新域名，点工具栏里的 **FlowDrop 图标** → 点 **「在当前域名启用并记住」**。

### Q2：Google Flow 页面上只扫到了部分视频卡片？
- Google Flow 使用懒加载网格，请点击面板上的 **「滚动扫全页」**，再勾选下载。

### Q3：批量下载 Google Flow 时只有第 1 个下成功，后面停了？
- 通常是浏览器拦截了同站多文件下载。看地址栏右侧是否有拦截图标，选择 **「始终允许此网站下载多个文件」**，然后点击面板上的 **「仅未下」→「一键下载」** 补齐剩余条目。

### Q4：某首曲目或视频提示「已下」或「⏭ 跳过」，但我删了本地文件或想强制重下？
- FlowDrop 内置 **`☑ 跳过重复`** 两层校验（下载前同名预检 + 写盘前 SHA-256 内容去重，且在 `Downloads` 模式下会自动核实原文件是否仍在磁盘上）；
- 若想强制保存一份新副本，取消勾选面板顶部的 **`跳过重复`** 再点单条 **`⬇`** 即可；
- 如需批量重置全部记录与内容指纹缓存，点工具栏的 **FlowDrop 图标** → 点击 **「清除“已下载”标记」**，再在面板点一次 **「扫描」**。

### Q5：如何更新到新版本？
- **Releases 用户**：下载新版 ZIP 解压覆盖原文件夹，然后在 `chrome://extensions` 点击 FlowDrop 卡片上的 **刷新图标** 即可。
- **Git 用户**：在仓库目录执行 `git pull`，再到 `chrome://extensions` 点刷新图标。

### Q6：运行 `flow_sync.py` 提示 `ffmpeg not found`？
- 说明系统 `PATH` 里找不到 `ffmpeg`：可安装 FFmpeg（Windows 可用 `winget install Gyan.FFmpeg`），或在 `sync/routes.local.json` 里把 `ffmpeg_path` 改成绝对路径（例如 `"C:/ffmpeg/bin/ffmpeg.exe"`）。如果只需要搬运不需要抽 WAV，将 `mp4_to_wav.enabled` 改为 `false` 即可。
