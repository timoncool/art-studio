<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · **Русский** · [简体中文](README.zh.md) · [Español](README.es.md) · [Français](README.fr.md) · [Português](README.pt.md)

**Создавайте и редактируйте изображения с открытыми ИИ-моделями на своём компьютере: FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 и MiniMax H3-Image в одном нативном приложении. Без Python, облака и подписки.**

[![Релиз](https://img.shields.io/github/v/release/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/releases/latest)
[![Лицензия](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Звёзды](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Последний коммит](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![Бета](https://img.shields.io/badge/status-beta_0.0.1-3b82f6?style=flat-square)](#состояние-проекта)

</div>

> **Открытая бета (0.0.1).** Установщики для Windows, Linux и macOS — на странице [Releases](https://github.com/timoncool/art-studio/releases/latest). Сборки движка и каталог моделей обновляются независимо от самого приложения.

![Art Studio — создание изображения](docs/screenshots/wip-create.jpg)

## Что такое Art Studio

**Art Studio** — настольная студия для создания изображений на собственной видеокарте с помощью новейших открытых моделей.
Опишите, что хотите получить, выберите модель, и изображение появится в ленте, где результаты можно сравнивать,
дорабатывать и сохранять. Приложение само скачивает модели, LoRA и движок, а перед запуском рассчитывает,
хватит ли видеопамяти для выбранной модели.

Это **полностью нативное приложение**: сервис на Rust и окно на React в оболочке Tauri. Движок
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) работает в том же процессе через CUDA или Vulkan.
Art Studio входит в то же семейство, что [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) и
[Speech Studio](https://github.com/timoncool/speech-studio): у студий общие принципы интерфейса и работы с агентами
через MCP, а общие модели не нужно скачивать дважды.

## Для ИИ-агентов

Пока Art Studio запущена, MCP доступен по адресу `http://127.0.0.1:8798/mcp`. Claude Code, Claude Desktop, Cursor,
Codex и другие клиенты могут пользоваться теми же возможностями, что и интерфейс, через тот же код: создавать
изображения, просматривать и устанавливать модели, строить сетки сравнения, читать библиотеку и очередь задач.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Настройка для других клиентов: `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
Руководство для агентов, которое отдаёт сервер: [docs/mcp-skill.md](docs/mcp-skill.md). Начните с инструмента `studio_status`.

## Состояние проекта

**В бета-версии 0.0.1:**

- **Первый запуск.** Приложение определяет видеокарту, рекомендует подходящий комплект моделей и скачивает недостающие файлы с докачкой и проверкой SHA-256.
- **Создание изображений.** Промпт, модель и размер, живой предпросмотр шагов, вариации, пресеты, стили, стеки LoRA и референсы; FLUX.3 Image Klein и Krea 2 Turbo проверены на RTX 4090.
- **Холст и редактирование.** Редактор со слоями и импортом/экспортом OpenRaster, расширение холста, перерисовка выделенных областей с проверкой качества, текстовые слои и маски, цветокоррекция, апскейл (Fast/Detail/Huge) и пресеты поз.
- **Библиотека.** Поиск по промптам и выражениям, фильтр по доминирующей палитре цветов, поиск точных дубликатов, сохранённые запросы, случайный порядок с сидом, пакетные действия и отмена удаления в корзину.
- **Сетки сравнения.** Сравнение промптов, моделей, силы LoRA, сидов и размеров по трём осям с сохранением сетки как изображения.
- **Модели и каталоги.** Шесть комплектов с оценкой видеопамяти и установкой в один клик, плюс живой поиск по Civitai, Hugging Face, CivArchive, ModelScope и OpenModelDB.
- **Движок и независимые обновления.** Подписанный каталог сборок `stable-diffusion.cpp` (CUDA 12, Vulkan, CPU) и моделей обновляется отдельно от приложения, с удержанием версии и откатом.
- **Сценарии, облако и MCP.** Сохранённые сценарии, опциональные облачные провайдеры и полный MCP (`/mcp`) для всех маршрутов сервиса.
- **Шесть языков интерфейса:** английский, русский, китайский, испанский, французский и португальский.

**В планах:** живые модели сегментации/глубины (сейчас отладочная CPU-фикстура), обучение LoRA на своей видеокарте, Metal-сборка движка под macOS и расширение экосистемы плагинов.

## Комплекты моделей

| Комплект | Для чего | Видеопамять |
|---|---|---|
| FLUX.3 Image Klein | Лёгкая модель: быстрая генерация и редактирование по референсам | от 8 ГБ (от 4 ГБ с выгрузкой части данных), работает и на процессоре |
| Qwen-Image 2.1 | Основная модель: Turbo для скорости, полная версия для качества | от 12 ГБ (от 8 ГБ с выгрузкой части данных) |
| Krea 2 Turbo | Фотографии | от 12 ГБ |
| Ideogram 4.0 | Текст на изображениях | от 12 ГБ |
| Fibo 2.0 | Композиция по структурированному промпту | от 12 ГБ |
| MiniMax H3-Image | Максимальное качество | от 24 ГБ |

Приложение показывает лицензию каждой модели перед скачиванием.

## Сборка из исходников

Windows 10/11 x64, стабильный Rust (MSVC), Node.js 24.

```bash
cargo build -p art-server
cargo test --workspace
cd frontend && npm ci && npm run build
```

Запустите сервис, указав папку для данных, и откройте `http://127.0.0.1:8798/`:

```bash
ART_STUDIO_ROOT=<folder> ART_STUDIO_PORT=8798 STUDIO_TELEMETRY=0 target/debug/art-server
```

Сборка настольной оболочки: `cargo build --manifest-path desktop/src-tauri/Cargo.toml`. Полный набор проверок
описан в [AGENTS.md](AGENTS.md); CI запускает его при каждом пуше.

### Ручная установка компонентов в Windows

Пути в таблице указаны относительно папки данных Art Studio. В Windows это папка рядом с исполняемым файлом, если в неё можно записывать, иначе — `%LOCALAPPDATA%\Art Studio`. Портативная копия всегда использует папку рядом с исполняемым файлом. Если задана переменная `ART_STUDIO_ROOT`, она определяет папку данных.

<!-- downloads:start -->
| Компонент | Нужен | Файлы (прямые ссылки) | Размер | Куда положить |
|---|---|---|---|---|
| Qwen-Image 2.1 Turbo Q4_K_S | по желанию | [qwen-image-2.1-turbo-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_S.gguf` | 3.9 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Turbo Q4_K_M | по желанию | [qwen-image-2.1-turbo-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_M.gguf` | 4.2 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Turbo Q5_K_S | по желанию | [qwen-image-2.1-turbo-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_S.gguf` | 4.5 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Turbo Q5_K_M | по желанию | [qwen-image-2.1-turbo-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_M.gguf` | 5.4 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Turbo Q6_K | по желанию | [qwen-image-2.1-turbo-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q6_K.gguf) → `models\image\qwen-image-2.1-turbo-Q6_K.gguf` | 6.3 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Turbo Q8_0 | по желанию | [qwen-image-2.1-turbo-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q8_0.gguf) → `models\image\qwen-image-2.1-turbo-Q8_0.gguf` | 7.6 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Q4_K_S | по желанию | [qwen-image-2.1-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_S.gguf) → `models\image\qwen-image-2.1-Q4_K_S.gguf` | 3.9 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Q4_K_M | по желанию | [qwen-image-2.1-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_M.gguf) → `models\image\qwen-image-2.1-Q4_K_M.gguf` | 4.2 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Q5_K_S | по желанию | [qwen-image-2.1-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_S.gguf) → `models\image\qwen-image-2.1-Q5_K_S.gguf` | 4.5 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Q5_K_M | по желанию | [qwen-image-2.1-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_M.gguf) → `models\image\qwen-image-2.1-Q5_K_M.gguf` | 5.4 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Q6_K | по желанию | [qwen-image-2.1-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q6_K.gguf) → `models\image\qwen-image-2.1-Q6_K.gguf` | 6.3 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Q8_0 | по желанию | [qwen-image-2.1-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q8_0.gguf) → `models\image\qwen-image-2.1-Q8_0.gguf` | 7.6 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Q4_K_M | по желанию | [flux-3-image-klein-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q4_K_M.gguf) → `models\image\flux-3-image-klein-Q4_K_M.gguf` | 3.7 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein UD-Q4_K_XL | по желанию | [flux-3-image-klein-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q4_K_XL.gguf` | 3.9 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Q5_K_M | по желанию | [flux-3-image-klein-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q5_K_M.gguf) → `models\image\flux-3-image-klein-Q5_K_M.gguf` | 4.2 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein UD-Q5_K_XL | по желанию | [flux-3-image-klein-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q5_K_XL.gguf` | 4.5 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Q6_K | по желанию | [flux-3-image-klein-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q6_K.gguf) → `models\image\flux-3-image-klein-Q6_K.gguf` | 4.8 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Q8_0 | по желанию | [flux-3-image-klein-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q8_0.gguf) → `models\image\flux-3-image-klein-Q8_0.gguf` | 6.1 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Base Q4_K_M | по желанию | [flux-3-image-klein-base-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q4_K_M.gguf) → `models\image\flux-3-image-klein-base-Q4_K_M.gguf` | 3.6 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Base UD-Q4_K_XL | по желанию | [flux-3-image-klein-base-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q4_K_XL.gguf` | 3.9 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Base Q5_K_M | по желанию | [flux-3-image-klein-base-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q5_K_M.gguf) → `models\image\flux-3-image-klein-base-Q5_K_M.gguf` | 4.2 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Base UD-Q5_K_XL | по желанию | [flux-3-image-klein-base-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q5_K_XL.gguf` | 4.5 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Base Q6_K | по желанию | [flux-3-image-klein-base-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q6_K.gguf) → `models\image\flux-3-image-klein-base-Q6_K.gguf` | 4.8 GB | как есть, по пути после стрелки |
| FLUX.3 Image Klein Base Q8_0 | по желанию | [flux-3-image-klein-base-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q8_0.gguf) → `models\image\flux-3-image-klein-base-Q8_0.gguf` | 6.1 GB | как есть, по пути после стрелки |
| Ideogram 4.0 Q4_0 | по желанию | [ideogram4-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4-Q4_0.gguf) → `models\image\ideogram4-Q4_0.gguf` | 5.6 GB | как есть, по пути после стрелки |
| Unconditional model Ideogram 4.0 Q4_0 | по желанию | [ideogram4_uncond-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4_uncond-Q4_0.gguf) → `models\image\ideogram4_uncond-Q4_0.gguf` | 5.6 GB | как есть, по пути после стрелки |
| Ideogram 4.0 Q8_0 | по желанию | [ideogram4-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4-Q8_0.gguf) → `models\image\ideogram4-Q8_0.gguf` | 10.1 GB | как есть, по пути после стрелки |
| Unconditional model Ideogram 4.0 Q8_0 | по желанию | [ideogram4_unconditional-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4_unconditional-Q8_0.gguf) → `models\image\ideogram4_unconditional-Q8_0.gguf` | 10.1 GB | как есть, по пути после стрелки |
| Fibo 2.0 Dev Q4_K_M | по желанию | [fibo2-dev-Q4_K_M.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q4_K_M.gguf) → `models\image\fibo2-dev-Q4_K_M.gguf` | 5.5 GB | как есть, по пути после стрелки |
| Fibo 2.0 Dev Q6_K | по желанию | [fibo2-dev-Q6_K.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q6_K.gguf) → `models\image\fibo2-dev-Q6_K.gguf` | 7.0 GB | как есть, по пути после стрелки |
| Fibo 2.0 Dev Q8_0 | по желанию | [fibo2-dev-Q8_0.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q8_0.gguf) → `models\image\fibo2-dev-Q8_0.gguf` | 8.9 GB | как есть, по пути после стрелки |
| MiniMax H3-Image Q4_K_M | по желанию | [MiniMax-H3-Image-Pruned-Q4_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q4_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q4_K_M.gguf` | 11.6 GB | как есть, по пути после стрелки |
| MiniMax H3-Image Q5_K_M | по желанию | [MiniMax-H3-Image-Pruned-Q5_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q5_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q5_K_M.gguf` | 14.1 GB | как есть, по пути после стрелки |
| MiniMax H3-Image Q8_0 | по желанию | [minimax_h3_image_pruned-Q8_0.gguf](https://huggingface.co/Hearthscale/MiniMax-H3-Image-GGUF/resolve/2cd99b1e7307385b61def10c5caf0cbbef3aaaa2/minimax_h3_image_pruned-Q8_0.gguf) → `models\image\minimax_h3_image_pruned-Q8_0.gguf` | 21.4 GB | как есть, по пути после стрелки |
| Krea 2 Turbo Q4_K_M | по желанию | [Krea-2-Turbo-Q4_K_M.gguf](https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO/Krea-2-Turbo-Q4_K_M.gguf) → `models\image\krea2-turbo-Q4_K_M.gguf` | 7.2 GB | как есть, по пути после стрелки |
| LoRA Krea 2 identity edit | по желанию | [krea2_identity_edit_v1_2_r128.safetensors](https://huggingface.co/conradlocke/krea2-identity-edit/resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/krea2_identity_edit_v1_2_r128.safetensors) → `models\image\krea2-identity-edit-r128.safetensors` | 914 MB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-4B Q4_K_M | по желанию | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q4_K_M.gguf` | 2.5 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-4B Q5_K_S | по желанию | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_S.gguf` | 2.8 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-4B Q5_K_M | по желанию | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_M.gguf` | 2.9 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-4B Q6_K | по желанию | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-4b-abliterated-Q6_K.gguf` | 3.3 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-4B Q8_0 | по желанию | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-4b-abliterated-Q8_0.gguf` | 4.3 GB | как есть, по пути после стрелки |
| Vision projector Qwen3-VL-4B F16 | по желанию | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/mmproj-F16.gguf) → `models\image\qwen3-vl-4b-abliterated-mmproj-F16.gguf` | 836 MB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Q4_K_M | по желанию | [Qwen3VL-8B-Instruct-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q4_K_M.gguf) → `models\image\Qwen3VL-8B-Instruct-Q4_K_M.gguf` | 5.0 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Q8_0 | по желанию | [Qwen3VL-8B-Instruct-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q8_0.gguf) → `models\image\Qwen3VL-8B-Instruct-Q8_0.gguf` | 8.7 GB | как есть, по пути после стрелки |
| Vision projector Qwen3-VL-8B F16 | по желанию | [mmproj-Qwen3VL-8B-Instruct-F16.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/mmproj-Qwen3VL-8B-Instruct-F16.gguf) → `models\image\mmproj-Qwen3VL-8B-Instruct-F16.gguf` | 1.2 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-32B MiniMax-H3 Q4_K_M | по желанию | [qwen3vl_32b_minimax_h3-Q4_K_M.gguf](https://huggingface.co/leejet/MiniMax-H3-GGUF/resolve/eee1dd2f05b755b28bd1b785925cbfeebfcba9d9/qwen3vl_32b_minimax_h3-Q4_K_M.gguf) → `models\image\qwen3vl_32b_minimax_h3-Q4_K_M.gguf` | 18.2 GB | как есть, по пути после стрелки |
| Picture decoder (VAE) Wan 2.1 | по желанию | [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/123acf1cc74bccbb9bfff8ac1ee72edc08c2341d/split_files/vae/wan_2.1_vae.safetensors) → `models\image\wan_2.1_vae.safetensors` | 254 MB | как есть, по пути после стрелки |
| Picture decoder (VAE) FLUX.2 | по желанию | [flux2-vae.safetensors](https://huggingface.co/Comfy-Org/flux2-klein/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors) → `models\image\flux2-vae.safetensors` | 336 MB | как есть, по пути после стрелки |
| Preview decoder TAEF2 | по желанию | [taef2.safetensors](https://huggingface.co/madebyollin/taef2/resolve/bd244ebfe4398c84fbf312a2f1c868c676b500e3/taef2.safetensors) → `models\image\taef2.safetensors` | 11 MB | как есть, по пути после стрелки |
| Picture decoder (VAE) Qwen-Image 2.1 | по желанию | [qwen_image_2.1_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/aacf31a6d48e707f352ecba714cee0680da3479b/vae/qwen_image_2.1_vae_bf16.safetensors) → `models\image\qwen_image_2.1_vae_bf16.safetensors` | 676 MB | как есть, по пути после стрелки |
| Preview decoder TAEQI2.1 | по желанию | [taeqi2_1.safetensors](https://huggingface.co/madebyollin/taeqi2_1/resolve/5d62f11fee0068b4df7bd699ddab685e32174010/taeqi2_1.safetensors) → `models\image\taeqi2_1.safetensors` | 31 MB | как есть, по пути после стрелки |
| Picture decoder (VAE) MiniMax H3-Image | по желанию | [minimax_h3_image_vae_fp16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/0bb149f51e3156ed4b90dd45d5620346bfe1df8f/vae/minimax_h3_image_vae_fp16.safetensors) → `models\image\minimax_h3_image_vae_fp16.safetensors` | 1.2 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Abliterated IQ4_XS | по желанию | [Huihui-Qwen3-VL-8B-Instruct-abliterated-IQ4_XS.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-IQ4_XS.gguf) → `models\image\qwen3-vl-8b-abliterated-IQ4_XS.gguf` | 4.6 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Abliterated Q4_K_S | по желанию | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_S.gguf) → `models\image\qwen3-vl-8b-abliterated-Q4_K_S.gguf` | 4.8 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Abliterated Q4_K_M | по желанию | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-8b-abliterated-Q4_K_M.gguf` | 5.0 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Abliterated Q5_K_M | по желанию | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-8b-abliterated-Q5_K_M.gguf` | 5.9 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Abliterated Q6_K | по желанию | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-8b-abliterated-Q6_K.gguf` | 6.7 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-VL-8B Abliterated Q8_0 | по желанию | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-8b-abliterated-Q8_0.gguf` | 8.7 GB | как есть, по пути после стрелки |
| Vision projector Qwen3-VL-8B Abliterated F16 | по желанию | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/mmproj-F16.gguf) → `models\image\qwen3-vl-8b-abliterated-mmproj-F16.gguf` | 1.2 GB | как есть, по пути после стрелки |
| Text encoder Qwen3.5-9B Abliterated IQ4_XS | по желанию | [Huihui-Qwen3.5-9B-abliterated.IQ4_XS.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.IQ4_XS.gguf) → `models\image\qwen3.5-9b-abliterated-IQ4_XS.gguf` | 5.1 GB | как есть, по пути после стрелки |
| Text encoder Qwen3.5-9B Abliterated Q4_K_S | по желанию | [Huihui-Qwen3.5-9B-abliterated.Q4_K_S.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q4_K_S.gguf) → `models\image\qwen3.5-9b-abliterated-Q4_K_S.gguf` | 5.3 GB | как есть, по пути после стрелки |
| Text encoder Qwen3.5-9B Abliterated Q4_K_M | по желанию | [Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf) → `models\image\qwen3.5-9b-abliterated-Q4_K_M.gguf` | 5.6 GB | как есть, по пути после стрелки |
| Text encoder Qwen3.5-9B Abliterated Q5_K_M | по желанию | [Huihui-Qwen3.5-9B-abliterated.Q5_K_M.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q5_K_M.gguf) → `models\image\qwen3.5-9b-abliterated-Q5_K_M.gguf` | 6.5 GB | как есть, по пути после стрелки |
| Text encoder Qwen3.5-9B Abliterated Q6_K | по желанию | [Huihui-Qwen3.5-9B-abliterated.Q6_K.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q6_K.gguf) → `models\image\qwen3.5-9b-abliterated-Q6_K.gguf` | 7.4 GB | как есть, по пути после стрелки |
| Text encoder Qwen3.5-9B Abliterated Q8_0 | по желанию | [Huihui-Qwen3.5-9B-abliterated.Q8_0.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q8_0.gguf) → `models\image\qwen3.5-9b-abliterated-Q8_0.gguf` | 9.5 GB | как есть, по пути после стрелки |
| Tokenizer Qwen3.5 Tokenizer | по желанию | [tokenizer.json](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/f972bd4b4b9e3852133cc5da954d87bc32cd8fb9/tokenizer/tokenizer.json) → `models\aux\qwen3.5-tokenizer.json` | 20 MB | как есть, по пути после стрелки |
| Text encoder Qwen3-4B Z-Image Abliterated Q4_K_S | по желанию | [Z-Image-AbliteratedV1.Q4_K_S.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q4_K_S.gguf) → `models\image\qwen3-4b-z-abliterated-Q4_K_S.gguf` | 2.4 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-4B Z-Image Abliterated Q4_K_M | по желанию | [Z-Image-AbliteratedV1.Q4_K_M.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q4_K_M.gguf) → `models\image\qwen3-4b-z-abliterated-Q4_K_M.gguf` | 2.5 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-4B Z-Image Abliterated Q5_K_M | по желанию | [Z-Image-AbliteratedV1.Q5_K_M.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q5_K_M.gguf) → `models\image\qwen3-4b-z-abliterated-Q5_K_M.gguf` | 2.9 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-4B Z-Image Abliterated Q6_K | по желанию | [Z-Image-AbliteratedV1.Q6_K.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q6_K.gguf) → `models\image\qwen3-4b-z-abliterated-Q6_K.gguf` | 3.3 GB | как есть, по пути после стрелки |
| Text encoder Qwen3-4B Z-Image Abliterated Q8_0 | по желанию | [Z-Image-AbliteratedV1.Q8_0.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q8_0.gguf) → `models\image\qwen3-4b-z-abliterated-Q8_0.gguf` | 4.3 GB | как есть, по пути после стрелки |
| Picture decoder (VAE) FLUX.1 AE | по желанию | [ae.safetensors](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors) → `models\image\flux1_ae.safetensors` | 335 MB | как есть, по пути после стрелки |
| MiniMax H3-Image Q4_K_S | по желанию | [minimax_h3_image_pruned-Q4_K_S.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-Q4_K_S.gguf) → `models\image\minimax_h3_image_pruned-Q4_K_S.gguf` | 11.5 GB | как есть, по пути после стрелки |
| MiniMax H3-Image UD-Q4_K_XL | по желанию | [minimax_h3_image_pruned-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-UD-Q4_K_XL.gguf) → `models\image\minimax_h3_image_pruned-UD-Q4_K_XL.gguf` | 13.6 GB | как есть, по пути после стрелки |
| MiniMax H3-Image Q6_K | по желанию | [minimax_h3_image_pruned-Q6_K.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-Q6_K.gguf) → `models\image\minimax_h3_image_pruned-Q6_K.gguf` | 16.6 GB | как есть, по пути после стрелки |
| Krea 2 Turbo Q5_K_M | по желанию | [krea2_turbo-Q5_K_M.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q5_K_M.gguf) → `models\image\krea2_turbo-Q5_K_M.gguf` | 8.9 GB | как есть, по пути после стрелки |
| Krea 2 Turbo Q6_K | по желанию | [krea2_turbo-Q6_K.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q6_K.gguf) → `models\image\krea2_turbo-Q6_K.gguf` | 10.6 GB | как есть, по пути после стрелки |
| Krea 2 Turbo Q8_0 | по желанию | [krea2_turbo-Q8_0.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q8_0.gguf) → `models\image\krea2_turbo-Q8_0.gguf` | 13.7 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Uncensored Omni Q4_0 | по желанию | [qwen-image-2.1-step90000-Q4_0.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q4_0.gguf) → `models\image\qwen-image-2.1-step90000-Q4_0.gguf` | 4.2 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Uncensored Omni Q4_K_M | по желанию | [qwen-image-2.1-step90000-Q4_K_M.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q4_K_M.gguf) → `models\image\qwen-image-2.1-step90000-Q4_K_M.gguf` | 4.5 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Uncensored Omni Q5_K_M | по желанию | [qwen-image-2.1-step90000-Q5_K_M.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q5_K_M.gguf) → `models\image\qwen-image-2.1-step90000-Q5_K_M.gguf` | 5.2 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Uncensored Omni Q6_K | по желанию | [qwen-image-2.1-step90000-Q6_K.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q6_K.gguf) → `models\image\qwen-image-2.1-step90000-Q6_K.gguf` | 6.0 GB | как есть, по пути после стрелки |
| Qwen-Image 2.1 Uncensored Omni Q8_0 | по желанию | [qwen-image-2.1-step90000-Q8_0.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q8_0.gguf) → `models\image\qwen-image-2.1-step90000-Q8_0.gguf` | 7.7 GB | как есть, по пути после стрелки |
| LoRA Qwen-Image 2.1 Omni 4-step Turbo | по желанию | [chatrlabs-omni-turbo-4step-fp32.safetensors](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/chatrlabs-omni-turbo-4step-fp32.safetensors) → `models\lora\chatrlabs-omni-turbo-4step-fp32.safetensors` | 671 MB | как есть, по пути после стрелки |
| MOSS Image SFT Q4_K_M | по желанию | [MOSS-Image-SFT-Q4_K_M.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-Q4_K_M.gguf) → `models\image\MOSS-Image-SFT-Q4_K_M.gguf` | 3.2 GB | как есть, по пути после стрелки |
| MOSS Image SFT UD-Q4_K_XL | по желанию | [MOSS-Image-SFT-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q4_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q4_K_XL.gguf` | 3.4 GB | как есть, по пути после стрелки |
| MOSS Image SFT UD-Q5_K_XL | по желанию | [MOSS-Image-SFT-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q5_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q5_K_XL.gguf` | 3.9 GB | как есть, по пути после стрелки |
| MOSS Image SFT UD-Q6_K_XL | по желанию | [MOSS-Image-SFT-UD-Q6_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q6_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q6_K_XL.gguf` | 4.5 GB | как есть, по пути после стрелки |
| MOSS Image SFT Q8_0 | по желанию | [MOSS-Image-SFT-Q8_0.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-Q8_0.gguf) → `models\image\MOSS-Image-SFT-Q8_0.gguf` | 5.5 GB | как есть, по пути после стрелки |
| LoRA MOSS Image NSFW Uncensored | по желанию | [MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors](https://huggingface.co/axiomofmind/Moss-image-nsfw-uncensored-lora/resolve/5f24e258ebb2a7d8aa77ee4940504dd57b54d5b9/MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors) → `models\lora\MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors` | 74 MB | как есть, по пути после стрелки |
| LoRA MOSS Image Edit HQ | по желанию | [armV7s1-moss-edit-lora.safetensors](https://huggingface.co/akhaliq/MOSS-Image-Edit-HQ/resolve/ee1493ba577437e70b88bc4499b85cc7aa4594ca/armV7s1-moss-edit-lora.safetensors) → `models\lora\armV7s1-moss-edit-lora.safetensors` | 496 MB | как есть, по пути после стрелки |
| Z-Image Turbo Q4_K_S | по желанию | [z_image_turbo-Q4_K_S.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q4_K_S.gguf) → `models\image\z_image_turbo-Q4_K_S.gguf` | 4.7 GB | как есть, по пути после стрелки |
| Z-Image Turbo Q4_K_M | по желанию | [z_image_turbo-Q4_K_M.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q4_K_M.gguf) → `models\image\z_image_turbo-Q4_K_M.gguf` | 5.0 GB | как есть, по пути после стрелки |
| Z-Image Turbo Q5_K_S | по желанию | [z_image_turbo-Q5_K_S.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q5_K_S.gguf) → `models\image\z_image_turbo-Q5_K_S.gguf` | 5.2 GB | как есть, по пути после стрелки |
| Z-Image Turbo Q5_K_M | по желанию | [z_image_turbo-Q5_K_M.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q5_K_M.gguf) → `models\image\z_image_turbo-Q5_K_M.gguf` | 5.5 GB | как есть, по пути после стрелки |
| Z-Image Turbo Q6_K | по желанию | [z_image_turbo-Q6_K.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q6_K.gguf) → `models\image\z_image_turbo-Q6_K.gguf` | 5.9 GB | как есть, по пути после стрелки |
| Z-Image Turbo Q8_0 | по желанию | [z_image_turbo-Q8_0.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q8_0.gguf) → `models\image\z_image_turbo-Q8_0.gguf` | 7.2 GB | как есть, по пути после стрелки |
| Z-Image Turbo NSFW v2 Q8_0 | по желанию | [z_image_nsfw_v2-Q8_0.gguf](https://huggingface.co/lesliemore/z-image-turbo-nsfw-v2-GGUF/resolve/7567e753c45bdd16ea9c1c052af97c27a8a4a071/z_image_nsfw_v2-Q8_0.gguf) → `models\image\z_image_nsfw_v2-Q8_0.gguf` | 7.2 GB | как есть, по пути после стрелки |
| P-H3-Image Q4_K | по желанию | [P-H3-Image-AD-Q4_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q4_K.gguf) → `models\image\P-H3-Image-AD-Q4_K.gguf` | 11.6 GB | как есть, по пути после стрелки |
| P-H3-Image Q5_K | по желанию | [P-H3-Image-AD-Q5_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q5_K.gguf) → `models\image\P-H3-Image-AD-Q5_K.gguf` | 13.3 GB | как есть, по пути после стрелки |
| P-H3-Image Q6_K | по желанию | [P-H3-Image-AD-Q6_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q6_K.gguf) → `models\image\P-H3-Image-AD-Q6_K.gguf` | 16.8 GB | как есть, по пути после стрелки |
| P-H3-Image Q8_0 | по желанию | [P-H3-Image-Q8_0.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-Q8_0.gguf) → `models\image\P-H3-Image-Q8_0.gguf` | 21.7 GB | как есть, по пути после стрелки |
| Text connector P-H3 Text Connector | по желанию | [diffusion_pytorch_model.safetensors](https://huggingface.co/PrunaAI/P-H3-Image/resolve/e6030847022639fea1ca0a52cf7f945ba5ae8d07/text_connector/diffusion_pytorch_model.safetensors) → `models\aux\p-h3-text-connector.safetensors` | 262 MB | как есть, по пути после стрелки |
| Picture decoder (VAE) P-H3 Image VAE INT8 | по желанию | [p-h3-image_vae_int8_convrot.safetensors](https://huggingface.co/PrunaAI/P-H3-Image-Comfy/resolve/177745a635feb2f0adf3db3693297cb63fea3dda/vae/p-h3-image_vae_int8_convrot.safetensors) → `models\image\p-h3-image_vae_int8_convrot.safetensors` | 3.1 GB | как есть, по пути после стрелки |
| Ming-Image 0.2 Design Q4_K_S | по желанию | [Ming-Image-0.2-Design-Q4_K_S.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q4_K_S.gguf) → `models\image\Ming-Image-0.2-Design-Q4_K_S.gguf` | 4.7 GB | как есть, по пути после стрелки |
| Ming-Image 0.2 Design Q4_K_M | по желанию | [Ming-Image-0.2-Design-Q4_K_M.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q4_K_M.gguf) → `models\image\Ming-Image-0.2-Design-Q4_K_M.gguf` | 5.0 GB | как есть, по пути после стрелки |
| Ming-Image 0.2 Design Q5_K_S | по желанию | [Ming-Image-0.2-Design-Q5_K_S.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q5_K_S.gguf) → `models\image\Ming-Image-0.2-Design-Q5_K_S.gguf` | 5.2 GB | как есть, по пути после стрелки |
| Ming-Image 0.2 Design Q5_K_M | по желанию | [Ming-Image-0.2-Design-Q5_K_M.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q5_K_M.gguf) → `models\image\Ming-Image-0.2-Design-Q5_K_M.gguf` | 5.5 GB | как есть, по пути после стрелки |
| Ming-Image 0.2 Design Q6_K | по желанию | [Ming-Image-0.2-Design-Q6_K.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q6_K.gguf) → `models\image\Ming-Image-0.2-Design-Q6_K.gguf` | 5.9 GB | как есть, по пути после стрелки |
| Ming-Image 0.2 Design Q8_0 | по желанию | [Ming-Image-0.2-Design-Q8_0.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q8_0.gguf) → `models\image\Ming-Image-0.2-Design-Q8_0.gguf` | 7.2 GB | как есть, по пути после стрелки |
| Text encoder Ling Mini 2.0 Q4_K_M | по желанию | [Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf](https://huggingface.co/Abiray/Ming-Image-0.2-Design-GGUF/resolve/1d11349dc0facfce7682dccd470158448de72afd/text_encoders/Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf) → `models\image\Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf` | 12.0 GB | как есть, по пути после стрелки |
| Picture decoder (VAE) Ming-Image VAE | по желанию | [ming_image_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Ming-Image/resolve/6d403d8d73dcad7de33d60c856ceeb1e6a90e591/vae/ming_image_vae_bf16.safetensors) → `models\image\ming_image_vae_bf16.safetensors` | 254 MB | как есть, по пути после стрелки |
| Tokenizer Ling Mini 2.0 Tokenizer | по желанию | [tokenizer.json](https://huggingface.co/inclusionAI/Ming-Image-0.1-Design/resolve/c57c49689d12ef7d4e24a170014f1dc43d3ce258/mllm/tokenizer.json) → `models\aux\ling-mini-2.0-tokenizer.json` | 12 MB | как есть, по пути после стрелки |
| Fibo 2.0 Edit Turbo Q4_K_S | по желанию | [fibo2_edit_turbo-Q4_K_S.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q4_K_S.gguf) → `models\image\fibo2_edit_turbo-Q4_K_S.gguf` | 4.8 GB | как есть, по пути после стрелки |
| Fibo 2.0 Edit Turbo Q4_K_M | по желанию | [fibo2_edit_turbo-Q4_K_M.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q4_K_M.gguf) → `models\image\fibo2_edit_turbo-Q4_K_M.gguf` | 5.3 GB | как есть, по пути после стрелки |
| Fibo 2.0 Edit Turbo Q5_K_M | по желанию | [fibo2_edit_turbo-Q5_K_M.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q5_K_M.gguf) → `models\image\fibo2_edit_turbo-Q5_K_M.gguf` | 6.1 GB | как есть, по пути после стрелки |
| Fibo 2.0 Edit Turbo Q6_K | по желанию | [fibo2_edit_turbo-Q6_K.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q6_K.gguf) → `models\image\fibo2_edit_turbo-Q6_K.gguf` | 6.8 GB | как есть, по пути после стрелки |
| Fibo 2.0 Edit Turbo Q8_0 | по желанию | [fibo2_edit_turbo-Q8_0.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q8_0.gguf) → `models\image\fibo2_edit_turbo-Q8_0.gguf` | 8.8 GB | как есть, по пути после стрелки |
| Iris 3B Q4_K_S | по желанию | [Iris-3B-Q4_K_S.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q4_K_S.gguf) → `models\image\Iris-3B-Q4_K_S.gguf` | 1.7 GB | как есть, по пути после стрелки |
| Iris 3B Q5_K_S | по желанию | [Iris-3B-Q5_K_S.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q5_K_S.gguf) → `models\image\Iris-3B-Q5_K_S.gguf` | 2.1 GB | как есть, по пути после стрелки |
| Iris 3B Q6_K | по желанию | [Iris-3B-Q6_K.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q6_K.gguf) → `models\image\Iris-3B-Q6_K.gguf` | 2.5 GB | как есть, по пути после стрелки |
| Sakura Iris 3B Uncensored Q4_K_M | по желанию | [Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf) → `models\image\Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf` | 3.4 GB | как есть, по пути после стрелки |
| Sakura Iris 3B Uncensored Q5_K_M | по желанию | [Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf) → `models\image\Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf` | 3.6 GB | как есть, по пути после стрелки |
| Sakura Iris 3B Uncensored Q6_K | по желанию | [Sakura-Iris-3B-Q6_K-3.66GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q6_K-3.66GiB.gguf) → `models\image\Sakura-Iris-3B-Q6_K-3.66GiB.gguf` | 3.9 GB | как есть, по пути после стрелки |
| Sakura Iris 3B Uncensored Q8_0 | по желанию | [Sakura-Iris-3B-Q8_0-4.15GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q8_0-4.15GiB.gguf) → `models\image\Sakura-Iris-3B-Q8_0-4.15GiB.gguf` | 4.5 GB | как есть, по пути после стрелки |
| Nucleus-Image Q5_1 | по желанию | [Nucleus-Image-Q5_1.gguf](https://huggingface.co/stduhpf/Nucleus-Image-sdcpp/resolve/932ebda8391a1a6829407c34bd9637ea018e12f3/Nucleus-Image-Q5_1.gguf) → `models\image\Nucleus-Image-Q5_1.gguf` | 12.7 GB | как есть, по пути после стрелки |
| Nucleus-Image Q8_0 | по желанию | [Nucleus-Image-Q8_0.gguf](https://huggingface.co/stduhpf/Nucleus-Image-sdcpp/resolve/932ebda8391a1a6829407c34bd9637ea018e12f3/Nucleus-Image-Q8_0.gguf) → `models\image\Nucleus-Image-Q8_0.gguf` | 18.0 GB | как есть, по пути после стрелки |
| Picture decoder (VAE) Qwen-Image VAE | по желанию | [qwen_image_vae.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/1f12b17be14c89b026c51a91d67c32f84bb047bc/split_files/vae/qwen_image_vae.safetensors) → `models\image\qwen_image_vae.safetensors` | 254 MB | как есть, по пути после стрелки |
| Picture engine, CUDA 13 | по желанию | [sd-ffc9d39-win-cuda13-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cuda13-x64.zip) | 154 MB | распаковать файлы без подпапок в `models\engine\sd-cuda13\` |
| CUDA 13 runtime | по желанию | [nvidia_cublas-13.8.0.4-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/a3/df/f1246959833e2c437db8be3e5b477f66b87f8817821ed40de6c7561c9a36/nvidia_cublas-13.8.0.4-py3-none-win_amd64.whl) | 423 MB | взять все .dll из архива в `models\cuda13-runtime\` |
| Picture engine, CUDA 12 | по желанию | [sd-ffc9d39-win-cuda12-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cuda12-x64.zip) | 213 MB | распаковать файлы без подпапок в `models\engine\sd-cuda12\` |
| CUDA 12 runtime | по желанию | [nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl) | 553 MB | взять все .dll из архива в `models\cuda12-runtime\` |
| Picture engine, Vulkan | по желанию | [sd-ffc9d39-win-vulkan-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-vulkan-x64.zip) | 33 MB | распаковать файлы без подпапок в `models\engine\sd-vulkan\` |
| Picture engine, CPU | по желанию | [sd-ffc9d39-win-cpu-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cpu-x64.zip) | 20 MB | распаковать файлы без подпапок в `models\engine\sd-cpu\` |
<!-- downloads:end -->

## Как всё устроено

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — устройство сервиса и интерфейса, контракт движков и их адаптеры.
- [docs/DECISIONS.md](docs/DECISIONS.md) — какие решения приняты и почему.
- [docs/SOURCES.md](docs/SOURCES.md) — источники заимствованного кода.
- [AGENTS.md](AGENTS.md) — правила работы с кодом.

Перед изменением индекса библиотеки при обновлении студия сохраняет рядом с ним копию `library.db.schema-N.bak`
и сама её не удаляет. Чтобы вернуться к прежней версии, закройте студию, установите прежнюю версию, удалите
`library.db`, `library.db-wal` и `library.db-shm`, затем переименуйте резервную копию в `library.db`.
Обновление не затрагивает сами изображения и их записи.

## Другие проекты [@timoncool](https://github.com/timoncool)

| Проект | Описание |
|---|---|
| [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) | Полноценные песни с редактируемой партитурой на своей видеокарте |
| [Speech Studio](https://github.com/timoncool/speech-studio) | Офлайн-озвучка с клонированием голосов и транскрибация |
| [Dub Studio](https://github.com/timoncool/dub-studio) | Дубляж видео на другой язык с сохранением голосов говорящих |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | Музыкальная ИИ-студия: песни, вокал, каверы и видео |
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | Полноразмерные треки с MiniMax Music 3 |
| [VideoSOS](https://github.com/timoncool/videosos) | Создание видео с помощью ИИ |
| [civitai-mcp-ultimate](https://github.com/timoncool/civitai-mcp-ultimate) | API Civitai в виде MCP-сервера |

## Авторы

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) | [neuro-cartel.com](https://neuro-cartel.com) | [ArtGeneration.me](https://artgeneration.me)

## Благодарности

- [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) от leejet — движок, который мы используем через свой форк.
- Авторы моделей: Black Forest Labs (FLUX.3 Image Klein), Qwen (Qwen-Image 2.1), Krea (Krea 2), Ideogram
  (Ideogram 4.0), Bria (Fibo 2.0), MiniMax (H3-Image).
- [ONNX Runtime](https://github.com/microsoft/onnxruntime), [Tauri](https://tauri.app), [React](https://react.dev),
  [cosmic-text](https://github.com/pop-os/cosmic-text) и шрифт [Onest](https://fonts.google.com/specimen/Onest).
- [Civitai](https://civitai.com) и [Hugging Face](https://huggingface.co) — за каталоги моделей.
- Весь заимствованный код с указанием коммитов перечислен в [docs/SOURCES.md](docs/SOURCES.md).

## Поддержать разработку

<!-- donate:start -->
<p>
<a href="https://app.lava.top/timoncool"><img src=".github/donate/ru-lava-button-0bfddc4f.svg" alt="Из любой страны, в том числе из Китая. Разовый донат · Ежемесячная поддержка. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · «Мир» · СБП" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/ru-boosty-button-48d10290.svg" alt="Из России, Беларуси и СНГ. Ежемесячная подписка. Visa / Mastercard из любой страны (USD, EUR) · карты РФ («Мир») · СБП · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.ru.md"><b>Все способы поддержки с инструкциями</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">на сайте</a>
</p>
<!-- donate:end -->

## Лицензия

[MIT](LICENSE). У моделей свои лицензии: приложение показывает их перед каждым скачиванием.
