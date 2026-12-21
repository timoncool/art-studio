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
[![Estado](https://img.shields.io/badge/status-1.0.0-3b82f6?style=flat-square)](#estado)

**[Sitio web](https://timoncool.github.io/art-studio/es.html)** · **[Descargar](https://github.com/timoncool/art-studio/releases/latest)**

![Art Studio: creación de una imagen](docs/screenshots/es-01-create.webp)

</div>

> **[Art Studio 1.0.0](CHANGELOG.md)** Descarga los instaladores para Windows, Linux y macOS en la página de [Releases](https://github.com/timoncool/art-studio/releases/latest). El motor y el catálogo de modelos se actualizan de forma independiente a la aplicación.

**Mac (Apple Silicon, macOS 13+).** Abre el DMG, arrastra Art Studio a Aplicaciones y ábrelo desde allí. Para generar imágenes en local, descarga los archivos sugeridos desde la aplicación. No necesitas instalar Metal por separado.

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

> **WIP (Work in Progress) / Beta**
>
> Sigo trabajando en el proyecto. Queda muchísimo por hacer y muchas cosas todavía están en sitios raros o incómodos. Dale tiempo, va a quedar genial. Hacer que una aplicación tan grande y compleja sea fácil de usar lleva tiempo.

## Para agentes de IA

Mientras está abierto, Art Studio ofrece MCP en `http://127.0.0.1:8798/mcp`. Un agente como Claude Code, Claude Desktop,
Cursor o Codex puede hacer lo mismo que desde la interfaz y con el mismo código: crear imágenes, explorar e instalar
modelos, crear cuadrículas comparativas y consultar la biblioteca y la cola.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Otros clientes: `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
La guía que ofrece el servidor está en [docs/mcp-skill.md](docs/mcp-skill.md); empieza con la herramienta `studio_status`.

Pide al asistente que busque LoRA de pixel art en Civitai y Hugging Face, compare las descargas y muestre ejemplos. Antes de descargar una LoRA, comprueba para qué modelo base se entrenó.

**API HTTP local.** Otras aplicaciones pueden usar el estudio sin un asistente de IA. Comprueba que `GET /health` devuelva `app: "art-studio"` y `status: "ok"`, y llama a `GET /models`. En `http://127.0.0.1:8798/api/openapi.json` se describen las rutas, los métodos, los parámetros y los esquemas de las solicitudes. Para crear y editar imágenes, consulta los esquemas de argumentos con MCP `tools/list` y comprueba los parámetros con `image_plan` antes de generar.

## Estado

**En Art Studio 1.0.0**

- **Primer inicio**: detecta la tarjeta gráfica, recomienda un conjunto de modelos adecuado y descarga los archivos que faltan con reanudación y verificación SHA-256.
- **Creación**: prompt, modelo y tamaño, vista previa paso a paso, variaciones, ajustes preestablecidos, estilos, pilas de LoRA e imágenes de referencia; FLUX.3 Image Klein, Qwen-Image 2.1 Turbo, MiniMax H3-Image y Krea 2 Turbo probados en RTX 4090.
- **Lienzo y edición**: Pinta una máscara o selecciona un objeto con un clic. Sustitúyelo, mejora los detalles o amplía el fondo. Ajusta los pasos, la resolución de trabajo y el margen. Acepta el resultado como capa o recupera la máscara sin volver a generar.
- **Biblioteca**: Las variantes de una misma descripción se agrupan en pilas. Busca por palabras, colores o marcas, compara dos imágenes con el deslizador o recupera los ajustes en el lienzo. Exporta por fecha o carpeta en formato original, PNG, WebP o JPEG. Los originales se guardan sin pérdidas en HTJ2K (`.jph`).
- **Cuadrículas comparativas**: compara prompts, modelos, intensidades de LoRA, semillas y tamaños en hasta tres ejes y guarda la cuadrícula como imagen.
- **Modelos y catálogos**: Consulta la fecha de publicación, el tamaño y la memoria estimada antes de elegir una variante. Explora la selección o busca en Civitai, Hugging Face, CivArchive, ModelScope y OpenModelDB.
- **Motor y actualizaciones independientes**: Los motores CUDA, Vulkan, Metal y CPU y el catálogo se actualizan por separado. En Ajustes puedes elegir el dispositivo y cuánto tiempo se conserva el modelo en memoria.
- **Nube opcional**: Usa OpenRouter para crear imágenes, editarlas o ambas cosas. Los controles dependen del modelo. Al editar una selección, se conservan los píxeles fuera de la máscara y su borde difuminado.
- **Sonidos de generación** · **Ajustes → Idioma y aspecto → Sonidos de notificación** — Orbit reproduce un sonido distinto al enviar una tarea, al terminar la generación y en caso de error. Los sonidos están activos por defecto. Ajusta el volumen, elige tu propio archivo para cada evento o desactiva los sonidos.
- **En desarrollo**: Entrenamiento, Escenarios, Complementos y Animaciones solo muestran una presentación.
- **Seis idiomas de interfaz**: inglés, ruso, chino, español, francés y portugués.


## Capturas de pantalla

Biblioteca: cada imagen con su receta, búsqueda por color y prompt:

![Biblioteca: cada imagen con su receta, búsqueda por color y prompt](docs/screenshots/es-04-library.webp)

Lienzo: capas, máscaras, redibujado de zonas y ampliación:

![Lienzo: capas, máscaras, redibujado de zonas y ampliación](docs/screenshots/es-05-canvas.webp)

**[Biblioteca inteligente](https://timoncool.github.io/art-studio/es.html#library)** — Activa el etiquetado automático para buscar por tema. Filtra por color, abre una pila de variantes y compara dos imágenes con el deslizador.

**[Modelos y LoRA de la comunidad](https://timoncool.github.io/art-studio/es.html#community)** — Busca en Civitai y Hugging Face desde el estudio. Compara ejemplos, comprueba el modelo base y añade una LoRA a la generación.

![Modelos y LoRA de la comunidad](docs/screenshots/es-community.jpg)

[Todas las capturas](https://timoncool.github.io/art-studio/es.html#screenshots) · [Ver cómo se genera una imagen (GIF)](https://timoncool.github.io/art-studio/screenshots/progress.gif)

## Velocidad y memoria (RTX 4090, 1024×1024)

Dos imágenes consecutivas de 1024×1024 por modelo con el mismo texto en una RTX 4090 (24 GB), Windows 11 y CUDA 13. El primer tiempo incluye la carga del modelo. Ambos incluyen preparación, generación y decodificación, sin la cola ni la exportación. El pico de VRAM corresponde a toda la tarjeta.

| Modelo | Pesos | Pasos | Primera imagen | Segunda imagen | Pico de VRAM |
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

Comparación anterior con otros pesos, independiente de las medidas de arriba. Motores en el mismo equipo (`FLUX.3 Image Klein Q4_K_M`, `1024×1024`, 16 pasos):

| Motor | 1024×1024 (warm / cold) | Pico VRAM | Notas |
|---|---:|---:|---|
| CUDA 13 | 6.1 s / 8.3 s | 9.0 GB | Predeterminado en RTX 20/30/40/50 (CUDA MMA + implicit GEMM) |
| CUDA 12 | 7.2 s / 10.2 s | 9.7 GB | Maxwell/Pascal/Volta o controladores 525–579 |
| Vulkan | 12.2 s / 22.3 s | 9.2 GB | AMD, Intel y NVIDIA |
| CPU | — / 290.6 s | — | Respaldo x64 (SSE4.2 hasta AVX-512) |

## Conjuntos de modelos

| Conjunto | Para qué sirve | Memoria de la GPU |
|---|---|---|
| Qwen-Image 2.1 | Turbo para bocetos rápidos y la versión estándar para más pasos | 12 / 8 GB |
| FLUX.3 Image Klein | Generación ligera y edición con referencias | 8 / 4 GB |
| Z-Image Turbo | Fotografías en pocos pasos | 8 / 6 GB |
| MOSS Image SFT | Generación y edición con instrucciones | 8 / 6 GB |
| Iris 3B | Modelo compacto de texto a imagen | 4 GB |
| P-H3-Image | Creación con referencias y edición con texto | 16 / 12 GB |
| MiniMax H3-Image | Modelo grande con un codificador visual de 32 mil millones de parámetros | 24 / 16 GB |
| Ming-Image 0.2 Design | Diseños con texto o fondo transparente | 16 / 12 GB |
| Ideogram 4.0 | Texto en imágenes | 12 GB |
| Fibo 2.0 | Composición estructurada y edición con máscaras en Edit Turbo | 12 / 8 GB |
| Krea 2 Turbo | Retratos y fotografías | 12 GB |
| Nucleus-Image (Sparse MoE) | Texto a imagen con una mezcla dispersa de expertos | 16 / 12 GB |
| Ideogram 4.6 dev | Texto y maquetación en la nueva versión experimental | 16 / 12 GB |

La memoria es orientativa para el conjunto predeterminado. La segunda cifra supone que parte de los pesos se guarda en la RAM. Consulta la versión, el tamaño y la licencia en **Modelos → Modelos base**. Los pesos originales para entrenar aparecen aparte de los ajustes de generación.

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

Todos los modelos, codificadores y decodificadores que descarga la app, con enlaces directos, tamaños y rutas: [docs/DOWNLOADS.es.md](docs/DOWNLOADS.es.md).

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

### Originales y exportación

La biblioteca guarda un solo original **HTJ2K (.jph) sin pérdida** por imagen y lee una resolución menor para la galería.
También puedes elegir JPEG XL o WebP sin pérdida. WebP es útil para abrir los archivos en otras aplicaciones.
La receta se guarda en la imagen. Exporta en PNG para editar o JPEG para compartir sin transparencia.
Cambiar el formato no modifica obras anteriores. Selecciona obras para descargar un ZIP o convertir los originales.

[Cómo elegimos el formato](docs/DECISIONS.md#library-originals).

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
<a href="https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD"><img src=".github/donate/es-lava-button-82b8bb07.svg" alt="Desde cualquier país, incluida China. Donación única · Apoyo mensual. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/es-boosty-button-d84d1518.svg" alt="Desde Rusia, Bielorrusia o la CEI. Suscripción mensual. Visa / Mastercard desde cualquier país (USD, EUR) · tarjetas rusas (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.es.md"><b>Todas las formas de apoyar, con instrucciones</b></a> · <a href="https://timoncool.github.io/art-studio/donate.html">en el sitio</a>
</p>
<!-- donate:end -->

## Licencia

[MIT](LICENSE). Los modelos tienen sus propias licencias, que la aplicación muestra antes de cada descarga.

## Ejemplos de uso

- Retrato: selecciona los ojos con el pincel, elige el retoque local y describe el nuevo color de ojos. Acepta el resultado como una capa independiente.

- Cartel: elige Ideogram, abre zonas y coloca cajas para título e ilustración.

- Revisión: filtra por nota y dos colores, abre un resultado y compáralo. Elige carpetas en Auto o Ctrl+P.

### Sin cuenta

En la configuración inicial la casilla de estadísticas está marcada. Solo se envían datos tras confirmar el asistente. Se respetan la desactivación guardada y la prohibición del entorno.

**Ejemplo de repintado.** Selecciona una zona con el pincel de máscara, ajusta su tamaño y el área de repintado y elige un modelo compatible instalado. La goma MI-GAN es aparte y requiere su modelo.
