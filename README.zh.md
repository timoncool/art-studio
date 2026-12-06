<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · **简体中文** · [Español](README.es.md) · [Français](README.fr.md) · [Português](README.pt.md)

**在自己的电脑上用开放的 AI 模型创作和编辑图像：一个原生应用，集成 FLUX.3 Image Klein、Qwen-Image 2.1、Krea 2 Turbo、Ideogram 4.0、Fibo 2.0 和 MiniMax H3-Image。无需 Python、云服务或订阅。**

[![发行版](https://img.shields.io/github/v/release/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/releases/latest)
[![许可证](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![星标](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![最近提交](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![持续集成](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![测试版](https://img.shields.io/badge/status-beta_0.0.1-3b82f6?style=flat-square)](#开发状态)

![Art Studio：正在生成图像](docs/screenshots/wip-create.jpg)

</div>

> **公开测试版（0.0.1）。** 请在 [Releases](https://github.com/timoncool/art-studio/releases/latest) 页面下载 Windows、Linux 和 macOS 安装包。引擎和模型目录可独立于应用程序更新。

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

- **首次运行**：应用会识别显卡、推荐适合的模型套件，并下载缺少的文件，支持断点续传和 SHA-256 校验。
- **图像生成**：提示词、模型和尺寸、实时步骤预览、变体、预设、风格、LoRA 堆叠与参考图；FLUX.3 Image Klein 和 Krea 2 Turbo 已在 RTX 4090 上验证。
- **画布与编辑**：图层编辑器（支持 OpenRaster 导入导出）、扩图、局部重绘与质量检查、可编辑文字图层和蒙版、色彩调整、放大（Fast/Detail/Huge）与姿势预设。
- **作品库**：提示词与表达式搜索、主色调色板筛选、精确重复图像分组、已保存搜索、带种子的随机分页、批量操作与回收站撤销。
- **对比网格**：最多沿三个维度对比提示词、模型、LoRA 强度、随机种子和尺寸，并将网格保存为图像。
- **模型与目录**：六套精选模型（带显存估算与一键安装），支持实时浏览 Civitai、Hugging Face、CivArchive、ModelScope 与 OpenModelDB。
- **引擎与独立更新**：签名的 `stable-diffusion.cpp`（CUDA 12、Vulkan、CPU）和模型目录可独立于应用更新，支持版本锁定与回滚。
- **场景、云端与 MCP**：已保存场景定义、可选云端提供方，以及覆盖全部服务路由的 MCP 接口（`/mcp`）。
- **六种界面语言**：英语、俄语、中文、西班牙语、法语和葡萄牙语。

**后续计划**：实机视觉分割/深度模型（当前为调试 CPU 夹具）、本地 GPU 训练 LoRA、macOS Metal 引擎构建与插件生态扩展。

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
| 组件 | 必要性 | 文件（直接链接） | 大小 | 存放位置 |
|---|---|---|---|---|
| Qwen-Image 2.1 Turbo Q4_K_S | 可选 | [qwen-image-2.1-turbo-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_S.gguf` | 3.9 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Turbo Q4_K_M | 可选 | [qwen-image-2.1-turbo-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_M.gguf` | 4.2 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Turbo Q5_K_S | 可选 | [qwen-image-2.1-turbo-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_S.gguf` | 4.5 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Turbo Q5_K_M | 可选 | [qwen-image-2.1-turbo-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_M.gguf` | 5.4 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Turbo Q6_K | 可选 | [qwen-image-2.1-turbo-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q6_K.gguf) → `models\image\qwen-image-2.1-turbo-Q6_K.gguf` | 6.3 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Turbo Q8_0 | 可选 | [qwen-image-2.1-turbo-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q8_0.gguf) → `models\image\qwen-image-2.1-turbo-Q8_0.gguf` | 7.6 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Q4_K_S | 可选 | [qwen-image-2.1-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_S.gguf) → `models\image\qwen-image-2.1-Q4_K_S.gguf` | 3.9 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Q4_K_M | 可选 | [qwen-image-2.1-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_M.gguf) → `models\image\qwen-image-2.1-Q4_K_M.gguf` | 4.2 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Q5_K_S | 可选 | [qwen-image-2.1-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_S.gguf) → `models\image\qwen-image-2.1-Q5_K_S.gguf` | 4.5 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Q5_K_M | 可选 | [qwen-image-2.1-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_M.gguf) → `models\image\qwen-image-2.1-Q5_K_M.gguf` | 5.4 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Q6_K | 可选 | [qwen-image-2.1-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q6_K.gguf) → `models\image\qwen-image-2.1-Q6_K.gguf` | 6.3 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Q8_0 | 可选 | [qwen-image-2.1-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q8_0.gguf) → `models\image\qwen-image-2.1-Q8_0.gguf` | 7.6 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Q4_K_M | 可选 | [flux-3-image-klein-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q4_K_M.gguf) → `models\image\flux-3-image-klein-Q4_K_M.gguf` | 3.7 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein UD-Q4_K_XL | 可选 | [flux-3-image-klein-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q4_K_XL.gguf` | 3.9 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Q5_K_M | 可选 | [flux-3-image-klein-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q5_K_M.gguf) → `models\image\flux-3-image-klein-Q5_K_M.gguf` | 4.2 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein UD-Q5_K_XL | 可选 | [flux-3-image-klein-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q5_K_XL.gguf` | 4.5 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Q6_K | 可选 | [flux-3-image-klein-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q6_K.gguf) → `models\image\flux-3-image-klein-Q6_K.gguf` | 4.8 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Q8_0 | 可选 | [flux-3-image-klein-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q8_0.gguf) → `models\image\flux-3-image-klein-Q8_0.gguf` | 6.1 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Base Q4_K_M | 可选 | [flux-3-image-klein-base-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q4_K_M.gguf) → `models\image\flux-3-image-klein-base-Q4_K_M.gguf` | 3.6 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Base UD-Q4_K_XL | 可选 | [flux-3-image-klein-base-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q4_K_XL.gguf` | 3.9 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Base Q5_K_M | 可选 | [flux-3-image-klein-base-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q5_K_M.gguf) → `models\image\flux-3-image-klein-base-Q5_K_M.gguf` | 4.2 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Base UD-Q5_K_XL | 可选 | [flux-3-image-klein-base-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q5_K_XL.gguf` | 4.5 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Base Q6_K | 可选 | [flux-3-image-klein-base-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q6_K.gguf) → `models\image\flux-3-image-klein-base-Q6_K.gguf` | 4.8 GB | 原样放入，路径见箭头后 |
| FLUX.3 Image Klein Base Q8_0 | 可选 | [flux-3-image-klein-base-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q8_0.gguf) → `models\image\flux-3-image-klein-base-Q8_0.gguf` | 6.1 GB | 原样放入，路径见箭头后 |
| Ideogram 4.0 Q4_0 | 可选 | [ideogram4-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4-Q4_0.gguf) → `models\image\ideogram4-Q4_0.gguf` | 5.6 GB | 原样放入，路径见箭头后 |
| Unconditional model Ideogram 4.0 Q4_0 | 可选 | [ideogram4_uncond-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4_uncond-Q4_0.gguf) → `models\image\ideogram4_uncond-Q4_0.gguf` | 5.6 GB | 原样放入，路径见箭头后 |
| Ideogram 4.0 Q8_0 | 可选 | [ideogram4-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4-Q8_0.gguf) → `models\image\ideogram4-Q8_0.gguf` | 10.1 GB | 原样放入，路径见箭头后 |
| Unconditional model Ideogram 4.0 Q8_0 | 可选 | [ideogram4_unconditional-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4_unconditional-Q8_0.gguf) → `models\image\ideogram4_unconditional-Q8_0.gguf` | 10.1 GB | 原样放入，路径见箭头后 |
| Fibo 2.0 Dev Q4_K_M | 可选 | [fibo2-dev-Q4_K_M.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q4_K_M.gguf) → `models\image\fibo2-dev-Q4_K_M.gguf` | 5.5 GB | 原样放入，路径见箭头后 |
| Fibo 2.0 Dev Q6_K | 可选 | [fibo2-dev-Q6_K.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q6_K.gguf) → `models\image\fibo2-dev-Q6_K.gguf` | 7.0 GB | 原样放入，路径见箭头后 |
| Fibo 2.0 Dev Q8_0 | 可选 | [fibo2-dev-Q8_0.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q8_0.gguf) → `models\image\fibo2-dev-Q8_0.gguf` | 8.9 GB | 原样放入，路径见箭头后 |
| MiniMax H3-Image Q4_K_M | 可选 | [MiniMax-H3-Image-Pruned-Q4_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q4_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q4_K_M.gguf` | 11.6 GB | 原样放入，路径见箭头后 |
| MiniMax H3-Image Q5_K_M | 可选 | [MiniMax-H3-Image-Pruned-Q5_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q5_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q5_K_M.gguf` | 14.1 GB | 原样放入，路径见箭头后 |
| MiniMax H3-Image Q8_0 | 可选 | [minimax_h3_image_pruned-Q8_0.gguf](https://huggingface.co/Hearthscale/MiniMax-H3-Image-GGUF/resolve/2cd99b1e7307385b61def10c5caf0cbbef3aaaa2/minimax_h3_image_pruned-Q8_0.gguf) → `models\image\minimax_h3_image_pruned-Q8_0.gguf` | 21.4 GB | 原样放入，路径见箭头后 |
| Krea 2 Turbo Q4_K_M | 可选 | [Krea-2-Turbo-Q4_K_M.gguf](https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO/Krea-2-Turbo-Q4_K_M.gguf) → `models\image\krea2-turbo-Q4_K_M.gguf` | 7.2 GB | 原样放入，路径见箭头后 |
| LoRA Krea 2 identity edit | 可选 | [krea2_identity_edit_v1_2_r128.safetensors](https://huggingface.co/conradlocke/krea2-identity-edit/resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/krea2_identity_edit_v1_2_r128.safetensors) → `models\image\krea2-identity-edit-r128.safetensors` | 914 MB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-4B Q4_K_M | 可选 | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q4_K_M.gguf` | 2.5 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-4B Q5_K_S | 可选 | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_S.gguf` | 2.8 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-4B Q5_K_M | 可选 | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_M.gguf` | 2.9 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-4B Q6_K | 可选 | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-4b-abliterated-Q6_K.gguf` | 3.3 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-4B Q8_0 | 可选 | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-4b-abliterated-Q8_0.gguf` | 4.3 GB | 原样放入，路径见箭头后 |
| Vision projector Qwen3-VL-4B F16 | 可选 | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/mmproj-F16.gguf) → `models\image\qwen3-vl-4b-abliterated-mmproj-F16.gguf` | 836 MB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Q4_K_M | 可选 | [Qwen3VL-8B-Instruct-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q4_K_M.gguf) → `models\image\Qwen3VL-8B-Instruct-Q4_K_M.gguf` | 5.0 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Q8_0 | 可选 | [Qwen3VL-8B-Instruct-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q8_0.gguf) → `models\image\Qwen3VL-8B-Instruct-Q8_0.gguf` | 8.7 GB | 原样放入，路径见箭头后 |
| Vision projector Qwen3-VL-8B F16 | 可选 | [mmproj-Qwen3VL-8B-Instruct-F16.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/mmproj-Qwen3VL-8B-Instruct-F16.gguf) → `models\image\mmproj-Qwen3VL-8B-Instruct-F16.gguf` | 1.2 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-32B MiniMax-H3 Q4_K_M | 可选 | [qwen3vl_32b_minimax_h3-Q4_K_M.gguf](https://huggingface.co/leejet/MiniMax-H3-GGUF/resolve/eee1dd2f05b755b28bd1b785925cbfeebfcba9d9/qwen3vl_32b_minimax_h3-Q4_K_M.gguf) → `models\image\qwen3vl_32b_minimax_h3-Q4_K_M.gguf` | 18.2 GB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) Wan 2.1 | 可选 | [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/123acf1cc74bccbb9bfff8ac1ee72edc08c2341d/split_files/vae/wan_2.1_vae.safetensors) → `models\image\wan_2.1_vae.safetensors` | 254 MB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) FLUX.2 | 可选 | [flux2-vae.safetensors](https://huggingface.co/Comfy-Org/flux2-klein/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors) → `models\image\flux2-vae.safetensors` | 336 MB | 原样放入，路径见箭头后 |
| Preview decoder TAEF2 | 可选 | [taef2.safetensors](https://huggingface.co/madebyollin/taef2/resolve/bd244ebfe4398c84fbf312a2f1c868c676b500e3/taef2.safetensors) → `models\image\taef2.safetensors` | 11 MB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) Qwen-Image 2.1 | 可选 | [qwen_image_2.1_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/aacf31a6d48e707f352ecba714cee0680da3479b/vae/qwen_image_2.1_vae_bf16.safetensors) → `models\image\qwen_image_2.1_vae_bf16.safetensors` | 676 MB | 原样放入，路径见箭头后 |
| Preview decoder TAEQI2.1 | 可选 | [taeqi2_1.safetensors](https://huggingface.co/madebyollin/taeqi2_1/resolve/5d62f11fee0068b4df7bd699ddab685e32174010/taeqi2_1.safetensors) → `models\image\taeqi2_1.safetensors` | 31 MB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) MiniMax H3-Image | 可选 | [minimax_h3_image_vae_fp16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/0bb149f51e3156ed4b90dd45d5620346bfe1df8f/vae/minimax_h3_image_vae_fp16.safetensors) → `models\image\minimax_h3_image_vae_fp16.safetensors` | 1.2 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Abliterated IQ4_XS | 可选 | [Huihui-Qwen3-VL-8B-Instruct-abliterated-IQ4_XS.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-IQ4_XS.gguf) → `models\image\qwen3-vl-8b-abliterated-IQ4_XS.gguf` | 4.6 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Abliterated Q4_K_S | 可选 | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_S.gguf) → `models\image\qwen3-vl-8b-abliterated-Q4_K_S.gguf` | 4.8 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Abliterated Q4_K_M | 可选 | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-8b-abliterated-Q4_K_M.gguf` | 5.0 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Abliterated Q5_K_M | 可选 | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-8b-abliterated-Q5_K_M.gguf` | 5.9 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Abliterated Q6_K | 可选 | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-8b-abliterated-Q6_K.gguf` | 6.7 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-VL-8B Abliterated Q8_0 | 可选 | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-8b-abliterated-Q8_0.gguf` | 8.7 GB | 原样放入，路径见箭头后 |
| Vision projector Qwen3-VL-8B Abliterated F16 | 可选 | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/mmproj-F16.gguf) → `models\image\qwen3-vl-8b-abliterated-mmproj-F16.gguf` | 1.2 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3.5-9B Abliterated IQ4_XS | 可选 | [Huihui-Qwen3.5-9B-abliterated.IQ4_XS.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.IQ4_XS.gguf) → `models\image\qwen3.5-9b-abliterated-IQ4_XS.gguf` | 5.1 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3.5-9B Abliterated Q4_K_S | 可选 | [Huihui-Qwen3.5-9B-abliterated.Q4_K_S.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q4_K_S.gguf) → `models\image\qwen3.5-9b-abliterated-Q4_K_S.gguf` | 5.3 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3.5-9B Abliterated Q4_K_M | 可选 | [Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf) → `models\image\qwen3.5-9b-abliterated-Q4_K_M.gguf` | 5.6 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3.5-9B Abliterated Q5_K_M | 可选 | [Huihui-Qwen3.5-9B-abliterated.Q5_K_M.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q5_K_M.gguf) → `models\image\qwen3.5-9b-abliterated-Q5_K_M.gguf` | 6.5 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3.5-9B Abliterated Q6_K | 可选 | [Huihui-Qwen3.5-9B-abliterated.Q6_K.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q6_K.gguf) → `models\image\qwen3.5-9b-abliterated-Q6_K.gguf` | 7.4 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3.5-9B Abliterated Q8_0 | 可选 | [Huihui-Qwen3.5-9B-abliterated.Q8_0.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q8_0.gguf) → `models\image\qwen3.5-9b-abliterated-Q8_0.gguf` | 9.5 GB | 原样放入，路径见箭头后 |
| Tokenizer Qwen3.5 Tokenizer | 可选 | [tokenizer.json](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/f972bd4b4b9e3852133cc5da954d87bc32cd8fb9/tokenizer/tokenizer.json) → `models\aux\qwen3.5-tokenizer.json` | 20 MB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-4B Z-Image Abliterated Q4_K_S | 可选 | [Z-Image-AbliteratedV1.Q4_K_S.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q4_K_S.gguf) → `models\image\qwen3-4b-z-abliterated-Q4_K_S.gguf` | 2.4 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-4B Z-Image Abliterated Q4_K_M | 可选 | [Z-Image-AbliteratedV1.Q4_K_M.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q4_K_M.gguf) → `models\image\qwen3-4b-z-abliterated-Q4_K_M.gguf` | 2.5 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-4B Z-Image Abliterated Q5_K_M | 可选 | [Z-Image-AbliteratedV1.Q5_K_M.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q5_K_M.gguf) → `models\image\qwen3-4b-z-abliterated-Q5_K_M.gguf` | 2.9 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-4B Z-Image Abliterated Q6_K | 可选 | [Z-Image-AbliteratedV1.Q6_K.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q6_K.gguf) → `models\image\qwen3-4b-z-abliterated-Q6_K.gguf` | 3.3 GB | 原样放入，路径见箭头后 |
| Text encoder Qwen3-4B Z-Image Abliterated Q8_0 | 可选 | [Z-Image-AbliteratedV1.Q8_0.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q8_0.gguf) → `models\image\qwen3-4b-z-abliterated-Q8_0.gguf` | 4.3 GB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) FLUX.1 AE | 可选 | [ae.safetensors](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors) → `models\image\flux1_ae.safetensors` | 335 MB | 原样放入，路径见箭头后 |
| MiniMax H3-Image Q4_K_S | 可选 | [minimax_h3_image_pruned-Q4_K_S.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-Q4_K_S.gguf) → `models\image\minimax_h3_image_pruned-Q4_K_S.gguf` | 11.5 GB | 原样放入，路径见箭头后 |
| MiniMax H3-Image UD-Q4_K_XL | 可选 | [minimax_h3_image_pruned-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-UD-Q4_K_XL.gguf) → `models\image\minimax_h3_image_pruned-UD-Q4_K_XL.gguf` | 13.6 GB | 原样放入，路径见箭头后 |
| MiniMax H3-Image Q6_K | 可选 | [minimax_h3_image_pruned-Q6_K.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-Q6_K.gguf) → `models\image\minimax_h3_image_pruned-Q6_K.gguf` | 16.6 GB | 原样放入，路径见箭头后 |
| Krea 2 Turbo Q5_K_M | 可选 | [krea2_turbo-Q5_K_M.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q5_K_M.gguf) → `models\image\krea2_turbo-Q5_K_M.gguf` | 8.9 GB | 原样放入，路径见箭头后 |
| Krea 2 Turbo Q6_K | 可选 | [krea2_turbo-Q6_K.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q6_K.gguf) → `models\image\krea2_turbo-Q6_K.gguf` | 10.6 GB | 原样放入，路径见箭头后 |
| Krea 2 Turbo Q8_0 | 可选 | [krea2_turbo-Q8_0.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q8_0.gguf) → `models\image\krea2_turbo-Q8_0.gguf` | 13.7 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Uncensored Omni Q4_0 | 可选 | [qwen-image-2.1-step90000-Q4_0.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q4_0.gguf) → `models\image\qwen-image-2.1-step90000-Q4_0.gguf` | 4.2 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Uncensored Omni Q4_K_M | 可选 | [qwen-image-2.1-step90000-Q4_K_M.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q4_K_M.gguf) → `models\image\qwen-image-2.1-step90000-Q4_K_M.gguf` | 4.5 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Uncensored Omni Q5_K_M | 可选 | [qwen-image-2.1-step90000-Q5_K_M.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q5_K_M.gguf) → `models\image\qwen-image-2.1-step90000-Q5_K_M.gguf` | 5.2 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Uncensored Omni Q6_K | 可选 | [qwen-image-2.1-step90000-Q6_K.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q6_K.gguf) → `models\image\qwen-image-2.1-step90000-Q6_K.gguf` | 6.0 GB | 原样放入，路径见箭头后 |
| Qwen-Image 2.1 Uncensored Omni Q8_0 | 可选 | [qwen-image-2.1-step90000-Q8_0.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q8_0.gguf) → `models\image\qwen-image-2.1-step90000-Q8_0.gguf` | 7.7 GB | 原样放入，路径见箭头后 |
| LoRA Qwen-Image 2.1 Omni 4-step Turbo | 可选 | [chatrlabs-omni-turbo-4step-fp32.safetensors](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/chatrlabs-omni-turbo-4step-fp32.safetensors) → `models\lora\chatrlabs-omni-turbo-4step-fp32.safetensors` | 671 MB | 原样放入，路径见箭头后 |
| MOSS Image SFT Q4_K_M | 可选 | [MOSS-Image-SFT-Q4_K_M.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-Q4_K_M.gguf) → `models\image\MOSS-Image-SFT-Q4_K_M.gguf` | 3.2 GB | 原样放入，路径见箭头后 |
| MOSS Image SFT UD-Q4_K_XL | 可选 | [MOSS-Image-SFT-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q4_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q4_K_XL.gguf` | 3.4 GB | 原样放入，路径见箭头后 |
| MOSS Image SFT UD-Q5_K_XL | 可选 | [MOSS-Image-SFT-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q5_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q5_K_XL.gguf` | 3.9 GB | 原样放入，路径见箭头后 |
| MOSS Image SFT UD-Q6_K_XL | 可选 | [MOSS-Image-SFT-UD-Q6_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q6_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q6_K_XL.gguf` | 4.5 GB | 原样放入，路径见箭头后 |
| MOSS Image SFT Q8_0 | 可选 | [MOSS-Image-SFT-Q8_0.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-Q8_0.gguf) → `models\image\MOSS-Image-SFT-Q8_0.gguf` | 5.5 GB | 原样放入，路径见箭头后 |
| LoRA MOSS Image NSFW Uncensored | 可选 | [MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors](https://huggingface.co/axiomofmind/Moss-image-nsfw-uncensored-lora/resolve/5f24e258ebb2a7d8aa77ee4940504dd57b54d5b9/MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors) → `models\lora\MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors` | 74 MB | 原样放入，路径见箭头后 |
| LoRA MOSS Image Edit HQ | 可选 | [armV7s1-moss-edit-lora.safetensors](https://huggingface.co/akhaliq/MOSS-Image-Edit-HQ/resolve/ee1493ba577437e70b88bc4499b85cc7aa4594ca/armV7s1-moss-edit-lora.safetensors) → `models\lora\armV7s1-moss-edit-lora.safetensors` | 496 MB | 原样放入，路径见箭头后 |
| Z-Image Turbo Q4_K_S | 可选 | [z_image_turbo-Q4_K_S.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q4_K_S.gguf) → `models\image\z_image_turbo-Q4_K_S.gguf` | 4.7 GB | 原样放入，路径见箭头后 |
| Z-Image Turbo Q4_K_M | 可选 | [z_image_turbo-Q4_K_M.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q4_K_M.gguf) → `models\image\z_image_turbo-Q4_K_M.gguf` | 5.0 GB | 原样放入，路径见箭头后 |
| Z-Image Turbo Q5_K_S | 可选 | [z_image_turbo-Q5_K_S.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q5_K_S.gguf) → `models\image\z_image_turbo-Q5_K_S.gguf` | 5.2 GB | 原样放入，路径见箭头后 |
| Z-Image Turbo Q5_K_M | 可选 | [z_image_turbo-Q5_K_M.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q5_K_M.gguf) → `models\image\z_image_turbo-Q5_K_M.gguf` | 5.5 GB | 原样放入，路径见箭头后 |
| Z-Image Turbo Q6_K | 可选 | [z_image_turbo-Q6_K.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q6_K.gguf) → `models\image\z_image_turbo-Q6_K.gguf` | 5.9 GB | 原样放入，路径见箭头后 |
| Z-Image Turbo Q8_0 | 可选 | [z_image_turbo-Q8_0.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q8_0.gguf) → `models\image\z_image_turbo-Q8_0.gguf` | 7.2 GB | 原样放入，路径见箭头后 |
| Z-Image Turbo NSFW v2 Q8_0 | 可选 | [z_image_nsfw_v2-Q8_0.gguf](https://huggingface.co/lesliemore/z-image-turbo-nsfw-v2-GGUF/resolve/7567e753c45bdd16ea9c1c052af97c27a8a4a071/z_image_nsfw_v2-Q8_0.gguf) → `models\image\z_image_nsfw_v2-Q8_0.gguf` | 7.2 GB | 原样放入，路径见箭头后 |
| P-H3-Image Q4_K | 可选 | [P-H3-Image-AD-Q4_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q4_K.gguf) → `models\image\P-H3-Image-AD-Q4_K.gguf` | 11.6 GB | 原样放入，路径见箭头后 |
| P-H3-Image Q5_K | 可选 | [P-H3-Image-AD-Q5_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q5_K.gguf) → `models\image\P-H3-Image-AD-Q5_K.gguf` | 13.3 GB | 原样放入，路径见箭头后 |
| P-H3-Image Q6_K | 可选 | [P-H3-Image-AD-Q6_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q6_K.gguf) → `models\image\P-H3-Image-AD-Q6_K.gguf` | 16.8 GB | 原样放入，路径见箭头后 |
| P-H3-Image Q8_0 | 可选 | [P-H3-Image-Q8_0.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-Q8_0.gguf) → `models\image\P-H3-Image-Q8_0.gguf` | 21.7 GB | 原样放入，路径见箭头后 |
| Text connector P-H3 Text Connector | 可选 | [diffusion_pytorch_model.safetensors](https://huggingface.co/PrunaAI/P-H3-Image/resolve/e6030847022639fea1ca0a52cf7f945ba5ae8d07/text_connector/diffusion_pytorch_model.safetensors) → `models\aux\p-h3-text-connector.safetensors` | 262 MB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) P-H3 Image VAE INT8 | 可选 | [p-h3-image_vae_int8_convrot.safetensors](https://huggingface.co/PrunaAI/P-H3-Image-Comfy/resolve/177745a635feb2f0adf3db3693297cb63fea3dda/vae/p-h3-image_vae_int8_convrot.safetensors) → `models\image\p-h3-image_vae_int8_convrot.safetensors` | 3.1 GB | 原样放入，路径见箭头后 |
| Ming-Image 0.2 Design Q4_K_S | 可选 | [Ming-Image-0.2-Design-Q4_K_S.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q4_K_S.gguf) → `models\image\Ming-Image-0.2-Design-Q4_K_S.gguf` | 4.7 GB | 原样放入，路径见箭头后 |
| Ming-Image 0.2 Design Q4_K_M | 可选 | [Ming-Image-0.2-Design-Q4_K_M.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q4_K_M.gguf) → `models\image\Ming-Image-0.2-Design-Q4_K_M.gguf` | 5.0 GB | 原样放入，路径见箭头后 |
| Ming-Image 0.2 Design Q5_K_S | 可选 | [Ming-Image-0.2-Design-Q5_K_S.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q5_K_S.gguf) → `models\image\Ming-Image-0.2-Design-Q5_K_S.gguf` | 5.2 GB | 原样放入，路径见箭头后 |
| Ming-Image 0.2 Design Q5_K_M | 可选 | [Ming-Image-0.2-Design-Q5_K_M.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q5_K_M.gguf) → `models\image\Ming-Image-0.2-Design-Q5_K_M.gguf` | 5.5 GB | 原样放入，路径见箭头后 |
| Ming-Image 0.2 Design Q6_K | 可选 | [Ming-Image-0.2-Design-Q6_K.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q6_K.gguf) → `models\image\Ming-Image-0.2-Design-Q6_K.gguf` | 5.9 GB | 原样放入，路径见箭头后 |
| Ming-Image 0.2 Design Q8_0 | 可选 | [Ming-Image-0.2-Design-Q8_0.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q8_0.gguf) → `models\image\Ming-Image-0.2-Design-Q8_0.gguf` | 7.2 GB | 原样放入，路径见箭头后 |
| Text encoder Ling Mini 2.0 Q4_K_M | 可选 | [Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf](https://huggingface.co/Abiray/Ming-Image-0.2-Design-GGUF/resolve/1d11349dc0facfce7682dccd470158448de72afd/text_encoders/Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf) → `models\image\Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf` | 12.0 GB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) Ming-Image VAE | 可选 | [ming_image_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Ming-Image/resolve/6d403d8d73dcad7de33d60c856ceeb1e6a90e591/vae/ming_image_vae_bf16.safetensors) → `models\image\ming_image_vae_bf16.safetensors` | 254 MB | 原样放入，路径见箭头后 |
| Tokenizer Ling Mini 2.0 Tokenizer | 可选 | [tokenizer.json](https://huggingface.co/inclusionAI/Ming-Image-0.1-Design/resolve/c57c49689d12ef7d4e24a170014f1dc43d3ce258/mllm/tokenizer.json) → `models\aux\ling-mini-2.0-tokenizer.json` | 12 MB | 原样放入，路径见箭头后 |
| Fibo 2.0 Edit Turbo Q4_K_S | 可选 | [fibo2_edit_turbo-Q4_K_S.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q4_K_S.gguf) → `models\image\fibo2_edit_turbo-Q4_K_S.gguf` | 4.8 GB | 原样放入，路径见箭头后 |
| Fibo 2.0 Edit Turbo Q4_K_M | 可选 | [fibo2_edit_turbo-Q4_K_M.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q4_K_M.gguf) → `models\image\fibo2_edit_turbo-Q4_K_M.gguf` | 5.3 GB | 原样放入，路径见箭头后 |
| Fibo 2.0 Edit Turbo Q5_K_M | 可选 | [fibo2_edit_turbo-Q5_K_M.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q5_K_M.gguf) → `models\image\fibo2_edit_turbo-Q5_K_M.gguf` | 6.1 GB | 原样放入，路径见箭头后 |
| Fibo 2.0 Edit Turbo Q6_K | 可选 | [fibo2_edit_turbo-Q6_K.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q6_K.gguf) → `models\image\fibo2_edit_turbo-Q6_K.gguf` | 6.8 GB | 原样放入，路径见箭头后 |
| Fibo 2.0 Edit Turbo Q8_0 | 可选 | [fibo2_edit_turbo-Q8_0.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q8_0.gguf) → `models\image\fibo2_edit_turbo-Q8_0.gguf` | 8.8 GB | 原样放入，路径见箭头后 |
| Iris 3B Q4_K_S | 可选 | [Iris-3B-Q4_K_S.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q4_K_S.gguf) → `models\image\Iris-3B-Q4_K_S.gguf` | 1.7 GB | 原样放入，路径见箭头后 |
| Iris 3B Q5_K_S | 可选 | [Iris-3B-Q5_K_S.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q5_K_S.gguf) → `models\image\Iris-3B-Q5_K_S.gguf` | 2.1 GB | 原样放入，路径见箭头后 |
| Iris 3B Q6_K | 可选 | [Iris-3B-Q6_K.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q6_K.gguf) → `models\image\Iris-3B-Q6_K.gguf` | 2.5 GB | 原样放入，路径见箭头后 |
| Sakura Iris 3B Uncensored Q4_K_M | 可选 | [Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf) → `models\image\Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf` | 3.4 GB | 原样放入，路径见箭头后 |
| Sakura Iris 3B Uncensored Q5_K_M | 可选 | [Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf) → `models\image\Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf` | 3.6 GB | 原样放入，路径见箭头后 |
| Sakura Iris 3B Uncensored Q6_K | 可选 | [Sakura-Iris-3B-Q6_K-3.66GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q6_K-3.66GiB.gguf) → `models\image\Sakura-Iris-3B-Q6_K-3.66GiB.gguf` | 3.9 GB | 原样放入，路径见箭头后 |
| Sakura Iris 3B Uncensored Q8_0 | 可选 | [Sakura-Iris-3B-Q8_0-4.15GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q8_0-4.15GiB.gguf) → `models\image\Sakura-Iris-3B-Q8_0-4.15GiB.gguf` | 4.5 GB | 原样放入，路径见箭头后 |
| Nucleus-Image Q5_1 | 可选 | [Nucleus-Image-Q5_1.gguf](https://huggingface.co/stduhpf/Nucleus-Image-sdcpp/resolve/932ebda8391a1a6829407c34bd9637ea018e12f3/Nucleus-Image-Q5_1.gguf) → `models\image\Nucleus-Image-Q5_1.gguf` | 12.7 GB | 原样放入，路径见箭头后 |
| Nucleus-Image Q8_0 | 可选 | [Nucleus-Image-Q8_0.gguf](https://huggingface.co/stduhpf/Nucleus-Image-sdcpp/resolve/932ebda8391a1a6829407c34bd9637ea018e12f3/Nucleus-Image-Q8_0.gguf) → `models\image\Nucleus-Image-Q8_0.gguf` | 18.0 GB | 原样放入，路径见箭头后 |
| Picture decoder (VAE) Qwen-Image VAE | 可选 | [qwen_image_vae.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/1f12b17be14c89b026c51a91d67c32f84bb047bc/split_files/vae/qwen_image_vae.safetensors) → `models\image\qwen_image_vae.safetensors` | 254 MB | 原样放入，路径见箭头后 |
| Picture engine, CUDA 13 | 可选 | [sd-ffc9d39-win-cuda13-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cuda13-x64.zip) | 154 MB | 解压文件（不含子文件夹）到 `models\engine\sd-cuda13\` |
| CUDA 13 runtime | 可选 | [nvidia_cublas-13.8.0.4-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/a3/df/f1246959833e2c437db8be3e5b477f66b87f8817821ed40de6c7561c9a36/nvidia_cublas-13.8.0.4-py3-none-win_amd64.whl) | 423 MB | 取出压缩包中所有 .dll 放入 `models\cuda13-runtime\` |
| Picture engine, CUDA 12 | 可选 | [sd-ffc9d39-win-cuda12-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cuda12-x64.zip) | 213 MB | 解压文件（不含子文件夹）到 `models\engine\sd-cuda12\` |
| CUDA 12 runtime | 可选 | [nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl) | 553 MB | 取出压缩包中所有 .dll 放入 `models\cuda12-runtime\` |
| Picture engine, Vulkan | 可选 | [sd-ffc9d39-win-vulkan-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-vulkan-x64.zip) | 33 MB | 解压文件（不含子文件夹）到 `models\engine\sd-vulkan\` |
| Picture engine, CPU | 可选 | [sd-ffc9d39-win-cpu-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cpu-x64.zip) | 20 MB | 解压文件（不含子文件夹）到 `models\engine\sd-cpu\` |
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
