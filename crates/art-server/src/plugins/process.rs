use std::future::Future;
use std::io;
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{oneshot, watch};
use tokio::time::{sleep, sleep_until, Instant};

use crate::engines::Busy;
use crate::jobs::{IdleAdmissionHold, IdleAdmissionOwner, IdleAdmissionReservation, IdleHoldError, JobQueue};

use super::manifest::Platform;
use super::{ContributionError, PluginService};

const FRAME_LIMIT: usize = 1024 * 1024;
const CALL_TIMEOUT: Duration = Duration::from_secs(60);
const CLEANUP_RETRY: Duration = Duration::from_secs(1);
const MCP_VERSION: &str = "2024-11-05";

#[derive(Debug)]
pub(crate) enum ProcessError {
    Contribution(ContributionError),
    UnsupportedPlatform,
    CleanupUnsupported,
    GpuNotApproved,
    Revoked,
    QueueBusy,
    EngineBusy,
    AlreadyLeased,
    NotOwner,
    Timeout,
    Protocol,
    Child(Value),
    Host(String),
    Cleanup(String),
    CleanupUnproven(String),
}

impl ProcessError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Contribution(_) => "plugins_contribution",
            Self::UnsupportedPlatform => "plugins_platform",
            Self::CleanupUnsupported => "plugins_cleanup_unsupported",
            Self::GpuNotApproved => "plugins_gpu_not_approved",
            Self::Revoked => "plugins_revoked",
            Self::QueueBusy => "plugins_queue_busy",
            Self::EngineBusy => "plugins_engine_busy",
            Self::AlreadyLeased => "plugins_gpu_already_leased",
            Self::NotOwner => "plugins_gpu_not_owner",
            Self::Timeout => "plugins_timeout",
            Self::Protocol => "plugins_protocol",
            Self::Child(_) => "plugins_child_error",
            Self::Host(_) => "plugins_host",
            Self::Cleanup(_) => "plugins_cleanup",
            Self::CleanupUnproven(_) => "plugins_cleanup_unproven",
        }
    }
}

fn host(error: impl std::fmt::Display) -> ProcessError {
    ProcessError::Host(error.to_string())
}

impl From<io::Error> for ProcessError {
    fn from(error: io::Error) -> Self {
        host(error)
    }
}

pub(super) enum CleanupStatus {
    InProgress,
    Unproven(String),
}

type Report = Option<oneshot::Sender<Result<Value, ProcessError>>>;

fn report_result(report: &mut Report, result: Result<Value, ProcessError>) {
    if let Some(sender) = report.take() {
        // A disconnected caller does not cancel the host's ownership of the child.
        let _ = sender.send(result);
    }
}

#[cfg(all(test, target_os = "linux"))]
pub(super) struct ProcessHooks {
    pub(super) before_unload: Box<dyn Fn() + Send + Sync>,
    pub(super) call_timeout: Duration,
    pub(super) fail_first_kill: std::sync::atomic::AtomicBool,
    pub(super) stopping: tokio::sync::Notify,
    pub(super) finish_stop: tokio::sync::Notify,
}

impl crate::AppState {
    pub(crate) async fn invoke_plugin(
        &self,
        id: String,
        sha256: String,
        contribution: String,
        arguments: Map<String, Value>,
    ) -> Result<Value, ProcessError> {
        let plugins = self.plugins.clone();
        let engines = self.engines.clone();
        let queue = self.jobs.clone();
        let owner = IdleAdmissionOwner { plugin_id: id, sha256 };
        let caller_deadline = Instant::now() + CALL_TIMEOUT;
        let (sender, result) = oneshot::channel();
        tokio::spawn(async move {
            let mut report = Some(sender);
            let started = tokio::task::spawn_blocking({
                let plugins = plugins.clone();
                let owner = owner.clone();
                let contribution = contribution.clone();
                move || start(&plugins, &owner, &contribution)
            })
            .await
            .map_err(host)
            .and_then(std::convert::identity);
            let (mut child, tree, directory, approval, gpu) = match started {
                Ok(started) => started,
                Err(error) => {
                    report_result(&mut report, Err(error));
                    return;
                }
            };

            let generation = uuid::Uuid::new_v4();
            #[cfg(all(test, target_os = "linux"))]
            let hooks = plugins.process_hooks.lock().expect("plugin test hooks").clone();
            #[cfg(all(test, target_os = "linux"))]
            let unload_hooks = hooks.clone();
            #[cfg(all(test, target_os = "linux"))]
            let call_timeout = hooks.as_ref().map_or(CALL_TIMEOUT, |hooks| hooks.call_timeout);
            #[cfg(not(all(test, target_os = "linux")))]
            let call_timeout = CALL_TIMEOUT;

            let contribution = if owner.plugin_id == "animation" && contribution == "animation_schedule" {
                "animation_schedule_parse".to_owned()
            } else {
                contribution
            };
            let deadline = caller_deadline.min(Instant::now() + call_timeout);
            let stdin = child.stdin.take().expect("plugin stdin is piped");
            let stdout = child.stdout.take().expect("plugin stdout is piped");
            let mut call = ChildCall::new(stdin, stdout, approval, owner, queue, gpu);
            let unload = move || {
                #[cfg(all(test, target_os = "linux"))]
                if let Some(hooks) = &unload_hooks {
                    (hooks.before_unload)();
                }
                engines.unload()
            };
            let response = tokio::select! {
                biased;
                result = call.run(contribution, arguments, deadline, &mut report, unload) => result,
                status = tree.wait(&mut child) => {
                    if let Some(unloading) = call.unloading.take() {
                        if let Err(error) = unloading.await {
                            tracing::error!(%error, "plugin GPU unload did not finish");
                        }
                    }
                    Err(match status {
                        Ok(status) => host(format!("plugin exited with {status} before its tool result")),
                        Err(error) => error,
                    })
                }
            };
            let outcome = match response {
                Ok(response) => call.complete(response, tree.wait(&mut child), &mut report, &plugins).await,
                Err(error) => Err(error),
            };
            if let Err(error) = &outcome {
                plugins.cleanup.lock().expect("plugin cleanup lock")
                    .insert(generation, (call.owner.plugin_id.clone(), CleanupStatus::InProgress));
                if report.is_none() && !matches!(error, ProcessError::Revoked) {
                    tracing::error!(?error, "plugin session ended after the call");
                }
                let stopped = match error {
                    ProcessError::CleanupUnproven(detail) => Err(detail.clone()),
                    _ => stop(&mut child, &tree, &mut report,
                        #[cfg(all(test, target_os = "linux"))] hooks.as_deref()).await,
                };
                if let Err(detail) = stopped {
                    tracing::error!(%detail, "plugin cleanup cannot be confirmed by this host");
                    plugins.cleanup.lock().expect("plugin cleanup lock").insert(
                        generation, (call.owner.plugin_id.clone(), CleanupStatus::Unproven(detail.clone())),
                    );
                    report_result(&mut report, Err(ProcessError::CleanupUnproven(detail)));
                    // Without a cleanup proof, neither this reservation nor an issued lease can be released.
                    std::future::pending::<()>().await;
                }
            }
            drop(call.stdin.take());
            // Only confirmed exit or an explicit owner release can drop an issued lease.
            drop(call.lease.take());
            drop(call.reservation.take());
            let directory = directory.keep();
            loop {
                match std::fs::remove_dir_all(&directory) {
                    Ok(()) => break,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                    Err(error) => {
                        plugins.cleanup.lock().expect("plugin cleanup lock")
                            .insert(generation, (call.owner.plugin_id.clone(), CleanupStatus::InProgress));
                        tracing::error!(%error, "plugin directory cleanup will be retried");
                        report_result(&mut report, Err(ProcessError::Cleanup(error.to_string())));
                    }
                }
                sleep(CLEANUP_RETRY).await;
            }
            plugins.cleanup.lock().expect("plugin cleanup lock").remove(&generation);

            let _approvals = plugins.approvals.lock().expect("plugin approval lock");
            if call.approval.has_changed().is_err() {
                report_result(&mut report, Err(ProcessError::Revoked));
            } else if let Err(error) = outcome {
                report_result(&mut report, Err(error));
            }
        });
        tokio::time::timeout_at(caller_deadline, result).await
            .map_err(|_| ProcessError::Timeout)?.map_err(host)?
    }
}

fn start(
    plugins: &PluginService,
    owner: &IdleAdmissionOwner,
    contribution: &str,
) -> Result<(Child, Tree, tempfile::TempDir, watch::Receiver<()>, bool), ProcessError> {
    let mut approvals = plugins.approvals.lock().expect("plugin approval lock");
    {
        let cleanup = plugins.cleanup.lock().expect("plugin cleanup lock");
        let mut in_progress = false;
        for (_, status) in cleanup.values().filter(|(id, _)| id == &owner.plugin_id) {
            match status {
                CleanupStatus::InProgress => in_progress = true,
                CleanupStatus::Unproven(detail) => return Err(ProcessError::CleanupUnproven(detail.clone())),
            }
        }
        if in_progress {
            return Err(ProcessError::Cleanup("a previous plugin process is still being cleaned up".into()));
        }
    }
    let platform = Platform::executable_target().ok_or(ProcessError::UnsupportedPlatform)?;
    let (manifest, executable) = plugins
        .approved_package(&owner.plugin_id, &owner.sha256, contribution, platform)
        .map_err(ProcessError::Contribution)?;
    let gpu = manifest.permissions.gpu;
    if manifest.requires_gpu && !gpu {
        return Err(ProcessError::GpuNotApproved);
    }
    if gpu && !cfg!(any(windows, target_os = "linux")) {
        return Err(ProcessError::CleanupUnsupported);
    }

    let entrypoint = manifest.entrypoint;
    let directory = tempfile::tempdir().map_err(host)?;
    let working_directory = std::fs::canonicalize(directory.path()).map_err(host)?;
    let path = working_directory.join(executable_name(platform, &entrypoint.command));
    crate::platform::fs::write_atomic(&path, &executable).map_err(host)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).map_err(host)?;
    }
    let mut command = Command::new(path);
    command.args(entrypoint.args)
        .current_dir(working_directory)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let (child, tree) = Tree::spawn(command)?;
    let (grant, approval) = watch::channel(());
    approvals.retain(|(_, grant)| !grant.is_closed());
    approvals.push((owner.plugin_id.clone(), grant));
    Ok((child, tree, directory, approval, gpu))
}

fn executable_name(platform: Platform, command: &str) -> String {
    if platform == Platform::WindowsX86_64
        && Path::new(command).extension().is_none_or(|ext| !ext.eq_ignore_ascii_case("exe"))
    {
        return format!("{command}.exe");
    }
    command.to_owned()
}

struct ChildCall<R, W> {
    stdin: Option<W>,
    stdout: BufReader<R>,
    approval: watch::Receiver<()>,
    owner: IdleAdmissionOwner,
    queue: JobQueue,
    gpu: bool,
    lease: Option<IdleAdmissionHold>,
    reservation: Option<IdleAdmissionReservation>,
    unloading: Option<tokio::task::JoinHandle<Result<bool, Busy>>>,
}

impl<R: AsyncRead + Unpin, W: AsyncWrite + Unpin> ChildCall<R, W> {
    fn new(
        stdin: W,
        stdout: R,
        approval: watch::Receiver<()>,
        owner: IdleAdmissionOwner,
        queue: JobQueue,
        gpu: bool,
    ) -> Self {
        Self {
            stdin: Some(stdin), stdout: BufReader::new(stdout), approval, owner, queue, gpu,
            lease: None, reservation: None, unloading: None,
        }
    }

    async fn run(
        &mut self,
        contribution: String,
        arguments: Map<String, Value>,
        deadline: Instant,
        report: &mut Report,
        unload: impl FnOnce() -> Result<bool, Busy> + Clone + Send + 'static,
    ) -> Result<Result<Value, ProcessError>, ProcessError> {
        let init = self.exchange(1, "initialize", json!({
            "protocolVersion": MCP_VERSION, "capabilities": {},
            "clientInfo": {"name": "art-studio", "version": env!("CARGO_PKG_VERSION")},
        }), deadline, report, None::<fn() -> Result<bool, Busy>>).await?;
        if init["protocolVersion"] != MCP_VERSION
            || !init["capabilities"]["tools"].is_object()
            || !init["serverInfo"]["name"].is_string()
            || !init["serverInfo"]["version"].is_string()
        {
            return Err(ProcessError::Protocol);
        }
        self.write(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            Some(deadline), report).await?;

        let mut id = 2;
        let mut params = json!({});
        let mut seen_cursors = std::collections::BTreeSet::new();
        loop {
            let tools = self.exchange(id, "tools/list", params, deadline, report,
                None::<fn() -> Result<bool, Busy>>).await?;
            let advertised = tools["tools"].as_array().ok_or(ProcessError::Protocol)?;
            if advertised.iter().any(|tool| tool["name"].as_str() == Some(contribution.as_str())) {
                break;
            }
            let cursor = tools["nextCursor"].as_str().filter(|cursor| !cursor.is_empty())
                .ok_or(ProcessError::Protocol)?;
            if seen_cursors.len() >= 32 || !seen_cursors.insert(cursor.to_owned()) {
                return Err(ProcessError::Protocol);
            }
            params = json!({"cursor": cursor});
            id += 1;
        }

        let preview = super::preview_check::Expected::from_call(&self.owner.plugin_id, &contribution, &arguments)?;
        let result = self.exchange(id + 1, "tools/call", json!({
            "name": contribution, "arguments": arguments,
        }), deadline, report, Some(unload)).await;
        match result {
            Ok(result) => match result.get("isError") {
                Some(Value::Bool(true)) => Ok(Err(ProcessError::Child(result))),
                None | Some(Value::Bool(false)) if result["content"].is_array() => {
                    if let Some(expected) = preview {
                        expected.validate(&result)?;
                    }
                    Ok(Ok(result))
                },
                _ => Err(ProcessError::Protocol),
            },
            Err(error @ ProcessError::Child(_)) => Ok(Err(error)),
            // An owner that explicitly released after a caller timeout can still exit normally.
            Err(error @ ProcessError::Timeout) if report.is_none() && self.reservation.is_none() => {
                Ok(Err(error))
            }
            Err(error) => Err(error),
        }
    }

    async fn complete(
        &mut self,
        response: Result<Value, ProcessError>,
        exit: impl Future<Output = Result<ExitStatus, ProcessError>>,
        report: &mut Report,
        plugins: &PluginService,
    ) -> Result<(), ProcessError> {
        {
            let _approvals = plugins.approvals.lock().expect("plugin approval lock");
            if self.approval.has_changed().is_err() {
                return Err(ProcessError::Revoked);
            }
            report_result(report, response);
        }
        self.finish(exit).await
    }

    async fn finish(&mut self, exit: impl Future<Output = Result<ExitStatus, ProcessError>>) -> Result<(), ProcessError> {
        let mut report = None;
        tokio::pin!(exit);
        let released = async {
            while self.lease.is_some() {
                let Some(frame) = self.read(None, &mut report).await? else {
                    return Ok(());
                };
                if !frame.contains_key("method") {
                    return Err(ProcessError::Protocol);
                }
                self.answer(frame, true, None::<fn() -> Result<bool, Busy>>, None, &mut report).await?;
            }
            Ok::<(), ProcessError>(())
        };
        let status = tokio::select! {
            biased;
            result = released => {
                result?;
                drop(self.stdin.take());
                let deadline = self.lease.is_none().then(|| Instant::now() + CALL_TIMEOUT);
                active_io(&mut self.approval, deadline, self.lease.is_some(), &mut report, exit).await?
            }
            result = &mut exit => result?,
        };
        if !status.success() {
            return Err(host(format!("plugin exited with {status}")));
        }
        Ok(())
    }

    async fn exchange(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        deadline: Instant,
        report: &mut Report,
        unload: Option<impl FnOnce() -> Result<bool, Busy> + Clone + Send + 'static>,
    ) -> Result<Value, ProcessError> {
        self.write(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}),
            Some(deadline), report).await?;
        loop {
            let mut value = self.read(Some(deadline), report).await?.ok_or(ProcessError::Protocol)?;
            if !value.contains_key("method") {
                if value.len() != 3 || value.get("id").and_then(Value::as_u64) != Some(id) {
                    return Err(ProcessError::Protocol);
                }
                return match (value.remove("result"), value.remove("error")) {
                    (Some(value), None) => Ok(value),
                    (None, Some(error)) if error["code"].is_i64() && error["message"].is_string() =>
                        Err(ProcessError::Child(error)),
                    _ => Err(ProcessError::Protocol),
                };
            }
            self.answer(value, unload.is_some(), unload.clone(), Some(deadline), report).await?;
            if report.is_none() && self.lease.is_none() {
                return Err(ProcessError::Timeout);
            }
        }
    }

    async fn read(&mut self, deadline: Option<Instant>, report: &mut Report)
        -> Result<Option<Map<String, Value>>, ProcessError>
    {
        let mut frame = Vec::new();
        let mut limited = (&mut self.stdout).take(FRAME_LIMIT as u64 + 1);
        active_io(&mut self.approval, deadline, self.lease.is_some(), report,
            limited.read_until(b'\n', &mut frame)).await?;
        if frame.is_empty() {
            return Ok(None);
        }
        if frame.len() > FRAME_LIMIT || frame.last() != Some(&b'\n') {
            return Err(ProcessError::Protocol);
        }
        let value: Map<String, Value> =
            serde_json::from_slice(&frame).map_err(|_| ProcessError::Protocol)?;
        if value.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return Err(ProcessError::Protocol);
        }
        Ok(Some(value))
    }

    async fn answer(
        &mut self,
        value: Map<String, Value>,
        can_release: bool,
        unload: Option<impl FnOnce() -> Result<bool, Busy> + Send + 'static>,
        mut deadline: Option<Instant>,
        report: &mut Report,
    ) -> Result<(), ProcessError> {
        let method = value["method"].as_str().ok_or(ProcessError::Protocol)?;
        let Some(id) = value.get("id") else {
            return if method.starts_with("notifications/") { Ok(()) } else { Err(ProcessError::Protocol) };
        };
        if !(id.is_number() || id.is_string()) {
            return Err(ProcessError::Protocol);
        }
        let mut response = json!({"jsonrpc": "2.0", "id": id});
        if matches!(method, "gpu.acquire" | "gpu.release") && value.len() != 3 {
            response["error"] = json!({"code": -32602, "message": "Invalid params"});
        } else {
            let result = match (method, unload) {
                ("ping", _) => Ok(()),
                ("gpu.acquire", Some(_)) if !self.gpu => Err(ProcessError::GpuNotApproved),
                ("gpu.acquire", Some(_)) if self.lease.is_some() => Err(ProcessError::AlreadyLeased),
                ("gpu.acquire", Some(unload)) => {
                    let deadline = deadline.expect("GPU acquisition has a call deadline");
                    self.acquire(unload, sleep_until(deadline), report).await?
                }
                ("gpu.release", _) if can_release => {
                    let released = self.lease.take().map(drop).ok_or(ProcessError::NotOwner);
                    if released.is_ok() {
                        deadline = Some(Instant::now() + CALL_TIMEOUT);
                    }
                    released
                }
                _ => {
                    response["error"] = json!({"code": -32601, "message": "Method not found"});
                    return self.write(response, deadline, report).await;
                }
            };
            match result {
                Ok(()) => response["result"] = json!({}),
                Err(error) => response["error"] = json!({"code": -32000, "message": error.code()}),
            }
        }
        let granting = method == "gpu.acquire" && response.get("result").is_some();
        if granting && report.as_ref().is_none_or(|sender| sender.is_closed()) {
            return Err(ProcessError::Timeout);
        }
        self.write(response, deadline, report).await?;
        if granting {
            let reservation = self.reservation.take().expect("GPU grant has a queue reservation");
            self.lease = Some(reservation.grant());
        }
        Ok(())
    }

    async fn acquire(
        &mut self,
        unload: impl FnOnce() -> Result<bool, Busy> + Send + 'static,
        elapsed: impl Future<Output = ()>,
        report: &mut Report,
    ) -> Result<Result<(), ProcessError>, ProcessError> {
        if self.approval.has_changed().is_err() {
            return Err(ProcessError::Revoked);
        }
        tokio::pin!(elapsed);
        let hold = tokio::select! {
            biased;
            _ = &mut elapsed => return Err(ProcessError::Timeout),
            result = self.queue.try_hold_idle(self.owner.clone()) => match result {
                Ok(hold) => hold,
                Err(IdleHoldError::Running) => return Ok(Err(ProcessError::QueueBusy)),
                Err(IdleHoldError::AlreadyHeld) => return Ok(Err(ProcessError::AlreadyLeased)),
            },
        };
        self.reservation = Some(hold);
        let unloading = self.unloading.insert(tokio::task::spawn_blocking(unload));
        let mut timed_out = false;
        let unloaded = tokio::select! {
            biased;
            _ = &mut elapsed => {
                timed_out = true;
                report_result(report, Err(ProcessError::Timeout));
                unloading.await
            },
            unloaded = &mut *unloading => unloaded,
        };
        self.unloading = None;
        let unloaded = unloaded.map_err(host)?;
        if timed_out {
            return Err(ProcessError::Timeout);
        }
        if self.approval.has_changed().is_err() {
            return Err(ProcessError::Revoked);
        }
        if unloaded.is_err() {
            drop(self.reservation.take());
            return Ok(Err(ProcessError::EngineBusy));
        }
        Ok(Ok(()))
    }

    async fn write(&mut self, value: Value, deadline: Option<Instant>, report: &mut Report)
        -> Result<(), ProcessError>
    {
        let mut frame = value.to_string().into_bytes();
        frame.push(b'\n');
        if frame.len() > FRAME_LIMIT {
            return Err(ProcessError::Protocol);
        }
        let stdin = self.stdin.as_mut().expect("plugin stdin is open during the call");
        let held = self.lease.is_some();
        let mut remaining = frame.as_slice();
        while !remaining.is_empty() {
            let written = active_io(&mut self.approval, deadline, held, report,
                stdin.write(remaining)).await?;
            if written == 0 {
                return Err(host(io::Error::from(io::ErrorKind::WriteZero)));
            }
            remaining = &remaining[written..];
        }
        Ok(())
    }
}

async fn stop(
    child: &mut Child,
    tree: &Tree,
    report: &mut Report,
    #[cfg(all(test, target_os = "linux"))] hooks: Option<&ProcessHooks>,
) -> Result<(), String> {
    let mut kill_requested = false;
    #[cfg(all(test, target_os = "linux"))]
    let mut gated = false;
    loop {
        if !kill_requested {
            #[cfg(all(test, target_os = "linux"))]
            let kill = if hooks.is_some_and(|hooks| hooks.fail_first_kill.swap(false, std::sync::atomic::Ordering::SeqCst)) {
                Err(io::Error::other("fixture refused the first stop"))
            } else {
                tree.kill(child)
            };
            #[cfg(not(all(test, target_os = "linux")))]
            let kill = tree.kill(child);
            match kill {
                Ok(()) => kill_requested = true,
                Err(error) => {
                    tracing::error!(%error, "plugin stop will be retried");
                    report_result(report, Err(ProcessError::Cleanup(error.to_string())));
                }
            }
        }
        #[cfg(all(test, target_os = "linux"))]
        if let Some(hooks) = hooks.filter(|_| !gated) {
            gated = true;
            hooks.stopping.notify_one();
            hooks.finish_stop.notified().await;
        }
        if kill_requested {
            match tree.wait(child).await {
                Ok(_) => return Ok(()),
                Err(ProcessError::CleanupUnproven(detail)) => return Err(detail),
                Err(error) => {
                    tracing::error!(?error, "plugin exit confirmation will be retried");
                    report_result(report, Err(ProcessError::Cleanup(format!("{error:?}"))));
                }
            }
        }
        sleep(CLEANUP_RETRY).await;
    }
}

#[cfg(target_os = "linux")]
use linux_tree::Tree;

#[cfg(target_os = "linux")]
mod linux_tree {
    use super::{io, Child, Command, ExitStatus, ProcessError};
    use std::mem::size_of;
    use std::net::Shutdown;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::os::unix::{net::UnixStream, process::ExitStatusExt};

    const UNSUPPORTED: u8 = 1;

    pub(super) struct Tree(UnixStream);

    impl Tree {
        pub(super) fn spawn(mut command: Command) -> Result<(Child, Self), ProcessError> {
            let (host, supervisor) = UnixStream::pair()?;
            let control = unsafe { libc::fcntl(supervisor.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 3) };
            if control == -1 {
                return Err(io::Error::last_os_error().into());
            }
            let control = unsafe { OwnedFd::from_raw_fd(control) };
            // Dropping the host socket requests cleanup; killing the supervisor would orphan its children.
            command.kill_on_drop(false);
            unsafe {
                command.pre_exec(move || supervise(control.as_raw_fd()));
            }
            let tree = Self(host);
            match command.spawn() {
                Ok(child) => Ok((child, tree)),
                Err(error) => {
                    let mut marker = [0; size_of::<libc::c_int>()];
                    if matches!(tree.peek(&mut marker), Ok(1)) && marker[0] == UNSUPPORTED {
                        tracing::warn!(%error, "plugin supervisor capability check failed");
                        return Err(ProcessError::CleanupUnsupported);
                    }
                    Err(error.into())
                }
            }
        }

        pub(super) fn kill(&self, _: &mut Child) -> io::Result<()> {
            match self.0.shutdown(Shutdown::Write) {
                Err(error) if error.raw_os_error() == Some(libc::ENOTCONN) => Ok(()),
                result => result,
            }
        }

        pub(super) async fn wait(&self, child: &mut Child) -> Result<ExitStatus, ProcessError> {
            let supervisor = match child.wait().await {
                Err(error) if error.raw_os_error() == Some(libc::ECHILD) => {
                    return Err(ProcessError::CleanupUnproven(error.to_string()));
                }
                result => result?,
            };
            if !supervisor.success() {
                return Err(ProcessError::CleanupUnproven(format!(
                    "plugin supervisor exited with {supervisor} without proving cleanup"
                )));
            }
            let mut status = [0u8; size_of::<libc::c_int>()];
            // The same proof can be read on more than one wait, including after a cancelled waiter.
            match self.peek(&mut status) {
                Ok(length) if length == status.len() => {
                    Ok(ExitStatus::from_raw(libc::c_int::from_ne_bytes(status)))
                }
                Ok(_) => Err(ProcessError::CleanupUnproven(
                    "plugin supervisor did not return the leader's wait status".into(),
                )),
                Err(error) => Err(ProcessError::CleanupUnproven(error.to_string())),
            }
        }

        fn peek(&self, bytes: &mut [u8]) -> io::Result<usize> {
            loop {
                let length = unsafe {
                    libc::recv(self.0.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len(),
                        libc::MSG_PEEK | libc::MSG_DONTWAIT)
                };
                if length >= 0 {
                    return Ok(length as usize);
                }
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error);
                }
            }
        }
    }

    fn supervisor_children() -> io::Result<OwnedFd> {
        let thread = unsafe {
            open_fd(libc::open(c"/proc/thread-self".as_ptr(), libc::O_DIRECTORY | libc::O_CLOEXEC))?
        };
        let mut filesystem: libc::statfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstatfs(thread.as_raw_fd(), &mut filesystem) } == -1 {
            return Err(io::Error::last_os_error());
        }
        if filesystem.f_type != libc::PROC_SUPER_MAGIC {
            return Err(io::Error::from_raw_os_error(libc::EOPNOTSUPP));
        }
        let status = unsafe {
            open_fd(libc::openat(thread.as_raw_fd(), c"status".as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC))?
        };
        let tid = unsafe { libc::syscall(libc::SYS_gettid) } as libc::pid_t;
        verify_pid_namespace(status.as_raw_fd(), tid)?;
        let children = unsafe {
            open_fd(libc::openat(thread.as_raw_fd(), c"children".as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC))?
        };
        let mut byte = 0u8;
        if read_proc(children.as_raw_fd(), std::slice::from_mut(&mut byte))? != 0 {
            return Err(io::Error::from_raw_os_error(libc::EOPNOTSUPP));
        }
        unsafe {
            if libc::lseek(children.as_raw_fd(), 0, libc::SEEK_SET) == -1 {
                return Err(io::Error::last_os_error());
            }
            let mut child_status: libc::siginfo_t = std::mem::zeroed();
            loop {
                if libc::waitid(libc::P_PID, tid as libc::id_t, &mut child_status,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) == 0
                {
                    return Err(io::Error::from_raw_os_error(libc::EOPNOTSUPP));
                }
                let error = io::Error::last_os_error();
                match error.raw_os_error() {
                    Some(libc::ECHILD) => break,
                    Some(libc::EINTR) => continue,
                    _ => return Err(error),
                }
            }
            if libc::syscall(libc::SYS_close_range, u32::MAX, u32::MAX, 0u32) == -1
                || libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1usize, 0usize, 0usize, 0usize) == -1
                || libc::setsid() == -1
            {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(children)
    }

    unsafe fn open_fd(fd: RawFd) -> io::Result<OwnedFd> {
        if fd == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    fn read_proc(fd: RawFd, bytes: &mut [u8]) -> io::Result<usize> {
        loop {
            let read = unsafe { libc::read(fd, bytes.as_mut_ptr().cast(), bytes.len()) };
            if read >= 0 {
                return Ok(read as usize);
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }

    fn verify_pid_namespace(status: RawFd, tid: libc::pid_t) -> io::Result<()> {
        let mut bytes = [0u8; 1024];
        let mut prefix = [0u8; 512];
        let mut length = 0;
        loop {
            let read = read_proc(status, &mut bytes)?;
            if read == 0 {
                return Err(io::Error::from_raw_os_error(libc::EOPNOTSUPP));
            }
            for &byte in &bytes[..read] {
                if byte == b'\n' {
                    if let Some(ids) = prefix[..length].strip_prefix(b"NSpid:") {
                        if length == prefix.len() {
                            return Err(io::Error::from_raw_os_error(libc::EOPNOTSUPP));
                        }
                        return check_namespace_ids(ids, tid);
                    }
                    length = 0;
                } else if length < prefix.len() {
                    prefix[length] = byte;
                    length += 1;
                }
            }
        }
    }

    fn check_namespace_ids(ids: &[u8], tid: libc::pid_t) -> io::Result<()> {
        let mut ids = ids.split(|byte| byte.is_ascii_whitespace()).filter(|id| !id.is_empty());
        let first = ids.next().and_then(|id| std::str::from_utf8(id).ok())
            .and_then(|id| id.parse::<libc::pid_t>().ok());
        // NSpid starts in the procfs mount's namespace and includes every nested namespace.
        if tid > 0 && first == Some(tid) && ids.next().is_none() {
            return Ok(());
        }
        Err(io::Error::from_raw_os_error(libc::EOPNOTSUPP))
    }

    #[cfg(test)]
    #[test]
    fn pid_namespace_evidence_rejects_even_equal_ids_at_two_levels() {
        assert!(check_namespace_ids(b"\t42", 42).is_ok());
        for ids in [b"\t42\t42".as_slice(), b"\t6042\t42", b"\t6042", b""] {
            assert_eq!(check_namespace_ids(ids, 42).unwrap_err().raw_os_error(), Some(libc::EOPNOTSUPP));
        }
    }

    // Before exec the child can only use async-signal-safe operations. Only the leader returns
    // to Command's exec path; the subreaper closes the inherited exec-error pipe and never returns.
    fn supervise(control: RawFd) -> io::Result<()> {
        let children = match supervisor_children() {
            Ok(children) => children,
            Err(error) => {
                send_frame(control, &[UNSUPPORTED])?;
                return Err(error);
            }
        };
        unsafe {
            let mut action: libc::sigaction = std::mem::zeroed();
            action.sa_sigaction = libc::SIG_DFL;
            if libc::sigemptyset(&mut action.sa_mask) == -1
                || libc::sigaction(libc::SIGCHLD, &action, std::ptr::null_mut()) == -1
            {
                return Err(io::Error::last_os_error());
            }
            let mut ready = [0; 2];
            if libc::pipe2(ready.as_mut_ptr(), libc::O_CLOEXEC) == -1 {
                return Err(io::Error::last_os_error());
            }
            // Fork semantics without invoking inherited pthread_atfork handlers in a pre-exec child.
            let leader = libc::syscall(libc::SYS_clone, libc::SIGCHLD as libc::c_ulong,
                0usize, 0usize, 0usize, 0usize) as libc::pid_t;
            if leader == -1 {
                return Err(io::Error::last_os_error());
            }
            if leader == 0 {
                libc::close(ready[1]);
                wait_for_supervisor(ready[0])?;
                libc::close(ready[0]);
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                return Ok(());
            }
            if libc::dup2(control, 0) == -1 || libc::dup2(children.as_raw_fd(), 1) == -1
                || libc::dup2(ready[1], 2) == -1
                || libc::syscall(libc::SYS_close_range, 3u32, u32::MAX, 0u32) == -1
            {
                libc::_exit(1);
            }
            let start = 1u8;
            if libc::write(2, (&raw const start).cast(), 1) != 1 {
                libc::_exit(1);
            }
            libc::close(2);
            let drained = wait_for_leader(leader).and_then(|status| {
                drain_children()?;
                Ok(status.to_ne_bytes())
            });
            if let Ok(status) = drained {
                if send_frame(0, &status).is_ok() {
                    libc::_exit(0);
                }
            }
            libc::_exit(1);
        }
    }

    fn send_frame(socket: RawFd, mut frame: &[u8]) -> io::Result<()> {
        while !frame.is_empty() {
            let written = unsafe { libc::send(socket, frame.as_ptr().cast(), frame.len(), libc::MSG_NOSIGNAL) };
            if written > 0 {
                frame = &frame[written as usize..];
            } else if written == 0 {
                return Err(io::Error::from_raw_os_error(libc::EIO));
            } else {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    fn wait_for_supervisor(ready: RawFd) -> io::Result<()> {
        let mut start = 0u8;
        loop {
            match unsafe { libc::read(ready, (&raw mut start).cast(), 1) } {
                1 => return Ok(()),
                0 => return Err(io::Error::from_raw_os_error(libc::EIO)),
                _ => {
                    let error = io::Error::last_os_error();
                    if error.kind() != io::ErrorKind::Interrupted {
                        return Err(error);
                    }
                }
            }
        }
    }

    fn wait_for_leader(leader: libc::pid_t) -> io::Result<libc::c_int> {
        let mut status = 0;
        let mut options = libc::WNOHANG;
        let mut control = libc::pollfd { fd: 0, events: libc::POLLIN, revents: 0 };
        loop {
            match unsafe { libc::waitpid(leader, &mut status, options) } {
                pid if pid == leader => return Ok(status),
                -1 => {
                    let error = io::Error::last_os_error();
                    if error.kind() == io::ErrorKind::Interrupted {
                        continue;
                    }
                    return Err(error);
                }
                _ => {}
            }
            let ready = unsafe { libc::poll(&mut control, 1, 25) };
            if ready == -1 {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error);
                }
            } else if ready > 0 {
                kill_child(leader)?;
                options = 0;
            }
        }
    }

    fn drain_children() -> io::Result<()> {
        loop {
            let mut status = 0;
            match unsafe { libc::waitpid(-1, &mut status, libc::WNOHANG) } {
                -1 => {
                    let error = io::Error::last_os_error();
                    match error.raw_os_error() {
                        // Linux reparents orphans to the subreaper before making their parent waitable.
                        Some(libc::ECHILD) => return Ok(()),
                        Some(libc::EINTR) => continue,
                        _ => return Err(error),
                    }
                }
                0 => {
                    signal_children()?;
                    if unsafe { libc::poll(std::ptr::null_mut(), 0, 25) } == -1 {
                        let error = io::Error::last_os_error();
                        if error.kind() != io::ErrorKind::Interrupted {
                            return Err(error);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn signal_children() -> io::Result<()> {
        if unsafe { libc::lseek(1, 0, libc::SEEK_SET) } == -1 {
            return Err(io::Error::last_os_error());
        }
        let mut bytes = [0u8; 4096];
        let mut pid: libc::pid_t = 0;
        loop {
            let count = read_proc(1, &mut bytes)?;
            if count == 0 {
                return if pid == 0 { Ok(()) } else { Err(io::Error::from_raw_os_error(libc::EIO)) };
            }
            for &byte in &bytes[..count] {
                if byte.is_ascii_digit() {
                    pid = pid.checked_mul(10)
                        .and_then(|value| value.checked_add(libc::pid_t::from(byte - b'0')))
                        .ok_or_else(|| io::Error::from_raw_os_error(libc::EIO))?;
                } else if byte.is_ascii_whitespace() && pid > 0 {
                    stop_live_child(pid)?;
                    pid = 0;
                } else {
                    return Err(io::Error::from_raw_os_error(libc::EIO));
                }
            }
        }
    }

    fn stop_live_child(pid: libc::pid_t) -> io::Result<()> {
        // Confirm child ownership in the caller's PID namespace. WNOWAIT pins even an exit
        // that races the signal, and a zombie needs no signal or external reaper.
        let mut status: libc::siginfo_t = unsafe { std::mem::zeroed() };
        loop {
            let result = unsafe {
                libc::waitid(libc::P_PID, pid as libc::id_t, &mut status,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT)
            };
            if result == 0 {
                return if unsafe { status.si_pid() } == 0 { kill_child(pid) } else { Ok(()) };
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }

    fn kill_child(pid: libc::pid_t) -> io::Result<()> {
        if unsafe { libc::kill(pid, libc::SIGKILL) } == -1 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
        Ok(())
    }
}

#[cfg(all(unix, not(target_os = "linux")))]
struct Tree {
    // This path only runs non-GPU calls; a group signal does not prove descendant exit.
    group: libc::pid_t,
}

#[cfg(all(unix, not(target_os = "linux")))]
impl Tree {
    fn spawn(mut command: Command) -> io::Result<(Child, Self)> {
        // A fresh session prevents processes outside this invocation from joining its group.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let child = command.spawn()?;
        let group = child.id().expect("new plugin has a process ID") as libc::pid_t;
        Ok((child, Self { group }))
    }

    fn kill(&self, child: &mut Child) -> io::Result<()> {
        // Never send a signal after reaping the leader that pins this numeric group ID.
        if child.id().is_some() && unsafe { libc::killpg(self.group, libc::SIGKILL) } != 0 {
            let error = io::Error::last_os_error();
            // XNU returns EPERM from killpg when only a zombie session leader remains in the group.
            if error.raw_os_error() != Some(libc::ESRCH)
                && !(cfg!(target_os = "macos") && error.raw_os_error() == Some(libc::EPERM))
            {
                return Err(error);
            }
        }
        Ok(())
    }

    async fn wait(&self, child: &mut Child) -> Result<ExitStatus, ProcessError> {
        if let Some(id) = child.id() {
            use tokio::signal::unix::{signal, SignalKind};
            let mut exited = signal(SignalKind::child())?;
            // Keep the leader unreaped until the signal has targeted this generation's group.
            loop {
                let done = {
                    let mut status: libc::siginfo_t = unsafe { std::mem::zeroed() };
                    let result = unsafe {
                        libc::waitid(libc::P_PID, id as libc::id_t, &mut status,
                            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT)
                    };
                    if result != 0 {
                        let error = io::Error::last_os_error();
                        if error.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        return Err(error.into());
                    }
                    unsafe { status.si_pid() != 0 }
                };
                if done {
                    break;
                }
                if exited.recv().await.is_none() {
                    return Err(host("plugin exit notifications stopped"));
                }
            }
            self.kill(child)?;
        }
        Ok(child.wait().await?)
    }
}

#[cfg(windows)]
use windows_tree::Tree;

#[cfg(windows)]
mod windows_tree {
    use super::*;
    use std::mem::{size_of, zeroed};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenThread, ResumeThread, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME,
    };

    pub(super) struct Tree(OwnedHandle);

    impl Tree {
        pub(super) fn spawn(mut command: Command) -> io::Result<(Child, Self)> {
            let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let tree = Self(unsafe { OwnedHandle::from_raw_handle(job) });
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            check(unsafe {
                SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(), size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32)
            })?;
            let child = command.creation_flags(CREATE_SUSPENDED).spawn()?;
            let process = child.raw_handle().expect("suspended plugin has a process handle");
            // A plugin must not start descendants before its per-invocation job owns it.
            check(unsafe { AssignProcessToJobObject(job, process) })?;
            resume_main_thread(child.id().expect("suspended plugin has a process ID"))?;
            Ok((child, tree))
        }

        pub(super) fn kill(&self, _: &mut Child) -> io::Result<()> {
            check(unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) })
        }

        pub(super) async fn wait(&self, child: &mut Child) -> Result<ExitStatus, ProcessError> {
            let status = child.wait().await?;
            if !self.is_empty()? {
                self.kill(child)?;
                while !self.is_empty()? {
                    sleep(Duration::from_millis(25)).await;
                }
            }
            Ok(status)
        }

        fn is_empty(&self) -> io::Result<bool> {
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
            check(unsafe {
                QueryInformationJobObject(self.0.as_raw_handle(), JobObjectBasicAccountingInformation,
                    (&raw mut info).cast(), size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                    std::ptr::null_mut())
            })?;
            Ok(info.ActiveProcesses == 0)
        }
    }

    fn check(result: i32) -> io::Result<()> {
        if result == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    #[repr(C)]
    struct ThreadEntry {
        size: u32,
        usage: u32,
        id: u32,
        owner: u32,
        base_priority: i32,
        delta_priority: i32,
        flags: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, process: u32) -> HANDLE;
        fn Thread32First(snapshot: HANDLE, entry: *mut ThreadEntry) -> i32;
        fn Thread32Next(snapshot: HANDLE, entry: *mut ThreadEntry) -> i32;
    }

    fn resume_main_thread(process: u32) -> io::Result<()> {
        const SNAPSHOT_THREADS: u32 = 0x00000004;
        let snapshot = unsafe { CreateToolhelp32Snapshot(SNAPSHOT_THREADS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
        let mut entry: ThreadEntry = unsafe { zeroed() };
        entry.size = size_of::<ThreadEntry>() as u32;
        check(unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) })?;
        while entry.owner != process {
            entry.size = size_of::<ThreadEntry>() as u32;
            check(unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) })?;
        }
        let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.id) };
        if thread.is_null() {
            return Err(io::Error::last_os_error());
        }
        let thread = unsafe { OwnedHandle::from_raw_handle(thread) };
        if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

async fn active_io<T, E: Into<ProcessError>>(
    approval: &mut watch::Receiver<()>,
    deadline: Option<Instant>,
    held: bool,
    report: &mut Report,
    work: impl Future<Output = Result<T, E>>,
) -> Result<T, ProcessError> {
    let timer = async {
        match deadline {
            Some(deadline) => {
                let sleep = sleep_until(deadline);
                tokio::pin!(sleep);
                std::future::poll_fn(|cx| {
                    if Instant::now() >= deadline {
                        std::task::Poll::Ready(())
                    } else {
                        sleep.as_mut().poll(cx)
                    }
                }).await
            }
            None => std::future::pending().await,
        }
    };
    tokio::pin!(work, timer);
    let mut timed_out = false;
    loop {
        tokio::select! {
            biased;
            _ = approval.changed() => return Err(ProcessError::Revoked),
            _ = &mut timer, if !timed_out => {
                if !held {
                    return Err(ProcessError::Timeout);
                }
                report_result(report, Err(ProcessError::Timeout));
                timed_out = true;
            }
            result = &mut work => return result.map_err(Into::into),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    #[cfg(target_os = "linux")]
    use std::sync::Arc;

    use axum::{
        body::{to_bytes, Body},
        http::{header, Method, Request, StatusCode},
        Router,
    };
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use sha2::{Digest, Sha256};
    use tokio::io::{duplex, split, DuplexStream, ReadHalf, WriteHalf};
    #[cfg(target_os = "linux")]
    use tokio::sync::Notify;
    use tokio::time::timeout;
    use tower::ServiceExt;

    use super::*;
    use crate::jobs::{JobKind, JobMeta};
    use crate::AppState;

    const MANIFEST: &str = include_str!("../../../art-plugin-animation/plugin.json");
    const OWNER: &str = r#"
printf '%s\n' '{"jsonrpc":"2.0","id":"lease","method":"gpu.acquire"}'
IFS= read -r grant || exit 1
case "$grant" in *'"id":"lease"'*'"result":{}'*) ;; *) exit 1;; esac
: > "$1"
if [ -n "$3" ]; then
  while [ ! -f "$3" ]; do /bin/sleep 0.01; done
  printf '%s\n' '{"jsonrpc":"2.0","id":"release","method":"gpu.release"}'
  IFS= read -r released || exit 1
  case "$released" in *'"id":"release"'*'"result":{}'*) ;; *) exit 1;; esac
  : > "$4"
fi
while [ ! -f "$2" ]; do /bin/sleep 0.01; done
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"content":[],"structuredContent":{"granted":true}}}'
"#;
    const FOREIGN: &str = r#"
printf '%s\n' '{"jsonrpc":"2.0","id":"release","method":"gpu.release"}'
IFS= read -r release || exit 1
printf '%s\n' '{"jsonrpc":"2.0","id":"acquire","method":"gpu.acquire"}'
IFS= read -r acquire || exit 1
case "$release" in *plugins_gpu_not_owner*) ;; *) exit 1;; esac
case "$acquire" in *plugins_gpu_already_leased*|*plugins_queue_busy*) ;; *) exit 1;; esac
printf '{"jsonrpc":"2.0","id":3,"result":{"content":[],"structuredContent":{"acquire":%s}}}\n' "$acquire"
"#;
    const HANDSHAKE: &str = r#"#!/bin/sh
IFS= read -r initialize || exit 1
case "$initialize" in *'"id":1'*'"method":"initialize"'*) ;; *) exit 1;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}}}'
IFS= read -r initialized || exit 1
case "$initialized" in *'"method":"notifications/initialized"'*) ;; *) exit 1;; esac
IFS= read -r list || exit 1
case "$list" in *'"id":2'*'"method":"tools/list"'*) ;; *) exit 1;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"animation_schedule_parse","inputSchema":{"type":"object"}}]}}'
IFS= read -r call || exit 1
case "$call" in *'"id":3'*'"method":"tools/call"'*'"name":"animation_schedule_parse"'*) ;; *) exit 1;; esac
"#;

    async fn request(api: &Router, method: Method, path: &str, body: Value, expected: StatusCode) -> Value {
        let response = api.clone().oneshot(Request::builder()
            .method(method).uri(path)
            .header(header::HOST, "127.0.0.1")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        assert_eq!(status, expected, "{path}: {}", String::from_utf8_lossy(&bytes));
        serde_json::from_slice(&bytes).unwrap()
    }

    async fn post(api: &Router, path: &str, body: Value) -> Value {
        request(api, Method::POST, path, body, StatusCode::OK).await
    }

    async fn mcp(api: &Router, name: &str, arguments: Value) -> Value {
        post(api, "/mcp", json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": name, "arguments": arguments}})).await
    }

    #[cfg(target_os = "linux")]
    fn invoke_args(id: &str, sha256: &str) -> Value {
        json!({"id": id, "expected_sha256": sha256, "contribution": "animation_schedule_parse", "arguments": {}})
    }

    fn index_entry(id: &str, version: &str, executable: &str, args: Value) -> Value {
        let mut manifest: Value = serde_json::from_str(MANIFEST).unwrap();
        manifest["id"] = json!(id);
        manifest["version"] = json!(version);
        manifest["requires_gpu"] = json!(true);
        manifest["permissions"]["gpu"] = json!(true);
        #[cfg(unix)]
        let platform = json!(Platform::executable_target().expect("supported test platform"));
        #[cfg(not(unix))]
        let platform = json!("windows-x86_64");
        manifest["platforms"] = json!([platform]);
        manifest["entrypoint"] = json!({"command": "fixture", "args": args});
        let executable = format!("{HANDSHAKE}{executable}");
        let digest: String = Sha256::digest(executable.as_bytes()).iter()
            .map(|byte| format!("{byte:02x}")).collect();
        json!({
            "manifest": manifest, "description": "Process fixture", "stars": 0,
            "updated_at": "fixture", "tier": "community", "releases": [{
                "platform": platform, "size": executable.len(), "sha256": digest, "asset_id": id
            }]
        })
    }

    fn signed(revision: u64, entries: Value, blocked: Value) -> Value {
        let index = json!({"schema_version": 1, "revision": revision, "entries": entries, "blocked_ids": blocked}).to_string();
        let signature = crate::families::test_signature(index.as_bytes());
        json!({"index": index, "signature": signature})
    }

    fn install_args(entry: &Value, executable: &str) -> Value {
        json!({"id": entry["manifest"]["id"], "version": entry["manifest"]["version"],
            "platform": entry["releases"][0]["platform"],
            "archive_base64": STANDARD.encode(format!("{HANDSHAKE}{executable}"))})
    }

    async fn install(api: &Router, entry: &Value, executable: &str) -> String {
        let installed = post(api, "/plugins/install", install_args(entry, executable)).await;
        let sha256 = installed["sha256"].as_str().unwrap();
        let result = mcp(api, "plugin_enable", json!({"id": entry["manifest"]["id"],
            "expected_sha256": sha256, "approved_permissions": entry["manifest"]["permissions"]})).await;
        assert_eq!(mcp_payload(&result)["enabled"], true);
        sha256.into()
    }

    fn mcp_payload(result: &Value) -> Value {
        assert!(result.get("error").is_none(), "{result}");
        assert_ne!(result["result"]["isError"], true, "{result}");
        result["result"]["structuredContent"].clone()
    }

    async fn enqueue(queue: &JobQueue) -> String {
        queue.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(true))))
            .await.unwrap()
    }

    struct Peer {
        reader: BufReader<ReadHalf<DuplexStream>>,
        writer: WriteHalf<DuplexStream>,
    }

    impl Peer {
        async fn send(&mut self, message: Value) {
            self.writer.write_all(format!("{message}\n").as_bytes()).await.unwrap();
        }

        async fn recv(&mut self) -> Value {
            let mut line = String::new();
            assert_ne!(self.reader.read_line(&mut line).await.unwrap(), 0);
            serde_json::from_str(&line).unwrap()
        }

        async fn request(&mut self, id: &str, method: &str) -> Value {
            self.send(json!({"jsonrpc":"2.0", "id":id, "method":method})).await;
            let answer = self.recv().await;
            assert_eq!(answer["id"], id);
            answer
        }
    }

    type FixtureCall = ChildCall<ReadHalf<DuplexStream>, WriteHalf<DuplexStream>>;

    fn pipe_call(queue: &JobQueue, pin: &str) -> (FixtureCall, Peer, watch::Sender<()>) {
        let (host, peer) = duplex(4096);
        let (stdout, stdin) = split(host);
        let (reader, writer) = split(peer);
        let (grant, approval) = watch::channel(());
        let owner = IdleAdmissionOwner { plugin_id: "animation".into(), sha256: pin.into() };
        (ChildCall::new(stdin, stdout, approval, owner, queue.clone(), true),
            Peer { reader: BufReader::new(reader), writer }, grant)
    }

    #[tokio::test]
    async fn signed_mcp_refresh_publishes_the_new_cache_and_revokes_every_blocked_owner() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let api = crate::build_router(state.clone());
        let first = index_entry("animation", "0.1.0", OWNER, json!([]));
        let second = index_entry("foreign", "0.1.0", FOREIGN, json!([]));
        let entries = json!([first, second]);
        post(&api, "/plugins/marketplace/refresh", signed(1, entries.clone(), json!([]))).await;
        install(&api, &first, OWNER).await;
        install(&api, &second, FOREIGN).await;
        let (first_grant, first_owner) = watch::channel(());
        let (second_grant, second_owner) = watch::channel(());
        state.plugins.approvals.lock().unwrap().extend([
            ("animation".into(), first_grant), ("foreign".into(), second_grant),
        ]);
        state.plugins.cleanup.lock().unwrap().insert(
            uuid::Uuid::new_v4(), ("animation".into(), CleanupStatus::InProgress),
        );

        let blocked = json!(["animation", "foreign"]);
        let revocation = signed(2, entries, blocked.clone());
        request(&api, Method::POST, "/plugins/marketplace/refresh",
            json!({"index": revocation["index"], "signature": "invalid"}), StatusCode::BAD_REQUEST).await;
        assert!(first_owner.has_changed().is_ok());
        assert!(second_owner.has_changed().is_ok());
        let cache = request(&api, Method::GET, "/plugins/marketplace", Value::Null, StatusCode::OK).await;
        assert_eq!(cache["revision"], 1);
        assert_eq!(cache["blocked_ids"], json!([]));

        let mut changes = crate::app::subscribe_events();
        let refreshed = mcp_payload(&mcp(&api, "plugin_marketplace_refresh", revocation).await);
        assert_eq!(refreshed["revision"], 2);
        timeout(Duration::from_secs(5), async {
            loop {
                let event: Value = serde_json::from_str(&changes.recv().await.unwrap()).unwrap();
                if event["changed"] == "plugins" {
                    break;
                }
            }
        }).await.unwrap();
        let cache = request(&api, Method::GET, "/plugins/marketplace", Value::Null, StatusCode::OK).await;
        assert_eq!(cache["revision"], 2);
        assert_eq!(cache["blocked_ids"], blocked);
        assert!(first_owner.has_changed().is_err());
        assert!(second_owner.has_changed().is_err());
        for id in ["animation", "foreign"] {
            let plugin = request(&api, Method::GET, &format!("/plugins/{id}"), Value::Null, StatusCode::OK).await;
            assert_eq!(plugin["blocked"], true);
            assert_eq!(plugin["enabled"], false);
        }
    }

    #[tokio::test]
    async fn tool_result_and_owner_release_work_in_both_orders() {
        for result_first in [true, false] {
            timeout(Duration::from_secs(10), async {
                let root = tempfile::tempdir().unwrap();
                let state = AppState::new(root.path());
                let (mut call, mut peer, _approval) = pipe_call(&state.jobs, "first-generation");
                let (send_result, mut result) = oneshot::channel();
                let (confirm_exit, exit) = oneshot::channel();
                let task = tokio::spawn({
                    let plugins = state.plugins.clone();
                    async move {
                        let mut report = Some(send_result);
                        let response = call.run("fixture".into(), Map::new(),
                            Instant::now() + CALL_TIMEOUT, &mut report, || Ok(true)).await.unwrap();
                        call.complete(response, async {
                            exit.await.map_err(host)
                        }, &mut report, &plugins).await.unwrap();
                    }
                });
                assert_eq!(peer.recv().await["method"], "initialize");
                peer.send(json!({"jsonrpc":"2.0","id":1,"result":{
                    "protocolVersion": MCP_VERSION, "capabilities":{"tools":{}},
                    "serverInfo":{"name":"fixture","version":"1"}
                }})).await;
                assert_eq!(peer.recv().await["method"], "notifications/initialized");
                assert_eq!(peer.recv().await["method"], "tools/list");
                peer.send(json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"fixture"}]}})).await;
                assert_eq!(peer.recv().await["id"], 3);
                assert_eq!(peer.request("acquire", "gpu.acquire").await["result"], json!({}));
                state.jobs.set_paused(true).await;
                let job = enqueue(&state.jobs).await;
                let answer = json!({"content":[],"structuredContent":{"ok":true}});
                let message = json!({"jsonrpc":"2.0","id":3,"result":answer});
                if result_first {
                    peer.send(message.clone()).await;
                    assert_eq!((&mut result).await.unwrap().unwrap(), answer);
                    assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], "first-generation");
                    assert_eq!(state.jobs.snapshot(&job).await.unwrap()["status"], "queued");
                    assert!(peer.request("no-reacquire", "gpu.acquire").await.get("error").is_some());
                }
                assert_eq!(peer.request("release", "gpu.release").await["result"], json!({}));
                assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
                assert_eq!(state.jobs.state().await["paused"], true);
                assert_eq!(state.jobs.snapshot(&job).await.unwrap()["status"], "queued");
                if !result_first {
                    let (mut replacement, _, _replacement_approval) = pipe_call(&state.jobs, "replacement");
                    let reservation = state.jobs.try_hold_idle(replacement.owner.clone()).await.unwrap();
                    replacement.lease = Some(reservation.grant());
                    assert_eq!(peer.request("stale", "gpu.release").await["error"]["message"], "plugins_gpu_not_owner");
                    assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], "replacement");
                    peer.send(message).await;
                    assert_eq!(result.await.unwrap().unwrap(), answer);
                    confirm_exit.send(ExitStatus::default()).unwrap();
                    task.await.unwrap();
                    assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], "replacement");
                    drop(replacement);
                } else {
                    confirm_exit.send(ExitStatus::default()).unwrap();
                    task.await.unwrap();
                }
                state.jobs.set_paused(false).await;
                assert_eq!(state.jobs.wait(&job, 5).await.unwrap()["status"], "done");
            }).await.unwrap();
        }
    }

    #[tokio::test]
    async fn deadline_during_unload_never_grants_gpu_and_keeps_the_reservation_for_cleanup() {
        timeout(Duration::from_secs(10), async {
            let root = tempfile::tempdir().unwrap();
            let state = AppState::new(root.path());
            let (mut call, _peer, _approval) = pipe_call(&state.jobs, "pending");
            let (sender, result) = oneshot::channel();
            let (unload_started, unloading) = oneshot::channel();
            let (finish_unload, unload_gate) = mpsc::channel();
            let (expire, elapsed) = oneshot::channel();
            let (cleanup_started, cleaning_up) = oneshot::channel();
            let (confirm_exit, exit) = oneshot::channel();
            let task = tokio::spawn(async move {
                let mut report = Some(sender);
                let unload = move || {
                    unload_started.send(()).unwrap();
                    unload_gate.recv().unwrap();
                    Ok(true)
                };
                let acquire = call.acquire(unload, async { elapsed.await.unwrap() }, &mut report).await;
                assert!(matches!(acquire, Err(ProcessError::Timeout)));
                assert!(call.lease.is_none());
                assert!(call.reservation.is_some());
                cleanup_started.send(()).unwrap();
                exit.await.unwrap();
                drop(call);
            });
            unloading.await.unwrap();
            let waiting = enqueue(&state.jobs).await;
            assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
            expire.send(()).unwrap();
            assert!(matches!(result.await.unwrap(), Err(ProcessError::Timeout)));
            assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
            assert_eq!(state.jobs.snapshot(&waiting).await.unwrap()["status"], "queued");

            finish_unload.send(()).unwrap();
            cleaning_up.await.unwrap();
            assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
            assert_eq!(state.jobs.snapshot(&waiting).await.unwrap()["status"], "queued");

            confirm_exit.send(()).unwrap();
            task.await.unwrap();
            assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
            assert_eq!(state.jobs.wait(&waiting, 5).await.unwrap()["status"], "done");
        }).await.unwrap();
    }

    #[tokio::test]
    async fn expired_call_retains_gpu_until_confirmed_exit() {
        timeout(Duration::from_secs(10), async {
            let root = tempfile::tempdir().unwrap();
            let state = AppState::new(root.path());
            let (mut call, mut peer, _approval) = pipe_call(&state.jobs, "old");
            let (sender, result) = oneshot::channel();
            let (confirm_exit, exit) = oneshot::channel();
            let task = tokio::spawn({
                let plugins = state.plugins.clone();
                async move {
                    let mut report = Some(sender);
                    let acquire = call.read(None, &mut report).await.unwrap().unwrap();
                    call.answer(acquire, true, Some(|| Ok(true)),
                        Some(Instant::now() + CALL_TIMEOUT), &mut report).await.unwrap();
                    let response = call.exchange(3, "tools/call", json!({}), Instant::now(),
                        &mut report, Some(|| Ok(true))).await.unwrap();
                    call.complete(Ok(response), async {
                        exit.await.map_err(host)
                    }, &mut report, &plugins).await.unwrap();
                }
            });
            assert_eq!(peer.request("acquire", "gpu.acquire").await["result"], json!({}));
            let waiting = enqueue(&state.jobs).await;
            assert_eq!(peer.recv().await["id"], 3);
            assert!(matches!(result.await.unwrap(), Err(ProcessError::Timeout)));
            assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], "old");
            assert_eq!(state.jobs.snapshot(&waiting).await.unwrap()["status"], "queued");
            peer.send(json!({"jsonrpc":"2.0","id":3,"result":{"content":[]}})).await;
            assert_eq!(peer.request("alive", "ping").await["result"], json!({}));
            assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], "old");
            confirm_exit.send(ExitStatus::default()).unwrap();
            task.await.unwrap();
            assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
            assert_eq!(state.jobs.wait(&waiting, 5).await.unwrap()["status"], "done");
        }).await.unwrap();
    }

    #[tokio::test]
    async fn disconnected_caller_during_unload_gets_no_acquire_reply_on_the_child_pipe() {
        timeout(Duration::from_secs(10), async {
            let root = tempfile::tempdir().unwrap();
            let state = AppState::new(root.path());
            let (mut call, mut peer, _approval) = pipe_call(&state.jobs, "disconnected");
            let (sender, result) = oneshot::channel();
            let (unload_started, unloading) = oneshot::channel();
            let (finish_unload, unload_gate) = mpsc::channel();
            let task = tokio::spawn(async move {
                let mut report = Some(sender);
                let request = call.read(None, &mut report).await.unwrap().unwrap();
                let unload = move || {
                    unload_started.send(()).unwrap();
                    unload_gate.recv().unwrap();
                    Ok(true)
                };
                let answer = call.answer(request, true, Some(unload),
                    Some(Instant::now() + CALL_TIMEOUT), &mut report).await;
                assert!(matches!(answer, Err(ProcessError::Timeout)));
                assert!(call.lease.is_none());
                assert!(call.reservation.is_some());
            });
            peer.send(json!({"jsonrpc": "2.0", "id": "acquire", "method": "gpu.acquire"})).await;
            unloading.await.unwrap();
            drop(result);
            finish_unload.send(()).unwrap();
            task.await.unwrap();
            let mut reply = String::new();
            assert_eq!(peer.reader.read_line(&mut reply).await.unwrap(), 0, "{reply}");
            assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
        }).await.unwrap();
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn approved_child_gets_ack_on_its_pipes_and_queue_resumes_on_exit() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let api = crate::build_router(state.clone());
        let granted = root.path().join("granted");
        let exit = root.path().join("exit");
        let owner = index_entry("animation", "0.1.0", OWNER, json!([granted, exit]));
        let foreign = index_entry("foreign", "0.1.0", FOREIGN, json!([]));
        post(&api, "/plugins/marketplace/refresh", signed(1, json!([owner, foreign]), json!([]))).await;
        let pin = install(&api, &owner, OWNER).await;
        let foreign_pin = install(&api, &foreign, FOREIGN).await;

        let task = post(&api, "/tasks", json!({
            "model": "mock", "prompt": "coast", "width": 640, "height": 480, "steps": 2
        })).await;
        let first = task["units"][0]["job_id"].as_str().unwrap();
        assert_eq!(state.jobs.wait(first, 10).await.unwrap()["status"], "done");
        let engines = request(&api, Method::GET, "/engines", Value::Null, StatusCode::OK).await;
        assert!(engines["loaded"]["loaded"].is_object(), "{engines}");

        let task = tokio::spawn({
            let api = api.clone();
            let args = invoke_args("animation", &pin);
            async move { mcp(&api, "plugin_invoke", args).await }
        });
        timeout(Duration::from_secs(10), async {
            while !granted.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        let engines = request(&api, Method::GET, "/engines", Value::Null, StatusCode::OK).await;
        assert_eq!(engines["loaded"]["loaded"], Value::Null);
        let waiting = enqueue(&state.jobs).await;
        let held = state.jobs.state().await;
        assert_eq!(held["gpu_lease_owner"], json!({"plugin_id": "animation", "sha256": pin}));
        assert_eq!(held["paused"], false);
        assert_eq!(held["waiting"], 1);
        let other = mcp_payload(&mcp(&api, "plugin_invoke", invoke_args("foreign", &foreign_pin)).await);
        assert_eq!(other["structuredContent"]["acquire"]["error"]["message"], "plugins_gpu_already_leased");
        assert_eq!(state.jobs.state().await, held);
        std::fs::write(exit, []).unwrap();
        assert_eq!(mcp_payload(&task.await.unwrap())["structuredContent"]["granted"], true);
        assert_eq!(state.jobs.wait(&waiting, 10).await.unwrap()["status"], "done");

        let (running, started) = oneshot::channel();
        let (finish, finish_gate) = mpsc::channel();
        let job = state.jobs.enqueue(JobMeta::new(JobKind::Image, None), Box::new(move |_| {
            running.send(()).unwrap();
            finish_gate.recv().unwrap();
            Ok(json!(true))
        })).await.unwrap();
        started.await.unwrap();
        let before = state.jobs.state().await;
        let other = mcp_payload(&mcp(&api, "plugin_invoke", invoke_args("foreign", &foreign_pin)).await);
        assert_eq!(other["structuredContent"]["acquire"]["error"]["message"], "plugins_queue_busy");
        assert_eq!(state.jobs.state().await, before);
        finish.send(()).unwrap();
        assert_eq!(state.jobs.wait(&job, 10).await.unwrap()["status"], "done");
    }

    #[cfg(target_os = "linux")]
    mod linux_supervision {
        use super::*;
        use std::io::{BufRead, Read, Write};
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

        const FIXTURE_ROOT: &str = "ART_STUDIO_TEST_SUPERVISION_FIXTURE";

        fn pidfd(pid: libc::pid_t) -> OwnedFd {
            let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0u32) } as libc::c_int;
            assert!(fd >= 0, "{}", io::Error::last_os_error());
            unsafe { OwnedFd::from_raw_fd(fd) }
        }

        fn signal(fd: &OwnedFd, signal: libc::c_int) -> libc::c_long {
            unsafe {
                libc::syscall(libc::SYS_pidfd_send_signal, fd.as_raw_fd(), signal,
                    std::ptr::null::<libc::siginfo_t>(), 0u32)
            }
        }

        fn exited(fd: &OwnedFd) -> bool {
            let mut watched = libc::pollfd { fd: fd.as_raw_fd(), events: libc::POLLIN, revents: 0 };
            assert!(unsafe { libc::poll(&mut watched, 1, 0) } >= 0);
            watched.revents & libc::POLLIN != 0
        }

        fn process_state(pid: libc::pid_t) -> (u8, libc::pid_t) {
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
            let mut fields = stat.rsplit_once(')').unwrap().1.split_ascii_whitespace();
            let state = fields.next().unwrap().as_bytes()[0];
            let parent = fields.next().unwrap().parse().unwrap();
            (state, parent)
        }

        struct ResumeOnDrop<'a>(&'a OwnedFd);

        impl Drop for ResumeOnDrop<'_> {
            fn drop(&mut self) {
                signal(self.0, libc::SIGCONT);
            }
        }

        #[tokio::test]
        async fn signed_gpu_admission_requires_matching_procfs_namespace() {
            let status = std::fs::read_to_string("/proc/thread-self/status").unwrap();
            let namespace_ids = status.lines().find_map(|line| line.strip_prefix("NSpid:")).unwrap();
            let inherited_procfs = namespace_ids.split_ascii_whitespace().count() > 1;
            let root = tempfile::tempdir().unwrap();
            let state = AppState::new(root.path());
            let api = crate::build_router(state.clone());
            let started = root.path().join("started");
            let executable = r#"
: > "$1"
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"content":[]}}'
"#;
            let entry = index_entry("animation", "0.1.0", executable, json!([started]));
            post(&api, "/plugins/marketplace/refresh", signed(1, json!([entry]), json!([]))).await;
            let pin = install(&api, &entry, executable).await;
            let expected = if inherited_procfs { StatusCode::CONFLICT } else { StatusCode::OK };
            let result = request(&api, Method::POST, "/plugins/animation/invoke", json!({
                "expected_sha256": pin, "contribution": "animation_schedule_parse", "arguments": {},
            }), expected).await;
            if inherited_procfs {
                assert_eq!(result["error"], "plugins_cleanup_unsupported");
                assert_eq!(result["args"]["action"], "use_supported_environment_or_non_gpu_operation");
                assert!(!started.exists());
            } else {
                assert_eq!(result["content"], json!([]));
                assert!(started.exists());
            }
            assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
            let waiting = enqueue(&state.jobs).await;
            assert_eq!(state.jobs.wait(&waiting, 5).await.unwrap()["status"], "done");
        }

        #[tokio::test]
        async fn signed_leader_exit_keeps_gpu_until_the_invocation_is_drained() {
            timeout(Duration::from_secs(20), async {
                let root = tempfile::tempdir().unwrap();
                let state = AppState::new(root.path());
                let api = crate::build_router(state.clone());
                let granted = root.path().join("granted");
                let exit = root.path().join("exit");
                let identities = root.path().join("identities");
                let executable = format!(r#"
/bin/sleep 300 </dev/null >/dev/null &
printf '%s %s\n' "$$" "$!" > "$5"
{OWNER}
"#);
                let entry = index_entry("animation", "0.1.0", &executable, json!([granted, exit, "", "", identities]));
                post(&api, "/plugins/marketplace/refresh", signed(1, json!([entry]), json!([]))).await;
                let pin = install(&api, &entry, &executable).await;
                let invoke = tokio::spawn({
                    let args = invoke_args("animation", &pin);
                    async move { mcp(&api, "plugin_invoke", args).await }
                });
                while !granted.exists() {
                    sleep(Duration::from_millis(10)).await;
                }

                let identities = std::fs::read_to_string(identities).unwrap();
                let (leader, descendant) = identities.trim_end().split_once(' ').unwrap();
                let leader: libc::pid_t = leader.parse().unwrap();
                let descendant: libc::pid_t = descendant.parse().unwrap();
                assert_eq!(unsafe { libc::getpgid(descendant) }, leader);
                let descendant = pidfd(descendant);
                assert!(!exited(&descendant));
                assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], pin);
                let waiting = state.jobs.enqueue(JobMeta::new(JobKind::Image, None), Box::new(move |_| {
                    if !exited(&descendant) {
                        return Err("invocation was still running at GPU admission".into());
                    }
                    Ok(json!(true))
                })).await.unwrap();
                assert_eq!(state.jobs.snapshot(&waiting).await.unwrap()["status"], "queued");
                std::fs::write(exit, []).unwrap();
                assert_eq!(mcp_payload(&invoke.await.unwrap())["structuredContent"]["granted"], true);
                assert_eq!(state.jobs.wait(&waiting, 15).await.unwrap()["status"], "done");
            }).await.unwrap();
        }

        #[test]
        fn fixture() {
            let Some(directory) = std::env::var_os(FIXTURE_ROOT).map(std::path::PathBuf::from) else {
                return;
            };
            let mut output = unsafe { std::fs::File::from_raw_fd(3) };
            writeln!(output, "{}", json!({"jsonrpc":"2.0","id":"lease","method":"gpu.acquire"})).unwrap();
            let mut ack = String::new();
            std::io::stdin().lock().read_line(&mut ack).unwrap();
            let grant: Value = serde_json::from_str(&ack).unwrap();
            assert_eq!(grant["id"], "lease");
            assert_eq!(grant["result"], json!({}));

            let mut ready = [0; 2];
            assert_eq!(unsafe { libc::pipe(ready.as_mut_ptr()) }, 0);
            let live = unsafe { libc::fork() };
            assert!(live >= 0);
            if live == 0 {
                unsafe {
                    libc::close(3);
                    let ready_byte = 1u8;
                    if libc::setpgid(0, 0) != 0 || libc::write(ready[1], (&raw const ready_byte).cast(), 1) != 1 {
                        libc::_exit(1);
                    }
                    loop {
                        libc::pause();
                    }
                }
            }
            let reader = unsafe { OwnedFd::from_raw_fd(ready[0]) };
            drop(unsafe { OwnedFd::from_raw_fd(ready[1]) });
            std::fs::File::from(reader).read_exact(&mut [0]).unwrap();

            let zombie = unsafe { libc::fork() };
            assert!(zombie >= 0);
            if zombie == 0 {
                unsafe { libc::_exit(0); }
            }
            let mut status: libc::siginfo_t = unsafe { std::mem::zeroed() };
            assert_eq!(unsafe {
                libc::waitid(libc::P_PID, zombie as libc::id_t, &mut status, libc::WEXITED | libc::WNOWAIT)
            }, 0);
            assert_eq!(unsafe { status.si_pid() }, zombie);
            let leader = std::process::id();
            let supervisor = unsafe { libc::getppid() };
            crate::platform::fs::write_atomic(
                &directory.join("ready"), format!("{supervisor} {leader} {live} {zombie}").as_bytes(),
            ).unwrap();
            while !directory.join("exit").exists() {
                std::thread::sleep(Duration::from_millis(10));
            }
            writeln!(output, "{}", json!({
                "jsonrpc": "2.0", "id": 3, "result": {"content": [], "structuredContent": {"granted": true}},
            })).unwrap();
        }

        #[tokio::test]
        async fn gpu_admission_waits_for_an_owned_separate_group_but_not_an_external_zombie_reaper() {
            for revoke in [false, true] {
                timeout(Duration::from_secs(10), async {
                    let root = tempfile::tempdir().unwrap();
                    let state = AppState::new(root.path());
                    let api = crate::build_router(state.clone());
                    let ready = root.path().join("ready");
                    let executable = format!(r#"
exec 3>&1
{FIXTURE_ROOT}="$2" exec "$1" --exact plugins::process::tests::linux_supervision::fixture --nocapture >&2
"#);
                    let args = json!([std::env::current_exe().unwrap(), root.path()]);
                    let entry = index_entry("animation", "0.1.0", &executable, args);
                    post(&api, "/plugins/marketplace/refresh", signed(1, json!([entry]), json!([]))).await;
                    let pin = install(&api, &entry, &executable).await;
                    let invoke = tokio::spawn({
                        let api = api.clone();
                        let mut args = invoke_args("animation", &pin);
                        async move {
                            if revoke {
                                mcp(&api, "plugin_invoke", args).await
                            } else {
                                args.as_object_mut().unwrap().remove("id");
                                post(&api, "/plugins/animation/invoke", args).await
                            }
                        }
                    });
                    while !ready.exists() {
                        sleep(Duration::from_millis(10)).await;
                    }
                    let identities = std::fs::read_to_string(ready).unwrap();
                    let identities: Vec<libc::pid_t> = identities.split_ascii_whitespace()
                        .map(|pid| pid.parse().unwrap()).collect();
                    let [supervisor, leader, live, zombie] = identities.as_slice() else {
                        panic!("fixture did not publish its process identities");
                    };
                    let (supervisor, leader, live, zombie) = (*supervisor, *leader, *live, *zombie);
                    let supervisor_fd = pidfd(supervisor);
                    let leader_fd = pidfd(leader);
                    let live_fd = pidfd(live);
                    let zombie_fd = pidfd(zombie);
                    assert_eq!(unsafe { libc::getsid(leader) }, leader);
                    assert_eq!(unsafe { libc::getsid(live) }, leader);
                    assert_eq!(unsafe { libc::getpgid(live) }, live);
                    assert_ne!(live, leader);
                    assert_eq!(process_state(zombie), (b'Z', leader));
                    assert!(exited(&zombie_fd));
                    assert!(!exited(&live_fd));
                    assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], pin);
                    let waiting = state.jobs.enqueue(JobMeta::new(JobKind::Image, None), Box::new(move |_| {
                        if !exited(&live_fd) {
                            return Err("admitted while the invocation still had a live descendant".into());
                        }
                        Ok(json!(true))
                    })).await.unwrap();

                    assert_eq!(signal(&supervisor_fd, libc::SIGSTOP), 0);
                    let _resume = ResumeOnDrop(&supervisor_fd);
                    loop {
                        let mut status: libc::siginfo_t = unsafe { std::mem::zeroed() };
                        let result = unsafe {
                            libc::waitid(libc::P_PID, supervisor as libc::id_t, &mut status,
                                libc::WSTOPPED | libc::WNOHANG | libc::WNOWAIT)
                        };
                        assert_eq!(result, 0, "{}", io::Error::last_os_error());
                        if unsafe { status.si_pid() } == supervisor {
                            break;
                        }
                        sleep(Duration::from_millis(10)).await;
                    }
                    if revoke {
                        post(&api, "/plugins/animation/disable", json!({})).await;
                        while state.plugins.cleanup.lock().unwrap().is_empty() {
                            sleep(Duration::from_millis(10)).await;
                        }
                    } else {
                        std::fs::write(root.path().join("exit"), []).unwrap();
                        while !exited(&leader_fd) {
                            sleep(Duration::from_millis(10)).await;
                        }
                        assert_eq!(process_state(zombie), (b'Z', supervisor));
                        assert_eq!(process_state(live).1, supervisor);
                    }

                    assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], pin);
                    assert_eq!(state.jobs.snapshot(&waiting).await.unwrap()["status"], "queued");
                    assert_eq!(signal(&supervisor_fd, libc::SIGCONT), 0);

                    let response = invoke.await.unwrap();
                    if revoke {
                        assert_eq!(response["result"]["isError"], true, "{response}");
                        assert!(response.to_string().contains("plugins_revoked"), "{response}");
                    } else {
                        assert_eq!(response["structuredContent"]["granted"], true, "{response}");
                    }
                    assert!(exited(&zombie_fd));
                    assert_eq!(state.jobs.wait(&waiting, 5).await.unwrap()["status"], "done");
                    assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
                }).await.unwrap();
            }
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn gpu_scoped_invocation_requires_platform_cleanup_support() {
        let root = tempfile::tempdir().unwrap();
        let api = crate::build_router(AppState::new(root.path()));
        let entry = index_entry("animation", "0.1.0", OWNER, json!([]));
        post(&api, "/plugins/marketplace/refresh", signed(1, json!([entry]), json!([]))).await;
        let pin = install(&api, &entry, OWNER).await;
        let error = request(&api, Method::POST, "/plugins/animation/invoke", json!({
            "expected_sha256": pin, "contribution": "animation_schedule_parse", "arguments": {},
        }), StatusCode::CONFLICT).await;
        assert_eq!(error["error"], "plugins_cleanup_unsupported");
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn registry_revocation_holds_admission_through_unload_and_confirmed_exit() {
        for (blocklist, fail_first_kill) in [(false, false), (true, false), (true, true)] {
            let root = tempfile::tempdir().unwrap();
            let state = AppState::new(root.path());
            let api = crate::build_router(state.clone());
            let granted = root.path().join("granted");
            let exit = root.path().join("exit");
            let entry = index_entry("animation", "0.1.0", OWNER, json!([granted, exit]));
            post(&api, "/plugins/marketplace/refresh", signed(1, json!([entry]), json!([]))).await;
            let pin = install(&api, &entry, OWNER).await;
            let (unloading, unload_started) = oneshot::channel();
            let (finish_unload, unload_gate) = mpsc::channel();
            let gates = std::sync::Mutex::new(Some((unloading, unload_gate)));
            let hooks = Arc::new(ProcessHooks {
                before_unload: Box::new(move || {
                    let (unloading, unload_gate) = gates.lock().unwrap().take().unwrap();
                    unloading.send(()).unwrap();
                    unload_gate.recv().unwrap();
                }),
                call_timeout: CALL_TIMEOUT,
                fail_first_kill: fail_first_kill.into(),
                stopping: Notify::new(),
                finish_stop: Notify::new(),
            });
            *state.plugins.process_hooks.lock().unwrap() = Some(hooks.clone());

            state.jobs.set_paused(blocklist).await;
            let invoke = tokio::spawn({
                let api = api.clone();
                let args = invoke_args("animation", &pin);
                async move { mcp(&api, "plugin_invoke", args).await }
            });
            timeout(Duration::from_secs(30), unload_started).await.unwrap().unwrap();
            let job = enqueue(&state.jobs).await;
            if blocklist {
                let blocked = signed(2, json!([entry]), json!(["animation"]));
                request(&api, Method::POST, "/plugins/marketplace/refresh",
                    json!({"index": blocked["index"], "signature": "invalid"}), StatusCode::BAD_REQUEST).await;
                let installed = request(&api, Method::GET, "/plugins/animation", Value::Null, StatusCode::OK).await;
                assert_eq!(installed["enabled"], true);
                post(&api, "/plugins/marketplace/refresh", blocked).await;
            } else {
                post(&api, "/plugins/animation/disable", json!({})).await;
            }
            let during_unload = state.jobs.state().await;
            assert_eq!(during_unload["gpu_lease_owner"], Value::Null);
            assert_eq!(state.jobs.snapshot(&job).await.unwrap()["status"], "queued");
            assert!(!granted.exists());
            finish_unload.send(()).unwrap();
            timeout(Duration::from_secs(30), hooks.stopping.notified()).await.unwrap();
            assert_eq!(state.jobs.state().await, during_unload);
            assert_eq!(state.jobs.snapshot(&job).await.unwrap()["status"], "queued");
            assert!(!granted.exists());
            hooks.finish_stop.notify_one();
            let revoked = invoke.await.unwrap();
            assert_eq!(revoked["result"]["isError"], true, "{revoked}");
            let expected = if fail_first_kill { "plugins_cleanup" } else { "plugins_revoked" };
            assert!(revoked.to_string().contains(expected), "{revoked}");
            let after = state.jobs.state().await;
            assert_eq!(after["gpu_lease_owner"], Value::Null);
            assert_eq!(after["paused"], blocklist);
            if blocklist {
                assert_eq!(state.jobs.snapshot(&job).await.unwrap()["status"], "queued");
                state.jobs.set_paused(false).await;
            }
            assert_eq!(state.jobs.wait(&job, 10).await.unwrap()["status"], "done");
        }
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn rpc_timeout_does_not_take_the_gpu_and_owner_release_preserves_manual_pause() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let api = crate::build_router(state.clone());
        let granted = root.path().join("granted");
        let exit = root.path().join("exit");
        let release = root.path().join("release");
        let released = root.path().join("released");
        let entry = index_entry("animation", "0.1.0", OWNER, json!([granted, exit, release, released]));
        post(&api, "/plugins/marketplace/refresh", signed(1, json!([entry]), json!([]))).await;
        let pin = install(&api, &entry, OWNER).await;
        *state.plugins.process_hooks.lock().unwrap() = Some(Arc::new(ProcessHooks {
            before_unload: Box::new(|| {}),
            call_timeout: Duration::from_secs(2),
            fail_first_kill: false.into(),
            stopping: Notify::new(),
            finish_stop: Notify::new(),
        }));

        let invoke = tokio::spawn({
            let api = api.clone();
            let args = invoke_args("animation", &pin);
            async move { mcp(&api, "plugin_invoke", args).await }
        });
        timeout(Duration::from_secs(10), async {
            while !granted.exists() {
                sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        state.jobs.set_paused(true).await;
        let job = enqueue(&state.jobs).await;
        let expired = timeout(Duration::from_secs(10), invoke).await.unwrap().unwrap();
        assert_eq!(expired["result"]["isError"], true, "{expired}");
        assert!(expired.to_string().contains("plugins_timeout"), "{expired}");
        assert_eq!(state.jobs.state().await["gpu_lease_owner"]["sha256"], pin);
        assert_eq!(state.jobs.snapshot(&job).await.unwrap()["status"], "queued");

        std::fs::write(release, []).unwrap();
        timeout(Duration::from_secs(10), async {
            while !released.exists() {
                sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        assert_eq!(state.jobs.state().await["gpu_lease_owner"], Value::Null);
        assert_eq!(state.jobs.state().await["paused"], true);
        assert_eq!(state.jobs.snapshot(&job).await.unwrap()["status"], "queued");
        std::fs::write(exit, []).unwrap();
        state.jobs.set_paused(false).await;
        assert_eq!(state.jobs.wait(&job, 10).await.unwrap()["status"], "done");
    }

    #[test]
    fn entrypoint_names_are_native_without_path_search() {
        assert_eq!(executable_name(Platform::WindowsX86_64, "art-plugin-animation"), "art-plugin-animation.exe");
        assert_eq!(executable_name(Platform::WindowsX86_64, "art-plugin-animation.EXE"), "art-plugin-animation.EXE");
        assert_eq!(executable_name(Platform::LinuxX86_64, "art-plugin-animation"), "art-plugin-animation");
        assert_eq!(executable_name(Platform::MacosAarch64, "art-plugin-animation"), "art-plugin-animation");
    }

    #[tokio::test]
    async fn unsigned_snapshot_cannot_install_and_gpu_replacement_cannot_inherit_consent() {
        let root = tempfile::tempdir().unwrap();
        let api = crate::build_router(AppState::new(root.path()));
        let original = index_entry("animation", "0.1.0", OWNER, json!([]));
        let replacement = index_entry("animation", "0.1.1", FOREIGN, json!([]));
        let first_snapshot = signed(1, json!([original]), json!([]));
        request(&api, Method::POST, "/plugins/marketplace/refresh",
            json!({"index": first_snapshot["index"]}), StatusCode::BAD_REQUEST).await;
        request(&api, Method::POST, "/plugins/install", install_args(&original, OWNER),
            StatusCode::SERVICE_UNAVAILABLE).await;
        post(&api, "/plugins/marketplace/refresh", first_snapshot).await;
        let original_pin = post(&api, "/plugins/install", install_args(&original, OWNER)).await["sha256"].clone();
        post(&api, "/plugins/marketplace/refresh", signed(2, json!([replacement]), json!([]))).await;
        let mut args = install_args(&replacement, FOREIGN);
        args["operation"] = json!("replace");
        args["expected_sha256"] = original_pin.clone();
        post(&api, "/plugins/install", args).await;

        let mut consent = json!({"approved_permissions": original["manifest"]["permissions"]});
        request(&api, Method::POST, "/plugins/animation/enable", consent.clone(), StatusCode::BAD_REQUEST).await;
        consent["expected_sha256"] = original_pin;
        request(&api, Method::POST, "/plugins/animation/enable", consent, StatusCode::CONFLICT).await;
        let current = request(&api, Method::GET, "/plugins/animation", Value::Null, StatusCode::OK).await;
        assert_eq!(current["enabled"], false);
        assert_eq!(current["approved_permissions"], Value::Null);
    }
}
