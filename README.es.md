<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh.md) · **Español** · [Français](README.fr.md) · [Português](README.pt.md)

**Crea y edita imágenes con modelos abiertos de IA en tu propia computadora: FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 y MiniMax H3-Image en una sola aplicación nativa. Sin Python, sin nube y sin suscripción.**

[![Licencia](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Estrellas](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Último commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![Estado](https://img.shields.io/badge/status-work_in_progress-f59e0b?style=flat-square)](#estado)

![Art Studio: creación de una imagen](docs/screenshots/wip-create.jpg)

</div>

> **En desarrollo.** Art Studio aún no está terminado: se desarrolla en abierto, todavía no se ha publicado ninguna
> versión y el código cambia a diario. No lo uses para trabajo real hasta la primera publicación. La captura muestra
> la compilación de desarrollo, con la interfaz en ruso; las capturas definitivas se publicarán con la primera versión.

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

**Ya funciona en la compilación de desarrollo** (comprobado en la aplicación):

- **Primer inicio**: la aplicación detecta la tarjeta gráfica, recomienda un conjunto de modelos adecuado y descarga
  los archivos que faltan, con reanudación de descargas y verificación de integridad, hasta generar la primera imagen.
- **Creación**: elige un prompt, un modelo y un tamaño. Los resultados aparecen en la galería. FLUX.3 Image Klein y
  Krea 2 Turbo se han probado en una RTX 4090.
- **Cuadrículas comparativas**: compara prompts, modelos, intensidades de LoRA, semillas y tamaños en hasta tres ejes,
  y guarda la cuadrícula como imagen.
- **Modelos**: seis conjuntos con requisitos de memoria según la tarjeta, instalación de conjuntos con un clic y un
  explorador de modelos de Civitai y Hugging Face con fichas, ejemplos y LoRA.
- **Motor**: compilaciones de stable-diffusion.cpp para CUDA 12 y Vulkan. Se actualizan desde un catálogo firmado sin
  publicar una nueva versión de la aplicación.
- **MCP**: cada ruta del servicio está disponible como herramienta para el agente.
- **Seis idiomas de interfaz**: inglés, ruso, chino, español, francés y portugués.

**En preparación**, por etapas: edición sobre la imagen abierta (capas, selección con un clic o una palabra, relleno
y eliminación, ampliación del encuadre, texto y color), aumento de resolución y mejora de detalles, control mediante
poses, profundidad y líneas, biblioteca con búsqueda semántica, modelos en la nube como opción, flujos y procesamiento
por lotes, entrenamiento de LoRA en tu propia tarjeta, complementos y una API abierta, y compilaciones para Linux y macOS.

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
