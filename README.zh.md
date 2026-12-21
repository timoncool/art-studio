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
[![版本](https://img.shields.io/badge/status-1.0.0-3b82f6?style=flat-square)](#开发状态)

**[官网](https://timoncool.github.io/art-studio/zh.html)** · **[下载](https://github.com/timoncool/art-studio/releases/latest)**

![Art Studio：正在生成图像](docs/screenshots/zh-01-create.webp)

</div>

> **[Art Studio 1.0.0](CHANGELOG.md)** 请在 [Releases](https://github.com/timoncool/art-studio/releases/latest) 页面下载 Windows、Linux 和 macOS 安装包。引擎和模型目录可独立于应用程序更新。

**Mac（Apple 芯片，macOS 13 或更高版本）.** 打开 DMG，将 Art Studio 拖入“应用程序”文件夹，然后从该文件夹启动。要在本地生成图片，请在应用内下载推荐的文件，无需单独安装 Metal。

## 项目简介

**Art Studio** 是一款桌面图像工作室，让你用自己的显卡运行最新的开放图像模型。写下想要的画面，选择模型，就能在作品流中查看结果、对比效果、继续调整或保存。应用会自行下载模型、LoRA 和引擎，并在运行前估算显存需求，告诉你当前显卡能否运行所选模型。

这是一款**完全原生的应用**：Rust 服务与 React 界面都在 Tauri 中运行，[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) 引擎在同一进程内通过 CUDA 或 Vulkan 运行。它与 [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) 和 [Speech Studio](https://github.com/timoncool/speech-studio) 属于同一系列：界面操作一致，智能体都通过 MCP 接入，模型可在这些应用间共享，无需重复下载。

> **WIP (Work in Progress) / Beta**
>
> 项目还在开发中。很多东西还没做完，还有很多功能放在了奇怪或不顺手的地方。给它一点时间，会变得很棒的。要让这么庞大、复杂的应用用起来顺手，确实需要时间。

## 面向 AI 智能体

Art Studio 运行时会在 `http://127.0.0.1:8798/mcp` 提供 MCP 服务。Claude Code、Claude Desktop、Cursor 或 Codex 等客户端可以通过同一套代码执行界面上的操作：生成图像、浏览和安装模型、制作对比网格，以及查看作品库和任务队列。

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

其他客户端的配置：`{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`。
服务提供的技能说明见 [docs/mcp-skill.md](docs/mcp-skill.md)；请先调用 `studio_status` 工具。

让助手在 Civitai 和 Hugging Face 上搜索像素画 LoRA，比较下载量并展示生成示例。下载前先确认 LoRA 所用的基础模型。

**本地 HTTP API。** 其他应用无需 AI 助手即可使用工作室。先确认 `GET /health` 返回 `app: "art-studio"` 和 `status: "ok"`，再调用 `GET /models`。`http://127.0.0.1:8798/api/openapi.json` 列出了路径、方法、参数和请求体结构。生成和编辑图片时，可通过 MCP 的 `tools/list` 获取参数结构，并用 `image_plan` 在生成前检查参数。

## 开发状态

**Art Studio 1.0.0 功能**

- **首次运行**：应用会识别显卡、推荐适合的模型套件，并下载缺少的文件，支持断点续传和 SHA-256 校验。
- **图像生成**：提示词、模型和尺寸、实时步骤预览、变体、预设、风格、LoRA 堆叠与参考图；FLUX.3 Image Klein、Qwen-Image 2.1 Turbo、MiniMax H3-Image 与 Krea 2 Turbo 已在 RTX 4090 上验证。
- **画布与编辑**：用画笔绘制蒙版，或单击选中物体。可以替换物体、完善细节或扩展背景，还能调整步数、处理分辨率和蒙版周围的留白。将结果作为新图层接受，或直接恢复蒙版，无需重新生成。
- **作品库**：同一提示词的多个结果自动堆叠。按关键词、颜色或标记搜索，拖动滑块比较两张图，或将生成设置还原到画布。可按时间或文件夹导出原图、PNG、WebP 或 JPEG。原图以 HTJ2K（`.jph`）格式无损保存。
- **对比网格**：最多沿三个维度对比提示词、模型、LoRA 强度、随机种子和尺寸，并将网格保存为图像。
- **模型与目录**：选择版本前可查看发布日期、文件大小和预计显存用量。除了精选套件，还可搜索 Civitai、Hugging Face、CivArchive、ModelScope 和 OpenModelDB。
- **引擎与独立更新**：CUDA、Vulkan、Metal 和 CPU 引擎以及模型目录可独立于应用更新。在设置中可选择计算设备和模型驻留内存的时间。
- **可选的云端生成**：可分别为生成和编辑选择 OpenRouter。可用参数取决于所选模型。局部编辑时，蒙版和羽化边缘之外的像素保持不变。
- **生成提示音** · **设置 → 语言与外观 → 通知音效** — 提交任务、生成完成和出错时，Orbit 会播放不同的提示音。提示音默认开启。你可以调节音量、为每个事件选择自己的音频文件，也可以关闭提示音。
- **开发中**：训练、工作流、插件和动画目前只有介绍页面。
- **六种界面语言**：英语、俄语、中文、西班牙语、法语和葡萄牙语。


## 界面截图

图库：每张作品附带配方，可按颜色和提示词搜索:

![图库：每张作品附带配方，可按颜色和提示词搜索](docs/screenshots/zh-04-library.webp)

画布：图层、蒙版、局部重绘与放大:

![画布：图层、蒙版、局部重绘与放大](docs/screenshots/zh-05-canvas.webp)

**[智能图库](https://timoncool.github.io/art-studio/zh.html#library)** — 开启自动标签，按画面内容搜索图片。按颜色筛选，展开同一提示词的多张图片，拖动滑块对比两张图。

**[社区模型与 LoRA](https://timoncool.github.io/art-studio/zh.html#community)** — 在工作室内搜索 Civitai 和 Hugging Face。对比样图，核对基础模型，再添加 LoRA 生成图片。

![社区模型与 LoRA](docs/screenshots/zh-community.jpg)

[查看所有截图](https://timoncool.github.io/art-studio/zh.html#screenshots) · [观看图像生成过程 (GIF)](https://timoncool.github.io/art-studio/screenshots/progress.gif)

## 速度与显存（RTX 4090，1024×1024）

在 Windows 11、CUDA 13 和 RTX 4090（24 GB）上，每个模型使用同一提示词连续生成两张 1024×1024 的图片。首张耗时包含模型加载。两次计时均包含输入准备、生成和解码，不含排队及导出。显存峰值为整张显卡的用量。

| 模型 | 权重 | 步数 | 首张耗时 | 第二张耗时 | 显存峰值 |
|---|---|---:|---:|---:|---:|
| Qwen-Image 2.1 Turbo | Q8_0 | 8 | 12.3 秒 | 4.6 秒 | 20.8 GiB |
| FLUX.3 Image Klein | Q8_0 | 16 | 9.9 秒 | 5.0 秒 | 12.5 GiB |
| Krea 2 Turbo | Q8_0 | 8 | 13.3 秒 | 5.9 秒 | 20.2 GiB |
| Ideogram 4.0 | Q4_0 | 20 | 28.0 秒 | 22.4 秒 | 20.4 GiB |
| Ideogram 4.6 dev | Q4_K_M | 12 | 13.2 秒 | 7.6 秒 | 13.4 GiB |
| P-H3-Image | Q6_K | 8 | 15.3 秒 | 4.0 秒 | 20.7 GiB |
| MiniMax H3-Image | Q6_K | 6 | 20.7 秒 | 3.1 秒 | 20.7 GiB |
| Fibo 2.0 Edit Turbo | Q4_K_M | 4 | 6.4 秒 | 3.4 秒 | 12.4 GiB |
| Krea 2 Raw | Q8_0 | 52 | 79.1 秒 | 77.3 秒 | 18.2 GiB |

下方为较早使用其他权重进行的对比，与上表分别测量。 同一台电脑上的运行后端对比（`FLUX.3 Image Klein Q4_K_M`，`1024×1024`，16 步）：

| 后端 | 1024×1024 (warm / cold) | 峰值显存 | 说明 |
|---|---|---:|---|
| CUDA 13 | 6.1 秒 / 8.3 秒 | 9.0 GB | RTX 20/30/40/50 默认后端（CUDA MMA + implicit GEMM） |
| CUDA 12 | 7.2 秒 / 10.2 秒 | 9.7 GB | Maxwell/Pascal/Volta 或 525–579 驱动 |
| Vulkan | 12.2 秒 / 22.3 秒 | 9.2 GB | AMD、Intel 与 NVIDIA |
| CPU | — / 290.6 秒 | — | 全指令集 x64 CPU 兜底（SSE4.2 至 AVX-512） |

## 模型套件

| 套件 | 用途 | 显存 |
|---|---|---|
| Qwen-Image 2.1 | Turbo 适合快速试稿，标准版可用更多步数 | 12 / 8 GB |
| FLUX.3 Image Klein | 轻量生成和参考图编辑 | 8 / 4 GB |
| Z-Image Turbo | 快速生成摄影风格图像 | 8 / 6 GB |
| MOSS Image SFT | 按文字指令生成或编辑 | 8 / 6 GB |
| Iris 3B | 轻量文生图模型 | 4 GB |
| P-H3-Image | 参考图生成和文字指令编辑 | 16 / 12 GB |
| MiniMax H3-Image | 带有 320 亿参数视觉编码器的大模型 | 24 / 16 GB |
| Ming-Image 0.2 Design | 带文字或透明背景的设计 | 16 / 12 GB |
| Ideogram 4.0 | 在图中生成文字 | 12 GB |
| Fibo 2.0 | 结构化构图，Edit Turbo 支持蒙版编辑 | 12 / 8 GB |
| Krea 2 Turbo | 人像和摄影 | 12 GB |
| Nucleus-Image (Sparse MoE) | 采用稀疏混合专家架构的文生图模型 | 16 / 12 GB |
| Ideogram 4.6 dev | 新版实验模型，适合文字和版面设计 | 16 / 12 GB |

显存为默认套件的估算值，第二个数字表示将部分权重移至内存后的需求。可在**模型 → 基础模型**查看版本、文件大小和许可证。训练用原始权重与生成预设分开列出。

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

应用可下载的所有模型、编码器和解码器（含直链、大小和存放路径）：[docs/DOWNLOADS.zh.md](docs/DOWNLOADS.zh.md)。

## 工作原理

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 项目架构：服务、引擎接口与适配器，以及界面。
- [docs/DECISIONS.md](docs/DECISIONS.md) — 设计决策及其理由。
- [docs/SOURCES.md](docs/SOURCES.md) — 各处复用代码的来源。
- [AGENTS.md](AGENTS.md) — 代码规范。

更新若要修改作品库索引，Art Studio 会先在同一目录下将其备份为 `library.db.schema-N.bak`，并保留该备份。若要回滚，请先关闭 Art Studio，安装较早的版本，删除 `library.db`、`library.db-wal` 和 `library.db-shm`，然后将备份重命名为 `library.db`。更新不会改动图像及其记录。

### 原图与导出

图库默认将每张作品保存为一个 **HTJ2K (.jph) 无损文件**，可直接解码较低分辨率用于预览。
也可以选择无损 JPEG XL 或 WebP。若要在其他应用中打开文件，WebP 更方便。生成参数保存在图片中。
可导出 PNG 以便编辑，或使用不支持透明度的 JPEG 分享。更改设置不会转换已有作品。选中作品后可下载 ZIP 或转换原图。

[格式选择依据](docs/DECISIONS.md#library-originals).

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
<a href="https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD"><img src=".github/donate/zh-lava-button-2f0873f1.svg" alt="任何国家，包括中国. 一次性捐助 · 每月支持. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/zh-boosty-button-66348464.svg" alt="来自俄罗斯、白俄罗斯和独联体. 每月订阅. Visa / Mastercard，任何国家（美元、欧元）· 俄罗斯银行卡（Mir）· SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.zh.md"><b>全部支持方式及说明</b></a> · <a href="https://timoncool.github.io/art-studio/donate.html">网站版</a>
</p>
<!-- donate:end -->

## 许可证

[MIT](LICENSE)。模型各有自己的许可证，应用会在每次下载前显示。

## 使用示例

- 肖像：用画笔选中眼睛，选择局部重绘并描述新的瞳色。将结果作为单独的图层添加到画布。

- 海报：选择 Ideogram，打开区域并分别放置标题和插画框。

- 筛选：按评分和两种颜色筛选，打开结果并与旧作品比较。用“自动”或 Ctrl+P 选择文件夹。

### 无需账号

初始设置中统计复选框默认勾选。只有确认设置后才会发送。已保存的关闭选项和环境禁令始终生效。

**局部重绘示例。** 用蒙版画笔选取区域，调整画笔大小和重绘区域，再选择已安装的兼容模型。MI-GAN 橡皮擦是独立选项，需要对应模型。
