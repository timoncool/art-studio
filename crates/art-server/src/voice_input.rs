//! Native microphone capture (`cpal` + `hound`) and local prompt speech recognition via `dub-tcpp` (`transcribe.cpp`).
//! Discovers any already-installed ASR model (`parakeet-ultra`, `parakeet-v3`, `nemotron`) and `transcribe.cpp` build
//! both locally in `models_root` and across neighboring timoncool studios (Speech Studio, Dub Studio, etc.) via
//! `studio_hub_client::neighbors` — zero duplicate downloads when another studio already has them.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, OnceLock};

pub const SILENT_PEAK: f32 = 0.003;
const DEFAULT_MODEL_ID: &str = "parakeet-v3";

struct RecState {
    stop_tx: Sender<()>,
    path: PathBuf,
    since: std::time::Instant,
}

fn recorder() -> &'static Mutex<Option<RecState>> {
    static R: OnceLock<Mutex<Option<RecState>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(None))
}

fn peak_cell() -> &'static AtomicU32 {
    static P: OnceLock<AtomicU32> = OnceLock::new();
    P.get_or_init(|| AtomicU32::new(0))
}

#[derive(Default)]
struct InstallState {
    running: AtomicBool,
    done_bytes: AtomicU64,
    total_bytes: AtomicU64,
    error: Mutex<Option<String>>,
}

fn install_state() -> &'static InstallState {
    static S: OnceLock<InstallState> = OnceLock::new();
    S.get_or_init(InstallState::default)
}

#[derive(Debug, Clone, Serialize)]
pub struct MicSnapshot {
    pub recording: bool,
    pub seconds: u64,
    pub level: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct VoiceStatus {
    pub devices: Vec<String>,
    pub recording: bool,
    pub seconds: u64,
    pub level: f32,
    pub asr_installed: bool,
    pub asr_model: Option<String>,
    pub shared_from: Option<String>,
    pub download_bytes: u64,
    pub installing: bool,
    pub install_pct: u8,
    pub install_error: Option<String>,
}

fn studio_display_name(id: &str) -> &'static str {
    match id {
        "speech" => "Speech Studio",
        "dub" => "Dub Studio",
        "yue2" => "YuE2 Studio",
        "minimax" => "MiniMax Music3 Studio",
        "ace" => "ACE-Step Studio",
        "dungeon" => "Dungeon Ultimate",
        "bulka" => "Bulka",
        "videosos" => "VideoSOS",
        _ => "Studio",
    }
}

fn device_name(d: &cpal::Device) -> Option<String> {
    use cpal::traits::DeviceTrait;
    d.description().ok().map(|desc| desc.name().to_string())
}

pub fn input_devices() -> Vec<String> {
    if std::env::var_os("ART_STUDIO_MIC_FILE").is_some() {
        return vec!["Test Microphone".into()];
    }
    use cpal::traits::HostTrait;
    let host = cpal::default_host();
    let def = host.default_input_device().and_then(|d| device_name(&d));
    let mut names = Vec::new();
    if let Some(n) = &def {
        names.push(n.clone());
    }
    if let Ok(devs) = host.input_devices() {
        for d in devs {
            if let Some(n) = device_name(&d) {
                if Some(&n) != def.as_ref() {
                    names.push(n);
                }
            }
        }
    }
    names
}

pub fn mic_snapshot() -> MicSnapshot {
    let guard = recorder().lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_ref() {
        Some(st) => MicSnapshot {
            recording: true,
            seconds: st.since.elapsed().as_secs(),
            level: f32::from_bits(peak_cell().load(Ordering::Relaxed)),
        },
        None => MicSnapshot { recording: false, seconds: 0, level: 0.0 },
    }
}

pub fn start(path: &Path, device: Option<String>) -> Result<(), String> {
    let mut guard = recorder().lock().map_err(|_| "recorder poisoned".to_string())?;
    if guard.is_some() {
        return Err("Microphone is already recording".into());
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let path_buf = path.to_path_buf();
    let thread_path = path_buf.clone();
    let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
    peak_cell().store(0, Ordering::Relaxed);

    if let Ok(file) = std::env::var("ART_STUDIO_MIC_FILE") {
        let mut reader = hound::WavReader::open(&file).map_err(|e| format!("{file}: {e}"))?;
        let spec = reader.spec();
        let samples: Vec<i16> = match spec.sample_format {
            hound::SampleFormat::Int => reader.samples::<i16>().filter_map(Result::ok).collect(),
            hound::SampleFormat::Float => reader
                .samples::<f32>()
                .filter_map(Result::ok)
                .map(|v| (v.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
                .collect(),
        };
        let out_spec = hound::WavSpec { channels: 1, sample_rate: spec.sample_rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(&thread_path, out_spec).map_err(|e| format!("wav create: {e}"))?;
        let ch = (spec.channels as usize).max(1);
        std::thread::spawn(move || {
            let mono: Vec<i16> = samples
                .chunks(ch)
                .map(|c| (c.iter().map(|&s| s as i32).sum::<i32>() / c.len() as i32) as i16)
                .collect();
            for &s in &mono {
                let _ = writer.write_sample(s);
            }
            let peak = mono.iter().map(|&s| (s as f32 / i16::MAX as f32).abs()).fold(0.0f32, f32::max);
            peak_cell().store(peak.to_bits(), Ordering::Relaxed);
            let _ = stop_rx.recv();
            let _ = writer.finalize();
        });
        *guard = Some(RecState { stop_tx, path: path_buf, since: std::time::Instant::now() });
        return Ok(());
    }

    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    std::thread::spawn(move || {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        let host = cpal::default_host();
        let wanted = device;
        let device = match &wanted {
            Some(name) => host.input_devices().ok().and_then(|mut it| it.find(|d| device_name(d).is_some_and(|n| &n == name))),
            None => host.default_input_device(),
        };
        let Some(device) = device else {
            let msg = match &wanted {
                Some(name) => format!("Microphone not found: {name}"),
                None => "No microphone found".into(),
            };
            let _ = ready_tx.send(Err(msg));
            return;
        };
        let supported = match device.default_input_config() {
            Ok(c) => c,
            Err(e) => {
                let _ = ready_tx.send(Err(format!("Microphone config failed: {e}")));
                return;
            }
        };
        let fmt = supported.sample_format();
        let ch = (supported.channels() as usize).max(1);
        let sr = supported.sample_rate();
        let spec = hound::WavSpec { channels: 1, sample_rate: sr, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let writer = match hound::WavWriter::create(&thread_path, spec) {
            Ok(w) => Arc::new(Mutex::new(Some(w))),
            Err(e) => {
                let _ = ready_tx.send(Err(format!("Failed to create recording: {e}")));
                return;
            }
        };
        let w_cb = writer.clone();
        let cfg: cpal::StreamConfig = supported.into();
        let err_cb = |e| tracing::warn!("voice mic stream error: {e}");
        let stream = match fmt {
            cpal::SampleFormat::F32 => device.build_input_stream(
                cfg,
                move |data: &[f32], _| {
                    let mut pk = 0.0f32;
                    if let Ok(mut g) = w_cb.lock() {
                        if let Some(w) = g.as_mut() {
                            for frame in data.chunks(ch) {
                                let v = (frame.iter().copied().sum::<f32>() / frame.len() as f32).clamp(-1.0, 1.0);
                                pk = pk.max(v.abs());
                                let _ = w.write_sample((v * i16::MAX as f32) as i16);
                            }
                        }
                    }
                    peak_cell().store(pk.min(1.0).to_bits(), Ordering::Relaxed);
                },
                err_cb,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                cfg,
                move |data: &[i16], _| {
                    let mut pk = 0.0f32;
                    if let Ok(mut g) = w_cb.lock() {
                        if let Some(w) = g.as_mut() {
                            for frame in data.chunks(ch) {
                                let s = (frame.iter().map(|&x| x as i32).sum::<i32>() / frame.len() as i32) as i16;
                                pk = pk.max((s as f32 / i16::MAX as f32).abs());
                                let _ = w.write_sample(s);
                            }
                        }
                    }
                    peak_cell().store(pk.min(1.0).to_bits(), Ordering::Relaxed);
                },
                err_cb,
                None,
            ),
            cpal::SampleFormat::U16 => device.build_input_stream(
                cfg,
                move |data: &[u16], _| {
                    let mut pk = 0.0f32;
                    if let Ok(mut g) = w_cb.lock() {
                        if let Some(w) = g.as_mut() {
                            for frame in data.chunks(ch) {
                                let v = frame.iter().map(|&x| (x as f32 / 32768.0) - 1.0).sum::<f32>() / frame.len() as f32;
                                let v = v.clamp(-1.0, 1.0);
                                pk = pk.max(v.abs());
                                let _ = w.write_sample((v * i16::MAX as f32) as i16);
                            }
                        }
                    }
                    peak_cell().store(pk.min(1.0).to_bits(), Ordering::Relaxed);
                },
                err_cb,
                None,
            ),
            other => {
                let _ = ready_tx.send(Err(format!("Unsupported microphone sample format: {other:?}")));
                return;
            }
        };
        let stream = match stream {
            Ok(s) => s,
            Err(e) => {
                let _ = ready_tx.send(Err(format!("Failed to open microphone: {e}")));
                return;
            }
        };
        if let Err(e) = stream.play() {
            let _ = ready_tx.send(Err(format!("Failed to start microphone: {e}")));
            return;
        }
        let _ = ready_tx.send(Ok(()));
        let _ = stop_rx.recv();
        drop(stream);
        if let Ok(mut g) = writer.lock() {
            if let Some(w) = g.take() {
                let _ = w.finalize();
            }
        }
        peak_cell().store(0, Ordering::Relaxed);
    });

    match ready_rx.recv_timeout(std::time::Duration::from_secs(5)) {
        Ok(Ok(())) => {
            *guard = Some(RecState { stop_tx, path: path_buf, since: std::time::Instant::now() });
            Ok(())
        }
        Ok(Err(e)) => Err(e),
        Err(_) => Err("Timed out opening microphone".into()),
    }
}

pub fn stop() -> Result<(PathBuf, f64), String> {
    let st = {
        let mut guard = recorder().lock().map_err(|_| "recorder poisoned".to_string())?;
        guard.take().ok_or_else(|| "Not recording".to_string())?
    };
    let elapsed = st.since.elapsed().as_secs_f64();
    let _ = st.stop_tx.send(());
    peak_cell().store(0, Ordering::Relaxed);
    for _ in 0..25 {
        if std::fs::metadata(&st.path).map(|m| m.len() > 44).unwrap_or(false) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    Ok((st.path, (elapsed * 10.0).round() / 10.0))
}

pub fn cancel() {
    if let Ok((path, _)) = stop() {
        let _ = std::fs::remove_file(path);
    }
}

pub fn wav_peak(path: &Path) -> Result<f32, String> {
    let mut reader = hound::WavReader::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut peak = 0.0f32;
    for s in reader.samples::<i16>().flatten() {
        peak = peak.max((s as f32 / i16::MAX as f32).abs());
    }
    Ok(peak)
}

fn default_model() -> &'static dub_tcpp::Model {
    dub_tcpp::model(DEFAULT_MODEL_ID).expect("parakeet-v3 is built into dub-tcpp")
}

/// Checks whether a directory holds a valid pinned `transcribe.cpp` build (including its own prefixed ggml).
fn valid_engine_dir(dir: &Path, build: dub_tcpp::Build) -> bool {
    let lib_ok = std::fs::metadata(dir.join(dub_tcpp::LIBRARY))
        .map(|m| m.is_file() && m.len() == build.library_size())
        .unwrap_or(false);
    let ggml_ok = dub_tcpp::OWN_GGML.is_none_or(|name| dir.join(name).is_file());
    if !lib_ok || !ggml_ok {
        return false;
    }
    // CUDA builds need their matching runtime directory beside the engine folder so libloading never fails on cublas.
    if let Some(models_dir) = dir.parent() {
        match build {
            dub_tcpp::Build::Cuda => {
                #[cfg(windows)]
                return models_dir.join("cuda13-runtime").join("cublas64_13.dll").is_file();
                #[cfg(not(windows))]
                return models_dir.join("cuda13-runtime").is_dir();
            }
            dub_tcpp::Build::Cuda12 => {
                #[cfg(windows)]
                return models_dir.join("cuda12-runtime").join("cublas64_12.dll").is_file();
                #[cfg(not(windows))]
                return models_dir.join("cuda12-runtime").is_dir();
            }
            dub_tcpp::Build::Vulkan | dub_tcpp::Build::Cpu => {}
        }
    }
    true
}

struct ResolvedEngine {
    #[cfg_attr(not(windows), allow(dead_code))]
    build: dub_tcpp::Build,
    dir: PathBuf,
    shared_from: Option<String>,
}

struct ResolvedModel {
    model: &'static dub_tcpp::Model,
    path: PathBuf,
    shared_from: Option<String>,
}

/// Finds an installed `transcribe.cpp` build locally or in a neighboring studio (CPU/Vulkan preferred for zero VRAM contention).
fn resolve_engine(models_root: &Path) -> Option<ResolvedEngine> {
    let order = [dub_tcpp::Build::Cpu, dub_tcpp::Build::Vulkan, dub_tcpp::Build::Cuda, dub_tcpp::Build::Cuda12];
    for build in order {
        let dir = dub_tcpp::engine_dir(models_root, build);
        if valid_engine_dir(&dir, build) {
            return Some(ResolvedEngine { build, dir, shared_from: None });
        }
    }
    for build in order {
        if let Some((lib_path, app)) =
            studio_hub_client::neighbors::find_file(OsStr::new(dub_tcpp::LIBRARY), build.library_size(), Some(OsStr::new(build.dir())))
        {
            if let Some(dir) = lib_path.parent() {
                if valid_engine_dir(dir, build) {
                    return Some(ResolvedEngine {
                        build,
                        dir: dir.to_path_buf(),
                        shared_from: Some(studio_display_name(&app).to_string()),
                    });
                }
            }
        }
    }
    None
}

/// Finds any installed `dub-tcpp` ASR model (`parakeet-ultra`, `parakeet-v3`, `nemotron`) locally or in a neighboring studio.
fn resolve_model(models_root: &Path) -> Option<ResolvedModel> {
    let priority = ["parakeet-ultra", "parakeet-v3", "nemotron"];
    for id in priority {
        let Some(m) = dub_tcpp::model(id) else { continue };
        let p = dub_tcpp::model_path(models_root, m);
        if std::fs::metadata(&p).map(|meta| meta.is_file() && meta.len() == m.download.size).unwrap_or(false) {
            return Some(ResolvedModel { model: m, path: p, shared_from: None });
        }
    }
    for id in priority {
        let Some(m) = dub_tcpp::model(id) else { continue };
        if let Some((src, app)) = studio_hub_client::neighbors::find_file(OsStr::new(m.file), m.download.size, Some(OsStr::new(m.dir))) {
            return Some(ResolvedModel {
                model: m,
                path: src,
                shared_from: Some(studio_display_name(&app).to_string()),
            });
        }
    }
    None
}

pub fn missing_download_bytes(models_root: &Path) -> u64 {
    let mut bytes = 0u64;
    if resolve_engine(models_root).is_none() {
        bytes += dub_tcpp::Build::Cpu.download().size;
    }
    if resolve_model(models_root).is_none() {
        bytes += default_model().download.size;
    }
    bytes
}

pub fn status(models_root: &Path) -> VoiceStatus {
    let snap = mic_snapshot();
    let engine = resolve_engine(models_root);
    let model = resolve_model(models_root);
    let mut missing = 0u64;
    if engine.is_none() {
        missing += dub_tcpp::Build::Cpu.download().size;
    }
    if model.is_none() {
        missing += default_model().download.size;
    }
    let shared_from = model
        .as_ref()
        .and_then(|m| m.shared_from.clone())
        .or_else(|| engine.as_ref().and_then(|e| e.shared_from.clone()));
    let asr_model = model.as_ref().map(|m| m.model.name.to_string());

    let st = install_state();
    let installing = st.running.load(Ordering::Relaxed);
    let total = st.total_bytes.load(Ordering::Relaxed);
    let done = st.done_bytes.load(Ordering::Relaxed);
    let install_pct = (done.min(total) * 100).checked_div(total).unwrap_or(0) as u8;
    let install_error = st.error.lock().ok().and_then(|g| g.clone());
    VoiceStatus {
        devices: input_devices(),
        recording: snap.recording,
        seconds: snap.seconds,
        level: snap.level,
        asr_installed: engine.is_some() && model.is_some(),
        asr_model,
        shared_from,
        download_bytes: missing,
        installing,
        install_pct,
        install_error,
    }
}

fn read_wav_16k_mono(path: &Path) -> Result<Vec<f32>, String> {
    let mut reader = hound::WavReader::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let spec = reader.spec();
    let ch = (spec.channels as usize).max(1);
    let raw: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Int => reader
            .samples::<i16>()
            .filter_map(Result::ok)
            .map(|s| s as f32 / i16::MAX as f32)
            .collect(),
        hound::SampleFormat::Float => reader.samples::<f32>().filter_map(Result::ok).collect(),
    };
    let mono: Vec<f32> = if ch == 1 {
        raw
    } else {
        raw.chunks(ch)
            .map(|frame| frame.iter().copied().sum::<f32>() / frame.len() as f32)
            .collect()
    };
    if spec.sample_rate == 16_000 || mono.is_empty() {
        return Ok(mono);
    }
    let ratio = spec.sample_rate as f64 / 16_000.0;
    let out_len = ((mono.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = pos.floor() as usize;
        let frac = (pos - idx as f64) as f32;
        let a = mono[idx.min(mono.len() - 1)];
        let b = mono[(idx + 1).min(mono.len() - 1)];
        out.push(a + (b - a) * frac);
    }
    Ok(out)
}

#[cfg(windows)]
fn ensure_cuda_runtime_on_path(engine_dir: &Path, build: dub_tcpp::Build) {
    let runtime = match build {
        dub_tcpp::Build::Cuda => "cuda13-runtime",
        dub_tcpp::Build::Cuda12 => "cuda12-runtime",
        dub_tcpp::Build::Vulkan | dub_tcpp::Build::Cpu => return,
    };
    if let Some(dir) = engine_dir.parent().map(|p| p.join(runtime)).filter(|d| d.is_dir()) {
        let cur = std::env::var_os("PATH").unwrap_or_default();
        let mut paths: Vec<PathBuf> = std::env::split_paths(&cur).collect();
        if !paths.iter().any(|p| p == &dir) {
            paths.insert(0, dir);
            if let Ok(joined) = std::env::join_paths(paths) {
                unsafe {
                    std::env::set_var("PATH", joined);
                }
            }
        }
    }
}

pub fn transcribe_wav(models_root: &Path, wav: &Path) -> Result<String, String> {
    let engine = resolve_engine(models_root).ok_or_else(|| "asr_not_installed".to_string())?;
    let model = resolve_model(models_root).ok_or_else(|| "asr_not_installed".to_string())?;
    #[cfg(windows)]
    ensure_cuda_runtime_on_path(&engine.dir, engine.build);
    let pcm = read_wav_16k_mono(wav)?;
    let asr = dub_tcpp::shared(&engine.dir, &model.path)?;
    let words = {
        let mut guard = asr.lock().unwrap_or_else(|e| e.into_inner());
        guard.words(&pcm, "auto")
    };
    dub_tcpp::unload();
    let words = words?;
    let mut text = String::new();
    for w in words {
        let piece = w.word.trim();
        if piece.is_empty() {
            continue;
        }
        if !text.is_empty() && !matches!(piece.chars().next(), Some(',' | '.' | '!' | '?' | ';' | ':')) {
            text.push(' ');
        }
        text.push_str(piece);
    }
    Ok(text.trim().to_string())
}

fn sha256_file_hex(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn download_verified(url: &str, expected_sha256: &str, dest: &Path, done_counter: &AtomicU64) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let part = dest.with_extension("part");
    let agent = ureq::Agent::new_with_config(ureq::config::Config::builder().build());
    let mut resp = agent.get(url).call().map_err(|e| format!("download {url}: {e}"))?;
    let mut reader = resp.body_mut().as_reader();
    let mut out = std::fs::File::create(&part).map_err(|e| format!("{}: {e}", part.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("read {url}: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| format!("write {}: {e}", part.display()))?;
        hasher.update(&buf[..n]);
        done_counter.fetch_add(n as u64, Ordering::Relaxed);
    }
    out.flush().map_err(|e| format!("flush: {e}"))?;
    drop(out);
    let digest = hasher.finalize();
    let actual: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("SHA-256 mismatch for {url}: got {actual}, expected {expected_sha256}"));
    }
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&part, dest).map_err(|e| format!("rename to {}: {e}", dest.display()))?;
    Ok(())
}

fn extract_archive_flat(archive: &Path, dir: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let file = std::fs::File::open(archive).map_err(|e| format!("open {}: {e}", archive.display()))?;
        let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("zip: {e}"))?;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(|e| format!("zip entry: {e}"))?;
            if entry.is_dir() {
                continue;
            }
            let Ok(entry_name) = entry.name() else { continue };
            let Some(name) = Path::new(entry_name.as_ref()).file_name() else { continue };
            let target = dir.join(name);
            let mut out = std::fs::File::create(&target).map_err(|e| format!("{}: {e}", target.display()))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| format!("extract {}: {e}", target.display()))?;
        }
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let file = std::fs::File::open(archive).map_err(|e| format!("open {}: {e}", archive.display()))?;
        let gz = flate2::read::GzDecoder::new(file);
        let mut tar = tar::Archive::new(gz);
        for entry in tar.entries().map_err(|e| format!("tar: {e}"))? {
            let mut entry = entry.map_err(|e| format!("tar entry: {e}"))?;
            if entry.header().entry_type().is_dir() {
                continue;
            }
            let path = entry.path().map_err(|e| format!("tar path: {e}"))?.into_owned();
            let Some(name) = path.file_name() else { continue };
            let target = dir.join(name);
            entry.unpack(&target).map_err(|e| format!("unpack {}: {e}", target.display()))?;
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (archive, dir);
        Ok(())
    }
}

/// Installs missing voice ASR components (`transcribe-engine-cpu` and/or `parakeet-v3`), linking from neighboring
/// studios first when available and only downloading what is absent everywhere.
pub fn start_install(models_root: PathBuf) -> Result<bool, String> {
    let missing = missing_download_bytes(&models_root);
    if missing == 0 {
        return Ok(false);
    }
    let st = install_state();
    if st.running.swap(true, Ordering::SeqCst) {
        return Ok(true);
    }
    st.done_bytes.store(0, Ordering::Relaxed);
    st.total_bytes.store(missing, Ordering::Relaxed);
    if let Ok(mut g) = st.error.lock() {
        *g = None;
    }
    std::thread::spawn(move || {
        let res = (|| -> Result<(), String> {
            if resolve_engine(&models_root).is_none() {
                let build = dub_tcpp::Build::Cpu;
                let dl = build.download();
                let dir = dub_tcpp::engine_dir(&models_root, build);
                std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
                if let Some(archive_name) = dub_tcpp::ARCHIVE {
                    let archive_path = dir.join(archive_name);
                    download_verified(dl.url, dl.sha256, &archive_path, &st.done_bytes)?;
                    extract_archive_flat(&archive_path, &dir)?;
                    let _ = std::fs::remove_file(&archive_path);
                } else {
                    let lib_path = dir.join(dub_tcpp::LIBRARY);
                    download_verified(dl.url, dl.sha256, &lib_path, &st.done_bytes)?;
                }
            }
            if resolve_model(&models_root).is_none() {
                let m = default_model();
                let dest = dub_tcpp::model_path(&models_root, m);
                let taken = studio_hub_client::neighbors::find_file(OsStr::new(m.file), m.download.size, Some(OsStr::new(m.dir)))
                    .and_then(|(src, app)| {
                        let accept = |p: &Path| sha256_file_hex(p).is_ok_and(|h| h.eq_ignore_ascii_case(m.download.sha256));
                        studio_hub_client::neighbors::take_file(&src, &dest, true, accept)
                            .ok()
                            .map(|()| app)
                    });
                if let Some(app) = taken {
                    tracing::info!("[OK] voice ASR model {} linked from {app}", m.id);
                    st.done_bytes.fetch_add(m.download.size, Ordering::Relaxed);
                } else {
                    download_verified(m.download.url, m.download.sha256, &dest, &st.done_bytes)?;
                }
            }
            Ok(())
        })();
        if let Err(e) = res {
            tracing::warn!("voice asr install failed: {e}");
            if let Ok(mut g) = st.error.lock() {
                *g = Some(e);
            }
        }
        st.running.store(false, Ordering::SeqCst);
    });
    Ok(true)
}
