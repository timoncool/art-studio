//! Tauri-оболочка Art Studio. Ничего тяжёлого сама не делает: поднимает нативный `art-server`
//! (axum, тот же REST/SSE-контракт, что бэкенд-питон) на 127.0.0.1:8798 (`ART_STUDIO_PORT`) и
//! открывает окно на этот URL. Сервер сам раздаёт SPA (frontend/dist) и API на одном origin — фронт
//! работает с относительными путями без правок, а постоянный порт держит origin, и с ним
//! localStorage окна, одинаковым между запусками. Если на порту уже отвечает Art Studio, второй
//! сервис не поднимается, а окно открывается на неё; второй запуск релизной сборки на порту по
//! умолчанию отдаёт фокус уже открытому окну.
//!
//! Где лежат ресурсы, данные, профиль WebView2 и временные файлы — решает модуль `layout`.

mod layout;

use std::path::PathBuf;
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use art_server::service::{self, Claim};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// Ждать, пока встроенный сервер ответит на /health, или его поток не сообщит, что остановился.
fn wait_for_own_service(port: u16, stopped: &Receiver<Result<(), String>>) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if service::wait_until_serving(port, Duration::from_millis(500)) {
            return Ok(());
        }
        match stopped.try_recv() {
            Ok(Err(e)) => return Err(format!("Встроенный сервер Art Studio не запустился: {e}")),
            Ok(Ok(())) => return Err("Встроенный сервер Art Studio остановился сразу после запуска.".into()),
            Err(TryRecvError::Disconnected) => {
                return Err("Поток встроенного сервера Art Studio аварийно завершился при запуске.".into())
            }
            Err(TryRecvError::Empty) => {}
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "Встроенный сервер Art Studio не ответил на 127.0.0.1:{port} за 30 с."
            ));
        }
    }
}

/// Окна ещё нет, консоль скрыта: единственный способ сказать пользователю, почему студия не
/// открылась, — нативный диалог.
fn fatal(message: &str) {
    eprintln!("[ERROR] {message}");
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Art Studio")
        .set_description(message)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

fn open_in_browser(app: &tauri::AppHandle, url: &tauri::Url) {
    use tauri_plugin_opener::OpenerExt;
    if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
        eprintln!("[ERROR] ссылка {url} не открылась в браузере: {e}");
    }
}

/// tauri-plugin-single-instance называет мьютекс и окно только по identifier, общему у установленной,
/// портативной и дев-сборок: с ним дев-копия рядом с открытой установленной молча выходила бы, подняв
/// старое окно. Замок нужен только релизной сборке на порту по умолчанию; дев-сборка и копия с явным
/// `ART_STUDIO_PORT` живут на своём порту, а на том же — открывают окно на уже работающий сервис.
fn single_instance_wanted() -> bool {
    !cfg!(debug_assertions) && !service::port_is_explicit()
}

/// Поднять встроенный сервис на порту или найти уже работающий. Err — текст для пользователя.
fn start_or_reuse_service(repo_root: &std::path::Path) -> Result<u16, String> {
    let port = service::listen_port()?;
    match service::claim_port(port, Duration::from_secs(20)).map_err(|busy| busy.to_string())? {
        Claim::Bound(listener) => {
            let root = repo_root.to_path_buf();
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::Builder::new()
                .name("art-server".into())
                .spawn(move || {
                    let result = art_server::serve_blocking(&root, listener).map_err(|e| format!("{e:#}"));
                    if let Err(e) = &result {
                        eprintln!("[ERROR] встроенный art-server остановился: {e}");
                    }
                    let _ = tx.send(result);
                })
                .map_err(|e| format!("Не удалось запустить поток сервера Art Studio: {e}"))?;
            wait_for_own_service(port, &rx)?;
        }
        Claim::AlreadyRunning(running) => {
            eprintln!(
                "на 127.0.0.1:{port} уже работает Art Studio {} ({}): окно откроется на неё",
                running.version, running.service_executable
            );
        }
    }
    Ok(port)
}

/// Окружение сервера до старта: путь к onnxruntime 1.31.1 (PATH под движок/инструменты добавит
/// augment_path_for_tools внутри serve_blocking).
fn setup_server_env(repo_root: &std::path::Path) {
    art_server::apply_gpu_choice(repo_root);
    art_server::set_ort_dylib_env(repo_root);
}

/// Проверка обновления на GitHub-релизе и (по согласию юзера) установка. Драйвится из Rust: фронт
/// грузится с внешнего http-URL встроенного сервера, где Tauri JS-IPC ненадёжен, а Rust-апдейтер
/// работает независимо от webview. Тихо выходит при отсутствии апдейта/сети. На лету ставится только
/// копия из NSIS-установщика; портатив (нельзя перезаписать запущенный ~489-МБ каталог), MSI
/// (msiexec не принимает /D=, а Program Files без повышения прав недоступен) и сборка без типа
/// бандла получают предложение открыть страницу релиза.
const RELEASES_URL: &str = "https://github.com/timoncool/art-studio/releases/latest";
fn spawn_update_check(app: tauri::AppHandle, portable: bool, repo_root: PathBuf) {
    use tauri::utils::config::BundleType;
    let install_in_place =
        !portable && tauri::utils::platform::bundle_type() == Some(BundleType::Nsis);
    let found: Arc<Mutex<Option<tauri_plugin_updater::Update>>> = Arc::default();
    let check = {
        let (app, found, root) = (app.clone(), found.clone(), repo_root.clone());
        move || {
            tauri::async_runtime::spawn(check_once(app.clone(), found.clone(), root.clone(), install_in_place));
        }
    };
    let install = {
        let (app, found, root) = (app, found, repo_root);
        move || {
            tauri::async_runtime::spawn(install_found(app.clone(), found.clone(), root.clone(), install_in_place));
        }
    };
    art_server::updates::set_hooks(check.clone(), install);
    check();
}

const UPDATE_CHECK_TIMEOUT: Duration = Duration::from_secs(30);

/// Asks GitHub's release feed whether a newer signed version exists and tells the service, whose window shows the
/// banner. In the mode without the network nothing is asked.
async fn check_once(app: tauri::AppHandle, found: Arc<Mutex<Option<tauri_plugin_updater::Update>>>, root: PathBuf, install_in_place: bool) {
    use tauri_plugin_updater::UpdaterExt;
    if art_server::network_offline(&root) {
        eprintln!("[OK] проверка обновления пропущена: включён режим без сети");
        art_server::updates::check_skipped_offline();
        return;
    }
    // Прокси из настроек: GitHub, откуда обновления, — среди сайтов, ради которых прокси и ставят.
    let builder = match art_server::net::fixed() {
        art_server::net::Fixed::System => app.updater_builder(),
        art_server::net::Fixed::Direct => app.updater_builder().no_proxy(),
        art_server::net::Fixed::Through(proxy) => app.updater_builder().proxy(proxy),
    };
    // Установщик — ребёнок этого процесса, а процесс сидит в своём job с kill-on-close: без
    // освобождения установщик умер бы вместе со студией, ничего не поставив. Свой хук заменяет
    // штатный, поэтому cleanup_before_exit вызывается здесь же.
    let cleanup = app.clone();
    let mut builder = builder.on_before_exit(move || {
        cleanup.cleanup_before_exit();
        art_server::process_group::terminate_group_members();
        if !art_server::process_group::release_children() {
            eprintln!("[ERROR] установщик обновления не выведен из job object студии");
        }
    });
    if install_in_place {
        // Без /D= установщик, запущенный из студии, ставит копию в папку по умолчанию, а не в
        // текущую; NSIS требует его последним аргументом и без кавычек.
        builder = builder.installer_arg(format!("/D={}", layout::executable_directory().display()));
    }
    // The plugin sets no time limit of its own; it bounds this check only, the update's download is not limited.
    let updater = match builder.timeout(UPDATE_CHECK_TIMEOUT).build() {
        Ok(updater) => updater,
        Err(e) => {
            eprintln!("[ERROR] проверка обновления не началась: {e}");
            art_server::updates::report_check_failed(&e.to_string());
            return;
        }
    };
    match updater.check().await {
        Ok(Some(update)) => {
            art_server::updates::offer(&update.version, update.body.clone(), install_in_place);
            *found.lock().unwrap_or_else(|p| p.into_inner()) = Some(update);
        }
        Ok(None) => art_server::updates::none_found(),
        Err(tauri_plugin_updater::Error::Reqwest(ref e)) if e.is_timeout() => {
            eprintln!("[ERROR] проверка обновления не ответила за {} с: {e}", UPDATE_CHECK_TIMEOUT.as_secs());
            art_server::updates::report_check_timed_out(UPDATE_CHECK_TIMEOUT.as_secs());
        }
        Err(e) => {
            eprintln!("[ERROR] проверка обновления не ответила: {e}");
            art_server::updates::report_check_failed(&e.to_string());
        }
    }
}

/// Installs the found update when the window asks. A copy that cannot update itself in place (portable, MSI)
/// opens the release page instead.
async fn install_found(app: tauri::AppHandle, found: Arc<Mutex<Option<tauri_plugin_updater::Update>>>, root: PathBuf, install_in_place: bool) {
    if art_server::network_offline(&root) {
        art_server::updates::report_failure("offline", &art_server::i18n::text("network-offline", &[]));
        return;
    }
    let update = found.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let Some(update) = update else {
        art_server::updates::report_failure("no_update_found", "");
        return;
    };
    if !install_in_place {
        open_release_page(&app);
        return;
    }
    let mut done = 0u64;
    let result = update
        .download_and_install(
            |chunk, total| {
                done += chunk as u64;
                art_server::updates::report_progress(done, total);
            },
            || {},
        )
        .await;
    match result {
        Ok(()) => app.restart(), // Windows: инсталлятор сам закроет приложение; на прочих ОС перезапустим
        Err(e) => art_server::updates::report_failure("install_failed", &e.to_string()),
    }
}

fn open_release_page(app: &tauri::AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    // Браузер, запущенный изнутри job студии, закрылся бы вместе с ней.
    let opened = art_server::process_group::detach_from_group(&mut art_server::process_group::host_command(if cfg!(windows) {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    }))
    .arg(RELEASES_URL)
    .spawn();
    if let Err(e) = opened {
        app.dialog()
            .message(art_server::i18n::text("update-open-failed", &[("url", RELEASES_URL.to_string()), ("error", e.to_string())]))
            .title(art_server::i18n::text("update-title", &[]))
            .kind(MessageDialogKind::Error)
            .blocking_show();
    }
}

/// Спрятать ОКНО консоли. Exe — console-subsystem (чтобы дети ffmpeg/llama/roformer наследовали ОДНУ
/// консоль и НЕ плодили своих окон на каждый спавн). Сама консоль остаётся выделенной (дети её наследуют),
/// прячем только её ОКНО -> исчезает чёрное окно и его пустая запись в ALT+TAB/панели задач; в переключателе
/// остаётся лишь GUI-окно (с иконкой, см. .icon() ниже). Дети по-прежнему не открывают окон.
#[cfg(windows)]
fn hide_console_window() {
    extern "system" {
        fn GetConsoleWindow() -> isize;
        fn ShowWindow(hwnd: isize, n_cmd_show: i32) -> i32;
        fn GetConsoleProcessList(lpdw_process_list: *mut u32, dw_process_count: u32) -> u32;
    }
    unsafe {
        // Прячем ТОЛЬКО собственную консоль. Если exe запущен ИЗ существующего терминала, наш процесс
        // делит его консоль (к ней привязано >1 процесса) — это ЧУЖОЕ окно терминала пользователя, трогать
        // нельзя. При двойном клике из Проводника загрузчик создаёт нам отдельную консоль (count==1).
        let mut pids = [0u32; 4];
        let n = GetConsoleProcessList(pids.as_mut_ptr(), pids.len() as u32);
        if n != 1 {
            return;
        }
        let hwnd = GetConsoleWindow();
        if hwnd != 0 {
            ShowWindow(hwnd, 0); // SW_HIDE
        }
    }
}

/// The port of the studio's own service and whether the close question is on screen.
#[derive(Default)]
struct Shell {
    port: std::sync::atomic::AtomicU16,
    asking: std::sync::atomic::AtomicBool,
}

/// Closing the window while tasks run asks first, in the studio's language; with nothing running, or a service that
/// does not answer, the studio closes.
fn confirm_close(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let shell = app.state::<Shell>();
    if shell.asking.swap(true, Ordering::SeqCst) {
        return;
    }
    let running = service::jobs_in_progress(shell.port.load(Ordering::SeqCst), Duration::from_secs(2)).unwrap_or(0);
    let close = running == 0
        || app
            .dialog()
            .message(art_server::i18n::text("quit-running", &[("n", running.to_string())]))
            .title(art_server::i18n::text("quit-title", &[]))
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                art_server::i18n::text("quit-button-close", &[]),
                art_server::i18n::text("quit-button-stay", &[]),
            ))
            .blocking_show();
    shell.asking.store(false, Ordering::SeqCst);
    if close {
        app.exit(0);
    }
}

pub fn run() {
    // Whatever ends the process (the window, the task manager, taskkill, a crash), the child programs the
    // studio started end with it.
    if !art_server::process_group::bind_children_to_this_process() {
        eprintln!("[ERROR] процесс не встал в свой job object: сайдкары гасятся только своими деструкторами");
    }
    #[cfg(windows)]
    hide_console_window();
    art_server::diagnostics::init_logging();
    let resolved = match layout::resolve() {
        Ok(l) => l,
        Err(e) => layout::fatal(&e),
    };
    // before the temporary folder is redirected: the system's own is what a program in an archive stands in
    match art_server::launch::refusal(&resolved.server_root) {
        Ok(None) => {}
        Ok(Some(words)) => layout::fatal(&words),
        Err(e) => layout::fatal(&e),
    }
    let placed = match layout::apply_environment(&resolved).map(|_| resolved) {
        Ok(l) => l,
        Err(e) => layout::fatal(&e),
    };
    let repo_root = placed.server_root;
    art_server::diagnostics::log_to_file(&repo_root);
    art_server::ensure_library_path(&repo_root);
    setup_server_env(&repo_root);
    // Маршрут прокси до проверки обновлений: сервер ставит его в своём потоке, без гарантии, что раньше.
    art_server::init_proxy_route(&repo_root);

    let context = tauri::generate_context!();
    service::set_app_version(context.package_info().version.to_string());

    let mut builder = tauri::Builder::default();
    if single_instance_wanted() {
        // Первым: второй запуск должен уйти до остальной настройки, отдав фокус открытому окну.
        // Сервис поднимается только в .setup(), который Tauri зовёт после setup плагинов: второй
        // запуск выходит здесь, не тронув порт, и сервер живёт в процессе, чьё окно останется.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let shown = win.unminimize().and_then(|_| win.show()).and_then(|_| win.set_focus());
                if let Err(e) = shown {
                    eprintln!("[ERROR] повторный запуск: окно Art Studio не вышло на передний план: {e}");
                }
            }
        }));
    }
    builder
        // a plugin's link script answers a click through IPC, which a page on http://127.0.0.1 is not given;
        // left to the webview, a click reaches on_new_window
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            // axum-бэкенд поднимается В ЭТОМ ЖЕ процессе на фоновом потоке — ОДИН exe, без art-server.exe-сайдкара.
            // Окно открывается только после ответа /health, чтобы не встать на пустую страницу.
            let port = match start_or_reuse_service(&repo_root) {
                Ok(p) => p,
                Err(message) => {
                    fatal(&message);
                    app.handle().exit(1);
                    return Ok(());
                }
            };
            app.manage(Shell::default());
            app.state::<Shell>().port.store(port, std::sync::atomic::Ordering::SeqCst);
            let url = format!("http://127.0.0.1:{port}/");
            // Иконка бандла для GUI-окна: без явной установки окно оставалось пустым в ALT+TAB/панели задач
            // (иконка висела на консольном окне). Ставим её на само GUI-окно.
            let icon = app.default_window_icon().cloned();
            let (for_tabs, for_links) = (app.handle().clone(), app.handle().clone());
            let win = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(url.parse().expect("валидный URL")),
            )
            .title(format!("Art Studio {}", app.package_info().version))
            .inner_size(1600.0, 1040.0)
            .min_inner_size(1280.0, 800.0)
            .resizable(true)
            // Tauri v2 по умолчанию перехватывает OS-drop файлов -> HTML5 onDrop в дропзоне НЕ срабатывает
            // (юзеры жаловались «перетаскивание не работает»). Отключаем перехват -> webview сам ловит drop.
            .disable_drag_drop_handler()
            // WebView2 молча глотает target="_blank" и window.open, если у окна нет обработчика новых окон.
            .on_new_window(move |target, _features| {
                open_in_browser(&for_tabs, &target);
                tauri::webview::NewWindowResponse::Deny
            })
            .on_navigation(move |target| {
                let own = target.host_str() == Some("127.0.0.1") && target.port() == Some(port);
                if own || !matches!(target.scheme(), "http" | "https") {
                    return true;
                }
                open_in_browser(&for_links, target);
                false
            })
            .build()?;
            // Иконка окна (ALT+TAB/таскбар) — ПОСЛЕ создания: не паникуем, если не выйдет, окно рабочее.
            if let Some(ic) = icon {
                let _ = win.set_icon(ic);
            }
            // авто-обновление: проверка на GitHub-релизе в фоне, установка по согласию (см. spawn_update_check)
            spawn_update_check(app.handle().clone(), layout::is_portable(), repo_root.clone());
            Ok(())
        })
        .build(context)
        .expect("ошибка запуска Tauri")
        .run(move |app, event| match &event {
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. } if label == "main" => {
                api.prevent_close();
                let app = app.clone();
                std::thread::spawn(move || confirm_close(&app));
            }
            tauri::RunEvent::Exit => {
                art_server::flush_hub_on_exit();
                // the servers and engines the studio started end with it, also where no job object ends them (macOS)
                art_server::process_group::terminate_group_members();
            }
            _ => {}
        });
}
