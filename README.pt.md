<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh.md) · [Español](README.es.md) · [Français](README.fr.md) · **Português**

**Crie e edite imagens com modelos abertos de IA no seu próprio computador: FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 e MiniMax H3-Image em um só aplicativo nativo. Sem Python, sem nuvem, sem assinatura.**

[![Licença](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Estrelas](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Último commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![Status](https://img.shields.io/badge/status-work_in_progress-f59e0b?style=flat-square)](#status)

![Art Studio — criação de uma imagem](docs/screenshots/wip-create.jpg)

</div>

> **Em desenvolvimento.** O Art Studio ainda não está pronto: o desenvolvimento é aberto, nenhuma versão foi lançada e
> o código muda todos os dias. Não use o aplicativo em trabalhos reais antes do primeiro lançamento. As capturas de tela
> são da versão de desenvolvimento (com a interface em russo); as da versão final virão com o lançamento.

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

**Já funciona na versão de desenvolvimento** (verificado no aplicativo em execução):

- **Primeira execução** — o aplicativo detecta a placa de vídeo, recomenda um conjunto de modelos adequado e baixa os
  arquivos que faltam, com retomada e verificação de integridade, até você criar a primeira imagem.
- **Criação** — escolha um prompt, um modelo e um tamanho e veja os resultados no feed. FLUX.3 Image Klein e Krea 2
  Turbo foram testados em uma RTX 4090.
- **Grades de comparação** — compare prompts, modelos, intensidades de LoRA, sementes e tamanhos em até três eixos e
  salve a grade como imagem.
- **Modelos** — seis conjuntos com requisitos de memória por placa, instalação de um conjunto com um clique,
  catálogo de modelos do Civitai e do Hugging Face com fichas e exemplos, e suporte a LoRA.
- **Motor** — compilações do stable-diffusion.cpp para CUDA 12 e Vulkan, atualizadas por um catálogo assinado, sem
  precisar lançar uma nova versão do aplicativo.
- **MCP** — cada rota do serviço está disponível como ferramenta para o agente.
- **Interface em seis idiomas** — inglês, russo, chinês, espanhol, francês e português.

**Em desenvolvimento**, por etapas: edição na imagem aberta (camadas, seleção por clique ou por palavra,
preenchimento e remoção, expansão do quadro, texto e cor), aumento de resolução e refinamento de detalhes, controle
por pose, profundidade e linhas, biblioteca com busca semântica, modelos na nuvem como opção, fluxos de trabalho e
processamento em lote, treinamento de LoRA na sua própria placa, plugins e API aberta, e compilações para Linux e macOS.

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
