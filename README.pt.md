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
[![Status](https://img.shields.io/badge/status-1.0.0-3b82f6?style=flat-square)](#status)

**[Site](https://timoncool.github.io/art-studio/pt.html)** · **[Baixar](https://github.com/timoncool/art-studio/releases/latest)**

![Art Studio — criação de uma imagem](docs/screenshots/pt-01-create.webp)

</div>

> **[Art Studio 1.0.0](CHANGELOG.md)** Baixe os instaladores para Windows, Linux e macOS na página de [Releases](https://github.com/timoncool/art-studio/releases/latest). O motor e o catálogo de modelos são atualizados de forma independente do aplicativo.

**Mac (Apple Silicon, macOS 13+).** Abra o DMG, arraste o Art Studio para Aplicativos e abra-o nessa pasta. Para gerar imagens localmente, baixe os arquivos sugeridos no aplicativo. Não é preciso instalar o Metal separadamente.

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

> **WIP (Work in Progress) / Beta**
>
> O projeto ainda está em desenvolvimento. Falta fazer muita coisa e muita coisa ainda está em lugares estranhos ou pouco práticos. Dá um tempo pro projeto, vai ficar muito legal. É que deixar um aplicativo tão grande e complexo fácil de usar leva tempo.

## Para agentes de IA

Enquanto está aberto, o Art Studio disponibiliza o MCP em `http://127.0.0.1:8798/mcp`. Um agente como Claude Code,
Claude Desktop, Cursor ou Codex pode fazer o mesmo que pela interface, usando o mesmo código: criar imagens, explorar e
instalar modelos, montar grades de comparação e consultar a biblioteca e a fila.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Outros clientes: `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
A skill fornecida pelo servidor está em [docs/mcp-skill.md](docs/mcp-skill.md). Comece pela ferramenta `studio_status`.

Peça ao assistente para buscar LoRAs de pixel art no Civitai e no Hugging Face, comparar o número de downloads e mostrar exemplos. Antes de baixar uma LoRA, confira para qual modelo base ela foi treinada.

**API HTTP local.** Outros aplicativos podem usar o estúdio sem um assistente de IA. Confirme que `GET /health` retorna `app: "art-studio"` e `status: "ok"` e consulte `GET /models`. O documento `http://127.0.0.1:8798/api/openapi.json` lista caminhos, métodos, parâmetros e esquemas dos corpos das requisições. Para criar e editar imagens, consulte os esquemas de argumentos via MCP `tools/list` e verifique os parâmetros com `image_plan` antes de gerar.

## Status

**No Art Studio 1.0.0**

- **Primeira execução** — detecta a placa de vídeo, recomenda um conjunto de modelos adequado e baixa os arquivos que faltam com retomada e verificação SHA-256.
- **Criação** — prompt, modelo e tamanho, pré-visualização passo a passo, variações, predefinições, estilos, pilhas de LoRA e imagens de referência; FLUX.3 Image Klein, Qwen-Image 2.1 Turbo, MiniMax H3-Image e Krea 2 Turbo verificados em uma RTX 4090.
- **Tela e edição** — Pinte uma máscara ou clique em um objeto para selecioná-lo. Substitua o objeto, refine detalhes ou estenda o fundo. Ajuste os passos, a resolução de trabalho e a margem. Aceite o resultado como camada ou recupere a máscara sem gerar outra imagem.
- **Biblioteca** — As variações do mesmo prompt ficam em uma pilha. Busque por palavras, cores ou marcadores, compare duas imagens com o controle deslizante ou recupere a receita na tela. Exporte por período ou pasta no formato original, PNG, WebP ou JPEG. Os originais são salvos sem perdas em HTJ2K (`.jph`).
- **Grades de comparação** — compare prompts, modelos, intensidades de LoRA, sementes e tamanhos em até três eixos e salve a grade como imagem.
- **Modelos e catálogos** — Consulte a data de publicação, o tamanho e a estimativa de memória antes de escolher uma variante. Explore a seleção ou pesquise no Civitai, Hugging Face, CivArchive, ModelScope e OpenModelDB.
- **Motor e atualizações independentes** — Os motores CUDA, Vulkan, Metal e CPU e o catálogo são atualizados separadamente. Nas configurações, escolha o dispositivo e por quanto tempo manter o modelo na memória.
- **Nuvem opcional** — Use o OpenRouter para criar imagens, editar ou ambos. Os controles dependem do modelo. Ao editar uma seleção, os pixels fora da máscara e da borda suavizada são preservados.
- **Sons de geração** · **Configurações → Idioma e aparência → Sons de notificação** — O Orbit toca sons diferentes ao enviar uma tarefa, ao concluir a geração e em caso de erro. Os sons vêm ativados. Ajuste o volume, escolha um arquivo para cada evento ou desative os sons.
- **Em desenvolvimento** — Treinamento, Cenários, Plugins e Animações têm apenas páginas de apresentação.
- **Interface em seis idiomas** — inglês, russo, chinês, espanhol, francês e português.

## Capturas de tela

Biblioteca: cada imagem com a receita, busca por cor e prompt:

![Biblioteca: cada imagem com a receita, busca por cor e prompt](docs/screenshots/pt-04-library.webp)

Tela: camadas, máscaras, redesenho de áreas e ampliação:

![Tela: camadas, máscaras, redesenho de áreas e ampliação](docs/screenshots/pt-05-canvas.webp)

**[Biblioteca inteligente](https://timoncool.github.io/art-studio/pt.html#library)** — Ative as tags automáticas para buscar imagens por assunto. Filtre por cor, abra uma pilha de variações e compare duas imagens com o controle deslizante.

**[Modelos e LoRAs da comunidade](https://timoncool.github.io/art-studio/pt.html#community)** — Pesquise no Civitai e no Hugging Face dentro do estúdio. Compare exemplos, confira o modelo base e adicione uma LoRA à geração.

![Modelos e LoRAs da comunidade](docs/screenshots/pt-community.jpg)

[Todas as capturas de tela](https://timoncool.github.io/art-studio/pt.html#screenshots) · [Veja a imagem ganhar forma (GIF)](https://timoncool.github.io/art-studio/screenshots/progress.gif)

## Velocidade e memória (RTX 4090, 1024×1024)

Duas imagens seguidas de 1024×1024 por modelo com a mesma descrição em uma RTX 4090 (24 GB), Windows 11 e CUDA 13. O primeiro tempo inclui o carregamento do modelo. Ambos incluem preparação, geração e decodificação, sem fila nem exportação. O pico de VRAM considera toda a placa.

| Modelo | Pesos | Passos | Primeira imagem | Segunda imagem | Pico de VRAM |
|---|---|---:|---:|---:|---:|
| Qwen-Image 2.1 Turbo | Q8_0 | 8 | 12,3 s | 4,6 s | 20,8 GiB |
| FLUX.3 Image Klein | Q8_0 | 16 | 9,9 s | 5,0 s | 12,5 GiB |
| Krea 2 Turbo | Q8_0 | 8 | 13,3 s | 5,9 s | 20,2 GiB |
| Ideogram 4.0 | Q4_0 | 20 | 28,0 s | 22,4 s | 20,4 GiB |
| Ideogram 4.6 dev | Q4_K_M | 12 | 13,2 s | 7,6 s | 13,4 GiB |
| P-H3-Image | Q6_K | 8 | 15,3 s | 4,0 s | 20,7 GiB |
| MiniMax H3-Image | Q6_K | 6 | 20,7 s | 3,1 s | 20,7 GiB |
| Fibo 2.0 Edit Turbo | Q4_K_M | 4 | 6,4 s | 3,4 s | 12,4 GiB |
| Krea 2 Raw | Q8_0 | 52 | 79,1 s | 77,3 s | 18,2 GiB |

Comparação anterior com pesos diferentes, independente dos dados acima. Motores na mesma máquina (`FLUX.3 Image Klein Q4_K_M`, `1024×1024`, 16 passos):

| Motor | 1024×1024 (warm / cold) | Pico VRAM | Notas |
|---|---:|---:|---|
| CUDA 13 | 6.1 s / 8.3 s | 9.0 GB | Padrão em RTX 20/30/40/50 (CUDA MMA + implicit GEMM) |
| CUDA 12 | 7.2 s / 10.2 s | 9.7 GB | Maxwell/Pascal/Volta ou drivers 525–579 |
| Vulkan | 12.2 s / 22.3 s | 9.2 GB | AMD, Intel e NVIDIA |
| CPU | — / 290.6 s | — | Fallback x64 (SSE4.2 até AVX-512) |

## Conjuntos de modelos

| Conjunto | Indicado para | Memória da placa de vídeo |
|---|---|---|
| Qwen-Image 2.1 | Turbo para rascunhos rápidos e versão padrão para mais passos | 12 / 8 GB |
| FLUX.3 Image Klein | Geração leve e edição com referências | 8 / 4 GB |
| Z-Image Turbo | Fotografias em poucos passos | 8 / 6 GB |
| MOSS Image SFT | Criação e edição por instruções | 8 / 6 GB |
| Iris 3B | Modelo compacto de texto para imagem | 4 GB |
| P-H3-Image | Criação com referências e edição por texto | 16 / 12 GB |
| MiniMax H3-Image | Modelo grande com codificador visual de 32 bilhões de parâmetros | 24 / 16 GB |
| Ming-Image 0.2 Design | Design com texto ou fundo transparente | 16 / 12 GB |
| Ideogram 4.0 | Texto em imagens | 12 GB |
| Fibo 2.0 | Composição estruturada e edição com máscara no Edit Turbo | 12 / 8 GB |
| Krea 2 Turbo | Retratos e fotografias | 12 GB |
| Nucleus-Image (Sparse MoE) | Texto para imagem com mistura esparsa de especialistas | 16 / 12 GB |
| Ideogram 4.6 dev | Letras e diagramação na nova versão experimental | 16 / 12 GB |

A memória é uma estimativa para o conjunto padrão. O segundo valor considera a transferência de parte dos pesos para a RAM. Confira versão, tamanho e licença em **Modelos → Modelos base**. Os pesos originais para treinamento aparecem separados das opções para gerar imagens.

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

Todos os modelos, codificadores e decodificadores que o app baixa, com links diretos, tamanhos e caminhos: [docs/DOWNLOADS.pt.md](docs/DOWNLOADS.pt.md).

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

### Originais e exportação

A biblioteca guarda um único original **HTJ2K (.jph) sem perdas** por imagem e pode ler uma resolução menor na galeria.
Também há JPEG XL e WebP sem perdas. WebP facilita abrir os arquivos em outros aplicativos.
A receita fica na imagem. Exporte em PNG para editar ou JPEG para compartilhar sem transparência.
A escolha não altera obras existentes. Selecione obras para baixar um ZIP ou converter os originais.

[Como escolhemos o formato](docs/DECISIONS.md#library-originals).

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
<a href="https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD"><img src=".github/donate/pt-lava-button-cffa4f84.svg" alt="De qualquer país, inclusive da China. Doação única · Apoio mensal. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/pt-boosty-button-e75673bb.svg" alt="Da Rússia, Belarus ou CEI. Assinatura mensal. Visa / Mastercard de qualquer país (USD, EUR) · cartões russos (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.pt.md"><b>Todas as formas de apoiar, com instruções</b></a> · <a href="https://timoncool.github.io/art-studio/donate.html">no site</a>
</p>
<!-- donate:end -->

## Licença

[MIT](LICENSE). Os modelos têm licenças próprias, exibidas no aplicativo antes de cada download.

## Exemplos de uso

- Retrato: selecione os olhos com o pincel, escolha a edição local e descreva a nova cor dos olhos. Aceite o resultado como uma camada separada.

- Cartaz: selecione Ideogram, abra zonas e coloque caixas para título e ilustração.

- Revisão: filtre por nota e duas cores, abra um resultado e compare. Escolha pastas em Auto ou Ctrl+P.

### Sem conta

Na configuração inicial, a caixa de estatísticas vem marcada. O envio só ocorre após confirmar o assistente. A recusa salva e a proibição pelo ambiente são respeitadas.

**Exemplo de preenchimento.** Selecione uma área com o pincel de máscara, ajuste o tamanho do pincel e a região a redesenhar e escolha um modelo compatível instalado. A borracha MI-GAN é separada e requer seu modelo.
