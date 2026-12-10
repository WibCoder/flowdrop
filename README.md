# FlowDrop

[![Manifest V3](https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-2563eb.svg)](#安装方式)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)
[![Usage Guide](https://img.shields.io/badge/文档-完整使用指南-06b6d4.svg)](docs/USAGE.md)

一款轻量、零依赖、100% 本地运行的 Chrome / Edge 浏览器扩展，用于在你**已登录的常规浏览器**中一键批量下载 **Google Flow Music（WAV / MP3）** 与 **Google Flow（720p 原始尺寸 MP4 等）** 生成的个人素材，并支持按项目自动分目录归类与命名整理。

> 详细图文步骤、本机自动搬运与 MP4 抽 WAV 教程及常见问题排查，请查看 **[完整使用指南（docs/USAGE.md）](docs/USAGE.md)**。

> A lightweight, zero-dependency, local-only Manifest V3 browser extension for batch-downloading your own generated assets from **Google Flow Music** (`WAV`/`MP3`) and **Google Flow** (`720p` original `MP4`, `1080p`, `GIF`), with automatic per-project folder organization and future domain-change support.

---

## 核心功能

- **一键筛选与串行队列下载**
  - 自动扫描当前页面已生成的音频/视频卡片，支持按关键词筛选、全选、反选、「仅未下载」、单条重试与随时停止。
  - 串行队列 + 可调间隔（`1.2s` ~ `4.0s`），避免高并发触发限流或内存 `blob:` 堆积。
- **双站深度适配 + 插件内直出 WAV（零 FFmpeg / 零脚本）**
  - **Flow Music**：支持 `WAV 无损` / `MP3`；优先同源直连并自动将 `.AudioFormat.WAV` 修复为 `<曲名>_<8位ID>.wav`，接口变动自动三级降级。
  - **Google Flow**：默认锁定 **`720p 原始尺寸 (免点数)`**，显式避开扣点数的 4K 超分；**内置纯浏览器 MP4 自动转 16-bit PCM WAV**（调用 Chrome 原生 `decodeAudioData`，支持 `MP4 + 自动抽 WAV` / `仅保存 WAV` / `仅保存原 MP4` 三档切换及可选「裁静音」）。
- **直写硬盘任意项目目录（突破 `Downloads` 限制）**
  - 面板内置 **「📁 选择本地保存目录」**（基于浏览器原生 File System Access API），可直接把音频/视频落盘到任意盘符的工程目录（默认平铺直写，按页面 URL 记住绑定，支持一键复用上次目录）；未选目录时自动回退到 `Downloads/<项目名>/`。
  - 配备顶部总进度条、单条实时字节/百分比进度条，以及 **`☑ 跳过重复`** 两层防重校验（下载前同名预检 + 写盘前 SHA-256 内容哈希去重，哪怕原文件已改名也能识别跳过）。
- **网址 / 域名变动自动适应**
  - 内置匹配 `flowmusic.app`、`flowmusic.google`、`flow.google.com`、`labs.google/fx/tools/flow` 下的全部会话与项目路由，支持 SPA 无刷新切页自动重扫。
  - 若未来站点更换全新域名，只需在新页面点扩展图标 → **「在当前域名启用并记住」**，即可持久生效（DOM 特征识别 + 通用兜底模式）。

---

## 目录结构

```text
flowdrop/
├── extension/              # Chrome / Edge 直接加载此目录
│   ├── manifest.json       # Manifest V3 配置
│   ├── page_hook.js        # MAIN 世界轻量 Blob 捕获钩子（支持浏览器内转 WAV 与直写目录）
│   ├── background.js       # 下载路由、进度回报、自动命名、自定义域名持久化
│   ├── content.js          # Shadow DOM 悬浮面板 + 双站适配器 + 纯 JS WAV 编码器
│   ├── popup.html          # 工具栏弹窗界面
│   ├── popup.js            # 新域名一键授权与管理
│   └── icons/              # 扩展图标 (16 / 48 / 128)
├── sync/                   # 可选：本机自动搬运 + Google Flow MP4 自动抽 WAV
│   ├── flow_sync.py        # 零第三方依赖 Python 脚本（支持单次/监听/预览）
│   ├── routes.example.json # 路由配置模板（复制为 routes.local.json 使用，已 gitignore）
│   ├── run_once.bat        # Windows 双击搬运一次
│   └── run_watch.bat       # Windows 双击持续监听
├── docs/
│   └── USAGE.md            # 完整使用指南与常见问题排查（FAQ）
├── scripts/
│   └── pack_release.py     # 一键打包 extension/ 为 dist/*.zip（用于 GitHub Releases）
├── CHANGELOG.md
├── LICENSE
└── README.md
```

---

## 安装方式

无需构建工具，30 秒直接加载：

1. 前往本仓库右侧 **[Releases](https://github.com/WibCoder/flowdrop/releases)** 下载最新 `flowdrop-v*.zip` 并解压（或直接 `git clone` 本仓库）。
2. 在 Chrome 打开 `chrome://extensions`（Edge 打开 `edge://extensions`）。
3. 开启右上角 **开发者模式（Developer mode）**。
4. 点击 **加载已解压的扩展程序（Load unpacked）**，选择解压后的文件夹（若为 `git clone`，选择仓库中的 **`extension`** 文件夹）。

---

## 使用说明

1. 在你已登录 Google 账号的 Chrome / Edge 中打开：
   - Flow Music 会话/曲库/单曲页（如 `https://www.flowmusic.app/session/...`）
   - Google Flow 项目/编辑页（如 `https://flow.google.com/project/...`）
2. 页面右下角会自动出现 **「FlowDrop」** 悬浮按钮，点击展开面板：
   - 可选填写 **项目文件夹**（方便将同一项目的 BGM 和 SFX 归到同一个目录）。
   - 选择导出格式/画质（Flow Music 默认 `WAV 无损`；Google Flow 默认 `720p 原始尺寸 (免点数)`）。
   - Google Flow 条目较多时，可先点 **「滚动扫全页」** 触发懒加载后再勾选下载。
   - 首次在 Google Flow 批量下载时，若地址栏出现「允许此网站下载多个文件」提示，点击 **「始终允许」** 即可。

---

## 可选：本机自动搬运 + Google Flow MP4 自动抽 WAV

Chrome 扩展受浏览器沙箱限制，只能写到 `Downloads` 目录。若希望下载完**自动搬进硬盘对应工程目录**，并把 Google Flow 下载的 MP4 拟音视频**自动抽取为纯 WAV**，可使用内置的 `sync/flow_sync.py`（纯 Python 3 标准库，抽 WAV 需要本机安装 `ffmpeg`）：

1. 复制 `sync/routes.example.json` 为 `sync/routes.local.json`（已加入 `.gitignore`，不会上传个人路径到 GitHub），填好你的项目目标路径。
2. 运行方式：
   - **预览模式（不改动文件）**：`python sync/flow_sync.py --dry-run`
   - **单次搬运**：`python sync/flow_sync.py`（Windows 可直接双击 `sync/run_once.bat`）
   - **持续后台监听**：`python sync/flow_sync.py --watch`（Windows 可直接双击 `sync/run_watch.bat`，改完配置自动热加载）
3. 主要特性：
   - 同时兼容两种目录结构：`Downloads/<项目名>/FlowMusic|GoogleFlow/` 与 `Downloads/GoogleFlow/<项目名或别名>/`。
   - 自动忽略 `.crdownload` / `.tmp` 临时文件并等待文件大小稳定后再搬运；按 SHA-256 去重、不覆盖已有不同文件。
   - 自动调用 `ffmpeg` 将 Google Flow 的 MP4 原子写出为 48kHz 16-bit PCM WAV（可选 `trim_silence` 裁静音、`keep_original_mp4` 是否保留原视频）。

---

## 打包发布包（GitHub Releases）

```bash
python scripts/pack_release.py
```

执行后会在 `dist/` 目录生成 `flowdrop-v<version>.zip`，可直接上传到 GitHub Releases。

---

## 权限与隐私声明

- **100% 本地运行**：不包含任何统计埋点、广告或第三方后端服务器；不会上传你的账号信息、Cookie 或生成内容。
- **仅在用户主动操作下运行**：所有下载均复用你当前浏览器的已登录会话，仅用于整理和导出你自己生成的素材。
- 权限说明：
  - `downloads`：触发下载、自动命名并归类到 `Downloads` 对应子目录。
  - `storage`：本地保存你的设置、项目文件夹绑定和“已下载”标记。
  - `activeTab` / `scripting` / `optional_host_permissions`：仅在你点击「在当前域名启用并记住」时，为新域名动态注入扩展。

---

## 免责声明

本项目为个人效率工具，与 Google 无任何关联。请遵守目标平台的服务条款，仅用于下载和管理你拥有合法权限的个人创作素材。

## License

[MIT](LICENSE)
