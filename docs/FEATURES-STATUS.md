# Состояние строк ТЗ

Каждая строка `SPEC-ROWS.md` (кроме снятых заказчиком) — здесь: где в коде и чем проверена. Правило приёмки — `SPEC-ROWS.md`,
раздел «Правило приёмки строки». Отмечает только главная сессия после своей проверки (дифф, гейт, живая проверка).

Состояния: не начато · в работе · в коде (не проверено вживую) · принято · UNVERIFIED (точка N ТЗ).

| № | Этап | Строка | Где в коде | Чем проверено | Состояние |
|---|---|---|---|---|---|
| J3 | 1 | Модели от соседних студий без закачки («взято из …») | | | не начато |
| J25 | 1 | Пустая библиотека: главная говорит об этом и ставит рекомендованный набор в один… | | | не начато |
| J52 | 1 | Каталог первого набора «проверено, работает» с размером и назначением («быстрее,… | | | не начато |
| L1 | 1 | Первый запуск: определить карту, рекомендовать набор, качать с докачкой и провер… | `app/first_run_api.rs`, `frontend/src/components/firstrun/` | вживую 17.11: RTX 4090 найдена, набор Klein рекомендован, докачка недостающего 1 ГБ с ходом и скоростью; докачка после обрыва не проверена | в коде (частично вживую) |
| L2 | 1 | Пресет под железо пишет устройство всех стадий; Авто / CUDA / Vulkan / CPU по ка… | | | не начато |
| L6 | 1 | Монитор ресурсов всегда на виду; строка состояния с загруженными моделями | | | не начато |
| L7 | 1 | Ошибка = причина + действие; у подписи каждого поля — подсказка «?» (у кнопок её… | | | не начато |
| L8 | 1 | Диагностика и пакет отчёта, «Сообщить о проблеме» | | | не начато |
| L9 | 1 | Обновление программы и отдельное обновление движка; экран «что изменилось» | | | не начато |
| L15 | 1 | Копия базы перед каждой миграцией, никогда не удаляется; инструкция отката | | | не начато |
| L28 | 1 | Мастер первого запуска: движок → стартовый набор по карте → галочка «мало памяти… | `frontend/src/components/firstrun/` | вживую 17.11: три шага кликами до первой картинки на FLUX.3 Klein (~12 с), «Открыть студию» ведёт в «Создание» с Klein; статистика выключена под STUDIO_TELEMETRY=0 | принято |
| L29 | 1 | Согласия («больше не спрашивать» о загрузке, памяти, действиях помощника) списко… | | | не начато |
| L30 | 1 | Окно прячется, а не закрывается, пока идёт работа; повторный запуск возвращает о… | | | не начато |
| L31 | 1 | Режим без сети: ничего не качать, понятный отчёт, каких файлов не хватает; огран… | | | не начато |
| L32 | 1 | Монитор памяти считает как Диспетчер задач (своя память карты и общая — раздельн… | | | не начато |
| L34 | 1 | «Что делать, если…» по симптомам (кончилась память, медленно, старый компьютер п… | | | не начато |
| L35 | 1 | Размер шрифта интерфейса ползунком; справка без сети с поиском, «?» у панелей, р… | | | не начато |
| L37 | 1 | Запуск: одна копия программы (второй запуск открывает окно первой); запуск из вр… | | | не начато |
| L39 | 1 | Обновление программы: плашка «Обновить до x.y.z», проверка подписи, «Что нового»… | | | не начато |
| L41 | 1 | Первый запуск на машине, которая не тянет: не ошибка, а три выхода — «Считать на… | | | не начато |
| M5 | 1 | Палитра команд (Ctrl+K): поиск любого действия с показом клавиши; список по выде… | | | не начато |
| M8 | 1 | Настраиваемые клавиши, шпаргалка, клавиша в каждой подсказке | | | не начато |
| W1 | 1 | Раскладки рабочего места как пресеты-вкладки: «Создание» (превью в центре), «Пра… | | | не начато |
| W2 | 1 | Рельсы значков: слева — чем создают, справа — чем смотрят результат; панель свор… | | | не начато |
| W8 | 1 | Строка состояния чипами: связь, очередь, галерея, автосохранение, уведомления; ч… | | | не начато |
| W9 | 1 | Палитра команд Mod+K — работает даже из поля ввода и диалога; в ней «показать па… | | | не начато |
| W10 | 1 | Клавиши настраиваются: поиск по имени и клавише, запись нажатием, несколько клав… | | | не начато |
| W11 | 1 | Области действия клавиш: общие и панельные; в фокусе панели побеждает её клавиша… | | | не начато |
| W12 | 1 | Всё, что убирается или меняется раскладкой, — с уведомлением и «Отменить» | | | не начато |
| W13 | 1 | Адаптивная шапка: при сужении кнопки становятся значками, редкое уходит в «⋮» | | | не начато |
| W14 | 1 | Подтверждение спрашивается только у необратимого (у yasdig их восемь на всю прог… | | | не начато |
| W15 | 1 | Руководство рядом с работой: F1 открывает справку сбоку от картинки, с поиском, … | `frontend/src/components/help/`, `App.tsx` | вживую 17.11: F1 и «?» открывают панель с поиском на экране первого запуска; тесты `frameHelpStages.test.ts` | принято |
| M1 | 1 | MCP: каждое действие окна — тулом; агент видит результат по запросу | | | не начато |
| A44 | 2 | Контролы, которых не умеет установленный движок, видны выключенными с причиной (… | | | не начато |
| J48 | 2 | «Влезет ли» до скачивания: у каждой модели и каждого кванта — значок влезет / вп… | | | не начато |
| L3 | 2 | План до запуска: влезет ли, сколько займёт; отказ с точной причиной вместо завис… | | | не начато |
| L4 | 2 | Нехватка памяти: окно называет, какая память и когда, и даёт выходы кнопками (в … | | | не начато |
| L5 | 2 | Режимы памяти: авто / веса в RAM / с диска; запас памяти карты; выгрузка по прос… | | | не начато |
| L11 | 2 | Калибровка памяти на этой карте: короткие прогоны на трёх размерах, замер реальн… | | | не начато |
| L12 | 2 | Справочник симптомов в окне ошибки: «медленно и занята общая память GPU» → выклю… | | | не начато |
| L14 | 2 | Несколько видеокарт: задача идёт на карту, где модель уже загружена; кодировщик … | | | не начато |
| L16 | 2 | Модель больше памяти карты всё равно идёт: веса раскладываются «карта → оператив… | | | не начато |
| L18 | 2 | Mac: штатный Metal движка медленный; готовые ядра Heavy Metal (MIT) дают в средн… | | | не начато |
| L19 | 2 | Модель уходит из памяти сама: сначала через минуту простоя отпускается рабочая п… | | | не начато |
| L20 | 2 | Перед загрузкой — проверка «влезет ли»: не влезает — сначала выгружается остальн… | | | не начато |
| L21 | 2 | Что программа делает сама при нехватке памяти, а что только с согласия: сама — т… | | | не начато |
| L22 | 2 | Экран «Движки»: о движке (автор, кто собрал, лицензия, ссылка), как он поддержан… | | | не начато |
| L23 | 2 | Журнал прогонов: у каждого создания — пик памяти, время загрузки, шагов и декоди… | | | не начато |
| L25 | 2 | Бюджет памяти карты для движка по умолчанию = свободная память минус 2 ГиБ: без … | | | не начато |
| L26 | 2 | Встроенная графика и общая память: кроме памяти карты требуется свободная операт… | | | не начато |
| L33 | 2 | Версия движка закреплена по хэшу; при обновлении проверяется совместимость с про… | | | не начато |
| L40 | 2 | Режим «модель больше карты» без кванта: на карте живут мелкие веса и столько кру… | | | не начато |
| L17 | 2 | Старые и слабые карты: сборки CUDA по поколениям карт; 8-битные ядра — от Turing… | | | не начато |
| L27 | 2 | Расшифровка кодов падения движка в действие: `0xC0000135` — не найдена системная… | | | не начато |
| L38 | 2 | «Проверить эту машину»: короткий замер с отчётом, который можно скопировать в об… | | | не начато |
| A1 | 3 | Текст → картинка | | | не начато |
| A3 | 3 | Умолчания от модели: размер, шаги, CFG, сэмплер, планировщик подставляются по се… | | | не начато |
| A4 | 3 | Настройки «по умолчанию для этой модели»: хранится только отличие от умолчаний, … | | | не начато |
| A5 | 3 | Пресеты качества вместо ручек: Быстро / Сбалансированно / Качество (размер и шаг… | | | не начато |
| A6 | 3 | Размер: пресет мегапикселей + пропорции «человеческими» названиями (16:9), точны… | | | не начато |
| A7 | 3 | Количество за раз; пачка проявляется по одной картинке в заранее показанных ячей… | | | не начато |
| A8 | 3 | «Пока не остановлю» — цикл, который следует за панелью: сменил запрос или модель… | | | не начато |
| A9 | 3 | Сид: кубик (случайный), замок (закрепить), клик по сиду картинки — подставить; «… | | | не начато |
| A10 | 3 | Вариации: «Слегка иначе» / «Сильно иначе» (variation seed с силой или img2img), … | | | не начато |
| A11 | 3 | Живой предпросмотр каждого шага (проекция латента / TAESD), состояние «предпросм… | `art-engine-sdcpp`, `components/create/` | вживую 17.11 на Klein: кадр каждого шага, «Шаг 9/16 · 0.44 с/шаг · осталось», кнопка «Остановить» | принято |
| A13 | 3 | Негативный запрос — поле «Избегать»; скрыт или погашен с пояснением у моделей, г… | | | не начато |
| A14 | 3 | Улучшители качества пакетом с понятными именами: «Без пережога», «Чётче детали»,… | | | не начато |
| A15 | 3 | Сэмплер и расписание раздельно; список отфильтрован по типу предсказания модели | | | не начато |
| A16 | 3 | Рефайнер: вторая модель продолжает шаги первой; свой запрос и CFG второго проход… | | | не начато |
| A18 | 3 | Прозрачный фон (модели с альфой, LayerDiffuse) (LayerDiffuse — способ SDXL, снят… | | | не начато |
| A19 | 3 | Заголовок каждой секции настроек показывает сводку её значений (можно держать св… | | | не начато |
| A20 | 3 | У каждого ползунка метка рекомендованного значения модели; изменённое поле помеч… | | | не начато |
| A22 | 3 | Под размером: мегапиксели, отметка рекомендованного размера, оценка времени по н… | | | не начато |
| A23 | 3 | Свои именованные пропорции (до 50), общие с рамкой холста; сброс размера: «оптим… | | | не начато |
| A24 | 3 | Режимы сида: случайный / закреплённый / +1 / −1; строка показывает сиды следующе… | | | не начато |
| A25 | 3 | Подсказка кнопки запуска: «1 запрос × 4 повтора → 4 картинки»; запуск первым в о… | | | не начато |
| A27 | 3 | Пресеты настроек формы с именем, «включая запросы», применение и удаление с отме… | | | не начато |
| A28 | 3 | Предпросмотр шагов крошечным декодером (TAE под семейство, 5–31 МБ): близко к ит… | | | не начато |
| A31 | 3 | Пресеты сэмплера человеческими именами (Обычный, Творческий, Быстрый, Мгновенный… | | | не начато |
| A32 | 3 | **Форма строится из описания модели** (данные, не код): виды полей — переключате… | | | не начато |
| A34 | 3 | Смена модели переносит загруженные картинки в такие же поля новой модели (с обре… | | | не начато |
| A35 | 3 | Требования модели видны до запуска под её именем: «нужна своя картинка», «нужны … | | | не начато |
| A36 | 3 | Числа словами: засечки «Соответствие запросу» — Низкое 3 · Нормальное 7 · Строго… | | | не начато |
| A37 | 3 | Экран без пустоты и прыжков: прежний результат остаётся, пока не пришёл новый; р… | | | не начато |
| A38 | 3 | У каждой опции видна её цена — для арт-студии «время и память»: что добавит рефе… | | | не начато |
| A39 | 3 | Прозрачный фон и стикеры у моделей с альфа-каналом (Qwen-Image 2.1 — фразой в за… | | | не начато |
| A41 | 3 | Сетка пачки: у каждой ячейки свои действия (сохранить, скачать, в референс) и св… | | | не начато |
| A42 | 3 | «Что реально применилось»: в сведениях о картинке только значения, которые дейст… | | | не начато |
| A43 | 3 | Размер: смена пропорций сохраняет бюджет пикселей; замок пропорций и обмен сторо… | | | не начато |
| A45 | 3 | Быстрые постановки в очередь: «4 варианта с другими сидами», «увеличить после уд… | | | не начато |
| A47 | 3 | «Повторить точь-в-точь»: пересоздать картинку с её собственными настройками, не … | | | не начато |
| A49 | 3 | Размеры по модели: её «канонические» размеры первыми (у Illustrious v2 без самых… | | | не начато |
| A54 | 3 | Карточка кадра вместо запроса: камера, объектив, фокусное, диафрагма, кадрирован… | | | не начато |
| B1 | 3 | Улучшение запроса: короткая идея на любом языке → подробный запрос под выбранную… | | | не начато |
| B2 | 3 | Запрос по картинке: описать текстом или тегами → в поле | | | не начато |
| B6 | 3 | Совместимый синтаксис A1111: `(x:1.2)`, `[a:b:n]`, `[a | | | не начато |
| B7 | 3 | Подсветка синтаксиса, автодополнение тегов и слов (словари тегов booru), счётчик… | | | не начато |
| B8 | 3 | Переменные и wildcards: `{a | | | не начато |
| B9 | 3 | В записи картинки хранится и шаблон, и то, что реально отработало: открыл работу… | | | не начато |
| B11 | 3 | Стили: карточки с превью, накладываются кликом, до нескольких; шаблон с `{prompt… | | | не начато |
| B13 | 3 | Комментарии в запросе (`#`, `//`), не попадают в метаданные | | | не начато |
| B14 | 3 | Случайный готовый запрос (кубик), примеры | | | не начато |
| B15 | 3 | Гайд по запросам под выбранную модель — открывается из поля | | | не начато |
| B17 | 3 | Панель инструментов поля запроса: Стили-шаблоны · Варианты · Триггеры · Улучшить… | | | не начато |
| B18 | 3 | История запросов: последние 100 с поиском; Alt+↑/↓ в поле листает, шаг «за новей… | сервис: `projects/history.rs`, `GET /prompts/history`, тул `prompt_history` | сервис: HTTP и MCP 17.11 (поиск, общая и проектная история) | сервис готов; окно — w2-home-projects |
| B20 | 3 | Шаблон-стиль не меняет текст в поле — склейка при запуске; кнопка-глаз показывае… | | | не начато |
| B21 | 3 | Варианты (dynamic prompts): кнопка показывает число вариантов; вкладка предпросм… | | | не начато |
| B22 | 3 | Редактор wildcards: создать, искать, массово удалить, импорт из файлов и папок (… | | | не начато |
| B24 | 3 | Мелочи поля запроса: ластик «очистить», кубик с повтором при ошибке, поле подсве… | | | не начато |
| B27 | 3 | Подсказки по письму запросов по семействам (готовые тексты, Apache-2.0): «теги» … | | | не начато |
| B28 | 3 | Гайд по запросу у каждой модели в едином виде: для чего → форма запроса → как со… | | | не начато |
| B29 | 3 | Программа знает, как модель ждёт правку: одним — описание итоговой картинки (Qwe… | | | не начато |
| B32 | 3 | Стили с настоящим превью до выбора: каждая плитка стиля отрендерена на общем сюж… | | | не начато |
| B33 | 3 | `@` в запросе: набрал `@` — подставил из библиотеки персонажа, наряд, место, поз… | | | не начато |
| E1 | 3 | Референсы перетаскиванием в запрос; нумерованные слоты; ссылка в тексте («куртка… | | | не начато |
| E2 | 3 | Смысл референса: персонаж / стиль / композиция / объект; раздельные слоты «кто» … | | | не начато |
| E18 | 3 | Референс: обрезка в окне, «взять размер с референса», порядок стрелками, выключа… | | | не начато |
| E22 | 3 | Умная отправка результата в слот-референс: размер совпал — встаёт сразу; у модел… | | | не начато |
| E25 | 3 | Референсы и область правки подаются модели уменьшенными (~1 Мп; сторона 512 у ya… | | | не начато |
| F3 | 3 | Hi-res на готовой картинке задним числом; умолчания от модели | | | не начато |
| F12 | 3 | Loopback: результат на вход N раз | | | не начато |
| F18 | 3 | Родной крупный размер: «2K» в меню размера — модель сама рисует длинную сторону … | | | не начато |
| F19 | 3 | Обратный отсчёт вместо крутилки: кольцо, кнопка и очередь показывают оставшиеся … | | | не начато |
| H1 | 3 | Сравнение двух шагов или картинок: шторка, мигание, разница; удержание клавиши —… | | | не начато |
| H2 | 3 | Сетка сравнения из любой ручки: правый клик по параметру → «Сравнить значения»; … | сервис: `grids.rs`, `grids/service.rs`, `grids/picture.rs`, `app/grids_api.rs`, тулы `app/tools/grid_tools.rs`; окно: `components/create/sections/grid/`, `components/create/grid/`, `lib/grids.ts` | сервис: тесты осей, отказа клетки, плана, стопа, удаления, картинки; окно: тесты разбора, раскладки, клавиш, отрисовки секции; вживую 23.11 (тестовый движок): «+ Параметр», шаги 4/8/12 → «Создать сетку · 3», таблица заполняется, «Сохранить картинкой» → работа 1552×633 с подписями; сетка 12×12 «Шаги × Сид» на 144 клетки, G открывает секцию; приёмка Fable (ACCEPT). Правый клик по полю и сила LoRA вживую не проверены | принято (правый клик и сила LoRA — только в коде) |
| H3 | 3 | Сравнение моделей на одном запросе и сиде | сервис: `grids.rs`, `grids/service.rs`, `grids/picture.rs`, `app/grids_api.rs`, тулы `app/tools/grid_tools.rs`; окно: `components/create/sections/grid/`, `components/create/grid/`, `lib/grids.ts` | сервис: тест отказа сетки с неизвестной моделью, модели во внешнем цикле очереди; вживую на двух моделях не проверено (нужна карта) | в коде (не проверено вживую) |
| H4 | 3 | Матрица запроса, «проверить каждое слово» | сервис: `grids.rs`, `grids/service.rs`, `grids/picture.rs`, `app/grids_api.rs`, тулы `app/tools/grid_tools.rs`; окно: `components/create/sections/grid/`, `components/create/grid/`, `lib/grids.ts` | сервис: тесты матрицы и проверки слов; окно: «Сравнить слова» в инструментах запроса вживую открывается, сетка слов вживую не запускалась | в коде (не проверено вживую) |
| H5 | 3 | Очередь: кнопка остаётся нажимаемой; список задач (стоп, убрать, поднять наверх,… | `frontend/src/components/queue/`, `create/tasks.rs` | вживую 17.11: «В очередь» во время работы, экран «Очередь» со строками и счётчиками, «Открыть результат» выделяет картинку в ленте; убрать/поднять вживую не проверены | в коде (частично вживую) |
| H6 | 3 | Отмена: «закончить текущую и остановиться» / «бросить текущую»; состояние «отмен… | | | не начато |
| H7 | 3 | Строка хода: «Картинка 2/4 · Шаг 7/20 · 1,23 с/шаг», загрузка весов со скоростью… | | | не начато |
| H8 | 3 | Запланировать на время, пауза очереди | | | не начато |
| H9 | 3 | Звук по окончании, уведомление | | | не начато |
| H10 | 3 | Повтор и «дублировать с изменениями» у упавшей и готовой задачи | | | не начато |
| H11 | 3 | Два вида остановки прямо из движка: «бросить всё» и «досчитать текущую картинку,… | | | не начато |
| H12 | 3 | Пачка выдаётся по одной картинке: нажатая кнопка правки или увеличения выполняет… | | | не начато |
| H13 | 3 | Очередь: пауза («доделать текущую и не брать новые»), порядок стрелками, «очисти… | | | не начато |
| H14 | 3 | Нет вечных крутилок: фазы видны с самой первой («запуск движка», «загрузка модел… | | | не начато |
| I3 | 3 | Каждое действие над готовой работой — новая работа, связанная с исходником (родо… | | | не начато |
| I4 | 3 | Варианты одной пачки — группа (соседи видны) | | | не начато |
| I5 | 3 | Родословная картинки лентой шагов: «повторить шаг», «ответвить от шага», «создат… | | | не начато |
| K1 | 3 | Шторка работ рядом с холстом: плотность сетки, поиск по словам запроса, превью п… | | | не начато |
| K2 | 3 | Работа открывается «живой»: контролы заполняются её настройками | | | не начато |
| K3 | 3 | Настройки в файле: текст `parameters` как у A1111 (читают Civitai и Forge) + сво… | | | не начато |
| K11 | 3 | Шаблон имени файла; экспорт PNG / JPG / WebP; HEIC и HDR на входе | | | не начато |
| K19 | 3 | Меню картинки группами: Продолжить (править на холсте, увеличить, новый проект и… | | | не начато |
| K20 | 3 | Вставка из буфера без фокуса в поле: диалог «в галерею / на холст / референсом» | | | не начато |
| K24 | 3 | Модель в записи картинки — имя, семейство, вид и хэш содержимого; на другой маши… | | | не начато |
| K42 | 3 | «Повторить настройки» из картинки — бережно: не меняет размер холста и не выбира… | | | не начато |
| P3 | 3 | Главная: «Продолжить с места остановки», недавние (закреплённые первыми), новый … | сервис: `projects/listing.rs` (`continue`, закреплённые первыми) | сервис: тесты | сервис готов; окно — w2-home-projects |
| P4 | 3 | Переключатель проектов Ctrl+P (работает и из поля запроса): открытые с кольцом х… | сервис: `projects/listing.rs` (`running`, недавние); окно: `components/projects/` | сервис: тесты; вживую 17.11: Ctrl+P из поля запроса открывает переключатель, «Новый проект «Котики»» по Enter, шапка «сохранено» | принято (кольцо хода не проверено вживую) |
| P6 | 3 | Страница проектов: поиск, сортировка, сетка или список, группы «закреплённые / с… | сервис: `projects/listing.rs`, `GET /projects?q&sort` | сервис: HTTP 17.11 (поиск по имени) | сервис готов; окно — w2-home-projects |
| P7 | 3 | Проект, который не открывается, не запирает запуск: один раз открывается главная… | сервис: `projects/store.rs` (`broken {code, detail}`) | сервис: HTTP 17.11 (битый `project.json` в списке с причиной, сервис работает) | сервис готов; окно — w2-home-projects |
| W3 | 3 | Кнопка запуска показывает «маршрут»: откуда берутся настройки и куда пойдёт резу… | | | не начато |
| W4 | 3 | **Заблокированная кнопка запуска пишет число проблем («Создать · 2 проблемы») и … | | | не начато |
| W6 | 3 | Шапка предпросмотра = «следующие шаги»: Править на холсте, Увеличить, как рефере… | | | не начато |
| W7 | 3 | Лента-плёнка под предпросмотром (T), листание ←/→ | | | не начато |
| P1 | 3 | Проект = холст и слои, раскладка окна, история запросов, свои доски, маршрут зап… | сервис: `projects.rs` + `projects/`, `POST /tasks {project}` | сервис: HTTP 17.11 (задача в проекте, работы помечены проектом, доски — тесты) | сервис готов; холст и слои — этап 5; окно — w2-home-projects |
| P2 | 3 | Настройка, изменённая в проекте, помечена точкой: «сделать моим умолчанием» / «с… | сервис: `project.json` `settings` | сервис: HTTP 17.11 | сервис готов; окно — w2-home-projects |
| P5 | 3 | Автосохранение через ~0,5 с после правки со статусом; конфликт двух окон — полос… | сервис: `app/revisions.rs` `save_with_revision`, `tools/window.rs` `track` | сервис: HTTP 17.11 (два окна на одной ревизии → 409 с ревизией и автором) | сервис готов; окно — w2-home-projects |
| A26 | 4 | Слоты частей модели в форме (кодировщик, VAE); нет обязательной части — кнопка в… | `frontend/src/components/create/sections/parts/Body.tsx`, `frontend/src/components/create/sections/parts/index.ts:problems`, `frontend/src/components/create/LaunchButton.tsx` | `familiesLogic.test.ts` | частично в коде — нет: слот назван в списке проблем, а не на кнопке |
| J1 | 4 | Каталог семейств: карточка = модель и все нужные ей файлы с размерами; пометка «… | `frontend/src/components/models/FamilyBlock.tsx`, `crates/art-server/src/families/view.rs`, `crates/art-server/src/app/families_api.rs`, `crates/art-server/src/setup.rs` | `a_model_counts_its_files_on_disk_and_names_the_missing_parts`, `a_set_that_will_not_run_is_never_the_one_recommended_and_says_why`, `resumed_bytes_come_from_the_chunk_manifest`, `familiesLogic.test.ts` | в коде (не проверено вживую) |
| J2 | 4 | Файл опознаётся по заголовку (имя и папка не важны); чужая папка моделей (ComfyU… | `crates/art-server/src/assets/scan.rs`, `crates/art-server/src/assets/safetensors.rs`, `crates/art-server/src/setup.rs:import_from_dir`, `crates/art-server/src/app/setup_api.rs:setup_import` | `the_header_of_a_safetensors_file_is_read_without_its_weights`, `a_file_put_by_hand_is_bound_to_its_family_by_its_tensors_and_by_the_base_its_header_names`, `import_takes_only_files_of_the_exact_size` | частично в коде — нет: чтения ComfyUI на месте и общего опознания вне известных папок |
| J4 | 4 | Слоты частей модели (VAE, кодировщики): в списке только подходящие по виду и раз… | `frontend/src/components/create/sections/parts/Body.tsx`, `frontend/src/components/models/familiesLogic.ts:slotChoices`, `crates/art-server/src/families/sets.rs:candidates` | `familiesLogic.test.ts`, `the_slots_of_a_family_are_the_slots_of_the_engines_recipe` | частично в коде — нет: ручного выбора и проверки вида и ширины сторонних частей |
| J5 | 4 | Неполный набор — модель серая с названием недостающего файла | `frontend/src/components/create/ModelPicker.tsx`, `frontend/src/components/create/ModelList.tsx`, `frontend/src/components/models/FamilyBlock.tsx`, `crates/art-server/src/models.rs:cards` | `a_listed_model_whose_files_are_not_on_the_disk_says_what_is_missing`, `modelDownload.test.ts`, `familiesLogic.test.ts` | в коде (не проверено вживую) |
| J6 | 4 | Установленное: по видам, размер, какие семейства использует; удаление с подтверж… | `frontend/src/components/models/MineGrid.tsx`, `frontend/src/components/models/AssetPage.tsx`, `frontend/src/components/models/DeleteConfirm.tsx`, `crates/art-server/src/app/assets_api.rs:delete` | `modelsLogic.test.ts`, `assetsStore.test.ts`, `a_deleted_asset_goes_to_the_bin_with_its_sidecar_and_pictures` | частично в коде — нет: списка использующих файл семейств, заметок и блокировки удаления во время задачи |
| J8 | 4 | LoRA: список под выбранную модель; несовместимая — серая с причиной; отсутствующ… | `frontend/src/components/create/sections/lora/Picker.tsx`, `frontend/src/components/create/sections/lora/index.ts`, `crates/art-server/src/create/recipe.rs:loras_of` | `loraSection.test.ts`, `a_lora_of_a_recipe_becomes_its_file_or_is_refused_by_code` | в коде (не проверено вживую) |
| J9 | 4 | LoRA: вес; вес по блокам и по шагам; отдельно на кодировщик и модель; LoRA тольк… | `frontend/src/components/create/sections/lora/Body.tsx`, `frontend/src/components/create/sections/lora/logic.ts:lorasOf`, `crates/art-server/src/create/recipe.rs:loras_of` | `loraSection.test.ts`, `a_lora_of_a_recipe_becomes_its_file_or_is_refused_by_code` | частично в коде — нет: веса по блокам и шагам, раздельного веса модели и кодировщика; область — этап 6 |
| J10 | 4 | Turbo-переключатель: ускоряющая LoRA + её шаги, CFG и расписание; выключение воз… | — | тестов нет | не начато |
| J11 | 4 | Конвертация модели в GGUF, слияние чекпойнтов, «сделать inpaint-версию», извлечь… | — | тестов нет | не начато |
| J12 | 4 | Эмбеддинги (textual inversion) | `crates/art-server/src/catalog/civitai.rs`, `crates/art-server/src/assets/layout.rs`, `frontend/src/components/models/MineGrid.tsx` | `assets_lie_by_kind_and_family_and_a_taken_name_gets_a_number` | частично в коде — нет: выбора эмбеддинга в форме и применения в запросе |
| J13 | 4 | Браузер Civitai и Hugging Face: карточки с примерами, фильтр «совместимо с выбра… | `frontend/src/components/models/ModelsScreen.tsx`, `frontend/src/components/models/ModelTile.tsx`, `frontend/src/components/models/DownloadsBar.tsx`, `crates/art-server/src/app/catalog_api.rs:search` | `a_search_goes_to_its_site_and_comes_back_normalised`, `modelsLogic.test.ts`, `assetsStore.test.ts` | в коде (не проверено вживую) |
| J14 | 4 | Пример с Civitai → «в генератор» с переносом настроек и докачкой нужных LoRA | `frontend/src/components/models/ModelPage.tsx`, `frontend/src/components/models/LoraSheet.tsx`, `frontend/src/components/models/toCreate.ts:sendToCreate` | `modelsLogic.test.ts`, `createModelSwitch.test.ts` | частично в коде — нет: подключения LoRA с весами к рецепту после докачки; CFG и сэмплер не переносятся |
| J16 | 4 | LoRA в форме: список только под семейство модели; вес по умолчанию — рекомендова… | `frontend/src/components/create/sections/lora/Picker.tsx`, `frontend/src/components/create/sections/lora/Body.tsx`, `frontend/src/components/create/sections/lora/logic.ts:entryOf`, `frontend/src/components/create/sections/lora/store.ts` | `loraSection.test.ts` | частично в коде — нет: рекомендованного веса и режима списка только по семейству: чужие LoRA видны серыми |
| J17 | 4 | Одно поле «Найти или добавить» само распознаёт ввод: слово (фильтр каталога), сс… | `frontend/src/components/models/ModelsScreen.tsx`, `frontend/src/components/models/modelsLogic.ts:recognise`, `frontend/src/components/models/ModelPage.tsx`, `crates/art-server/src/app/setup_api.rs:setup_import` | `modelsLogic.test.ts`, `modelsStore.test.ts`, `import_takes_only_files_of_the_exact_size` | частично в коде — нет: путей к файлам и папкам в общем поле, установки репозитория HF целиком |
| J18 | 4 | «Установить на месте» — зарегистрировать файл без копирования (умолчание для лок… | `crates/art-server/src/assets/scan.rs:sweep`, `crates/art-server/src/setup.rs:import_from_dir`, `crates/art-server/src/app/setup_api.rs:setup_browse` | `a_file_put_by_hand_is_an_asset_once_it_stopped_growing_and_is_hashed_once`, `import_takes_only_files_of_the_exact_size` | частично в коде — нет: регистрации произвольного внешнего пути и выбора между регистрацией и переносом |
| J19 | 4 | Наборы по семействам: чипы семейств с галочкой «весь набор установлен»; «Установ… | `frontend/src/components/models/FamilyBlock.tsx`, `frontend/src/components/models/familiesStore.ts`, `crates/art-server/src/app/families_api.rs:install`, `crates/art-server/src/families/sets.rs` | `familiesLogic.test.ts`, `an_install_fetches_what_is_missing_and_an_outdated_file_only_with_consent` | в коде (не проверено вживую) |
| J20 | 4 | Очередь установки: ход, пауза, продолжить, повтор, отмена (с подтверждением, есл… | `frontend/src/components/models/DownloadsBar.tsx`, `frontend/src/components/models/assetsStore.ts`, `crates/art-server/src/app/downloads.rs` | `assetsStore.test.ts`, `pause_is_immediate_and_a_late_result_of_an_old_job_is_ignored` | частично в коде — нет: общей отмены активной загрузки вместе с ожидающими |
| J21 | 4 | Действия с моделью: правка карточки (имя, описание, семейство, вид, формат, ссыл… | `frontend/src/components/models/MineGrid.tsx`, `frontend/src/components/models/AssetPage.tsx`, `frontend/src/components/models/SelectionBar.tsx`, `crates/art-server/src/app/assets_api.rs` | `assetsStore.test.ts`, `modelsLogic.test.ts`, `a_deleted_asset_goes_to_the_bin_with_its_sidecar_and_pictures` | частично в коде — нет: редактирования карточки, связанных моделей, выбора CPU и действий с путём файла |
| J22 | 4 | Обслуживание моделей: осиротевшие папки (число файлов, размер → удалить выбранны… | `frontend/src/components/models/MineGrid.tsx`, `frontend/src/components/models/DownloadsBar.tsx`, `crates/art-server/src/app/create_api.rs:engines_unload` | `assetsStore.test.ts`, `a_run_loads_the_model_and_leaves_it_loaded_until_it_is_unloaded` | частично в коде — нет: поиска сирот, фильтра пропавших файлов и команды выгрузки в разделе моделей |
| J23 | 4 | Экспорт и импорт настроек модели одним json (имя, описание, источник, умолчания,… | — | тестов нет | не начато |
| J24 | 4 | Совместимость форматов тремя честными состояниями: ставится и работает / ставитс… | `crates/art-server/src/families/compat.rs:of_file`, `crates/art-server/src/app/assets_api.rs:install`, `frontend/src/components/models/FamilyBits.tsx`, `frontend/src/components/models/InstallSheet.tsx` | `compatibility_has_three_honest_states`, `familiesLogic.test.ts` | в коде (не проверено вживую) |
| J26 | 4 | Источники моделей адаптерами: Civitai (один API-хост `civitai.com`; взрослое вкл… | `crates/art-server/src/catalog/source.rs`, `crates/art-server/src/catalog/civitai.rs`, `crates/art-server/src/catalog/hf.rs`, `frontend/src/components/models/modelsStore.ts` | `an_adult_list_keeps_the_levels_and_links_to_the_adult_site`, `a_search_goes_to_its_site_and_comes_back_normalised`, `modelsStore.test.ts` | частично в коде — нет: CivArchive, ModelScope, OpenModelDB и сверки внешних источников по хэшу; «Облако» — этап 8 |
| J27 | 4 | Карточка в браузере: рамка «установлено / устарело / есть новее у другой базы», … | `frontend/src/components/models/ModelTile.tsx`, `frontend/src/components/models/Cover.tsx`, `frontend/src/components/models/ModelsScreen.tsx` | `modelsLogic.test.ts`, `modelsStore.test.ts`, `a_card_of_a_recorded_search_is_marked_by_the_versions_the_site_lists_with_it` | в коде (не проверено вживую) |
| J28 | 4 | Фильтры браузера: сортировка, период, вид (LoRA включает LoCon и DoRA), база (му… | `frontend/src/components/models/ModelsScreen.tsx`, `frontend/src/components/models/FilterMenus.tsx`, `frontend/src/components/models/modelsStore.ts`, `crates/art-server/src/catalog/civitai.rs:search_url` | `modelsLogic.test.ts`, `modelsStore.test.ts`, `the_search_asks_only_for_what_the_query_says` | частично в коде — нет: периода и мультивыбора баз в HF; распознаются ссылки только двух площадок |
| J29 | 4 | Страница модели в две колонки: слева описание и галерея примеров с параметрами и… | `frontend/src/components/models/ModelPage.tsx`, `crates/art-server/src/app/catalog_api.rs:entry` | `a_page_with_several_versions_and_files`, `examples_with_parameters_come_after_the_creators_pictures`, `modelsStore.test.ts` | в коде (не проверено вживую) |
| J30 | 4 | Версии модели списком с метками: в библиотеке / скачивалась раньше / новее / ран… | `frontend/src/components/models/ModelPage.tsx`, `frontend/src/components/models/InstallSheet.tsx`, `frontend/src/components/models/assetsStore.ts`, `crates/art-server/src/app/assets_api.rs:updates` | `versions_are_marked_against_the_installed_file_and_several_files_install_as_one_job`, `modelsLogic.test.ts`, `assetsStore.test.ts` | частично в коде — нет: метки «только на сайте» и отдельного режима замены вместо скачивания рядом и удаления старого |
| J31 | 4 | Скачивание: ссылки пачкой (по одной на строку), выбор версии и файла, папка по п… | `frontend/src/components/models/LinksSheet.tsx`, `frontend/src/components/models/picksStore.ts`, `frontend/src/components/models/DownloadsBar.tsx`, `crates/art-server/src/app/downloads.rs`, `crates/art-server/src/setup.rs:fetch_files` | `modelsStore.test.ts`, `assetsStore.test.ts`, `files_outside_the_manifest_are_a_job_like_any_other_and_resume_by_their_ids`, `a_loose_file_that_is_not_what_the_site_stated_is_not_published` | частично в коде — нет: настраиваемых правил папки и имени с превью и отображения фазы метаданных |
| J32 | 4 | Бережно к чужим серверам и к своим данным: после отказа «слишком часто» никто не… | `crates/art-server/src/catalog/net.rs`, `crates/art-server/src/assets/scan.rs:sweep`, `frontend/src/components/models/Failure.tsx` | `a_429_blocks_the_host_without_sending_again`, `requests_to_one_host_keep_the_minimum_pause`, `a_network_failure_is_unreachable_never_not_found`, `modelsStore.test.ts` | частично в коде — нет: учёта отключённого диска с числом сохранённых моделей |
| J33 | 4 | Своя библиотека моделей: сетка с виртуальной прокруткой и плотностью; сортировка… | `frontend/src/components/models/MineGrid.tsx`, `frontend/src/components/models/SelectionBar.tsx`, `frontend/src/components/models/modelsLogic.ts:shownAssets`, `crates/art-server/src/assets/scan.rs:sweep` | `modelsLogic.test.ts`, `assetsStore.test.ts`, `a_file_put_by_hand_is_an_asset_once_it_stopped_growing_and_is_hashed_once` | частично в коде — нет: сортировки по использованиям, поиска дубликатов, скана выбранного корня и действий с заметкой или файлом |
| J34 | 4 | Сайдкары чужих менеджеров читаются: `.civitai.info`, `.metadata.json`, `.cm-info… | `crates/art-server/src/assets/sidecar.rs:foreign`, `crates/art-server/src/assets/previews.rs`, `crates/art-server/src/assets.rs:describe` | `the_sidecars_of_other_managers_are_read_and_never_written`, `our_sidecar_comes_back_as_it_was_written` | частично в коде — нет: отдельного переносимого блока пользовательских полей |
| J35 | 4 | Триггер-слова из трёх источников (заголовок safetensors без чтения весов, сайдка… | `crates/art-server/src/assets.rs:merge_triggers`, `crates/art-server/src/assets/safetensors.rs`, `frontend/src/components/models/AssetPage.tsx` | `trigger_words_come_from_the_site_the_sidecar_and_the_header_each_once`, `the_header_of_a_safetensors_file_is_read_without_its_weights` | частично в коде — нет: показа частот тегов и подсказок о силе и clip skip в карточке |
| J36 | 4 | Примеры картинок модели хранятся локально (без сети, переживают удаление с площа… | `crates/art-server/src/assets/previews.rs`, `crates/art-server/src/app/assets_api.rs:example`, `frontend/src/components/models/AssetPage.tsx` | `an_install_writes_the_sidecar_and_keeps_the_pictures_that_came`, `a_file_of_the_catalogue_is_peeked_installed_shown_used_and_deleted` | частично в коде — нет: добавления своих примеров |
| J37 | 4 | Рецепт из чужой картинки: ссылка, файл или буфер → список LoRA со статусами «в б… | `frontend/src/components/models/ModelPage.tsx`, `frontend/src/components/models/LoraSheet.tsx`, `frontend/src/components/models/modelsLogic.ts:exampleLoras` | `modelsLogic.test.ts` | частично в коде — нет: импорта ссылки, файла или буфера, статусов удаления и хэша, перепривязки LoRA |
| J38 | 4 | Удаление модели: строка «освободит N ГБ», кнопка активна через 1,5 с, фокус на «… | `frontend/src/components/models/DeleteConfirm.tsx`, `frontend/src/components/models/assetsStore.ts`, `crates/art-server/src/assets.rs:delete` | `modelsLogic.test.ts`, `assetsStore.test.ts`, `a_deleted_asset_goes_to_the_bin_with_its_sidecar_and_pictures` | в коде (не проверено вживую) |
| J39 | 4 | Первый скан своей папки моделей: оценка «~N моделей, X ГБ, около M минут», стади… | `frontend/src/components/models/MineGrid.tsx`, `crates/art-server/src/app/assets_api.rs:scan`, `crates/art-server/src/assets/scan.rs:sweep` | `a_file_put_by_hand_is_an_asset_once_it_stopped_growing_and_is_hashed_once` | частично в коде — нет: мастера первого скана с оценкой, стадиями и предложением получить описания |
| J42 | 4 | Категории LoRA (персонаж, стиль, одежда, концепт, поза, фон, утилита, слайдер, с… | — | тестов нет | не начато |
| J43 | 4 | Ключи площадок: нужен ли ключ, видно до скачивания; ошибки словами («примите усл… | `frontend/src/components/models/KeySheet.tsx`, `frontend/src/components/models/InstallSheet.tsx`, `crates/art-server/src/catalog/hf.rs`, `crates/art-server/src/platform/credentials.rs`, `crates/art-server/src/catalog/net.rs` | `a_gated_repository_says_so_and_its_files_need_a_key`, `a_key_is_stored_only_after_its_site_accepted_it_and_is_never_shown`, `a_key_goes_only_to_its_own_host`, `modelsLogic.test.ts` | частично в коде — нет: системной связки ключей: ключи хранятся в файлах |
| J44 | 4 | Быстрый выбор LoRA с клавиатуры: Alt+L, стрелки по папкам, Enter — применить, ме… | `frontend/src/components/create/sections/lora/watch.tsx`, `frontend/src/components/create/sections/lora/Picker.tsx`, `frontend/src/components/create/sections/lora/logic.ts:groupJump`, `frontend/src/lib/keymap.ts` | `loraSection.test.ts` | в коде (не проверено вживую) |
| J45 | 4 | **Проверка до скачивания**: размер и хэш файла известны заранее; заголовок safet… | `frontend/src/components/models/InstallSheet.tsx`, `crates/art-server/src/app/assets_api.rs:peek`, `crates/art-server/src/catalog.rs:prefix` | `a_file_of_the_catalogue_is_peeked_installed_shown_used_and_deleted`, `modelsLogic.test.ts` | частично в коде — нет: гарантии размера и SHA-256: явно разрешается загрузка без них |
| J46 | 4 | Привязка своего файла к площадке: хэш → поиск версий пачкой; id версии подтвержд… | `crates/art-server/src/catalog.rs`, `crates/art-server/src/assets.rs:installed`, `crates/art-server/src/assets/sidecar.rs:foreign` | `a_card_of_a_recorded_search_is_marked_by_the_versions_the_site_lists_with_it`, `the_sidecars_of_other_managers_are_read_and_never_written` | частично в коде — нет: поиска версий по хэшу пачкой, подтверждения привязки, кэша промахов и отвязки |
| J47 | 4 | Справочник конфигураций моделей как данные: слоты частей (обязательные и «один и… | `docs/components/1/components.json`, `crates/art-server/src/families/doc.rs`, `crates/art-server/src/families/sets.rs`, `crates/art-engine-sdcpp/src/recipes.rs` | `the_slots_of_a_family_are_the_slots_of_the_engines_recipe`, `every_checked_recipe_reads_and_every_slot_has_its_option_key`, `every_recipe_file_of_the_folder_reads_by_the_same_schema` | в коде (не проверено вживую) |
| J49 | 4 | Наборы моделей: «N из M файлов на диске», «Скачать набор» / «Применить настройки… | `frontend/src/components/models/FamilyBlock.tsx`, `frontend/src/components/models/applySettings.ts`, `crates/art-server/src/families/view.rs`, `crates/art-server/src/setup.rs:import_from_dir` | `familiesLogic.test.ts`, `a_model_counts_its_files_on_disk_and_names_the_missing_parts`, `import_takes_only_files_of_the_exact_size` | частично в коде — нет: подключения сторонних корней без копирования вместо импорта файлов |
| J50 | 4 | Выбор и просмотр модели ничего не качает и не ставит — подготовка начинается тол… | `frontend/src/components/create/ModelPicker.tsx`, `frontend/src/components/create/ModelInstall.tsx`, `frontend/src/components/models/ModelPage.tsx`, `crates/art-server/src/app/endpoints.rs:select_model`, `crates/art-server/src/engines/host.rs` | `createModelSwitch.test.ts`, `a_run_loads_the_model_and_leaves_it_loaded_until_it_is_unloaded` | в коде (не проверено вживую) |
| J51 | 4 | Настройки модели: «Перезагрузить сейчас» (без сохранения) / «Сохранить» / «Отмен… | `frontend/src/components/models/applySettings.ts`, `frontend/src/components/create/form/commands.ts`, `crates/art-server/src/app/families_api.rs` | `familiesLogic.test.ts`, `createModelSwitch.test.ts`, `a_fetched_catalogue_is_taken_when_it_is_newer_and_a_bad_one_changes_nothing` | частично в коде — нет: единой панели черновика с сохранением, отменой правок и перезагрузкой без сохранения |
| J53 | 4 | Опознание по содержимому до конца: кодировщик подходит по виду И ширине (не тот … | `crates/art-server/src/assets/scan.rs:header_of`, `crates/art-server/src/families/sets.rs:candidates`, `crates/art-server/src/models.rs`, `frontend/src/components/create/sections/parts/index.ts:problems` | `a_file_put_by_hand_is_bound_to_its_family_by_its_tensors_and_by_the_base_its_header_names`, `a_model_counts_its_files_on_disk_and_names_the_missing_parts`, `familiesLogic.test.ts` | частично в коде — нет: проверки вида и ширины кодировщика по содержимому: подбор только среди известных файлов |
| J54 | 4 | LoRA с Hugging Face под выбранную модель: самые скачиваемые первыми, поиск, прим… | `crates/art-server/src/catalog/hf.rs`, `frontend/src/components/models/ModelsScreen.tsx`, `frontend/src/components/models/ModelPage.tsx`, `crates/art-server/src/setup.rs:fetch_files` | `loras_of_a_family_become_cards`, `a_lora_page_reads_its_card_without_markup`, `the_search_uses_the_hubs_base_model_filters`, `the_adult_tag_is_marked_not_hidden`, `a_loose_file_that_is_not_what_the_site_stated_is_not_published` | в коде (не проверено вживую) |
| J55 | 4 | Замена файла модели на новый — только с согласия: «Обновить и удалить старый» / … | `frontend/src/components/models/InstallSheet.tsx`, `frontend/src/components/models/assetsStore.ts`, `crates/art-server/src/app/families_api.rs:install_now`, `crates/art-server/src/setup.rs:publish` | `assetsStore.test.ts`, `an_install_with_update_reads_a_file_before_it_replaces_it`, `a_loose_file_that_is_not_what_the_site_stated_is_not_published` | частично в коде — нет: проверки использования другими наборами; для пинов старый файл уходит в корзину до загрузки нового |
| J56 | 4 | Отбор моделей в каталог по одной таблице критериев: размер и квант, лицензия и з… | `docs/components/1/components.json`, `crates/art-server/src/families/view.rs`, `frontend/src/components/models/FamilyBlock.tsx`, `frontend/src/components/create/sections/lora/logic.ts:entryOf` | `familiesLogic.test.ts`, `the_shipped_catalogue_names_every_file_with_its_revision_size_and_hash` | частично в коде — нет: единой матрицы отбора с платформами и применения семейного веса LoRA в форме |
| J58 | 4 | «Чего не хватает модели — в один клик»: у выбранной модели список недостающих ча… | `frontend/src/components/models/FamilyBlock.tsx`, `frontend/src/components/create/sections/parts/index.ts:problems`, `frontend/src/components/models/LoraSheet.tsx`, `crates/art-server/src/app/families_api.rs:install` | `familiesLogic.test.ts`, `an_install_fetches_what_is_missing_and_an_outdated_file_only_with_consent`, `modelsLogic.test.ts` | частично в коде — нет: единой карточки, которая включает LoRA текущего рецепта в список и «Получить всё» |
| A21 | 4 | Смена модели без потерь: запрос и настройки сохраняются; несовместимые LoRA и ре… | `frontend/src/components/create/modelSwitch.ts`, `frontend/src/components/create/createStore.ts`, `frontend/src/components/create/sections/lora/store.ts`, `frontend/src/components/create/sections/references/store.ts`, `frontend/src/components/create/ModelSwitchNotice.tsx` | `createModelSwitch.test.ts`, `modelSwitchNotice.test.ts`, `loraSection.test.ts` | частично в коде — нет: диалога: список изменений с общей отменой показывается уведомлением |
| B12 | 4 | Триггер-слова LoRA подставляются сами; счётчик длины учитывает стили и триггеры | `frontend/src/components/create/sections/lora/index.ts`, `frontend/src/components/create/sections/lora/Body.tsx`, `frontend/src/components/create/sections/lora/logic.ts:withTriggers` | `loraSection.test.ts` | частично в коде — нет: учёта применённых стилей в счётчике длины |
| B19 | 4 | Вставка триггеров: wildcards, триггеры модели и каждой включённой LoRA, совмести… | `frontend/src/components/create/prompt/autocomplete.ts`, `frontend/src/components/create/prompt/PromptBlock.tsx`, `frontend/src/components/create/sections/lora/Body.tsx`, `frontend/src/components/models/ModelPage.tsx` | `promptAutocomplete.test.ts`, `loraSection.test.ts`, `modelsLogic.test.ts` | частично в коде — нет: общего списка вставки, эмбеддингов и автодополнения по «<» |
| J7 | 4 | Память под модель до запуска: «минимум N ГБ», значки влезает / не влезает; выбор… | `frontend/src/components/models/FamilyBlock.tsx`, `frontend/src/components/create/ModelFit.tsx`, `crates/art-server/src/families/sets.rs` | `familiesLogic.test.ts`, `the_least_card_of_a_model_is_the_card_its_smallest_files_fit`, `the_catalogue_marks_the_quantization_a_person_chose_once_it_is_on_disk` | в коде (не проверено вживую) |
| L13 | 4 | Форматы весов простыми словами в карточке: сколько памяти и какая скорость у пол… | `frontend/src/components/models/FamilyBlock.tsx`, `crates/art-server/src/families/view.rs`, `crates/art-server/src/families/words.rs:format` | `familiesLogic.test.ts`, `each_quantization_of_the_catalogue_says_what_it_takes_on_the_card_and_groups_with_its_family` | частично в коде — нет: отдельного пояснения GGUF и сравнения скорости для всех форматов |
| A2 | 5 | Режим определяется сам по тому, что на холсте: пусто → создание; есть картинка →… | | | не начато |
| A17 | 5 | Раскладка по рамкам: нарисовать рамки объектов / персонажей / текста с подписью … | | | не начато |
| A29 | 5 | **Главная кнопка сама меняет название и действие по контексту**: Создать / Дораб… | | | не начато |
| A30 | 5 | Разрешение не забота человека: генерация от размера холста; множитель разрешения… | | | не начато |
| A33 | 5 | Слои-выключатели в панели настроек: значок «стопка» выключает слой без потери на… | | | не начато |
| A51 | 5 | Рамки-указания «что где»: нарисовать рамку и выбрать её смысл — новое, оставить,… | | | не начато |
| A52 | 5 | [вау] Перекомпоновка под другое соотношение сторон: тот же кадр переверстывается… | | | не начато |
| A53 | 5 | Цвет точно по коду: указать hex-цвет объекта или фона — модель правки подгоняет … | | | не начато |
| B23 | 5 | В тексте запроса: ссылка на слой как на картинку `<layer:имя>` с автодополнением… | | | не начато |
| C1 | 5 | Перерисовка по маске на ЛЮБОЙ модели: вырезать с запасом → увеличить до родного … | | | не начато |
| C2 | 5 | Действия над закрашенным: Изменить / Убрать / Заменить / Добавить; «Убрать» без … | | | не начато |
| C3 | 5 | Убрать объект вместе с тенью и отражением | | | не начато |
| C4 | 5 | Параметры маски: «только область» (вкл.), отступ, мягкость края, что под маской … | | | не начато |
| C5 | 5 | Мягкая маска (сила по нажиму пера) | | | не начато |
| C6 | 5 | Набросок цветом поверх картинки = и маска, и подсказка цвета и формы | | | не начато |
| C7 | 5 | Несколько областей со своими запросами за один проход | | | не начато |
| C8 | 5 | Правка словами без маски (модели правки): «сделай куртку красной»; исходный разм… | | | не начато |
| C9 | 5 | Расширение кадра: потянуть край или стрелки ←↑→↓; пиксели, проценты, пропорции; … | | | не начато |
| C10 | 5 | Переснять в другой рамке (правка + смена пропорций) | | | не начато |
| C11 | 5 | Перенос объекта с дорисовкой фона под ним и подгонкой теней и света | | | не начато |
| C12 | 5 | Увеличить / уменьшить объект с перерисовкой в новом размере | | | не начато |
| C13 | 5 | Перекрасить выделенное | | | не начато |
| C15 | 5 | Авто-детализация лиц и рук: детектор → вырезка → перерисовка в родном размере → … | | | не начато |
| C17 | 5 | Замена фона, удаление фона | | | не начато |
| C18 | 5 | Вписать объект в сцену (свет, тени, отражения) после вставки | | | не начато |
| C20 | 5 | Режимы правки по выделению: Заполнить (похожее, в цветах окружения) / Расширить … | | | не начато |
| C22 | 5 | Контекст области — сколько окружения видит модель: авто (отступ = большее из 1/1… | | | не начато |
| C23 | 5 | Край правки без шва: сила спадает к краям внутрь маски (растушёвка 10 % размера … | | | не начато |
| C24 | 5 | «Бесшовно» выкл. — область как отдельная картинка (панель комикса); «Фокус» — за… | | | не начато |
| C26 | 5 | Для моделей без маски (Qwen-Image 2.1): область помечается цветом на копии-рефер… | | | не начато |
| C27 | 5 | Результат правки — отдельный слой, плавно вписанный по краю и подогнанный по цве… | | | не начато |
| C28 | 5 | «Каждую область отдельно»: выделено несколько раздельных областей (например, все… | | | не начато |
| C30 | 5 | Шлюзы качества у автоматических шагов: каждый шаг цепочки (удаление, дорисовка, … | | | не начато |
| C31 | 5 | У моделей правки по референсу — отдельная ручка «Сходство» (насколько держаться … | | | не начато |
| D1 | 5 | Выделить объект кликом: клик «да», Alt+клик «нет», Shift+клик — добавить, рамка,… | | | не начато |
| D2 | 5 | Контекстная пилюля под выделением: самые вероятные действия (Изменить, Убрать, Н… | | | не начато |
| D3 | 5 | Объект на свой слой с дорисовкой фона за ним; слои двигать, масштабировать, скры… | | | не начато |
| D4 | 5 | Кисти: карандаш, цвет с пипеткой, ластик; размер, мягкость, нажим пера | | | не начато |
| D5 | 5 | Кисти доводки: осветлить, затемнить, насытить, обесцветить, размыть, резкость; с… | | | не начато |
| D6 | 5 | «Вернуть» — закрасить обратно более ранний шаг истории | | | не начато |
| D7 | 5 | Выделение по цвету (круг оттенков, растушёвка), по форме, инверсия; «кисти тольк… | | | не начато |
| D8 | 5 | Текст на картинке; надпись как отдельный слой, правка без перегенерации | | | не начато |
| D9 | 5 | Обрезка, поворот, отражение, выравнивание — шагом истории | | | не начато |
| D10 | 5 | Живое рисование: рисуешь — картинка обновляется (быстрая модель, отмена устаревш… | | | не начато |
| D11 | 5 | Чистый холст «нарисовать вместо загрузки»: эскиз → картинка | | | не начато |
| D12 | 5 | Четыре вида слоёв: растровый, маска перерисовки, область со своим запросом, упра… | | | не начато |
| D13 | 5 | **Рамка генерации** вместо режимов: генерируется только внутри; операция определ… | | | не начато |
| D14 | 5 | «Рендерить в»: размер рамки / оптимальный для модели (умолчание; малое увеличива… | | | не начато |
| D15 | 5 | Рамку по слоям и по маскам одной клавишей (отступ = размытие маски + 8 px); «исп… | | | не начато |
| D16 | 5 | Кисть: размер, непрозрачность, жёсткость, динамика нажима (ширина или прозрачнос… | | | не начато |
| D17 | 5 | Фигуры (прямоугольник, эллипс, треугольник, звезда, многоугольник, от руки), гра… | | | не начато |
| D18 | 5 | Выделение рамкой и лассо с режимами заменить / добавить / вычесть / пересечь; ма… | | | не начато |
| D19 | 5 | Пипетка с лупой: увеличенные пиксели, значение RGB, Esc возвращает прежний цвет | | | не начато |
| D20 | 5 | Трансформация ручками и числами (положение, масштаб, поворот, зеркало), обрезать… | | | не начато |
| D21 | 5 | **Приём результатов (staging)**: результаты не ложатся на холст сразу, а встают … | | | не начато |
| D22 | 5 | Холст редактируется во время генерации; каждый ожидающий результат помнит своё м… | | | не начато |
| D23 | 5 | Фильтры слоя с превью «Обработать → Применить / Применить как новый слой»: края … | | | не начато |
| D24 | 5 | Неразрушающие корректировки слоя дочерними строками: яркость / контраст, экспози… | | | не начато |
| D25 | 5 | «Область перегенерации» от содержимого слоя: всё, что есть на слое, = живая маск… | | | не начато |
| D26 | 5 | Маска: цвет и стиль заливки (сплошная, сетка, штриховка…), инверсия; добавки «шу… | | | не начато |
| D27 | 5 | Булевы операции слоёв (пересечь, вырезать, исключить), слить вниз / выбранные, г… | | | не начато |
| D28 | 5 | Экспорт слоёв в PSD; сохранить холст / только рамку / слой в галерею (с показом … | | | не начато |
| D29 | 5 | История холста списком: клик по шагу — перейти, отменённые курсивом; 64 шага; **… | | | не начато |
| D30 | 5 | Картинка из галереи на холст перетаскиванием с зонами: как слой / управляющий сл… | | | не начато |
| D31 | 5 | Палитра: передний и фоновый цвет, круг или квадрат, hex / RGB / HSB / HSL, образ… | | | не начато |
| D32 | 5 | Настройки холста: прогресс на холсте, затемнять вне рамки, шахматный фон, сетка … | | | не начато |
| D33 | 5 | Инструмент, который не может править выбранный слой, объясняет причину и предлаг… | | | не начато |
| D35 | 5 | Генерируется чуть больше выделения — лишнее стирается мягкой кистью; несколько р… | | | не начато |
| D36 | 5 | Живой режим в деталях: сид постоянный (картинка меняется только от ввода); запус… | | | не начато |
| D37 | 5 | Сегментация — инструмент на клавише S: клик — объект, Shift+клик — добавить, Alt… | | | не начато |
| D38 | 5 | Выделить словом все экземпляры («кошка» → все кошки) — SAM 3 (707 МБ в q4_0); уд… | | | не начато |
| D39 | 5 | Перетаскивание: как только человек начал тащить файл или работу, все подходящие … | | | не начато |
| D41 | 5 | Правка словами по слоям: цель — выбранные видимые слои или вся композиция; резул… | | | не начато |
| D42 | 5 | Слой, созданный генерацией, помнит свой запрос и входы и помечается «устарел», к… | | | не начато |
| D43 | 5 | Просмотр: плитка 2×2 / 3×3 (швы бесшовной текстуры), серый режим (проверка карт) | | | не начато |
| D46 | 5 | Свободная трансформация слоя и выделения: размер, поворот, скос, искажение, перс… | | | не начато |
| D47 | 5 | Меню слоя: убрать фон (быстро / точно / по словам), подогнать цвета под слои ниж… | | | не начато |
| D49 | 5 | [вау] Разложить готовую картинку на слои: объекты, персонаж по частям (волосы, л… | | | не начато |
| D51 | 5 | Карта глубины картинки считается один раз и хранится с проектом: по ней выделяют… | | | не начато |
| D53 | 5 | Передвинуть объект: выделил → перетащил → на старом месте фон дорисован, на ново… | | | не начато |
| F1 | 5 | Увеличить ×1.5 / ×2 / ×4 / до размера исходника / своя ширина | | | не начато |
| F2 | 5 | Три вида увеличения: быстрое (без дорисовки), с деталями (второй проход), огромн… | | | не начато |
| F4 | 5 | Плиточное увеличение с перекрытием и заделкой швов | | | не начато |
| F5 | 5 | Увеличение без выдуманных лиц (SeedVR2) | | | не начато |
| F6 | 5 | Сравнение апскейлеров на одинаковых кропах; сила апскейлера; «уменьшить перед ув… | | | не начато |
| F8 | 5 | Лёгкая доводка всей картинки (img2img малой силой) | | | не начато |
| F9 | 5 | Любой проход другой моделью; LoRA следуют за проходом | | | не начато |
| F13 | 5 | Увеличение: режим «с доводкой» / «только модель»; масштаб 1–16× шагом 0,5; пресе… | | | не начато |
| F14 | 5 | Запрос доводки при увеличении описывает материал и фактуру, а не новое содержани… | | | не начато |
| F15 | 5 | Декодер-увеличитель вместо VAE (PiD): 4× супер-разрешение одним коротким пиксель… | | | не начато |
| F16 | 5 | Увеличение на холсте: холст растягивается, результат — новым слоем; доводка плит… | | | не начато |
| F17 | 5 | Доводка и увеличение через модель правки плитками: исходник подаётся каждой плит… | | | не начато |
| G1 | 5 | 11 ползунков без потерь (тон, цвет, детали) поверх нефильтрованного оригинала; 0… | | | не начато |
| G2 | 5 | Цвет переживает проходы (применяется заново), резкость сбрасывается | | | не начато |
| G3 | 5 | Ползунки только по области выделения | | | не начато |
| G4 | 5 | LUT: встроенные + свои `.cube`, интенсивность, живое превью | | | не начато |
| G6 | 5 | «Применить» — сделать вид частью картинки (шаг истории) | | | не начато |
| G7 | 5 | Чёткость / текстура / дымка — готовая открытая реализация (guided filter + Oklab… | | | не начато |
| G8 | 5 | Порядок постобработки: увеличение → цвет (в OKLab, одним проходом) → чёткость → … | | | не начато |
| I1 | 5 | Каждое действие — шаг с миниатюрой; Ctrl+Z / Ctrl+Shift+Z; ветка от раннего шага… | | | не начато |
| I2 | 5 | Вернуться к состоянию до любого прохода и пересчитать его с другими параметрами … | | | не начато |
| W5 | 5 | Предпросмотр результата: клавиша Z меняет местами холст и предпросмотр; авто-пер… | | | не начато |
| F7 | 5 | Проверка новой модели-апскейлера (согласованность в дБ) | | | не начато |
| L10 | 5 | Временные файлы (композиты холста, превью фильтров, ожидающие результаты): списо… | | | не начато |
| B16 | 6 | Персонажи, места, реквизит по имени: описание словами + картинка (лист ракурсов)… | `crates/art-server/src/prompts/expand.rs`, `frontend/src/components/create/prompt/wildcards.ts`, `frontend/src/components/create/prompt/variantsStore.ts` | a_variable_keeps_its_first_choice_and_wildcards_nest, promptWildcards.test.ts, promptVariants.test.ts | в коде (не проверено вживую) |
| E3 | 6 | Один персонаж в разных сценах без обучения (на актуальных моделях — референсами … | `frontend/src/components/create/sections/references/logic.ts:reading`, `crates/art-engine-sdcpp/src/lib.rs:run`, `docs/components/1/components.json` | подача референсов: createReferences.test.ts; набор Krea: a_model_counts_its_files_on_disk_and_names_the_missing_parts | частично в коде — нет: отдельной роли «Персонаж» в слоте и её передачи в запросе |
| E4 | 6 | Управление структурой: «взять с референса позу / глубину / линии / края / цвет»;… | | тестов нет | не начато |
| E5 | 6 | Для моделей без ControlNet та же кнопка подаёт карту как референс-картинку | `frontend/src/components/create/sections/references/actions.ts:addFiles`, `crates/art-engine-sdcpp/src/lib.rs:run` | подача референсов: createReferences.test.ts | частично в коде — нет: автоподачи управляющей карты той же кнопкой; готовую карту можно добавить вручную |
| E6 | 6 | Библиотека поз, поза из фото | | тестов нет | не начато |
| E7 | 6 | Области со своим запросом и LoRA: прямоугольники или цветные пятна; «довести обл… | | тестов нет | не начато |
| E9 | 6 | Угол камеры: повернуть вид | | тестов нет | не начато |
| E11 | 6 | IP-Adapter, FaceID, Redux, PhotoMaker — где их поддерживает модель (части про ст… | `frontend/src/components/create/sections/references/index.ts`, `crates/art-server/src/create/recipe.rs:request`, `crates/art-engine-sdcpp/src/lib.rs:run` | createReferences.test.ts, the_real_engine_edits_by_words_and_by_a_reference (игнорируется по умолчанию) | в коде (не проверено вживую) |
| E12 | 6 | **3D-позер**: манекены (несколько персонажей), IK и FK, пальцы, пропорции тела, … | | тестов нет | не начато |
| E13 | 6 | Поза → картинка тремя путями: карта глубины или скелет как управление; рендер ма… | | тестов нет | не начато |
| E14 | 6 | Поза из фотографии: «взять позу отсюда» → манекен встаёт так же | | тестов нет | не начато |
| E15 | 6 | **Смена ракурса через 3D из картинки (наша инновация)**: картинка → объём (релье… | | тестов нет | не начато |
| E17 | 6 | Управляющий слой: строки всегда в одном порядке — Картинка · Тип (поза, глубина,… | | тестов нет | не начато |
| E19 | 6 | Область со своим запросом: позитив, негатив, «авто-негатив» (запрос области как … | | тестов нет | не начато |
| E20 | 6 | Область = непрозрачные пиксели привязанного слоя или группы; выбор поля области … | | тестов нет | не начато |
| E21 | 6 | Управляющий слой «Из картинки»: карта создаётся из текущего холста новым слоем; … | | тестов нет | не начато |
| E23 | 6 | Управление структурой по семействам (что умеет движок на 14.11): отдельная сеть … | `frontend/src/components/create/sections/references/index.ts`, `crates/art-engine-sdcpp/src/lib.rs:run` | подача референсов: createReferences.test.ts | частично в коде — нет: автоматической подачи карты структурного управления и ветки Qwen-Image 2.1 ControlNet-Union |
| E24 | 6 | Лицо по фото: IP-Adapter (SD 1.5, SDXL), PhotoMaker v2 (SDXL), PuLID (FLUX.1) — … | `frontend/src/components/create/sections/references/Body.tsx`, `crates/art-engine-sdcpp/src/lib.rs:run` | подача референсов: createReferences.test.ts | частично в коде — нет: отдельного назначения «Лицо»; фото можно добавить обычным референсом |
| E26 | 6 | Слой-поза: манекен вставляется в кадр живым слоем; правится в отдельном сеансе (… | | тестов нет | не начато |
| E27 | 6 | Картинка под манекеном стоит в 3D «стеной»: манекен ставится перед ней, тянется … | | тестов нет | не начато |
| E28 | 6 | Поза → персонаж в один клик: модель правки получает ровно две картинки — рендер … | | тестов нет | не начато |
| E29 | 6 | Тело манекена ползунками (возраст, пол, вес, мышцы, рост), кисти — всплывающей п… | | тестов нет | не начато |
| E30 | 6 | Камера-радар: азимут и дистанция мышью по кругу, высота ползунком (−30…60°), «сл… | | тестов нет | не начато |
| E35 | 6 | Лист персонажа надёжно: создаётся по одной ячейке (спереди, сбоку, сзади, портре… | `frontend/src/components/create/Composer.tsx`, `frontend/src/components/create/sections/lora/index.ts`, `crates/art-server/src/create/recipe.rs:loras_of` | общий путь LoRA: loraSection.test.ts, a_lora_of_a_recipe_becomes_its_file_or_is_refused_by_code | в коде (не проверено вживую) |
| E36 | 6 | Позер: переключатель «Поза / Двигать / Вращать» над видом (гизмо на тазе, «Мир /… | | тестов нет | не начато |
| B34 | 7 | Бросил свою картинку в поле запроса — вернулись её запрос и настройки | `frontend/src/components/create/Strip.tsx`, `frontend/src/components/create/sections/references/Host.tsx`, `frontend/src/components/create/sections/references/actions.ts:recallWork` | createReferences.test.ts | в коде (не проверено вживую) |
| K4 | 7 | Бросить любую картинку в окно — восстановить параметры; чего нет локально — назв… | `frontend/src/components/create/sections/references/actions.ts:takeDrop`, `frontend/src/components/viewer/viewerLogic.ts:pngText`, `frontend/src/components/viewer/repeat.ts` | viewerLogic.test.ts, viewerRepeat.test.ts | частично в коде — нет: восстановления по брошенному внешнему файлу и разбора чужих форматов |
| K5 | 7 | Избранное вне массового удаления; оценка 1–5; «отклонено» скрыто по умолчанию | `crates/art-server/src/library.rs:mark`, `frontend/src/components/create/feedStore.ts:markWorks` | a_like_and_a_dislike_never_stand_together_and_survive_a_rescan | частично в коде — нет: защиты избранного при массовом удалении, оценки 1–5 и скрытия отклонённых |
| K6 | 7 | Массовое выделение и удаление одним подтверждением; корзина с восстановлением | `frontend/src/components/create/BatchBar.tsx`, `frontend/src/components/create/feedStore.ts:removeWorks`, `crates/art-server/src/library.rs:trash` | feedLogic.test.ts, feedStore.test.ts | частично в коде — нет: массового удаления с подтверждением в библиотеке и восстановления из корзины в окне |
| K7 | 7 | Проекты, альбомы, папки по датам, умные коллекции | `crates/art-server/src/library.rs:next_file`, `frontend/src/components/projects/ProjectsPage.tsx`, `frontend/src/components/projects/BoardsDialog.tsx` | a_new_project_is_a_folder_with_its_file_a_revision_and_a_numbered_default_name, boards_keep_an_ordered_list_of_works | частично в коде — нет: умных коллекций и навигации по альбомам и датам в библиотеке |
| K8 | 7 | Метки классификатора: уровень NSFW, категории, теги — отдельный вид тега рядом с… | | тестов нет | не начато |
| K9 | 7 | Смысловой поиск и «похожие» по вектору; поиск по цвету; дубликаты | | тестов нет | не начато |
| K12 | 7 | Приватный режим: ничего не сохраняется | | тестов нет | не начато |
| K13 | 7 | Пометка ИИ в файле (IPTC Digital Source Type в XMP — своим кодом) и невидимый во… | | тестов нет | не начато |
| K14 | 7 | Доски (альбомы): проектные и общие; у проекта «Входящие»; место назначения новых… | `crates/art-server/src/projects/store.rs:board_create`, `frontend/src/components/projects/BoardsDialog.tsx` | boards_keep_an_ordered_list_of_works, projects.test.ts | частично в коде — нет: общих досок, «Входящих», выбора и фиксации доски назначения |
| K15 | 7 | Поиск по метаданным с токенами дат: `from:2026-07-14`, `to:yesterday`, `date:tod… | | тестов нет | не начато |
| K16 | 7 | Поиск по картинке: перетащить картинку на поле → «Похожие на …», до 500 по сходс… | | тестов нет | не начато |
| K17 | 7 | Выделение: Shift-клик диапазон, Ctrl-клик, Ctrl+A, Alt-клик — сравнить с выбранн… | `frontend/src/components/create/Strip.tsx`, `frontend/src/components/create/BatchBar.tsx`, `frontend/src/components/create/feedLogic.ts:pick` | feedLogic.test.ts, feedStore.test.ts | частично в коде — нет: такого выделения в библиотеке, Alt-сравнения, переноса и отмены отметки |
| K18 | 7 | Удаление проверяет «где используется» (слои, ожидающие результаты, референсы, вх… | | тестов нет | не начато |
| K21 | 7 | Настройки галереи: размер миниатюр, квадрат или пропорции, размеры всегда, секци… | `frontend/src/components/library/LibraryScreen.tsx`, `crates/art-server/src/library.rs:thumb` | works_never_take_each_other_s_file_and_list_newest_first_by_pages, a_thumbnail_is_made_once_at_a_kept_width | частично в коде — нет: настроек вида, секции «В работе», виртуальной прокрутки и повтора страницы |
| K22 | 7 | Обслуживание хранилища: убрать записи без файлов, архивировать неучтённые файлы,… | `crates/art-server/src/library/index.rs:open`, `crates/art-server/src/library/index.rs:rescan`, `crates/art-server/src/library.rs:thumb` | a_lost_index_is_rebuilt_from_the_sidecars, an_index_of_an_older_schema_is_copied_and_then_migrated, a_thumbnail_is_made_once_at_a_kept_width | частично в коде — нет: экрана обслуживания с предпросмотром, очистки записей, архивации и смены раскладки |
| K25 | 7 | Сетка библиотеки: «плоско все подпапки», ячейка 64–1024 px ступенями, значки мет… | `frontend/src/components/library/LibraryScreen.tsx`, `crates/art-server/src/library/index.rs:list` | works_never_take_each_other_s_file_and_list_newest_first_by_pages | частично в коде — нет: режима выбора папок, размера ячейки 64–1024 px, значков меток и сравнения параметров |
| K26 | 7 | Запрос, модель и LoRA каждой картинки — теги с частотой; поиск И / ИЛИ / НЕ; сох… | | тестов нет | не начато |
| K27 | 7 | Правка параметров картинки без изменения файла: поправка хранится в базе и перек… | | тестов нет | не начато |
| K28 | 7 | Тренды: карта активности по дням, топ моделей, место на диске | | тестов нет | не начато |
| K29 | 7 | Умная раскладка: запросы группируются по смыслу → названия папок → предпросмотр … | | тестов нет | не начато |
| K30 | 7 | Просмотр во весь экран: панель сведений двигается и сворачивается, фоновое обнов… | `frontend/src/components/viewer/Lightbox.tsx`, `frontend/src/components/library/LibraryScreen.tsx`, `frontend/src/components/create/feedStore.ts:removeWorks` | lightboxLogic.test.ts, viewerPalette.test.ts, feedStore.test.ts | частично в коде — нет: перемещения панели, перехода к следующей работе при удалении в библиотеке, сравнения запросов и внешнего перетаскивания |
| K31 | 7 | Миниатюры WebP на диске по ключу «путь + размер + время изменения + ширина»; чис… | `crates/art-server/src/library.rs:thumb` | a_thumbnail_is_made_once_at_a_kept_width | частично в коде — нет: ключа по пути, размеру и времени изменения и очистки через 30 дней |
| K32 | 7 | Язык строки поиска: слова через запятую — «и», ` | | тестов нет | не начато |
| K33 | 7 | Вид «Запросы»: уникальные запросы с числом использований, картинки по запросу, п… | | тестов нет | не начато |
| K34 | 7 | Метки человека живут в базе, а не в файле, и пересканирование их не трогает: изб… | `crates/art-server/src/library/index.rs:set_marks`, `crates/art-server/src/library/index.rs:upsert`, `frontend/src/components/projects/BoardsDialog.tsx` | a_like_and_a_dislike_never_stand_together_and_survive_a_rescan, boards_keep_an_ordered_list_of_works | частично в коде — нет: оценок, отметок «взрослое» и «на удаление», цветных тегов и клавиш с автолистанием |
| K35 | 7 | Файл, перенесённый мимо программы, находит свои метки по хэшу содержимого; отклю… | `crates/art-server/src/library.rs:image_of` | a_work_that_is_not_there_is_told_apart_from_one_whose_file_is_gone | частично в коде — нет: поиска по хэшу, отдельного состояния «недоступно», снятия с учёта и исключения архива |
| K36 | 7 | Наблюдение за папками (с учётом записи через временный файл), фоновый индекс не … | | тестов нет | не начато |
| K37 | 7 | Чужие форматы параметров — полный список и порядок распознавания: A1111 / Forge … | `frontend/src/components/viewer/Details.tsx:FileSettings`, `frontend/src/components/viewer/viewerLogic.ts:pngText` | viewerLogic.test.ts | частично в коде — нет: распознавания чужих форматов по очереди; показывается только сырой текст A1111 из PNG |
| K38 | 7 | Просмотр: отдельное окно на второй монитор, слайд-шоу, бросить любой файл в прос… | `frontend/src/components/viewer/Lightbox.tsx`, `frontend/src/components/viewer/Details.tsx:FileSettings` | lightboxLogic.test.ts, viewerLogic.test.ts | частично в коде — нет: окна для второго монитора, слайд-шоу, приёма внешних файлов и открытия во внешней программе |
| K39 | 7 | Сортировки библиотеки: дата, оценка, имя, размер, случайно, «последнее просмотре… | `crates/art-server/src/library/index.rs:list`, `frontend/src/components/library/LibraryScreen.tsx` | works_never_take_each_other_s_file_and_list_newest_first_by_pages | частично в коде — нет: выбора сортировки; есть только порядок добавления |
| K40 | 7 | Вынести и внести архив работ одним ZIP: картинки, референсы, слои, описание и ро… | `crates/art-server/src/projects/exchange.rs`, `frontend/src/components/projects/ProjectsPage.tsx` | a_project_packed_into_one_file_comes_back_as_a_new_project_every_time_and_a_bad_file_makes_nothing | частично в коде — нет: архива выбранных работ из библиотеки, файлов референсов, слоёв и импорта неполного ZIP |
| K41 | 7 | Фоновая разметка библиотеки локальной моделью со зрением: вручную / в простое / … | | тестов нет | не начато |
| K43 | 7 | Советующая оценка «эстетики» картинки (малая голова 3,7 МБ; ей нужен вектор CLIP… | | тестов нет | не начато |
| K44 | 7 | [вау] Авто-стопки: дубли одной идеи (похожие запросы, даже с правками) складываю… | | тестов нет | не начато |
| K45 | 7 | «Скрытое»: запертый раздел библиотеки под Windows Hello, Touch ID или пароль; со… | | тестов нет | не начато |
| K47 | 7 | Экспорт «с параметрами / чистый файл»: галочка решает, остаются ли в файле запро… | `crates/art-server/src/library/files.rs:encode_png`, `frontend/src/components/viewer/Lightbox.tsx` | a_work_is_an_image_with_its_recipe_inside_a_sidecar_and_a_row | частично в коде — нет: выбора чистого файла и запоминания выбора при экспорте |
| K10 | 7 | Окно работы: запрос (копируется), свойства, родословная, «похожие», листание | `frontend/src/components/library/LibraryScreen.tsx`, `frontend/src/components/viewer/Lightbox.tsx`, `frontend/src/components/viewer/Details.tsx` | lightboxLogic.test.ts, viewerLogic.test.ts, a_picture_made_from_another_keeps_its_parent_and_fills_its_size_from_it | частично в коде — нет: полной родословной и поиска похожих из окна работы |
| J57 | 8 | **Облачные поставщики рядом с локальным движком; режим работы — только локально … | | | не начато |
| A46 | 9 | Рецепт-образ: запросы + снимок настроек + подсказка, одним файлом с встроенным о… | | | не начато |
| D34 | 9 | Запуск слоя через сохранённый рецепт (у InvokeAI — workflow) с выбором, куда пол… | | | не начато |
| F10 | 9 | Шаги после каждой картинки пачки: Hi-res → доводка → сохранить | | | не начато |
| F11 | 9 | Пакетная обработка папки: увеличение, удаление фона | | | не начато |
| K46 | 9 | Каждая картинка скачивается «рецептом, которым сделана»: модели с лицензиями, вс… | | | не начато |
| M6 | 9 | Рецепты: запись цепочки шагов из истории, параметр шага вопросом при проигрывани… | | | не начато |
| M9 | 9 | Рецепт получает свою форму: булавкой отмечаются поля шагов, которые остаются руч… | | | не начато |
| R1 | 9 | Пачка картинок на один запрос (число за раз, проявляются по одной) и цикл «пока … | | | не начато |
| R2 | 9 | Список запросов: по строке на картинку (из поля, файла txt / csv, буфера), у стр… | | | не начато |
| R3 | 9 | Варианты и переменные: `{a | | | не начато |
| R4 | 9 | Сетки сравнения: значения любого параметра, модели, LoRA × сила, матрица запроса… | сервис: `grids.rs`, `grids/service.rs`, `grids/picture.rs`, `app/grids_api.rs`, тулы `app/tools/grid_tools.rs`; окно: `components/create/sections/grid/`, `components/create/grid/`, `lib/grids.ts` | сервис: три оси, третья — страницами; окно: страницы третьей оси; вживую — две оси | в коде (третья ось вживую не проверена) |
| R5 | 9 | Быстрые серии: «4 варианта с другими сидами», «ещё таких же», «слегка / сильно и… | | | не начато |
| R6 | 9 | Шаги после каждой картинки пачки: чётче → доводка → детали лиц → увеличить → сох… | | | не начато |
| R7 | 9 | Папка через одно действие: увеличить, убрать фон, детализировать лица, перевести… | | | не начато |
| R8 | 9 | Папка через правку словами или img2img: один запрос (или рецепт) на все картинки… | | | не начато |
| R9 | 9 | Папка через рецепт или конвейер из узлов: записанная цепочка шагов прогоняется п… | | | не начато |
| R10 | 9 | Пакетные подписи и теги: описать, пометить тегами, классификатор уровня; пропуск… | | | не начато |
| R11 | 9 | Пакетные действия в библиотеке: выделить (рамка, Shift, Ctrl+A) → оценка, теги, … | | | не начато |
| R12 | 9 | Пакетные действия с моделями: скачать набор, ссылки пачкой, проверить обновления… | | | не начато |
| R13 | 9 | Очередь как пакет: порядок, пауза, «запустить ночью», сохранить очередь в файл и… | | | не начато |
| R14 | 9 | Пакет через агента и MCP: агент ставит серию задач в ту же очередь, сравнивает н… | | | не начато |
| R15 | 9 | Пакет в облаке (создание и правка): те же процессы на облачной модели, с ценой в… | | | не начато |
| R17 | 9 | Список действий на каждую картинку папки: записать цепочку команд один раз (убра… | | | не начато |
| S1 | 9 | Узел = целая операция каталога («Создать», «Править область», «Убрать фон», «Уве… | | | не начато |
| S2 | 9 | Пять типов связей с цветом и значком: картинка, маска, текст, список, модель с н… | | | не начато |
| S3 | 9 | Два вида одного конвейера: **стопка шагов** сверху вниз (по умолчанию — каждый ш… | | | не начато |
| S4 | 9 | Конвейер рождается из истории: «Записать как конвейер» превращает шаги работы в … | | | не начато |
| S5 | 9 | У каждого шага видны вход (слева) и выход (справа) с превью, ход и оценка времен… | | | не начато |
| S6 | 9 | Три запуска: «этот шаг» / «всё ниже» / «весь конвейер»; результат шага можно зак… | | | не начато |
| S7 | 9 | Умное подключение: потянул провод в пустоту — список только подходящих узлов; бр… | | | не начато |
| S8 | 9 | Узлы пакетов: «По списку» (папка, список запросов, CSV, выделение в библиотеке),… | | | не начато |
| S9 | 9 | Форма-приложение поверх конвейера: клик по свойству узла выставляет его полем фо… | | | не начато |
| S11 | 9 | Переиспользование: конвейер как узел внутри другого; шаблоны; вынести и внести о… | | | не начато |
| S13 | 9 | Доска карточек вместо графа: «картина» — карточка будущей картинки; карточки «ст… | | | не начато |
| S14 | 9 | Конвейер → маленькое приложение-форма: любой собранный конвейер сохраняется как … | | | не начато |
| N1 | 10 | Три шага: Картинки → Обучение → Результат; чекпойнт одним кликом становится LoRA… | | | не начато |
| N2 | 10 | Простой путь в 4–5 действий: имя → слово-триггер → бросить картинки → «Подписать… | | | не начато |
| N3 | 10 | Пресет «что учим × семейство» (персонаж / стиль / концепт): база, способ обучени… | | | не начато |
| N4 | 10 | Быстрые модели учатся правильно сами: Qwen-Image 2.1 Turbo, FLUX.3 Klein и Krea … | | | не начато |
| N5 | 10 | Набор картинок: цель по кадрам (12 лицо · 6 по грудь · 6 в рост · 1 со спины), «… | | | не начато |
| N6 | 10 | Подписи: стиль по семейству сам (проза — у всех моделей наборов: FLUX.3 Klein, Q… | | | не начато |
| N7 | 10 | Капшенеры и тэггеры без Python, готовыми файлами: Qwen3-VL-4B (GGUF 2,5 ГБ + про… | | | не начато |
| N8 | 10 | Маска объекта: фон весит 10 % потерь; маска человека делается сама на процессоре… | | | не начато |
| N9 | 10 | Проверка до запуска и ещё раз в момент старта: число картинок, баланс кадров, по… | | | не начато |
| N10 | 10 | Ход обучения: стадии (подготовка картинок → запросов → обучение), шаг, потери, о… | | | не начато |
| N11 | 10 | Выбор результата: «бери самый ранний чекпойнт, который держит сходство»; сетка «… | | | не начато |
| N12 | 10 | Продолжить с любого чекпойнта (менять можно только безопасное); дерево прогонов … | | | не начато |
| N13 | 10 | Память обучения: квантованная замороженная база + адаптер полной точности; авто-… | | | не начато |
| N14 | 10 | **Публикация на Hugging Face** из программы (слово заказчика «на гитхаб и Civita… | | | не начато |
| N15 | 10 | **Публикация на Civitai**: страница-черновик, версия с базой (по весам, не по ар… | | | не начато |
| N16 | 10 | Перед любой отправкой: примеры без встроенных параметров, файл LoRA проверен на … | | | не начато |
| N17 | 10 | Запись в файл LoRA: слово-триггер, база, ранг, частоты тегов — в полях, которые … | | | не начато |
| N22 | 10 | Обучение идёт на квантованном файле GGUF, полные веса не качаются никогда: у Qwe… | | | не начато |
| N23 | 10 | Обучение не теряется: отмена и закрытие программы сохраняют пару «LoRA + состоян… | | | не начато |
| R16 | 10 | Обучение: пробные картинки по списку запросов на каждом чекпойнте; сетка «чекпой… | | | не начато |
| B4 | 11 | Голосовой ввод: нажал-и-говори; команды голосом при работе пером | | | не начато |
| M2 | 11 | Встроенный помощник: рисует, описывает, ведёт «нарисовал → оценил → поправил» к … | | | не начато |
| M3 | 11 | Подсветка элемента, которым управляет агент | | | не начато |
| M4 | 11 | Телефон и другие устройства по QR и паролю; сервер без окна | | | не начато |
| M10 | 11 | Внешняя программа или агент заполняет форму «на лету» (запрос, модель, LoRA, упр… | | | не начато |
| M11 | 11 | MCP-создание пишет файл в разрешённую папку и возвращает путь, а не картинку в о… | | | не начато |
| M13 | 11 | Для внешнего агента: долгая задача сразу возвращает номер (агент спрашивает сост… | | | не начато |
| M14 | 11 | Помощник живёт в панели той вкладки, где работает (его настройки = контролы вкла… | | | не начато |
| M15 | 11 | Доступ извне безопасен по умолчанию: только этот компьютер; открыть в сеть без п… | | | не начато |
| M16 | 11 | Человек и агент работают в одном проекте одновременно: агент — на своём слое или… | | | не начато |
| M17 | 11 | Арт-студия — поставщик картинок для соседних программ: пока она открыта, соседи … | | | не начато |
| S10 | 11 | Собрать конвейер фразой: помощник расставляет и соединяет узлы, проверяет, показ… | | | не начато |
| Q1 | 11a | Открытый документированный API программы: всё, что умеет агент по MCP, доступно … | | | не начато |
| Q2 | 11a | Открытый формат плагинов: плагин — репозиторий GitHub по нашему шаблону с манифе… | | | не начато |
| Q3 | 11a | Логика плагина — отдельным процессом со своим окружением; оформляется как сервер… | | | не начато |
| Q4 | 11a | Плагин может всё, что может агент и окно, и встраивается почти в любое место: ре… | | | не начато |
| Q5 | 11a | Крючки плагина в ход работы: до и после создания, изменение запроса и параметров… | | | не начато |
| Q6 | 11a | Интерфейс плагина трёх уровней: объявленные поля (рисует программа), свой интерф… | | | не начато |
| Q7 | 11a | Маркетплейс плагинов в программе: поиск, сортировка по звёздам и дате обновления… | | | не начато |
| Q8 | 11a | Маркетплейс наполняется без заявок: автор ставит репозиторию тему GitHub `art-st… | | | не начато |
| Q9 | 11a | Уровни доверия «Сообщество» и «Проверено»; список блокировки сверяется при запус… | | | не начато |
| Q10 | 11a | Плагины выключены, пока человек сам не включил; обновление только по кнопке с по… | | | не начато |
| Q11 | 11a | Автору плагина: репозиторий-шаблон со сборкой релиза на GitHub, «Загрузить плаги… | | | не начато |
| Q12 | 11b | Плагин «Анимация» (наш, первый в формате): покадровая анимация по механике Defor… | | | не начато |
| Q13 | 11b | Редактор расписаний плагина «Анимация» по образцу Parseq: таблица ключевых кадро… | | | не начато |
| Q14 | 11b | Плагин «Анимация» управляется агентом по MCP: расписания, ключевые кадры, запуск… | | | не начато |
| T1 | — | Один интерфейс для новичка и профи: по умолчанию — запрос, одна кнопка, пресеты … | | | не начато |
| T2 | — | Все функции в один клик: у каждой картинки шапка «следующие шаги» (править, увел… | | | не начато |
| T3 | — | Минимальная задержка: живой предпросмотр шагов, кнопка всегда нажимается (очеред… | | | не начато |
| T4 | — | Наши языки из коробки (6 языков интерфейса; первыми вычитываются en, zh, ru — 98… | | | не начато |
| T5 | — | Studio Hub: уведомления, новости, счётчики, «Сообщить о проблеме», единица работ… | | | не начато |
| T6 | — | Сменный движок: sd.cpp первым; второй движок встаёт рядом за тем же контрактом; … | | | не начато |
| T7 | — | Локально, облако или смешанно — по стадиям, как «Движки и облако» Dungeon | | | не начато |
| T8 | — | NSFW из коробки: модели и LoRA без фильтра, взрослое с Civitai одним переключате… | | | не начато |
| T9 | — | Старые карты, Vulkan, процессор: четыре сборки движка (CUDA 13, CUDA 12, Vulkan,… | | | не начато |
| T10 | — | Голосовой ввод: запрос и указания правки голосом; микрофон включает только челов… | | | не начато |
| Y1 | Y | Маска, обрезка, рисование, правка, разметка — отдельными модальными окнами, кажд… | | | не начато |
| Y2 | Y | Каждая загрузка картинки заставляет обрезать | | | не начато |
| Y3 | Y | Результат улучшения временный и теряется по «Закрыть»; пока он открыт, остальные… | | | не начато |
| Y4 | Y | Расширение кадра по одной стороне, без размера и запроса | | | не начато |
| Y5 | Y | Переполнение (4-й стиль, 4-я LoRA) молча не добавляется | | | не начато |
| Y6 | Y | Опасные действия по-разному: удаление без вопроса, закрытие редактора с вопросом | | | не начато |
| Y7 | Y | Действие берёт текст из поля, а не из картинки («похожее», «увеличить с запросом… | | | не начато |
| Y8 | Y | Выделение объекта кликом спрятано в меню слоя за пятью действиями | | | не начато |
| Y9 | Y | Свойства слоя ниже опций инструмента — надо прокручивать; история отмены теряетс… | | | не начато |
| Y10 | Y | Части модели (VAE, кодировщики) собирать руками — частая причина блокировки запу… | | | не начато |
| Y11 | Y | Нехватка памяти = тихое замедление без ошибки | | | не начато |
| Y12 | Y | Два интерфейса «простой и полный» как разные оболочки | | | не начато |
| Y13 | Y | Правка портит пиксели вне маски; правка поверх правки теряет детали | | | не начато |
| Y14 | Y | Важное свёрнуто по умолчанию, подсказка «?» видна только при наведении | | | не начато |
