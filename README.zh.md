<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · **简体中文** · [Español](README.es.md) · [Français](README.fr.md) · [Português](README.pt.md)

**在自己的电脑上用开放的 AI 模型创作和编辑图像：一个原生应用，集成 FLUX.3 Image Klein、Qwen-Image 2.1、Krea 2 Turbo、Ideogram 4.0、Fibo 2.0 和 MiniMax H3-Image。无需 Python、云服务或订阅。**

[![许可证](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![星标](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![最近提交](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![持续集成](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![开发状态](https://img.shields.io/badge/status-work_in_progress-f59e0b?style=flat-square)](#开发状态)

![Art Studio：正在生成图像](docs/screenshots/wip-create.jpg)

</div>

> **正在开发中。** Art Studio 正在公开开发，尚无任何发布版本，代码每天都在变化。首次发布前，请勿用于正式工作。
> 截图来自开发版，界面为俄语；发布版截图将随首次发布提供。

## 项目简介

**Art Studio** 是一款桌面图像工作室，让你用自己的显卡运行最新的开放图像模型。写下想要的画面，选择模型，就能在作品流中查看结果、对比效果、继续调整或保存。应用会自行下载模型、LoRA 和引擎，并在运行前估算显存需求，告诉你当前显卡能否运行所选模型。

这是一款**完全原生的应用**：Rust 服务与 React 界面都在 Tauri 中运行，[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) 引擎在同一进程内通过 CUDA 或 Vulkan 运行。它与 [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) 和 [Speech Studio](https://github.com/timoncool/speech-studio) 属于同一系列：界面操作一致，智能体都通过 MCP 接入，模型可在这些应用间共享，无需重复下载。

## 面向 AI 智能体

Art Studio 运行时会在 `http://127.0.0.1:8798/mcp` 提供 MCP 服务。Claude Code、Claude Desktop、Cursor 或 Codex 等客户端可以通过同一套代码执行界面上的操作：生成图像、浏览和安装模型、制作对比网格，以及查看作品库和任务队列。

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

其他客户端的配置：`{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`。
服务提供的技能说明见 [docs/mcp-skill.md](docs/mcp-skill.md)；请先调用 `studio_status` 工具。

## 开发状态

**当前开发版中已可用**（已在实际运行的界面中验证）：

- **首次运行**：应用会识别显卡、推荐适合的模型套件，并下载缺少的文件，支持断点续传和校验，直至生成第一张图。
- **图像生成**：输入提示词，选择模型和尺寸，结果会显示在作品流中。FLUX.3 Image Klein 和 Krea 2 Turbo 已在 RTX 4090 上验证。
- **对比网格**：最多可沿三个维度对比提示词、模型、LoRA 强度、随机种子和尺寸，并将网格保存为图像。
- **模型**：提供六套模型，列出不同显卡的显存要求，支持一键安装整套模型；也可浏览 Civitai 和 Hugging Face 上的模型卡片、示例和 LoRA。
- **引擎**：提供适用于 CUDA 12 和 Vulkan 的 stable-diffusion.cpp 构建版本，可通过签名目录更新引擎，无需发布新版应用。
- **MCP**：服务的每条路由都对应一个智能体工具。
- **六种界面语言**：英语、俄语、中文、西班牙语、法语和葡萄牙语。

**计划分阶段实现**：直接在打开的图像上编辑（图层、点击或文字选区、填充和移除、扩图、文字和色彩调整），放大与细节增强，按姿势、深度或线稿控制生成，支持语义搜索的作品库，可选的云端模型，工作流和批处理，在自己的显卡上训练 LoRA，插件和开放 API，以及 Linux 和 macOS 构建版本。

## 模型套件

| 套件 | 用途 | 显存 |
|---|---|---|
| FLUX.3 Image Klein | 轻量：快速出图和参考图编辑 | 8 GB 起（使用内存交换时 4 GB 起），也支持 CPU |
| Qwen-Image 2.1 | 主力：Turbo 版侧重速度，完整版侧重画质 | 12 GB 起（使用内存交换时 8 GB 起） |
| Krea 2 Turbo | 照片风格图像 | 12 GB 起 |
| Ideogram 4.0 | 在图像中呈现文字 | 12 GB 起 |
| Fibo 2.0 | 用结构化提示词控制构图 | 12 GB 起 |
| MiniMax H3-Image | 追求最高画质 | 24 GB 起 |

应用会在下载前显示各模型的许可证。

## 从源码构建

Windows 10/11 x64、Rust 稳定版（MSVC）、Node.js 24。

```bash
cargo build -p art-server
cargo test --workspace
cd frontend && npm ci && npm run build
```

选择一个数据目录来运行服务，然后打开 `http://127.0.0.1:8798/`：

```bash
ART_STUDIO_ROOT=<folder> ART_STUDIO_PORT=8798 STUDIO_TELEMETRY=0 target/debug/art-server
```

构建桌面外壳：`cargo build --manifest-path desktop/src-tauri/Cargo.toml`。完整检查流程见 [AGENTS.md](AGENTS.md)，CI 会在每次推送时运行这些检查。

### 在 Windows 上手动安装组件

下表路径均相对于 Art Studio 的数据目录。在 Windows 上，若可写，则使用可执行文件所在的目录，否则使用 `%LOCALAPPDATA%\Art Studio`。便携版始终使用可执行文件所在的目录。如果设置了 `ART_STUDIO_ROOT`，则用它指定数据目录。

<!-- downloads:start -->
<!-- downloads:end -->

## 工作原理

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 项目架构：服务、引擎接口与适配器，以及界面。
- [docs/DECISIONS.md](docs/DECISIONS.md) — 设计决策及其理由。
- [docs/SOURCES.md](docs/SOURCES.md) — 各处复用代码的来源。
- [AGENTS.md](AGENTS.md) — 代码规范。

更新若要修改作品库索引，Art Studio 会先在同一目录下将其备份为 `library.db.schema-N.bak`，并保留该备份。若要回滚，请先关闭 Art Studio，安装较早的版本，删除 `library.db`、`library.db-wal` 和 `library.db-shm`，然后将备份重命名为 `library.db`。更新不会改动图像及其记录。

## [@timoncool](https://github.com/timoncool) 的其他项目

| 项目 | 简介 |
|---|---|
| [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) | 在自己的显卡上生成完整歌曲，曲谱可编辑 |
| [Speech Studio](https://github.com/timoncool/speech-studio) | 离线配音和转录，支持克隆声音 |
| [Dub Studio](https://github.com/timoncool/dub-studio) | 用原说话者的声音为视频配制其他语言的音轨 |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | AI 音乐工作室，支持歌曲、人声、翻唱和视频 |
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | 用 MiniMax Music 3 生成完整曲目 |
| [VideoSOS](https://github.com/timoncool/videosos) | AI 视频制作 |
| [civitai-mcp-ultimate](https://github.com/timoncool/civitai-mcp-ultimate) | 以 MCP 服务的形式提供 Civitai API |

## 作者

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) | [neuro-cartel.com](https://neuro-cartel.com) | [ArtGeneration.me](https://artgeneration.me)

## 致谢

- leejet 的 [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) — 本项目使用其分支作为引擎。
- 模型作者：Black Forest Labs（FLUX.3 Image Klein）、Qwen（Qwen-Image 2.1）、Krea（Krea 2）、Ideogram（Ideogram 4.0）、Bria（Fibo 2.0）、MiniMax（H3-Image）。
- [ONNX Runtime](https://github.com/microsoft/onnxruntime)、[Tauri](https://tauri.app)、[React](https://react.dev)、[cosmic-text](https://github.com/pop-os/cosmic-text) 及 [Onest](https://fonts.google.com/specimen/Onest) 字体。
- [Civitai](https://civitai.com) 和 [Hugging Face](https://huggingface.co) 提供的模型目录。
- 所有复用代码及其对应提交见 [docs/SOURCES.md](docs/SOURCES.md)。

## 支持开发

<!-- donate:start -->
<p>
<a href="https://app.lava.top/timoncool"><img src=".github/donate/zh-lava-button-2f0873f1.svg" alt="任何国家，包括中国。一次性捐助 · 每月支持。Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/zh-boosty-button-66348464.svg" alt="来自俄罗斯、白俄罗斯和独联体。每月订阅。Visa / Mastercard，任何国家（美元、欧元）· 俄罗斯银行卡（Mir）· SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.zh.md"><b>所有支持方式及操作说明</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">网页捐助指南</a>
</p>
<!-- donate:end -->

## 许可证

[MIT](LICENSE)。模型各有自己的许可证，应用会在每次下载前显示。
