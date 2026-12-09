# Flow Batch Downloader

[![Manifest V3](https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-2563eb.svg)](#安装方式)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)

一款轻量、零依赖、100% 本地运行的 Chrome / Edge 浏览器扩展，用于在你**已登录的常规浏览器**中一键批量下载 **Google Flow Music（WAV / MP3）** 与 **Google Flow（720p 原始尺寸 MP4 等）** 生成的个人素材，并支持按项目自动分目录归类与命名整理。

> A lightweight, zero-dependency, local-only Manifest V3 browser extension for batch-downloading your own generated assets from **Google Flow Music** (`WAV`/`MP3`) and **Google Flow** (`720p` original `MP4`, `1080p`, `GIF`), with automatic per-project folder organization and future domain-change support.

---

## 核心功能

- **一键筛选与串行队列下载**
  - 自动扫描当前页面已生成的音频/视频卡片，支持按关键词筛选、全选、反选、「仅未下载」、单条重试与随时停止。
  - 串行队列 + 可调间隔（`1.2s` ~ `4.0s`），避免高并发触发限流或内存 `blob:` 堆积。
- **双站深度适配 + 多层兜底**
  - **Flow Music**：支持 `WAV 无损` / `MP3`；优先通过浏览器同源直连下载并自动修复 `.AudioFormat.WAV` 原始 UUID 文件名为 `<曲名>_<8位ID>.wav`，接口变动时自动降级为页内 `fetch` 或页面菜单自动点击。
  - **Google Flow**：默认锁定 **`720p 原始尺寸 (免点数)`**，显式规避消耗点数的 4K 超分选项；支持自动区分同提示词多版（`#1` / `#2`），并提供「滚动扫全页」发现懒加载卡片。
- **按项目自动分目录归类**
  - 支持在面板内填写 **项目文件夹**（如 `MyGame`），并按当前会话/项目 URL 自动记忆绑定：
    - Flow Music → `Downloads/<项目名>/FlowMusic/<曲名>_<ID>.wav`
    - Google Flow → `Downloads/<项目名>/GoogleFlow/<文件名>.mp4`
  - 留空时自动识别当前页面的项目名或会话名（`Downloads/GoogleFlow/<项目名>/`、`Downloads/FlowMusic/<会话名>/`），支持实时保存路径预览。
- **网址 / 域名变动自动适应**
  - 内置匹配 `flowmusic.app`、`flowmusic.google`、`flow.google.com`、`labs.google/fx/tools/flow` 下的全部会话与项目路由，支持 SPA 无刷新切页自动重扫。
  - 若未来站点更换全新域名，只需在新页面点扩展图标 → **「在当前域名启用并记住」**，即可持久生效（DOM 特征识别 + 通用兜底模式）。

---

## 目录结构

```text
flow-batch-downloader/
├── extension/              # Chrome / Edge 直接加载此目录
│   ├── manifest.json       # Manifest V3 配置
│   ├── background.js       # 下载路由、自动命名、自定义域名持久化
│   ├── content.js          # Shadow DOM 悬浮面板 + 双站适配器
│   ├── popup.html          # 工具栏弹窗界面
│   ├── popup.js            # 新域名一键授权与管理
│   └── icons/              # 扩展图标 (16 / 48 / 128)
├── scripts/
│   └── pack_release.py     # 一键打包 extension/ 为 dist/*.zip（用于 GitHub Releases）
├── CHANGELOG.md
├── LICENSE
└── README.md
```

---

## 安装方式

无需构建工具，30 秒直接加载：

1. 克隆或下载本仓库到本地。
2. 在 Chrome 打开 `chrome://extensions`（Edge 打开 `edge://extensions`）。
3. 开启右上角 **开发者模式（Developer mode）**。
4. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本仓库中的 **`extension`** 文件夹。

---

## 使用说明

1. 在你已登录 Google 账号的 Chrome / Edge 中打开：
   - Flow Music 会话/曲库/单曲页（如 `https://www.flowmusic.app/session/...`）
   - Google Flow 项目/编辑页（如 `https://flow.google.com/project/...`）
2. 页面右下角会自动出现 **「Flow 下载助手」** 悬浮按钮，点击展开面板：
   - 可选填写 **项目文件夹**（方便将同一项目的 BGM 和 SFX 归到同一个目录）。
   - 选择导出格式/画质（Flow Music 默认 `WAV 无损`；Google Flow 默认 `720p 原始尺寸 (免点数)`）。
   - Google Flow 条目较多时，可先点 **「滚动扫全页」** 触发懒加载后再勾选下载。
   - 首次在 Google Flow 批量下载时，若地址栏出现「允许此网站下载多个文件」提示，点击 **「始终允许」** 即可。

---

## 打包发布包（GitHub Releases）

```bash
python scripts/pack_release.py
```

执行后会在 `dist/` 目录生成 `flow-batch-downloader-v<version>.zip`，可直接上传到 GitHub Releases。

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
