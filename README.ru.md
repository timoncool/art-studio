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
| Picture engine, CUDA 12 | по желанию | [sd-4da3dd9-win-cuda12-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cuda12-x64.zip) | 188 MB | распаковать файлы без подпапок в `models\engine\sd-cuda12\` |
| CUDA 12 runtime | по желанию | [nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl) | 553 MB | взять все .dll из архива в `models\cuda12-runtime\` |
| Picture engine, Vulkan | по желанию | [sd-4da3dd9-win-vulkan-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-vulkan-x64.zip) | 29 MB | распаковать файлы без подпапок в `models\engine\sd-vulkan\` |
| Picture engine, CPU | по желанию | [sd-4da3dd9-win-cpu-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cpu-x64.zip) | 16 MB | распаковать файлы без подпапок в `models\engine\sd-cpu\` |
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
