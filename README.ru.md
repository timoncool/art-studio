<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · **Русский** · [简体中文](README.zh.md) · [Español](README.es.md) · [Français](README.fr.md) · [Português](README.pt.md)

**Создавайте и редактируйте изображения с открытыми ИИ-моделями на своём компьютере: FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 и MiniMax H3-Image в одном нативном приложении. Без Python, облака и подписки.**

[![Лицензия](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Звёзды](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Последний коммит](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![В разработке](https://img.shields.io/badge/status-work_in_progress-f59e0b?style=flat-square)](#состояние-проекта)

![Art Studio — создание изображения](docs/screenshots/wip-create.jpg)

</div>

> **В разработке.** Art Studio ещё не готова: разработка идёт открыто, код меняется каждый день, релизов пока не было.
> Не используйте студию для рабочих задач до первого релиза. На скриншоте — сборка для разработки с русским интерфейсом.
> Скриншоты релизной сборки появятся вместе с первым релизом.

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

**Уже работает в сборке для разработки** (проверено в запущенном приложении):

- **Первый запуск.** Приложение определяет видеокарту, рекомендует подходящий комплект моделей и скачивает
  недостающие файлы с возможностью докачки и проверкой контрольных сумм. После этого можно создать первое изображение.
- **Создание изображений.** Задайте промпт, модель и размер — результаты появятся в ленте. FLUX.3 Image Klein
  и Krea 2 Turbo проверены на RTX 4090.
- **Сетки сравнения.** Сравнивайте промпты, модели, силу LoRA, начальные числа генерации (seed) и размеры
  по трём осям и сохраняйте сетку как изображение.
- **Модели.** Шесть комплектов с требованиями к видеопамяти и установкой в один клик, каталог моделей и LoRA
  с Civitai и Hugging Face, с карточками и примерами.
- **Движок.** Сборки stable-diffusion.cpp для CUDA 12 и Vulkan обновляются из подписанного каталога без
  выпуска новой версии приложения.
- **MCP.** У каждого маршрута сервиса есть соответствующий инструмент для агента.
- **Шесть языков интерфейса:** английский, русский, китайский, испанский, французский и португальский.

**В планах и в разработке:** редактирование открытого изображения (слои, выделение по клику или слову, заливка
и удаление, расширение кадра, текст, цвет), увеличение разрешения и детализация, управление по позе, глубине
и линиям, поиск по смыслу в библиотеке, облачные модели как опция, сценарии обработки и пакетные задачи,
обучение LoRA на своей видеокарте, плагины и открытый API, сборки для Linux и macOS.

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
