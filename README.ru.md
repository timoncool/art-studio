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

**[Сайт](https://timoncool.github.io/art-studio/ru.html)** · **[Скачать](https://github.com/timoncool/art-studio/releases/latest)**

![Art Studio — создание изображения](docs/screenshots/ru-01-create.webp)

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
- **Создание изображений.** Промпт, модель и размер, живой предпросмотр шагов, вариации, пресеты, стили, стеки LoRA и референсы; FLUX.3 Image Klein, Qwen-Image 2.1 Turbo, MiniMax H3-Image и Krea 2 Turbo проверены на RTX 4090.
- **Холст и редактирование.** Редактор со слоями и импортом/экспортом OpenRaster, расширение холста, перерисовка выделенных областей с проверкой качества, текстовые слои и маски, цветокоррекция, апскейл (Fast/Detail/Huge) и пресеты поз.
- **Библиотека.** Поиск по промптам и выражениям, фильтр по доминирующей палитре цветов, поиск точных дубликатов, сохранённые запросы, случайный порядок с сидом, пакетные действия и отмена удаления в корзину.
- **Сетки сравнения.** Сравнение промптов, моделей, силы LoRA, сидов и размеров по трём осям с сохранением сетки как изображения.
- **Модели и каталоги.** 12 комплектов (19 семейств) с оценкой видеопамяти и установкой в один клик, плюс живой поиск по Civitai, Hugging Face, CivArchive, ModelScope и OpenModelDB.
- **Движок и независимые обновления.** Подписанный каталог сборок `stable-diffusion.cpp` (CUDA 13, CUDA 12, Vulkan, Metal, all-variants CPU) и моделей обновляется отдельно от приложения, с удержанием версии и откатом.
- **Сценарии, облако и MCP.** Сохранённые сценарии, опциональные облачные провайдеры и полный MCP (`/mcp`) для всех маршрутов сервиса.
- **Шесть языков интерфейса:** английский, русский, китайский, испанский, французский и португальский.

**В планах:** живые модели сегментации/глубины (сейчас отладочная CPU-фикстура), обучение LoRA на своей видеокарте и расширение экосистемы плагинов.

## Скриншоты

Библиотека — все работы с рецептами, поиск по цвету и промпту:

![Библиотека — все работы с рецептами, поиск по цвету и промпту](docs/screenshots/ru-04-library.webp)

Холст — слои, маски, перерисовка области и апскейл:

![Холст — слои, маски, перерисовка области и апскейл](docs/screenshots/ru-05-canvas.webp)

## Скорость и память (RTX 4090, 1024×1024)

Замер на Windows 11, движок CUDA 13 (`1024×1024`, один промпт, warm = с кэшем весов, cold = загрузка модели + кодирование промпта):

| Модель | Для чего | 1× 1024×1024 (warm / cold) | 4× 1024×1024 (warm / cold) | Шаги | Скачать | Пик VRAM |
|---|---|---|---:|---:|---:|---:|
| FLUX.3 Image Klein (Q4_K_M) | Быстрая повседневная генерация и правка по референсам | 6.1 с / 8.3 с | 28.2 с / 30.3 с | 16 | 6.5 ГБ | 9.3 ГБ |
| Qwen-Image 2.1 Turbo (Q8_0) | Основная быстрая модель с точным следованием промпту | 4.7 с / 9.4 с | 20.2 с / 26.2 с | 8 | 17.1 ГБ | 20.9 ГБ |
| MiniMax H3-Image (Q6_K) | Максимальное качество с энкодером 32B VLM | 4.1 с / 16.2 с | 12.1 с / 30.3 с | 6 | 36.0 ГБ | 20.2 ГБ |
| Krea 2 Turbo (Q4_K_M) | Фотографии и портреты | 6.3 с / 9.3 с | 26.2 с / 30.2 с | 8 | 12.1 ГБ | 13.1 ГБ |
| Ideogram 4.0 (Q4_0) | Текст на изображениях | 21.7 с / 28.1 с | — / 94.4 с | 20 | 20.3 ГБ | 21.1 ГБ |

Бэкенды на том же компьютере (`FLUX.3 Image Klein Q4_K_M`, `1024×1024`, 16 шагов):

| Бэкенд | 1024×1024 (warm / cold) | Пик VRAM | Примечание |
|---|---|---:|---|
| CUDA 13 | 6.1 с / 8.3 с | 9.0 ГБ | По умолчанию для RTX 20/30/40/50 (CUDA MMA + implicit GEMM) |
| CUDA 12 | 7.2 с / 10.2 с | 9.7 ГБ | Maxwell/Pascal/Volta или драйверы 525–579 |
| Vulkan | 12.2 с / 22.3 с | 9.2 ГБ | AMD, Intel и NVIDIA |
| CPU | — / 290.6 с | — | Запасной x64 (SSE4.2 — AVX-512) |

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

Все модели, энкодеры и декодеры, которые скачивает приложение, — с прямыми ссылками, размерами и путями: [docs/DOWNLOADS.ru.md](docs/DOWNLOADS.ru.md).

## Как всё устроено

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — устройство сервиса и интерфейса, контракт движков и их адаптеры.
- [docs/DECISIONS.md](docs/DECISIONS.md) — какие решения приняты и почему.
- [docs/SOURCES.md](docs/SOURCES.md) — источники заимствованного кода.
- [AGENTS.md](AGENTS.md) — правила работы с кодом.

Перед изменением индекса библиотеки при обновлении студия сохраняет рядом с ним копию `library.db.schema-N.bak`
и сама её не удаляет. Чтобы вернуться к прежней версии, закройте студию, установите прежнюю версию, удалите
`library.db`, `library.db-wal` и `library.db-shm`, затем переименуйте резервную копию в `library.db`.
Обновление не затрагивает сами изображения и их записи.

### В каком формате хранятся работы?

По умолчанию в библиотеке хранится **один оригинал HTJ2K (.jph) без потерь**. Для карточки в галерее
студия может сразу прочитать уменьшенную версию. В настройках можно выбрать JPEG XL или WebP без потерь.
WebP удобен, если вы открываете файлы из библиотеки в других программах. Рецепт генерации записан в самой картинке.

Для редакторов скачивайте PNG, для публикации — WebP без потерь или JPEG на белом фоне без рецепта. Можно забрать и неизменённый оригинал.
В оригинале остаётся исходный рецепт. Если локальный ассистент оценил работу позже, его оценка и теги хранятся рядом с файлом.
Чтобы включить их в копию, выберите PNG или WebP с параметрами. Для публикации без рецепта и тегов отключите параметры или выберите JPEG.
Смена настройки не затронет старые работы. Чтобы скачать ZIP или сменить формат оригиналов, выделите работы в библиотеке.

<details>
<summary>Почему HTJ2K? Сравнение на двух реальных работах</summary>

Для карточки в галерее HTJ2K читает только нужные уровни разрешения. Вторая полноразмерная копия не нужна.
На этих работах файлы HTJ2K оказались и самыми маленькими. Все три формата сохранили пиксели и рецепт без изменений.

| Работа | Формат | Запись, мс | Чтение, мс | Карточка 256 пкс, мс | Байт |
|---|---|---:|---:|---:|---:|
| 1024 × 1024 RGBA | HTJ2K | 153 | 10 | 8 | 1 184 254 |
| | JPEG XL | 292 | 85 | 94 | 1 295 234 |
| | WebP | 184 | 33 | 54 | 1 367 142 |
| 1792 × 1008 RGB | HTJ2K | 247 | 8 | 5 | 1 690 018 |
| | JPEG XL | 429 | 113 | 124 | 1 779 112 |
| | WebP | 475 | 88 | 115 | 1 971 494 |
| 3840 × 2160 RGB* | HTJ2K | 1 112 | 33 | 7 | 7 565 681 |
| | JPEG XL | 2 143 | 773 | 846 | 7 967 223 |
| | WebP | 2 940 | 614 | 675 | 8 780 326 |

Медианы трёх запусков на CPU в Windows, тестовая сборка Rust. Это не замеры релизной сборки или GPU.
Запись включает добавление в библиотеку, чтение — декодирование оригинала. Карточка измерена с пустым кешем превью, включая кодирование PNG.
Для сравнения на своей работе укажите путь к ней в `ART_BENCH_IMAGE` и выполните
`cargo test -p art-server --lib real_master_cost -- --ignored --nocapture`. Тест пишет во временную библиотеку.

Для нагрузочного теста кодеков 3840 × 2160 мы повторили фрагменты работы 1792 × 1008 RGB без интерполяции (`ART_BENCH_TILE_4K=1`). Это не генерация в 4К.
В Windows 11 оригиналы можно открывать в Art Studio без системного кодека. Для программ без поддержки JPH или JXL экспортируйте PNG или WebP.
Мы сравнивали реализации Rust: [j2k](https://github.com/frames-sg/j2k), [zune-jpegxl](https://docs.rs/zune-jpegxl/latest/zune_jpegxl/) + [jxl-oxide](https://github.com/tirr-c/jxl-oxide) и image-webp. [OpenJPH](https://github.com/aous72/OpenJPH) и libjxl не замеряли.
В [сравнении авторов j2k](https://github.com/frames-sg/j2k/blob/main/book/performance.md) OpenJPH быстрее декодировал целое изображение на x86 с 16 потоками, но не на их компьютерах Apple. Мы выбрали j2k за чтение с уменьшенным разрешением, а не за безусловное преимущество по скорости.
Авторы [кодировщика JPEG XL на Rust](https://docs.rs/zune-jpegxl/latest/zune_jpegxl/) называют его прототипом без поддержки палитр. Наши замеры JPEG XL относятся только к этой реализации.
Кодировщик получает 8 бит на канал в оттенках серого, RGB или RGBA. Тест не проверяет HDR и сохранение профилей ICC.

**Воспроизведение шагов.** Декодирование восьми кадров заняло 94 мс для APNG (10,23 МБ), 336 мс для анимированного WebP без потерь (5,14 МБ) и 564 мс для GIF (3,81 МБ).
В WebP все восемь кадров совпали с пикселями декодированного APNG, в GIF — ни один. WebP экономит место, но перекодирование заняло 2,72 с.
Здесь измерены декодеры Rust на CPU, не воспроизведение в браузере и не генерация на GPU. В [сравнении Google](https://developers.google.com/speed/webp/faq) другие декодеры и отдельно рассматривается переход между кадрами.
Для живого превью те же кадры заняли 33,82 МБ в исходном RGBA без кодирования, 0,44 МБ в JPEG с потерями (качество 82) или 7,39 МБ в отдельных WebP без потерь.

</details>

### Разбор и восстановление работ

У работы может быть одна отметка: в лучшие, оставить или отклонить. Снимите отметку, чтобы вернуть работу в неразобранные. Удаление — отдельное действие. Чтобы вернуть работу, восстановите из системной корзины оригинал и парный JSON на прежнее место, затем откройте студию заново. Для анимации восстановите также файл шагов.

Техническая оценка отражает контраст, а не художественное качество. Смысловой анализ включается отдельно и требует уже запущенного локального ассистента с поддержкой изображений. Он анализирует превью в фоне, не запускает и не скачивает модели, не обращается к внешним сервисам. Оценка и теги сохраняются в соседнем JSON, оригинал не меняется. Фразы из промпта индексируются отдельно.

[Как выбирали формат](docs/DECISIONS.md#library-originals).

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
<a href="DONATE.ru.md"><b>Все способы поддержки с инструкциями</b></a> · <a href="https://timoncool.github.io/art-studio/donate.html">на сайте</a>
</p>
<!-- donate:end -->

## Лицензия

[MIT](LICENSE). У моделей свои лицензии: приложение показывает их перед каждым скачиванием.
