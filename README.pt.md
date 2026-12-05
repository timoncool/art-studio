<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh.md) · [Español](README.es.md) · [Français](README.fr.md) · **Português**

**Crie e edite imagens com modelos abertos de IA no seu próprio computador: FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 e MiniMax H3-Image em um só aplicativo nativo. Sem Python, sem nuvem, sem assinatura.**

[![Versão](https://img.shields.io/github/v/release/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/releases/latest)
[![Licença](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Estrelas](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Último commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![Status](https://img.shields.io/badge/status-beta_0.0.1-3b82f6?style=flat-square)](#status)

![Art Studio — criação de uma imagem](docs/screenshots/wip-create.jpg)

</div>

> **Beta público (0.0.1).** Baixe os instaladores para Windows, Linux e macOS na página de [Releases](https://github.com/timoncool/art-studio/releases/latest). O motor e o catálogo de modelos são atualizados de forma independente do aplicativo.

## O que é

O **Art Studio** é um estúdio para criar imagens no seu computador com os modelos abertos mais recentes, usando a sua
placa de vídeo. Escreva o que você quer, escolha um modelo e veja a imagem em um feed onde pode comparar, refinar e
guardar os resultados. O próprio aplicativo baixa os modelos, os LoRA e o motor, e informa antes de começar se o modelo
cabe na memória da sua placa.

É um **aplicativo totalmente nativo**: um serviço em Rust e uma interface em React no Tauri, com o motor
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) rodando no mesmo processo via CUDA ou Vulkan.
Faz parte da mesma família do [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) e do
[Speech Studio](https://github.com/timoncool/speech-studio): as mesmas convenções de interface, o mesmo MCP para agentes
e modelos compartilhados entre os estúdios, sem precisar baixá-los duas vezes.

## Para agentes de IA

Enquanto está aberto, o Art Studio disponibiliza o MCP em `http://127.0.0.1:8798/mcp`. Um agente como Claude Code,
Claude Desktop, Cursor ou Codex pode fazer o mesmo que pela interface, usando o mesmo código: criar imagens, explorar e
instalar modelos, montar grades de comparação e consultar a biblioteca e a fila.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Outros clientes: `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
A skill fornecida pelo servidor está em [docs/mcp-skill.md](docs/mcp-skill.md). Comece pela ferramenta `studio_status`.

## Status

**No beta 0.0.1:**

- **Primeira execução** — detecta a placa de vídeo, recomenda um conjunto de modelos adequado e baixa os arquivos que faltam com retomada e verificação SHA-256.
- **Criação** — prompt, modelo e tamanho, pré-visualização passo a passo, variações, predefinições, estilos, pilhas de LoRA e imagens de referência; FLUX.3 Image Klein e Krea 2 Turbo verificados em uma RTX 4090.
- **Tela e edição** — editor por camadas com importação/exportação OpenRaster, expansão de tela, redesenho regional com verificação de qualidade, camadas e máscaras de texto editáveis, ajustes de cor, ampliação (Fast/Detail/Huge) e predefinições de pose.
- **Biblioteca** — busca por prompt e expressões, filtro por paleta de cores dominantes, grupos de duplicatas exatas, buscas salvas, ordem aleatória com semente, ações em lote e desfazer lixeira.
- **Grades de comparação** — compare prompts, modelos, intensidades de LoRA, sementes e tamanhos em até três eixos e salve a grade como imagem.
- **Modelos e catálogos** — seis conjuntos com estimativa de VRAM e instalação com um clique, além de busca ao vivo no Civitai, Hugging Face, CivArchive, ModelScope e OpenModelDB.
- **Motor e atualizações independentes** — compilações assinadas do `stable-diffusion.cpp` (CUDA 12, Vulkan, CPU) e o catálogo de modelos são atualizados separadamente do aplicativo, com retenção e reversão de versão.
- **Cenários, nuvem e MCP** — cenários salvos, provedores em nuvem opcionais e interface MCP completa (`/mcp`).
- **Interface em seis idiomas** — inglês, russo, chinês, espanhol, francês e português.

**Em desenvolvimento:** modelos reais de visão/profundidade (atualmente fixture CPU de depuração), treinamento de LoRA na própria GPU, compilação Metal para macOS e expansão do ecossistema de plugins.

## Conjuntos de modelos

| Conjunto | Indicado para | Memória da placa de vídeo |
|---|---|---|
| FLUX.3 Image Klein | leve: geração rápida e edição com imagens de referência | a partir de 8 GB (4 GB com uso de memória auxiliar); também roda na CPU |
| Qwen-Image 2.1 | principal: Turbo para velocidade, modelo completo para qualidade | a partir de 12 GB (8 GB com uso de memória auxiliar) |
| Krea 2 Turbo | fotografias | a partir de 12 GB |
| Ideogram 4.0 | texto em imagens | a partir de 12 GB |
| Fibo 2.0 | composição a partir de um prompt estruturado | a partir de 12 GB |
| MiniMax H3-Image | qualidade máxima | a partir de 24 GB |

A licença de cada modelo é exibida no aplicativo antes do download.

## Compilar a partir do código-fonte

Windows 10/11 x64, Rust estável (MSVC), Node.js 24.

```bash
cargo build -p art-server
cargo test --workspace
cd frontend && npm ci && npm run build
```

Execute o serviço com uma pasta de dados à sua escolha e abra `http://127.0.0.1:8798/`:

```bash
ART_STUDIO_ROOT=<folder> ART_STUDIO_PORT=8798 STUDIO_TELEMETRY=0 target/debug/art-server
```

Para compilar o aplicativo desktop: `cargo build --manifest-path desktop/src-tauri/Cargo.toml`. A lista completa de
verificações está em [AGENTS.md](AGENTS.md); a CI executa essas verificações a cada push.

### Instalação manual de componentes no Windows

Os caminhos são relativos à pasta de dados do Art Studio. No Windows, usa-se a pasta do executável quando ela permite gravação, ou `%LOCALAPPDATA%\Art Studio` nos demais casos. A versão portátil sempre usa a pasta do executável. Se você definir `ART_STUDIO_ROOT`, essa variável indica a pasta de dados.

<!-- downloads:start -->
| Componente | Necessidade | Arquivos (links diretos) | Tamanho | Onde colocar |
|---|---|---|---|---|
| Qwen-Image 2.1 Turbo Q4_K_S | opcional | [qwen-image-2.1-turbo-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_S.gguf` | 3.9 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Turbo Q4_K_M | opcional | [qwen-image-2.1-turbo-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_M.gguf` | 4.2 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Turbo Q5_K_S | opcional | [qwen-image-2.1-turbo-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_S.gguf` | 4.5 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Turbo Q5_K_M | opcional | [qwen-image-2.1-turbo-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_M.gguf` | 5.4 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Turbo Q6_K | opcional | [qwen-image-2.1-turbo-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q6_K.gguf) → `models\image\qwen-image-2.1-turbo-Q6_K.gguf` | 6.3 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Turbo Q8_0 | opcional | [qwen-image-2.1-turbo-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q8_0.gguf) → `models\image\qwen-image-2.1-turbo-Q8_0.gguf` | 7.6 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Q4_K_S | opcional | [qwen-image-2.1-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_S.gguf) → `models\image\qwen-image-2.1-Q4_K_S.gguf` | 3.9 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Q4_K_M | opcional | [qwen-image-2.1-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_M.gguf) → `models\image\qwen-image-2.1-Q4_K_M.gguf` | 4.2 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Q5_K_S | opcional | [qwen-image-2.1-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_S.gguf) → `models\image\qwen-image-2.1-Q5_K_S.gguf` | 4.5 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Q5_K_M | opcional | [qwen-image-2.1-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_M.gguf) → `models\image\qwen-image-2.1-Q5_K_M.gguf` | 5.4 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Q6_K | opcional | [qwen-image-2.1-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q6_K.gguf) → `models\image\qwen-image-2.1-Q6_K.gguf` | 6.3 GB | como está, no caminho após a seta |
| Qwen-Image 2.1 Q8_0 | opcional | [qwen-image-2.1-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q8_0.gguf) → `models\image\qwen-image-2.1-Q8_0.gguf` | 7.6 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Q4_K_M | opcional | [flux-3-image-klein-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q4_K_M.gguf) → `models\image\flux-3-image-klein-Q4_K_M.gguf` | 3.7 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein UD-Q4_K_XL | opcional | [flux-3-image-klein-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q4_K_XL.gguf` | 3.9 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Q5_K_M | opcional | [flux-3-image-klein-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q5_K_M.gguf) → `models\image\flux-3-image-klein-Q5_K_M.gguf` | 4.2 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein UD-Q5_K_XL | opcional | [flux-3-image-klein-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q5_K_XL.gguf` | 4.5 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Q6_K | opcional | [flux-3-image-klein-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q6_K.gguf) → `models\image\flux-3-image-klein-Q6_K.gguf` | 4.8 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Q8_0 | opcional | [flux-3-image-klein-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q8_0.gguf) → `models\image\flux-3-image-klein-Q8_0.gguf` | 6.1 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Base Q4_K_M | opcional | [flux-3-image-klein-base-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q4_K_M.gguf) → `models\image\flux-3-image-klein-base-Q4_K_M.gguf` | 3.6 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Base UD-Q4_K_XL | opcional | [flux-3-image-klein-base-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q4_K_XL.gguf` | 3.9 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Base Q5_K_M | opcional | [flux-3-image-klein-base-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q5_K_M.gguf) → `models\image\flux-3-image-klein-base-Q5_K_M.gguf` | 4.2 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Base UD-Q5_K_XL | opcional | [flux-3-image-klein-base-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q5_K_XL.gguf` | 4.5 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Base Q6_K | opcional | [flux-3-image-klein-base-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q6_K.gguf) → `models\image\flux-3-image-klein-base-Q6_K.gguf` | 4.8 GB | como está, no caminho após a seta |
| FLUX.3 Image Klein Base Q8_0 | opcional | [flux-3-image-klein-base-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q8_0.gguf) → `models\image\flux-3-image-klein-base-Q8_0.gguf` | 6.1 GB | como está, no caminho após a seta |
| Ideogram 4.0 Q4_0 | opcional | [ideogram4-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4-Q4_0.gguf) → `models\image\ideogram4-Q4_0.gguf` | 5.6 GB | como está, no caminho após a seta |
| Unconditional model Ideogram 4.0 Q4_0 | opcional | [ideogram4_uncond-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4_uncond-Q4_0.gguf) → `models\image\ideogram4_uncond-Q4_0.gguf` | 5.6 GB | como está, no caminho após a seta |
| Ideogram 4.0 Q8_0 | opcional | [ideogram4-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4-Q8_0.gguf) → `models\image\ideogram4-Q8_0.gguf` | 10.1 GB | como está, no caminho após a seta |
| Unconditional model Ideogram 4.0 Q8_0 | opcional | [ideogram4_unconditional-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4_unconditional-Q8_0.gguf) → `models\image\ideogram4_unconditional-Q8_0.gguf` | 10.1 GB | como está, no caminho após a seta |
| Fibo 2.0 Dev Q4_K_M | opcional | [fibo2-dev-Q4_K_M.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q4_K_M.gguf) → `models\image\fibo2-dev-Q4_K_M.gguf` | 5.5 GB | como está, no caminho após a seta |
| Fibo 2.0 Dev Q6_K | opcional | [fibo2-dev-Q6_K.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q6_K.gguf) → `models\image\fibo2-dev-Q6_K.gguf` | 7.0 GB | como está, no caminho após a seta |
| Fibo 2.0 Dev Q8_0 | opcional | [fibo2-dev-Q8_0.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q8_0.gguf) → `models\image\fibo2-dev-Q8_0.gguf` | 8.9 GB | como está, no caminho após a seta |
| MiniMax H3-Image Q4_K_M | opcional | [MiniMax-H3-Image-Pruned-Q4_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q4_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q4_K_M.gguf` | 11.6 GB | como está, no caminho após a seta |
| MiniMax H3-Image Q5_K_M | opcional | [MiniMax-H3-Image-Pruned-Q5_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q5_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q5_K_M.gguf` | 14.1 GB | como está, no caminho após a seta |
| MiniMax H3-Image Q8_0 | opcional | [minimax_h3_image_pruned-Q8_0.gguf](https://huggingface.co/Hearthscale/MiniMax-H3-Image-GGUF/resolve/2cd99b1e7307385b61def10c5caf0cbbef3aaaa2/minimax_h3_image_pruned-Q8_0.gguf) → `models\image\minimax_h3_image_pruned-Q8_0.gguf` | 21.4 GB | como está, no caminho após a seta |
| Krea 2 Turbo Q4_K_M | opcional | [Krea-2-Turbo-Q4_K_M.gguf](https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO/Krea-2-Turbo-Q4_K_M.gguf) → `models\image\krea2-turbo-Q4_K_M.gguf` | 7.2 GB | como está, no caminho após a seta |
| LoRA Krea 2 identity edit | opcional | [krea2_identity_edit_v1_2_r128.safetensors](https://huggingface.co/conradlocke/krea2-identity-edit/resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/krea2_identity_edit_v1_2_r128.safetensors) → `models\image\krea2-identity-edit-r128.safetensors` | 914 MB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-4B Q4_K_M | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q4_K_M.gguf` | 2.5 GB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-4B Q5_K_S | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_S.gguf` | 2.8 GB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-4B Q5_K_M | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_M.gguf` | 2.9 GB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-4B Q6_K | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-4b-abliterated-Q6_K.gguf` | 3.3 GB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-4B Q8_0 | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-4b-abliterated-Q8_0.gguf` | 4.3 GB | como está, no caminho após a seta |
| Vision projector Qwen3-VL-4B F16 | opcional | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/mmproj-F16.gguf) → `models\image\qwen3-vl-4b-abliterated-mmproj-F16.gguf` | 836 MB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-8B Q4_K_M | opcional | [Qwen3VL-8B-Instruct-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q4_K_M.gguf) → `models\image\Qwen3VL-8B-Instruct-Q4_K_M.gguf` | 5.0 GB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-8B Q8_0 | opcional | [Qwen3VL-8B-Instruct-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q8_0.gguf) → `models\image\Qwen3VL-8B-Instruct-Q8_0.gguf` | 8.7 GB | como está, no caminho após a seta |
| Vision projector Qwen3-VL-8B F16 | opcional | [mmproj-Qwen3VL-8B-Instruct-F16.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/mmproj-Qwen3VL-8B-Instruct-F16.gguf) → `models\image\mmproj-Qwen3VL-8B-Instruct-F16.gguf` | 1.2 GB | como está, no caminho após a seta |
| Text encoder Qwen3-VL-32B MiniMax-H3 Q4_K_M | opcional | [qwen3vl_32b_minimax_h3-Q4_K_M.gguf](https://huggingface.co/leejet/MiniMax-H3-GGUF/resolve/eee1dd2f05b755b28bd1b785925cbfeebfcba9d9/qwen3vl_32b_minimax_h3-Q4_K_M.gguf) → `models\image\qwen3vl_32b_minimax_h3-Q4_K_M.gguf` | 18.2 GB | como está, no caminho após a seta |
| Picture decoder (VAE) Wan 2.1 | opcional | [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/123acf1cc74bccbb9bfff8ac1ee72edc08c2341d/split_files/vae/wan_2.1_vae.safetensors) → `models\image\wan_2.1_vae.safetensors` | 254 MB | como está, no caminho após a seta |
| Picture decoder (VAE) FLUX.2 | opcional | [flux2-vae.safetensors](https://huggingface.co/Comfy-Org/flux2-klein/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors) → `models\image\flux2-vae.safetensors` | 336 MB | como está, no caminho após a seta |
| Preview decoder TAEF2 | opcional | [taef2.safetensors](https://huggingface.co/madebyollin/taef2/resolve/bd244ebfe4398c84fbf312a2f1c868c676b500e3/taef2.safetensors) → `models\image\taef2.safetensors` | 11 MB | como está, no caminho após a seta |
| Picture decoder (VAE) Qwen-Image 2.1 | opcional | [qwen_image_2.1_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/aacf31a6d48e707f352ecba714cee0680da3479b/vae/qwen_image_2.1_vae_bf16.safetensors) → `models\image\qwen_image_2.1_vae_bf16.safetensors` | 676 MB | como está, no caminho após a seta |
| Preview decoder TAEQI2.1 | opcional | [taeqi2_1.safetensors](https://huggingface.co/madebyollin/taeqi2_1/resolve/5d62f11fee0068b4df7bd699ddab685e32174010/taeqi2_1.safetensors) → `models\image\taeqi2_1.safetensors` | 31 MB | como está, no caminho após a seta |
| Picture decoder (VAE) MiniMax H3-Image | opcional | [minimax_h3_image_vae_fp16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/0bb149f51e3156ed4b90dd45d5620346bfe1df8f/vae/minimax_h3_image_vae_fp16.safetensors) → `models\image\minimax_h3_image_vae_fp16.safetensors` | 1.2 GB | como está, no caminho após a seta |
| Picture engine, CUDA 12 | opcional | [sd-4da3dd9-win-cuda12-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cuda12-x64.zip) | 188 MB | descompactar os arquivos, sem subpastas, em `models\engine\sd-cuda12\` |
| CUDA 12 runtime | opcional | [nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl) | 553 MB | pegar todos os .dll do arquivo e colocar em `models\cuda12-runtime\` |
| Picture engine, Vulkan | opcional | [sd-4da3dd9-win-vulkan-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-vulkan-x64.zip) | 29 MB | descompactar os arquivos, sem subpastas, em `models\engine\sd-vulkan\` |
| Picture engine, CPU | opcional | [sd-4da3dd9-win-cpu-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cpu-x64.zip) | 16 MB | descompactar os arquivos, sem subpastas, em `models\engine\sd-cpu\` |
<!-- downloads:end -->

## Como funciona

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — como o aplicativo é construído: o serviço, o contrato do motor,
  seus adaptadores e a interface.
- [docs/DECISIONS.md](docs/DECISIONS.md) — o que foi decidido e por quê.
- [docs/SOURCES.md](docs/SOURCES.md) — a origem de cada trecho de código reaproveitado.
- [AGENTS.md](AGENTS.md) — as regras do código.

Antes que uma atualização altere o índice da biblioteca, o estúdio salva uma cópia na mesma pasta com o nome
`library.db.schema-N.bak` e nunca a apaga. Para voltar à versão anterior: feche o estúdio, instale a versão anterior,
apague `library.db`, `library.db-wal` e `library.db-shm` e renomeie a cópia para `library.db`. A atualização não
altera as imagens nem seus registros.

## Outros projetos de [@timoncool](https://github.com/timoncool)

| Projeto | Descrição |
|---|---|
| [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) | Músicas completas com partitura editável na sua própria GPU |
| [Speech Studio](https://github.com/timoncool/speech-studio) | Locução e transcrição offline com vozes clonadas |
| [Dub Studio](https://github.com/timoncool/dub-studio) | Dublagem de vídeos para outro idioma com as vozes dos próprios falantes |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | Estúdio musical com IA: músicas, vocais, covers e vídeos |
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | Faixas completas com MiniMax Music 3 |
| [VideoSOS](https://github.com/timoncool/videosos) | Produção de vídeo com IA |
| [civitai-mcp-ultimate](https://github.com/timoncool/civitai-mcp-ultimate) | API do Civitai como servidor MCP |

## Autoria

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) | [neuro-cartel.com](https://neuro-cartel.com) | [ArtGeneration.me](https://artgeneration.me)

## Agradecimentos

- [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp), de leejet — o motor, usado por meio do nosso fork.
- Aos autores dos modelos: Black Forest Labs (FLUX.3 Image Klein), Qwen (Qwen-Image 2.1), Krea (Krea 2), Ideogram
  (Ideogram 4.0), Bria (Fibo 2.0) e MiniMax (H3-Image).
- [ONNX Runtime](https://github.com/microsoft/onnxruntime), [Tauri](https://tauri.app), [React](https://react.dev),
  [cosmic-text](https://github.com/pop-os/cosmic-text) e a fonte [Onest](https://fonts.google.com/specimen/Onest).
- [Civitai](https://civitai.com) e [Hugging Face](https://huggingface.co) pelos catálogos de modelos.
- Cada trecho de código reaproveitado e seu commit estão listados em [docs/SOURCES.md](docs/SOURCES.md).

## Apoie o trabalho

<!-- donate:start -->
<p>
<a href="https://app.lava.top/timoncool"><img src=".github/donate/pt-lava-button-cffa4f84.svg" alt="De qualquer país, inclusive da China. Doação única · Apoio mensal. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/pt-boosty-button-e75673bb.svg" alt="Da Rússia, Belarus ou CEI. Assinatura mensal. Visa / Mastercard de qualquer país (USD, EUR) · cartões russos (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.pt.md"><b>Todas as formas de apoiar, com instruções</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">no site</a>
</p>
<!-- donate:end -->

## Licença

[MIT](LICENSE). Os modelos têm licenças próprias, exibidas no aplicativo antes de cada download.
