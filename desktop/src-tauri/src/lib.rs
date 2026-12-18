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

use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use art_server::service::{self, Claim};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const SERVICE_START_TIMEOUT: Duration = Duration::from_secs(30);
const PORT_RELEASE_TIMEOUT: Duration = Duration::from_secs(20);
const BUNDLED_RESOURCE_STAGING_GRACE: Duration = Duration::from_secs(120);
const PORT_RETRY_INTERVAL: Duration = Duration::from_millis(400);
const STARTUP_PROBE_TIMEOUT: Duration = Duration::from_millis(250);
const STAGING_RESPONSE: &[u8] =
    b"HTTP/1.1 503 Service Unavailable\r\nX-Art-Studio-Startup: staging\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

/// Ждать, пока встроенный сервер ответит на /health, или его поток не сообщит, что остановился.
fn wait_for_own_service(port: u16, stopped: &Receiver<Result<(), String>>) -> Result<(), String> {
    let deadline = Instant::now() + SERVICE_START_TIMEOUT;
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
                "Встроенный сервер Art Studio не ответил на 127.0.0.1:{port} за {} с.",
                SERVICE_START_TIMEOUT.as_secs()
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

fn owner_is_staging(port: u16) -> io::Result<bool> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&addr, STARTUP_PROBE_TIMEOUT)?;
    stream.set_write_timeout(Some(STARTUP_PROBE_TIMEOUT))?;
    stream.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
    let deadline = Instant::now() + STARTUP_PROBE_TIMEOUT;
    let mut response = [0; STAGING_RESPONSE.len()];
    let mut received = 0;
    while received < response.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(false);
        }
        stream.set_read_timeout(Some(remaining))?;
        let end = received + stream.read(&mut response[received..])?;
        if end == received || response[received..end] != STAGING_RESPONSE[received..end] {
            return Ok(false);
        }
        received = end;
    }
    Ok(true)
}

fn claim_desktop_port(port: u16, patience: Duration) -> Result<Claim, service::PortBusy> {
    let started = Instant::now();
    let normal_deadline = started + patience;
    let startup_limit = normal_deadline + BUNDLED_RESOURCE_STAGING_GRACE + SERVICE_START_TIMEOUT;
    let mut deadline = normal_deadline;
    loop {
        let mut busy = match service::claim_port(port, Duration::ZERO) {
            Ok(claim) => return Ok(claim),
            Err(busy) => busy,
        };
        if matches!(busy.occupant, service::Occupant::Other(_))
            && matches!(owner_is_staging(port), Ok(true))
        {
            // Only an identified owner renews the wait; reserve time for its service to become healthy.
            deadline = deadline.max((Instant::now() + SERVICE_START_TIMEOUT).min(startup_limit));
        }
        let now = Instant::now();
        if now >= deadline {
            busy.waited = now - started;
            return Err(busy);
        }
        std::thread::sleep(PORT_RETRY_INTERVAL.min(deadline - now));
    }
}

fn retry_staging_accept(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock
            | io::ErrorKind::Interrupted
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::ConnectionReset
    )
}

fn announce_while_staging(
    listener: &TcpListener,
    stage: impl FnOnce() -> Result<(), String> + Send,
) -> Result<(), String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    std::thread::scope(|scope| {
        let staging = std::thread::Builder::new()
            .name("resource-staging".into())
            .spawn_scoped(scope, stage)
            .map_err(|e| e.to_string())?;
        while !staging.is_finished() {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let sent = (|| -> io::Result<()> {
                        stream.set_nonblocking(false)?;
                        stream.set_read_timeout(Some(STARTUP_PROBE_TIMEOUT))?;
                        stream.set_write_timeout(Some(STARTUP_PROBE_TIMEOUT))?;
                        // Consume the request before closing; unread bytes can reset the TCP connection.
                        if stream.read(&mut [0; 1024])? == 0 {
                            return Ok(());
                        }
                        stream.write_all(STAGING_RESPONSE)
                    })();
                    if let Err(error) = sent {
                        eprintln!("[ERROR] could not report Art Studio startup: {error}");
                    }
                }
                Err(error) if retry_staging_accept(&error) => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(error) => return Err(error.to_string()),
            }
        }
        staging.join().map_err(|_| "Packaged resource staging panicked".to_string())?
    })?;
    listener.set_nonblocking(false).map_err(|e| e.to_string())
}

/// Поднять встроенный сервис на порту или найти уже работающий. Err — текст для пользователя.
fn start_or_reuse_service(layout: &layout::Layout) -> Result<u16, String> {
    let port = service::listen_port()?;
    let claim = claim_desktop_port(port, PORT_RELEASE_TIMEOUT).map_err(|busy| busy.to_string())?;
    let instance = match &claim {
        Claim::Bound(_) => Some(service::claim_instance().map_err(|error| error.to_string())?),
        Claim::AlreadyRunning(_) => None,
    };
    with_service_claim(layout, port, claim, |listener| {
        let root = layout.server_root.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("art-server".into())
            .spawn(move || {
                let _instance = instance;
                let result = art_server::serve_blocking(&root, listener).map_err(|e| format!("{e:#}"));
                if let Err(e) = &result {
                    eprintln!("[ERROR] встроенный art-server остановился: {e}");
                }
                let _ = tx.send(result);
            })
            .map_err(|e| format!("Не удалось запустить поток сервера Art Studio: {e}"))?;
        wait_for_own_service(port, &rx)
    })?;
    Ok(port)
}

fn with_service_claim(
    layout: &layout::Layout,
    port: u16,
    claim: Claim,
    start: impl FnOnce(TcpListener) -> Result<(), String>,
) -> Result<(), String> {
    match claim {
        Claim::Bound(listener) => {
            if layout.has_bundled_resources_to_stage() {
                announce_while_staging(&listener, || layout.stage_bundled_resources())?;
            }
            start(listener)?;
        }
        Claim::AlreadyRunning(running) => {
            eprintln!(
                "на 127.0.0.1:{port} уже работает Art Studio {} ({}): окно откроется на неё",
                running.version, running.service_executable
            );
        }
    }
    Ok(())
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
        art_server::AppState::commit_update_install();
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
    let installed = art_server::AppState::download_and_install_update(
        &root,
        update.download_and_install(update_chunk_callback(), || {}),
    )
    .await;
    if installed {
        app.restart(); // Windows: инсталлятор сам закроет приложение; на прочих ОС перезапустим
    }
}

fn update_chunk_callback() -> impl FnMut(usize, Option<u64>) {
    let mut done = 0u64;
    move |chunk, total| {
        done += chunk as u64;
        art_server::updates::report_progress(done, total);
        art_server::AppState::pace_update_chunk(chunk as u64);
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

/// The DOM event the window answers by showing the task that runs: `RETURN_TO_TASK` of `frontend/src/lib/frame.ts`.
const RETURN_TO_TASK: &str = "art:return-to-task";
const CANVAS_CLOSE_REQUEST: &str = "art:canvas-close-request";
const CANVAS_CLOSE_TIMED_OUT: &str = "art:canvas-close-timeout";
const CANVAS_CLOSE_TIMEOUT: Duration = Duration::from_secs(30);
type CanvasCloseCompletion = tauri::async_runtime::Sender<()>;
type CanvasCloseReply = Sender<Option<CanvasCloseCompletion>>;

/// The studio service port, the running close decision and the work the window is hidden for (`Work::code`, or 0).
#[derive(Default)]
struct Shell {
    port: std::sync::atomic::AtomicU16,
    asking: std::sync::atomic::AtomicBool,
    hidden_for: std::sync::atomic::AtomicU8,
    next_canvas_close: AtomicU64,
    reopened: AtomicU64,
    canvas_close: Mutex<Option<(u64, CanvasCloseReply)>>,
}

fn take_canvas_close(shell: &Shell, id: u64) -> Option<CanvasCloseReply> {
    let mut pending = shell.canvas_close.lock().ok()?;
    if pending.as_ref()?.0 != id {
        return None;
    }
    pending.take().map(|(_, reply)| reply)
}

#[tauri::command]
async fn canvas_close_reply(win: tauri::WebviewWindow, id: String, ready: bool) -> Option<bool> {
    if win.label() != "main" {
        return Some(false);
    }
    let Some(reply) = id.parse().ok().and_then(|id| take_canvas_close(&win.state::<Shell>(), id)) else {
        return Some(false);
    };
    if !ready {
        return Some(reply.send(None).is_ok());
    }
    let (done, mut completion) = tauri::async_runtime::channel(1);
    if reply.send(Some(done)).is_err() {
        return Some(false);
    }
    // A queued process exit keeps the renderer's input held until it disappears.
    completion.recv().await.map(|()| true)
}

fn check_canvas_close(win: &tauri::WebviewWindow, shell: &Shell) -> Option<CanvasCloseCompletion> {
    let id = shell.next_canvas_close.fetch_add(1, Ordering::Relaxed);
    let (send, receive) = mpsc::channel();
    *shell.canvas_close.lock().ok()? = Some((id, send));
    let request = win.eval(format!(
        "window.dispatchEvent(new CustomEvent({CANVAS_CLOSE_REQUEST:?}, {{ detail: '{id}' }}))"
    ));
    let ready = match request {
        Ok(()) => receive.recv_timeout(CANVAS_CLOSE_TIMEOUT).ok(),
        Err(error) => {
            eprintln!("[ERROR] Could not request the Art Studio canvas close check: {error}");
            None
        }
    };
    drop(receive);
    drop(take_canvas_close(shell, id));
    if ready.is_none() {
        eprintln!("[ERROR] Art Studio stays open because its canvas close check could not be confirmed");
        if let Err(error) = win.eval(format!(
            "window.dispatchEvent(new CustomEvent({CANVAS_CLOSE_TIMED_OUT:?}, {{ detail: '{id}' }}))"
        )) {
            eprintln!("[ERROR] Could not report the Art Studio canvas close timeout: {error}");
        }
    }
    ready.flatten()
}

/// Whether the queue has work going: a job that runs, or jobs that wait in a queue that is not paused. A paused queue
/// starts nothing by itself, and a restart keeps it (SCREENS section 11), so it does not hold the window hidden.
fn work_goes_on(queue: &serde_json::Value) -> Option<bool> {
    let running = !queue.get("running")?.is_null();
    let paused = queue.get("paused")?.as_bool()?;
    let waiting = queue.get("waiting")?.as_u64()?;
    let publishing = queue.get("publishing_previews").and_then(serde_json::Value::as_bool).unwrap_or(false);
    Some(running || (!paused && waiting > 0) || publishing)
}

/// Whether a model download runs, from the answer of `GET /setup/status`: its `active` download with the status
/// "downloading". A paused, interrupted, failed or finished download is not work, as a paused queue is not.
fn download_runs(setup: &serde_json::Value) -> Option<bool> {
    let setup = setup.as_object()?;
    match setup.get("active") {
        None | Some(serde_json::Value::Null) => Some(false),
        Some(active) => Some(active.get("status")?.as_str()? == "downloading"),
    }
}

/// The work that keeps a closed window hidden: jobs of the queue, or a model download, which runs on its own thread
/// of the service and is not a job of the queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Work {
    Queue,
    Download,
}

impl Work {
    fn code(self) -> u8 {
        match self {
            Work::Queue => 1,
            Work::Download => 2,
        }
    }

    fn of_code(code: u8) -> Option<Work> {
        match code {
            1 => Some(Work::Queue),
            2 => Some(Work::Download),
            _ => None,
        }
    }

    /// The place of the window that shows this work: the `detail` of the `RETURN_TO_TASK` event.
    fn place(self) -> &'static str {
        match self {
            Work::Queue => "queue",
            Work::Download => "models",
        }
    }
}

/// The work that goes on from what the queue and the downloads said: Some(None) when neither has work, None when
/// one of them did not answer and the other has no work, since then nobody can say.
fn work_from(queue: Option<bool>, download: Option<bool>) -> Option<Option<Work>> {
    match (queue, download) {
        (Some(true), _) => Some(Some(Work::Queue)),
        (_, Some(true)) => Some(Some(Work::Download)),
        (Some(false), Some(false)) => Some(None),
        _ => None,
    }
}

/// Reads a JSON answer of the studio's own service; None when it does not answer or answers with something else.
fn get_json(port: u16, path: &str, timeout: Duration) -> Option<serde_json::Value> {
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, SocketAddrV4, TcpStream};
    let addr = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    let mut stream = TcpStream::connect_timeout(&addr.into(), timeout).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    let request = format!("GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nx-hub-skip: 1\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut raw = Vec::new();
    // Windows can report a reset once the service closes the connection, after the whole answer has arrived:
    // what arrived is parsed, and a cut answer fails the parse below.
    let _ = stream.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw);
    let (head, body) = text.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.1 200") && !head.starts_with("HTTP/1.0 200") {
        return None;
    }
    serde_json::from_str(body).ok()
}

/// A previous service may lack the download flag. Only that case needs
/// /setup/status; recheck the queue after that potentially slow directory scan.
fn work_in_service(port: u16) -> Option<Option<Work>> {
    let snapshot = || get_json(port, "/queue", Duration::from_secs(2));
    let answer = snapshot();
    let queue = answer.as_ref().and_then(work_goes_on);
    let download = answer.as_ref().and_then(|v| v.get("downloading")?.as_bool());
    if queue == Some(true) || download.is_some() {
        return work_from(queue, download);
    }
    let download = get_json(port, "/setup/status", Duration::from_secs(5)).and_then(|answer| download_runs(&answer));
    work_from(snapshot().as_ref().and_then(work_goes_on), download)
}

/// Closing the window while work goes on (jobs of the queue or a model download) hides it instead: the work goes on,
/// and the second launch brings the window back to it. With no work the studio closes. A service that does not answer
/// cannot say whether work goes on: the studio closes and says so in the log, since a hidden window would then have
/// no end to wait for.
fn close_or_hide(app: &tauri::AppHandle) {
    let shell = app.state::<Shell>();
    if shell.asking.swap(true, Ordering::SeqCst) {
        return;
    }
    let generation = shell.reopened.load(Ordering::SeqCst);
    art_server::diagnostics::desktop_phase("close_requested");
    if let Some(win) = app.get_webview_window("main") {
        if let Some(completion) = check_canvas_close(&win, &shell) {
            art_server::diagnostics::desktop_phase("canvas_ready");
            let port = shell.port.load(Ordering::SeqCst);
            let decision = work_in_service(port);
            if generation != shell.reopened.load(Ordering::SeqCst) {
                let _ = completion.try_send(());
                shell.asking.store(false, Ordering::SeqCst);
                art_server::diagnostics::desktop_phase("reopened_during_close");
                return;
            }
            match decision {
                Some(None) => {
                    art_server::diagnostics::desktop_phase("idle_exit_requested");
                    app.exit(0);
                }
                Some(Some(work)) => {
                    match win.hide() {
                        Ok(()) => {
                            art_server::diagnostics::desktop_phase("hidden_for_work");
                            shell.hidden_for.store(work.code(), Ordering::SeqCst);
                            let app = app.clone();
                            std::thread::spawn(move || close_when_work_ends(&app, port));
                        }
                        Err(e) => eprintln!("[ERROR] the window of Art Studio could not be hidden, it stays open: {e}"),
                    }
                    let _ = completion.try_send(());
                }
                None => {
                    eprintln!("[ERROR] the service did not say whether work goes on (port {port}); the studio closes");
                    app.exit(0);
                }
            }
        } else {
            art_server::diagnostics::desktop_phase("canvas_not_ready");
        }
    }
    shell.asking.store(false, Ordering::SeqCst);
}

fn close_when_work_ends(app: &tauri::AppHandle, port: u16) {
    let mut silent = 0u32;
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let Some(win) = app.get_webview_window("main") else { return };
        match win.is_visible() {
            Ok(true) => return,
            Ok(false) => {}
            Err(e) => {
                eprintln!("[ERROR] whether the window of Art Studio is hidden could not be read: {e}");
                return;
            }
        }
        // the service may take seconds to answer, and the second launch may show the window meanwhile
        match work_in_service(port) {
            Some(None) => {
                if still_hidden_for_work(app, &win) {
                    app.exit(0);
                }
                return;
            }
            Some(Some(work)) => {
                silent = 0;
                if let Some(shell) = app.try_state::<Shell>() {
                    // a hidden window shown meanwhile is the person's: only a still-hidden one is retargeted
                    let _ = shell.hidden_for.try_update(std::sync::atomic::Ordering::SeqCst, std::sync::atomic::Ordering::SeqCst, |was| (was != 0).then_some(work.code()));
                }
            }
            None => {
                silent += 1;
                eprintln!("[ERROR] the service did not answer while the window was hidden (port {port}), {silent} of {SILENT_POLLS_BEFORE_EXIT}");
                if gives_up(silent) {
                    if still_hidden_for_work(app, &win) {
                        eprintln!("[ERROR] the service stays silent; the studio closes");
                        app.exit(0);
                    }
                    return;
                }
            }
        }
    }
}

/// Whether the window is still hidden for work right now. `bring_window_back` shows the window first and clears
/// `hidden_for` after, so both are read: either one says the person has the window back.
fn still_hidden_for_work(app: &tauri::AppHandle, win: &tauri::WebviewWindow) -> bool {
    let hidden_for = app
        .try_state::<Shell>()
        .map_or(0, |shell| shell.hidden_for.load(std::sync::atomic::Ordering::SeqCst));
    may_end_hidden(win.is_visible().ok(), hidden_for)
}

/// A hidden studio may end only while its window reads as hidden and is still marked hidden for work; a window whose
/// visibility cannot be read is left to the person.
fn may_end_hidden(visible: Option<bool>, hidden_for: u8) -> bool {
    visible == Some(false) && hidden_for != 0
}

/// Polls of 2 s in a row without an answer after which a hidden studio ends.
const SILENT_POLLS_BEFORE_EXIT: u32 = 5;

/// Whether that many silent polls in a row end a hidden studio.
fn gives_up(silent_in_a_row: u32) -> bool {
    silent_in_a_row >= SILENT_POLLS_BEFORE_EXIT
}

/// A second launch (or, on a Mac, opening the app again) shows the window; a window hidden while work went on is
/// brought to that work (the queue, or the models for a download), any other stays where it was.
fn bring_window_back(app: &tauri::AppHandle) {
    if let Some(shell) = app.try_state::<Shell>() {
        shell.reopened.fetch_add(1, Ordering::SeqCst);
        art_server::diagnostics::desktop_phase("reopen_requested");
    }
    let Some(win) = app.get_webview_window("main") else { return };
    let shown = win.unminimize().and_then(|_| win.show()).and_then(|_| win.set_focus());
    if let Err(e) = shown {
        eprintln!("[ERROR] second launch: the window of Art Studio did not come to the front: {e}");
    }
    let returning = app
        .try_state::<Shell>()
        .and_then(|shell| Work::of_code(shell.hidden_for.swap(0, std::sync::atomic::Ordering::SeqCst)));
    if let Some(work) = returning {
        if let Err(e) = win.eval(return_script(work)) {
            eprintln!("[ERROR] second launch: the window did not go to the running task: {e}");
        }
    }
}

/// The script that tells the page which work it is brought back to.
fn return_script(work: Work) -> String {
    format!("window.dispatchEvent(new CustomEvent({RETURN_TO_TASK:?}, {{ detail: {:?} }}))", work.place())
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
    if let Err(e) = layout::apply_environment(&resolved) {
        layout::fatal(&e);
    }
    let repo_root = &resolved.server_root;
    art_server::diagnostics::log_to_file(repo_root);
    art_server::ensure_library_path(repo_root);
    setup_server_env(repo_root);
    // Маршрут прокси до проверки обновлений: сервер ставит его в своём потоке, без гарантии, что раньше.
    art_server::init_proxy_route(repo_root);

    let context = tauri::generate_context!();
    service::set_app_version(context.package_info().version.to_string());

    let mut builder = tauri::Builder::default();
    {
        // Первым: второй запуск должен уйти до остальной настройки, отдав фокус открытому окну.
        // Сервис поднимается только в .setup(), который Tauri зовёт после setup плагинов: второй
        // запуск выходит здесь, не тронув порт, и сервер живёт в процессе, чьё окно останется.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| bring_window_back(app)));
    }
    builder
        // a plugin's link script answers a click through opener IPC, which the service page cannot use;
        // left to the webview, a click reaches on_new_window
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![canvas_close_reply])
        .setup(move |app| {
            // axum-бэкенд поднимается В ЭТОМ ЖЕ процессе на фоновом потоке — ОДИН exe, без art-server.exe-сайдкара.
            // Окно открывается только после ответа /health, чтобы не встать на пустую страницу.
            let port = match start_or_reuse_service(&resolved) {
                Ok(p) => p,
                Err(message) => {
                    fatal(&message);
                    app.handle().exit(1);
                    return Ok(());
                }
            };
            art_server::diagnostics::desktop_phase("service_ready");
            app.manage(Shell::default());
            app.state::<Shell>().port.store(port, std::sync::atomic::Ordering::SeqCst);
            let url = format!("http://127.0.0.1:{port}/");
            app.add_capability(
                tauri::ipc::CapabilityBuilder::new("studio-fullscreen")
                    .window("main")
                    .local(false)
                    .remote(url.clone())
                    .permission("core:window:allow-is-fullscreen")
                    .permission("core:window:allow-set-fullscreen")
                    .permission("allow-canvas-close-reply"),
            )?;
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
            spawn_update_check(app.handle().clone(), layout::is_portable(), resolved.server_root.clone());
            Ok(())
        })
        .build(context)
        .expect("ошибка запуска Tauri")
        .run(move |app, event| match &event {
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. } if label == "main" => {
                api.prevent_close();
                let app = app.clone();
                std::thread::spawn(move || close_or_hide(&app));
            }
            // opening the app again on a Mac reaches the running studio as this, not as a second launch
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => bring_window_back(app),
            tauri::RunEvent::Exit => {
                art_server::diagnostics::desktop_phase("exit_entered");
                art_server::flush_hub_on_exit();
                art_server::diagnostics::desktop_phase("hub_flushed");
                // the servers and engines the studio started end with it, also where no job object ends them (macOS)
                art_server::process_group::terminate_group_members();
                art_server::diagnostics::desktop_phase("cleanup_returned");
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(debug_assertions)]
    #[test]
    fn updater_pacing_callback_uses_the_shared_budget_inside_a_guarded_attempt() {
        tauri::async_runtime::block_on(art_server::AppState::assert_updater_pacing(
            "tests::updater_pacing_callback_uses_the_shared_budget_inside_a_guarded_attempt",
            update_chunk_callback,
        ));
    }

    #[cfg(windows)]
    #[test]
    fn updater_pacing_preserves_native_signature_rejection() {
        use tauri_plugin_updater::{Error, UpdaterExt};

        const PUBLIC_KEY: &str = concat!(
            "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEE0OUVGNDc0NkZBNkU2RDcKUldUWDVx",
            "WnZkUFNlcERHV2cyYno4bjZBclFuQk13Z1FLMWdlVm9zb3JjYkx6Y3VuRCtLSitjWWU=",
        );
        const SIGNATURE: &str = concat!(
            "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUWDVxWnZkUFNl",
            "cFBGMnpzanZQL0wvVFF0QkxSbldSdmFxKzRvbUsxVUV1Z3RRcC9VU3JHaUkxdjc2MnNEeTNpZDNhb3I3YlJD",
            "OUVUeWVvdDZsTUhIcldvWjVoalVNMVFjPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkxNjQ5MDUx",
            "CWZpbGU6cGF5bG9hZAl2ZXJzaW9uOjIuMC4wCkREcTJDTE9FbDVjUW1DMmVKUkhsblpQVlZpT1pzdTFDanBQ",
            "S1FvZWk0QS9YQmZrRHFHTzBCK1FNcmNySGdFUTVxVjNtbmU3NXRkRldoSnBxVVhoOUFBPT0=",
        );
        let app = tauri::Builder::default()
            .any_thread()
            .plugin(tauri_plugin_updater::Builder::new().pubkey(PUBLIC_KEY).build())
            .build(tauri::generate_context!())
            .unwrap();
        let updater = app.updater_builder()
            .configure_client(|_| panic!("unexpected network request"))
            .build()
            .unwrap();
        let update = updater.restore_update(json!({
            "version": "2.0.0",
            "url": "https://example.invalid/package",
            "signature": SIGNATURE,
        }))
        .unwrap()
        .unwrap();

        update.verify(b"test").expect("the signature matches the fixture payload");
        assert!(matches!(update.verify(b"Test"), Err(Error::Minisign(_))));
    }

    #[test]
    fn canvas_close_ignores_unmatched_and_duplicate_replies() {
        let shell = Shell::default();
        let (send, receive) = mpsc::channel();
        *shell.canvas_close.lock().unwrap() = Some((9, send));
        assert!(take_canvas_close(&shell, 8).is_none());
        take_canvas_close(&shell, 9).unwrap().send(None).unwrap();
        assert!(receive.recv().unwrap().is_none());
        assert!(take_canvas_close(&shell, 9).is_none());
    }

    #[test]
    fn layout_port_claim_extends_wait_only_for_the_staging_owner() {
        let unrelated = b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let body = json!({
            "app": service::APP_ID,
            "version": "fixture",
            "service_executable": "fixture",
            "repo_root": "fixture",
        }).to_string();
        let ready = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let cases: [(&[&[u8]], bool); 2] = [
            (&[unrelated, unrelated], false),
            (&[STAGING_RESPONSE, STAGING_RESPONSE, ready.as_bytes()], true),
        ];

        for (responses, expect_reuse) in cases {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            listener.set_nonblocking(true).unwrap();
            std::thread::scope(|scope| {
                let fixture = scope.spawn(move || {
                    let deadline = Instant::now() + Duration::from_secs(5);
                    for response in responses {
                        let mut stream = loop {
                            match listener.accept() {
                                Ok((stream, _)) => break stream,
                                Err(error) if error.kind() == io::ErrorKind::WouldBlock
                                    && Instant::now() < deadline =>
                                {
                                    std::thread::sleep(Duration::from_millis(10));
                                }
                                Err(error) => panic!("fixture could not accept a probe: {error}"),
                            }
                        };
                        stream.set_nonblocking(false).unwrap();
                        stream.set_read_timeout(Some(STARTUP_PROBE_TIMEOUT)).unwrap();
                        assert_ne!(stream.read(&mut [0; 1024]).unwrap(), 0);
                        stream.write_all(response).unwrap();
                    }
                });
                let claim = claim_desktop_port(port, Duration::ZERO);
                fixture.join().unwrap();
                if expect_reuse {
                    assert!(matches!(claim, Ok(Claim::AlreadyRunning(_))), "{claim:?}");
                } else {
                    assert!(claim.is_err(), "{claim:?}");
                }
            });
        }
    }

    #[test]
    fn layout_staging_retries_transient_accept_errors() {
        for kind in [
            io::ErrorKind::WouldBlock,
            io::ErrorKind::Interrupted,
            io::ErrorKind::ConnectionAborted,
            io::ErrorKind::ConnectionReset,
        ] {
            assert!(retry_staging_accept(&io::Error::from(kind)));
        }
        #[cfg(windows)]
        {
            const WSAECONNRESET: i32 = 10054;
            assert!(retry_staging_accept(&io::Error::from_raw_os_error(WSAECONNRESET)));
        }
        assert!(!retry_staging_accept(&io::Error::from(io::ErrorKind::InvalidInput)));
    }

    #[test]
    fn layout_staging_announces_startup_on_the_owned_port() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (finish, staged) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let owner = scope.spawn(|| {
                announce_while_staging(&listener, move || {
                    staged.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())
                })
            });
            let announced = owner_is_staging(port);
            finish.send(()).unwrap();
            owner.join().unwrap().unwrap();
            assert!(announced.unwrap());
        });
    }

    #[test]
    fn work_goes_on_while_a_job_runs_or_jobs_wait_in_a_queue_not_paused() {
        let queue = |paused: bool, running: Option<&str>, waiting: u64| json!({ "paused": paused, "running": running, "cancelling": false, "waiting": waiting, "removed": 0 });
        assert_eq!(work_goes_on(&queue(false, None, 0)), Some(false));
        assert_eq!(work_goes_on(&queue(false, Some("j1"), 0)), Some(true));
        assert_eq!(work_goes_on(&queue(false, None, 3)), Some(true));
        assert_eq!(work_goes_on(&queue(true, None, 3)), Some(false));
        let mut idle = queue(true, None, 3);
        idle["publishing_previews"] = json!(true);
        assert_eq!(work_goes_on(&idle), Some(true));
        idle["publishing_previews"] = json!(false);
        idle["worker_pid"] = json!(1234);
        assert_eq!(work_goes_on(&idle), Some(false), "an idle worker is not ongoing work");
        assert_eq!(work_goes_on(&queue(true, Some("j1"), 3)), Some(true));
        assert_eq!(work_goes_on(&json!({ "error": "boom" })), None);
    }

    #[test]
    fn a_hidden_studio_ends_only_after_several_silent_polls_in_a_row() {
        assert!(!gives_up(1));
        assert!(!gives_up(SILENT_POLLS_BEFORE_EXIT - 1));
        assert!(gives_up(SILENT_POLLS_BEFORE_EXIT));
    }

    #[test]
    fn a_hidden_studio_ends_only_while_its_window_is_still_hidden_for_work() {
        assert!(may_end_hidden(Some(false), Work::Queue.code()));
        assert!(may_end_hidden(Some(false), Work::Download.code()));
        assert!(!may_end_hidden(Some(true), Work::Queue.code()));
        assert!(!may_end_hidden(Some(false), 0));
        assert!(!may_end_hidden(None, Work::Queue.code()));
    }

    #[test]
    fn a_model_download_that_runs_is_work_and_any_other_state_is_not() {
        let setup = |active: serde_json::Value| json!({ "ready": false, "active": active });
        let job = |status: &str| json!({ "id": "d1", "ids": ["sd"], "status": status });
        assert_eq!(download_runs(&setup(job("downloading"))), Some(true));
        for status in ["paused", "interrupted", "failed", "completed"] {
            assert_eq!(download_runs(&setup(job(status))), Some(false), "{status}");
        }
        assert_eq!(download_runs(&setup(serde_json::Value::Null)), Some(false));
        assert_eq!(download_runs(&json!({ "ready": true })), Some(false));
        assert_eq!(download_runs(&setup(json!({ "id": "d1" }))), None);
        assert_eq!(download_runs(&json!("boom")), None);
    }

    #[test]
    fn a_download_alone_keeps_the_window_hidden_and_brings_it_back_to_the_models() {
        assert_eq!(work_from(Some(false), Some(true)), Some(Some(Work::Download)));
        assert_eq!(work_from(None, Some(true)), Some(Some(Work::Download)));
        assert_eq!(work_from(Some(true), None), Some(Some(Work::Queue)));
        assert_eq!(work_from(Some(true), Some(true)), Some(Some(Work::Queue)));
        assert_eq!(work_from(Some(false), Some(false)), Some(None));
        assert_eq!(work_from(Some(false), None), None);
        assert_eq!(work_from(None, Some(false)), None);
        for work in [Work::Queue, Work::Download] {
            assert_eq!(Work::of_code(work.code()), Some(work));
        }
        assert_eq!(Work::of_code(0), None);
        assert_eq!(return_script(Work::Download), r#"window.dispatchEvent(new CustomEvent("art:return-to-task", { detail: "models" }))"#);
        assert_eq!(return_script(Work::Queue), r#"window.dispatchEvent(new CustomEvent("art:return-to-task", { detail: "queue" }))"#);
    }
}
