<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh.md) · **Español** · [Français](README.fr.md) · [Português](README.pt.md)

**Crea y edita imágenes con modelos abiertos de IA en tu propia computadora: FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 y MiniMax H3-Image en una sola aplicación nativa. Sin Python, sin nube y sin suscripción.**

[![Versión](https://img.shields.io/github/v/release/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/releases/latest)
[![Licencia](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Estrellas](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Último commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![Estado](https://img.shields.io/badge/status-beta_0.0.1-3b82f6?style=flat-square)](#estado)

![Art Studio: creación de una imagen](docs/screenshots/wip-create.jpg)

</div>

> **Beta pública (0.0.1).** Descarga los instaladores para Windows, Linux y macOS en la página de [Releases](https://github.com/timoncool/art-studio/releases/latest). El motor y el catálogo de modelos se actualizan de forma independiente a la aplicación.

## Qué es

**Art Studio** es un estudio de escritorio para crear imágenes con los modelos abiertos más recientes en tu propia
tarjeta gráfica. Describe lo que quieres, elige un modelo y obtén la imagen en una galería donde puedes comparar,
afinar y conservar los resultados. La aplicación descarga los modelos, los LoRA y el motor, y calcula de antemano
si el modelo cabe en la memoria de tu tarjeta.

Es una **aplicación totalmente nativa**: un servicio en Rust y una interfaz en React dentro de Tauri, con el motor
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) integrado en el mismo proceso y ejecutado con
CUDA o Vulkan. Forma parte de la misma familia que [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) y
[Speech Studio](https://github.com/timoncool/speech-studio): comparten las convenciones de interfaz, el acceso por MCP
para agentes y los modelos, que no hace falta descargar dos veces.

## Para agentes de IA

Mientras está abierto, Art Studio ofrece MCP en `http://127.0.0.1:8798/mcp`. Un agente como Claude Code, Claude Desktop,
Cursor o Codex puede hacer lo mismo que desde la interfaz y con el mismo código: crear imágenes, explorar e instalar
modelos, crear cuadrículas comparativas y consultar la biblioteca y la cola.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Otros clientes: `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
La guía que ofrece el servidor está en [docs/mcp-skill.md](docs/mcp-skill.md); empieza con la herramienta `studio_status`.

## Estado

**En la beta 0.0.1:**

- **Primer inicio**: detecta la tarjeta gráfica, recomienda un conjunto de modelos adecuado y descarga los archivos que faltan con reanudación y verificación SHA-256.
- **Creación**: prompt, modelo y tamaño, vista previa paso a paso, variaciones, ajustes preestablecidos, estilos, pilas de LoRA e imágenes de referencia; FLUX.3 Image Klein y Krea 2 Turbo probados en RTX 4090.
- **Lienzo y edición**: editor por capas con importación/exportación OpenRaster, ampliación de lienzo, redibujado regional con control de calidad, capas y máscaras de texto editables, ajustes de color, escalado (Fast/Detail/Huge) y poses preestablecidas.
- **Biblioteca**: búsqueda por prompt y expresiones, filtro por paleta de colores dominantes, grupos de duplicados exactos, búsquedas guardadas, orden aleatorio con semilla, acciones por lotes y deshacer papelera.
- **Cuadrículas comparativas**: compara prompts, modelos, intensidades de LoRA, semillas y tamaños en hasta tres ejes y guarda la cuadrícula como imagen.
- **Modelos y catálogos**: seis conjuntos con estimación de VRAM e instalación en un clic, además de búsqueda en vivo en Civitai, Hugging Face, CivArchive, ModelScope y OpenModelDB.
- **Motor y actualizaciones independientes**: las compilaciones firmadas de `stable-diffusion.cpp` (CUDA 12, Vulkan, CPU) y el catálogo de modelos se actualizan sin lanzar nueva versión de la app, con retención y reversión.
- **Escenarios, nube y MCP**: escenarios guardados, proveedores en la nube opcionales e interfaz MCP completa (`/mcp`).
- **Seis idiomas de interfaz**: inglés, ruso, chino, español, francés y portugués.

**En preparación**: modelos reales de visión/profundidad (actualmente fixture CPU de depuración), entrenamiento local de LoRA en GPU, compilaciones Metal para macOS y ampliación del ecosistema de complementos.

## Conjuntos de modelos

| Conjunto | Para qué sirve | Memoria de la GPU |
|---|---|---|
| FLUX.3 Image Klein | Ligero: generación rápida y edición a partir de referencias | Desde 8 GB (4 GB con intercambio de memoria); también en CPU |
| Qwen-Image 2.1 | Principal: Turbo para mayor velocidad, modelo completo para mayor calidad | Desde 12 GB (8 GB con intercambio de memoria) |
| Krea 2 Turbo | Fotografías | Desde 12 GB |
| Ideogram 4.0 | Texto en imágenes | Desde 12 GB |
| Fibo 2.0 | Composición a partir de un prompt estructurado | Desde 12 GB |
| MiniMax H3-Image | Máxima calidad | Desde 24 GB |

La aplicación muestra la licencia de cada modelo antes de descargarlo.

## Compilar desde el código fuente

Windows 10/11 x64, Rust estable (MSVC) y Node.js 24.

```bash
cargo build -p art-server
cargo test --workspace
cd frontend && npm ci && npm run build
```

Inicia el servicio con la carpeta de datos que elijas y abre `http://127.0.0.1:8798/`:

```bash
ART_STUDIO_ROOT=<folder> ART_STUDIO_PORT=8798 STUDIO_TELEMETRY=0 target/debug/art-server
```

Para compilar la aplicación de escritorio: `cargo build --manifest-path desktop/src-tauri/Cargo.toml`.
Consulta todas las comprobaciones en [AGENTS.md](AGENTS.md); la integración continua las ejecuta con cada push.

### Instalación manual de componentes en Windows

Las rutas son relativas a la carpeta de datos de Art Studio. En Windows se utiliza la carpeta del ejecutable si permite escritura y, en caso contrario, `%LOCALAPPDATA%\Art Studio`. La copia portátil siempre usa la carpeta del ejecutable. Si defines `ART_STUDIO_ROOT`, esa variable indica la carpeta de datos.

<!-- downloads:start -->
| Componente | Necesidad | Archivos (enlaces directos) | Tamaño | Dónde ponerlo |
|---|---|---|---|---|
| Qwen-Image 2.1 Turbo Q4_K_S | opcional | [qwen-image-2.1-turbo-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_S.gguf` | 3.9 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Turbo Q4_K_M | opcional | [qwen-image-2.1-turbo-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_M.gguf` | 4.2 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Turbo Q5_K_S | opcional | [qwen-image-2.1-turbo-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_S.gguf` | 4.5 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Turbo Q5_K_M | opcional | [qwen-image-2.1-turbo-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_M.gguf` | 5.4 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Turbo Q6_K | opcional | [qwen-image-2.1-turbo-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q6_K.gguf) → `models\image\qwen-image-2.1-turbo-Q6_K.gguf` | 6.3 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Turbo Q8_0 | opcional | [qwen-image-2.1-turbo-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q8_0.gguf) → `models\image\qwen-image-2.1-turbo-Q8_0.gguf` | 7.6 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Q4_K_S | opcional | [qwen-image-2.1-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_S.gguf) → `models\image\qwen-image-2.1-Q4_K_S.gguf` | 3.9 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Q4_K_M | opcional | [qwen-image-2.1-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_M.gguf) → `models\image\qwen-image-2.1-Q4_K_M.gguf` | 4.2 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Q5_K_S | opcional | [qwen-image-2.1-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_S.gguf) → `models\image\qwen-image-2.1-Q5_K_S.gguf` | 4.5 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Q5_K_M | opcional | [qwen-image-2.1-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_M.gguf) → `models\image\qwen-image-2.1-Q5_K_M.gguf` | 5.4 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Q6_K | opcional | [qwen-image-2.1-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q6_K.gguf) → `models\image\qwen-image-2.1-Q6_K.gguf` | 6.3 GB | tal cual, en la ruta tras la flecha |
| Qwen-Image 2.1 Q8_0 | opcional | [qwen-image-2.1-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q8_0.gguf) → `models\image\qwen-image-2.1-Q8_0.gguf` | 7.6 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Q4_K_M | opcional | [flux-3-image-klein-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q4_K_M.gguf) → `models\image\flux-3-image-klein-Q4_K_M.gguf` | 3.7 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein UD-Q4_K_XL | opcional | [flux-3-image-klein-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q4_K_XL.gguf` | 3.9 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Q5_K_M | opcional | [flux-3-image-klein-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q5_K_M.gguf) → `models\image\flux-3-image-klein-Q5_K_M.gguf` | 4.2 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein UD-Q5_K_XL | opcional | [flux-3-image-klein-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q5_K_XL.gguf` | 4.5 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Q6_K | opcional | [flux-3-image-klein-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q6_K.gguf) → `models\image\flux-3-image-klein-Q6_K.gguf` | 4.8 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Q8_0 | opcional | [flux-3-image-klein-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q8_0.gguf) → `models\image\flux-3-image-klein-Q8_0.gguf` | 6.1 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Base Q4_K_M | opcional | [flux-3-image-klein-base-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q4_K_M.gguf) → `models\image\flux-3-image-klein-base-Q4_K_M.gguf` | 3.6 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Base UD-Q4_K_XL | opcional | [flux-3-image-klein-base-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q4_K_XL.gguf` | 3.9 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Base Q5_K_M | opcional | [flux-3-image-klein-base-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q5_K_M.gguf) → `models\image\flux-3-image-klein-base-Q5_K_M.gguf` | 4.2 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Base UD-Q5_K_XL | opcional | [flux-3-image-klein-base-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q5_K_XL.gguf` | 4.5 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Base Q6_K | opcional | [flux-3-image-klein-base-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q6_K.gguf) → `models\image\flux-3-image-klein-base-Q6_K.gguf` | 4.8 GB | tal cual, en la ruta tras la flecha |
| FLUX.3 Image Klein Base Q8_0 | opcional | [flux-3-image-klein-base-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q8_0.gguf) → `models\image\flux-3-image-klein-base-Q8_0.gguf` | 6.1 GB | tal cual, en la ruta tras la flecha |
| Ideogram 4.0 Q4_0 | opcional | [ideogram4-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4-Q4_0.gguf) → `models\image\ideogram4-Q4_0.gguf` | 5.6 GB | tal cual, en la ruta tras la flecha |
| Unconditional model Ideogram 4.0 Q4_0 | opcional | [ideogram4_uncond-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4_uncond-Q4_0.gguf) → `models\image\ideogram4_uncond-Q4_0.gguf` | 5.6 GB | tal cual, en la ruta tras la flecha |
| Ideogram 4.0 Q8_0 | opcional | [ideogram4-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4-Q8_0.gguf) → `models\image\ideogram4-Q8_0.gguf` | 10.1 GB | tal cual, en la ruta tras la flecha |
| Unconditional model Ideogram 4.0 Q8_0 | opcional | [ideogram4_unconditional-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4_unconditional-Q8_0.gguf) → `models\image\ideogram4_unconditional-Q8_0.gguf` | 10.1 GB | tal cual, en la ruta tras la flecha |
| Fibo 2.0 Dev Q4_K_M | opcional | [fibo2-dev-Q4_K_M.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q4_K_M.gguf) → `models\image\fibo2-dev-Q4_K_M.gguf` | 5.5 GB | tal cual, en la ruta tras la flecha |
| Fibo 2.0 Dev Q6_K | opcional | [fibo2-dev-Q6_K.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q6_K.gguf) → `models\image\fibo2-dev-Q6_K.gguf` | 7.0 GB | tal cual, en la ruta tras la flecha |
| Fibo 2.0 Dev Q8_0 | opcional | [fibo2-dev-Q8_0.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q8_0.gguf) → `models\image\fibo2-dev-Q8_0.gguf` | 8.9 GB | tal cual, en la ruta tras la flecha |
| MiniMax H3-Image Q4_K_M | opcional | [MiniMax-H3-Image-Pruned-Q4_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q4_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q4_K_M.gguf` | 11.6 GB | tal cual, en la ruta tras la flecha |
| MiniMax H3-Image Q5_K_M | opcional | [MiniMax-H3-Image-Pruned-Q5_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q5_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q5_K_M.gguf` | 14.1 GB | tal cual, en la ruta tras la flecha |
| MiniMax H3-Image Q8_0 | opcional | [minimax_h3_image_pruned-Q8_0.gguf](https://huggingface.co/Hearthscale/MiniMax-H3-Image-GGUF/resolve/2cd99b1e7307385b61def10c5caf0cbbef3aaaa2/minimax_h3_image_pruned-Q8_0.gguf) → `models\image\minimax_h3_image_pruned-Q8_0.gguf` | 21.4 GB | tal cual, en la ruta tras la flecha |
| Krea 2 Turbo Q4_K_M | opcional | [Krea-2-Turbo-Q4_K_M.gguf](https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO/Krea-2-Turbo-Q4_K_M.gguf) → `models\image\krea2-turbo-Q4_K_M.gguf` | 7.2 GB | tal cual, en la ruta tras la flecha |
| LoRA Krea 2 identity edit | opcional | [krea2_identity_edit_v1_2_r128.safetensors](https://huggingface.co/conradlocke/krea2-identity-edit/resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/krea2_identity_edit_v1_2_r128.safetensors) → `models\image\krea2-identity-edit-r128.safetensors` | 914 MB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-4B Q4_K_M | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q4_K_M.gguf` | 2.5 GB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-4B Q5_K_S | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_S.gguf` | 2.8 GB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-4B Q5_K_M | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_M.gguf` | 2.9 GB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-4B Q6_K | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-4b-abliterated-Q6_K.gguf` | 3.3 GB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-4B Q8_0 | opcional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-4b-abliterated-Q8_0.gguf` | 4.3 GB | tal cual, en la ruta tras la flecha |
| Vision projector Qwen3-VL-4B F16 | opcional | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/mmproj-F16.gguf) → `models\image\qwen3-vl-4b-abliterated-mmproj-F16.gguf` | 836 MB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-8B Q4_K_M | opcional | [Qwen3VL-8B-Instruct-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q4_K_M.gguf) → `models\image\Qwen3VL-8B-Instruct-Q4_K_M.gguf` | 5.0 GB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-8B Q8_0 | opcional | [Qwen3VL-8B-Instruct-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q8_0.gguf) → `models\image\Qwen3VL-8B-Instruct-Q8_0.gguf` | 8.7 GB | tal cual, en la ruta tras la flecha |
| Vision projector Qwen3-VL-8B F16 | opcional | [mmproj-Qwen3VL-8B-Instruct-F16.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/mmproj-Qwen3VL-8B-Instruct-F16.gguf) → `models\image\mmproj-Qwen3VL-8B-Instruct-F16.gguf` | 1.2 GB | tal cual, en la ruta tras la flecha |
| Text encoder Qwen3-VL-32B MiniMax-H3 Q4_K_M | opcional | [qwen3vl_32b_minimax_h3-Q4_K_M.gguf](https://huggingface.co/leejet/MiniMax-H3-GGUF/resolve/eee1dd2f05b755b28bd1b785925cbfeebfcba9d9/qwen3vl_32b_minimax_h3-Q4_K_M.gguf) → `models\image\qwen3vl_32b_minimax_h3-Q4_K_M.gguf` | 18.2 GB | tal cual, en la ruta tras la flecha |
| Picture decoder (VAE) Wan 2.1 | opcional | [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/123acf1cc74bccbb9bfff8ac1ee72edc08c2341d/split_files/vae/wan_2.1_vae.safetensors) → `models\image\wan_2.1_vae.safetensors` | 254 MB | tal cual, en la ruta tras la flecha |
| Picture decoder (VAE) FLUX.2 | opcional | [flux2-vae.safetensors](https://huggingface.co/Comfy-Org/flux2-klein/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors) → `models\image\flux2-vae.safetensors` | 336 MB | tal cual, en la ruta tras la flecha |
| Preview decoder TAEF2 | opcional | [taef2.safetensors](https://huggingface.co/madebyollin/taef2/resolve/bd244ebfe4398c84fbf312a2f1c868c676b500e3/taef2.safetensors) → `models\image\taef2.safetensors` | 11 MB | tal cual, en la ruta tras la flecha |
| Picture decoder (VAE) Qwen-Image 2.1 | opcional | [qwen_image_2.1_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/aacf31a6d48e707f352ecba714cee0680da3479b/vae/qwen_image_2.1_vae_bf16.safetensors) → `models\image\qwen_image_2.1_vae_bf16.safetensors` | 676 MB | tal cual, en la ruta tras la flecha |
| Preview decoder TAEQI2.1 | opcional | [taeqi2_1.safetensors](https://huggingface.co/madebyollin/taeqi2_1/resolve/5d62f11fee0068b4df7bd699ddab685e32174010/taeqi2_1.safetensors) → `models\image\taeqi2_1.safetensors` | 31 MB | tal cual, en la ruta tras la flecha |
| Picture decoder (VAE) MiniMax H3-Image | opcional | [minimax_h3_image_vae_fp16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/0bb149f51e3156ed4b90dd45d5620346bfe1df8f/vae/minimax_h3_image_vae_fp16.safetensors) → `models\image\minimax_h3_image_vae_fp16.safetensors` | 1.2 GB | tal cual, en la ruta tras la flecha |
| Picture engine, CUDA 12 | opcional | [sd-4da3dd9-win-cuda12-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cuda12-x64.zip) | 188 MB | descomprimir los archivos, sin subcarpetas, en `models\engine\sd-cuda12\` |
| CUDA 12 runtime | opcional | [nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl) | 553 MB | tomar todos los .dll del archivo y ponerlos en `models\cuda12-runtime\` |
| Picture engine, Vulkan | opcional | [sd-4da3dd9-win-vulkan-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-vulkan-x64.zip) | 29 MB | descomprimir los archivos, sin subcarpetas, en `models\engine\sd-vulkan\` |
| Picture engine, CPU | opcional | [sd-4da3dd9-win-cpu-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cpu-x64.zip) | 16 MB | descomprimir los archivos, sin subcarpetas, en `models\engine\sd-cpu\` |
<!-- downloads:end -->

## Cómo funciona

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): cómo se organiza el programa, desde el servicio y el contrato del
  motor y sus adaptadores hasta la interfaz.
- [docs/DECISIONS.md](docs/DECISIONS.md): qué decisiones se han tomado y por qué.
- [docs/SOURCES.md](docs/SOURCES.md): de dónde procede cada fragmento de código copiado.
- [AGENTS.md](AGENTS.md): las reglas del código.

Antes de que una actualización modifique el índice de la biblioteca, Art Studio guarda una copia en la misma carpeta
con el nombre `library.db.schema-N.bak` y nunca la elimina. Para volver a la versión anterior, cierra Art Studio,
instala esa versión, elimina `library.db`, `library.db-wal` y `library.db-shm`, y cambia el nombre de la copia a
`library.db`. La actualización no modifica las imágenes ni sus registros.

## Otros proyectos de [@timoncool](https://github.com/timoncool)

| Proyecto | Descripción |
|---|---|
| [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) | Canciones completas con partitura editable en tu propia GPU |
| [Speech Studio](https://github.com/timoncool/speech-studio) | Locución y transcripción sin conexión con voces clonadas |
| [Dub Studio](https://github.com/timoncool/dub-studio) | Dobla un video a otro idioma con las voces originales de quienes hablan |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | Estudio musical con IA: canciones, voces, versiones y videos |
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | Pistas completas con MiniMax Music 3 |
| [VideoSOS](https://github.com/timoncool/videosos) | Producción de video con IA |
| [civitai-mcp-ultimate](https://github.com/timoncool/civitai-mcp-ultimate) | La API de Civitai como servidor MCP |

## Autoría

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) | [neuro-cartel.com](https://neuro-cartel.com) | [ArtGeneration.me](https://artgeneration.me)

## Agradecimientos

- [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp), de leejet: usamos el motor a través de nuestro fork.
- A los autores de los modelos: Black Forest Labs (FLUX.3 Image Klein), Qwen (Qwen-Image 2.1), Krea (Krea 2), Ideogram
  (Ideogram 4.0), Bria (Fibo 2.0) y MiniMax (H3-Image).
- [ONNX Runtime](https://github.com/microsoft/onnxruntime), [Tauri](https://tauri.app), [React](https://react.dev),
  [cosmic-text](https://github.com/pop-os/cosmic-text) y la tipografía [Onest](https://fonts.google.com/specimen/Onest).
- A [Civitai](https://civitai.com) y [Hugging Face](https://huggingface.co) por los catálogos de modelos.
- Cada fragmento de código reutilizado y su commit de origen figuran en [docs/SOURCES.md](docs/SOURCES.md).

## Apoya el trabajo

<!-- donate:start -->
<p>
<a href="https://app.lava.top/timoncool"><img src=".github/donate/es-lava-button-82b8bb07.svg" alt="Desde cualquier país, incluida China. Donación única · Apoyo mensual. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/es-boosty-button-d84d1518.svg" alt="Desde Rusia, Bielorrusia o la CEI. Suscripción mensual. Visa / Mastercard desde cualquier país (USD, EUR) · tarjetas rusas (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.es.md"><b>Todas las formas de apoyar, con instrucciones</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">en el sitio web</a>
</p>
<!-- donate:end -->

## Licencia

[MIT](LICENSE). Los modelos tienen sus propias licencias, que la aplicación muestra antes de cada descarga.
