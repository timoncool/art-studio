//! Native microphone capture (`cpal` + `hound`) and local prompt speech recognition with TinyASR
//! (TelegramMessenger/TinyASR `.tzf` packs and Silero VAD in `models/voice`).

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const SILENT_PEAK: f32 = 0.003;
pub const DEFAULT_PACK: &str = "en-ru-uk";
const HF_BASE: &str = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/";
const VAD_FILE: &str = "silero_vad.onnx";
const VAD_GZ_FILE: &str = "silero_vad.onnx.gz";
const VAD_GZ_SIZE: u64 = 1_936_861;
const VAD_GZ_SHA256: &str = "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13";
const SELECTION_KEY: &str = "voice_pack";

#[derive(Debug, Clone, Copy)]
pub struct PackDef {
    pub id: &'static str,
    /// Size of the pinned `.tzf.gz` on Hugging Face (`TelegramMessenger/TinyASR`, revision `main`).
    pub size: u64,
    /// SHA-256 of the pinned `.tzf.gz` (the LFS object id from the Hugging Face API).
    pub sha256: &'static str,
}

/// Every pack of `TelegramMessenger/TinyASR/models` (checked 19.12.2026).
pub const PACKS: &[PackDef] = &[
    PackDef { id: "am", size: 36_730_123, sha256: "51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827" },
    PackDef { id: "ar", size: 31_288_180, sha256: "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3" },
    PackDef { id: "be", size: 36_771_925, sha256: "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744" },
    PackDef { id: "bg-sr-hr-bs-sl-mk", size: 36_792_910, sha256: "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189" },
    PackDef { id: "bn", size: 35_834_382, sha256: "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791" },
    PackDef { id: "el", size: 35_845_004, sha256: "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361" },
    PackDef { id: "en-es-it-pt", size: 32_201_841, sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20" },
    PackDef { id: "en-fa", size: 30_111_631, sha256: "026ec5da9f9eede7619f2c18e1fe2766a389dd6368f998572d2edc7cb9e36411" },
    PackDef { id: "en-km", size: 30_127_841, sha256: "3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590" },
    PackDef { id: "en-ru-uk", size: 33_400_935, sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53" },
    PackDef { id: "fa", size: 35_815_690, sha256: "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f" },
    PackDef { id: "fr-de", size: 32_274_593, sha256: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226" },
    PackDef { id: "gu-bn-pa-si-or-as", size: 38_290_793, sha256: "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d" },
    PackDef { id: "he", size: 37_799_563, sha256: "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365" },
    PackDef { id: "hi-mr-ur", size: 31_845_582, sha256: "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed" },
    PackDef { id: "hu-fi-et", size: 37_774_766, sha256: "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353" },
    PackDef { id: "id-ms", size: 31_307_736, sha256: "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac" },
    PackDef { id: "ja", size: 38_764_152, sha256: "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7" },
    PackDef { id: "ka-hy", size: 36_813_389, sha256: "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b" },
    PackDef { id: "kk-ky", size: 37_766_858, sha256: "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12" },
    PackDef { id: "ko", size: 37_771_646, sha256: "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0" },
    PackDef { id: "ku", size: 36_787_158, sha256: "142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8" },
    PackDef { id: "lt-lv", size: 36_807_639, sha256: "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991" },
    PackDef { id: "mn", size: 36_715_471, sha256: "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295" },
    PackDef { id: "my", size: 35_838_550, sha256: "d0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce" },
    PackDef { id: "nl-sv-no-da-is-af", size: 38_278_216, sha256: "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234" },
    PackDef { id: "pl-cs-sk", size: 31_813_763, sha256: "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd" },
    PackDef { id: "ro-sq", size: 36_809_390, sha256: "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91" },
    PackDef { id: "ta-te-kn-ml", size: 38_749_394, sha256: "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853" },
    PackDef { id: "tg", size: 36_742_394, sha256: "362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69" },
    PackDef { id: "th-lo", size: 36_804_870, sha256: "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8" },
    PackDef { id: "tk", size: 36_778_359, sha256: "17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967" },
    PackDef { id: "tr-az", size: 31_313_496, sha256: "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78" },
    PackDef { id: "tt-ba", size: 37_754_681, sha256: "3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052" },
    PackDef { id: "uz", size: 34_192_838, sha256: "28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546" },
    PackDef { id: "vi", size: 36_794_068, sha256: "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe" },
    PackDef { id: "yue", size: 39_728_127, sha256: "8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e" },
    PackDef { id: "zh", size: 37_248_428, sha256: "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59" },
];

fn pack_def(id: &str) -> Option<&'static PackDef> {
    PACKS.iter().find(|pack| pack.id == id)
}

fn voice_dir(models_root: &Path) -> PathBuf {
    models_root.join("voice")
}

fn pack_path(models_root: &Path, id: &str) -> PathBuf {
    voice_dir(models_root).join(format!("{id}.tzf"))
}

fn vad_path(models_root: &Path) -> PathBuf {
    voice_dir(models_root).join(VAD_FILE)
}

fn part_path(dest: &Path) -> PathBuf {
    let mut name = dest.as_os_str().to_os_string();
    name.push(".gz.part");
    PathBuf::from(name)
}

fn file_ready(path: &Path) -> bool {
    std::fs::metadata(path).map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
}

pub fn selected_pack(models_root: &Path) -> String {
    let selection = crate::engines::selection::load_selection(models_root);
    let id = selection.get(SELECTION_KEY).and_then(serde_json::Value::as_str).unwrap_or("");
    if pack_def(id).is_some() {
        id.to_string()
    } else {
        DEFAULT_PACK.to_string()
    }
}

pub fn set_selected_pack(models_root: &Path, id: &str) -> Result<(), String> {
    if pack_def(id).is_none() {
        return Err("unknown_pack".into());
    }
    crate::engines::selection::set_selection(models_root, SELECTION_KEY, id).map_err(|e| format!("{}: {e}", models_root.display()))
}

struct RecState {
    stop_tx: Sender<()>,
    path: PathBuf,
    since: Instant,
    thread: Option<std::thread::JoinHandle<()>>,
}

fn recorder() -> &'static Mutex<Option<RecState>> {
    static R: OnceLock<Mutex<Option<RecState>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(None))
}

fn peak_cell() -> &'static AtomicU32 {
    static P: OnceLock<AtomicU32> = OnceLock::new();
    P.get_or_init(|| AtomicU32::new(0))
}

struct InstallState {
    running: AtomicBool,
    paused: AtomicBool,
    done_bytes: AtomicU64,
    total_bytes: AtomicU64,
    speed_bps: AtomicU64,
    phase: Mutex<String>,
    pack: Mutex<Option<String>>,
    error: Mutex<Option<String>>,
}

impl Default for InstallState {
    fn default() -> Self {
        Self {
            running: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            done_bytes: AtomicU64::new(0),
            total_bytes: AtomicU64::new(0),
            speed_bps: AtomicU64::new(0),
            phase: Mutex::new(String::new()),
            pack: Mutex::new(None),
            error: Mutex::new(None),
        }
    }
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
pub struct PackStatus {
    pub id: String,
    pub languages: Vec<String>,
    pub download_bytes: u64,
    pub installed: bool,
    pub installed_bytes: u64,
    pub file: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadStatus {
    pub pack: String,
    pub phase: String,
    pub downloaded: u64,
    pub total: u64,
    pub speed_bps: u64,
    pub paused: bool,
    pub error: Option<String>,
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
    pub selected_pack: String,
    pub packs: Vec<PackStatus>,
    pub vad_installed: bool,
    pub models_dir: String,
    pub free_bytes: Option<u64>,
    pub download: Option<DownloadStatus>,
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
        let thread = std::thread::spawn(move || {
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
        *guard = Some(RecState { stop_tx, path: path_buf, since: Instant::now(), thread: Some(thread) });
        return Ok(());
    }

    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let thread = std::thread::spawn(move || {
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
            Ok(w) => std::sync::Arc::new(Mutex::new(Some(w))),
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

    match ready_rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(())) => {
            *guard = Some(RecState { stop_tx, path: path_buf, since: Instant::now(), thread: Some(thread) });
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
    if let Some(thread) = st.thread {
        let deadline = Instant::now() + Duration::from_secs(3);
        while !thread.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        if thread.is_finished() {
            let _ = thread.join();
        } else {
            tracing::warn!("voice recorder thread did not finish within 3 s");
        }
    }
    Ok((st.path, (elapsed * 10.0).round() / 10.0))
}

pub fn cancel() -> Result<(), String> {
    match stop() {
        Ok((path, _)) => std::fs::remove_file(path).map_err(|e| e.to_string()),
        Err(error) if error == "Not recording" => Ok(()),
        Err(error) => Err(error),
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

fn remaining_archive_bytes(dest: &Path, size: u64) -> u64 {
    let existing = std::fs::metadata(part_path(dest)).ok()
        .filter(|meta| meta.is_file() && meta.len() <= size)
        .map_or(0, |meta| meta.len());
    size - existing
}

pub fn status(models_root: &Path) -> VoiceStatus {
    let snap = mic_snapshot();
    let selected = selected_pack(models_root);
    let vad = vad_path(models_root);
    let vad_installed = file_ready(&vad);
    let mut packs = Vec::with_capacity(PACKS.len());
    let mut selected_installed = false;
    for def in PACKS {
        let path = pack_path(models_root, def.id);
        let bytes = std::fs::metadata(&path).ok().filter(|m| m.is_file()).map(|m| m.len()).unwrap_or(0);
        let installed = bytes > 0;
        if def.id == selected {
            selected_installed = installed;
        }
        packs.push(PackStatus {
            id: def.id.to_string(),
            languages: def.id.split('-').map(str::to_string).collect(),
            download_bytes: def.size + if vad_installed { 0 } else { VAD_GZ_SIZE },
            installed,
            installed_bytes: bytes,
            file: path.display().to_string(),
        });
    }
    let mut missing = 0u64;
    if !selected_installed {
        if let Some(def) = pack_def(&selected) {
            missing += remaining_archive_bytes(&pack_path(models_root, &selected), def.size);
        }
    }
    if !vad_installed {
        missing += remaining_archive_bytes(&vad, VAD_GZ_SIZE);
    }

    let st = install_state();
    let installing = st.running.load(Ordering::SeqCst);
    let paused = st.paused.load(Ordering::Relaxed);
    let total = st.total_bytes.load(Ordering::Relaxed);
    let done = st.done_bytes.load(Ordering::Relaxed);
    let phase = st.phase.lock().map(|g| g.clone()).unwrap_or_default();
    let current = st.pack.lock().ok().and_then(|g| g.clone());
    // A failed download belongs to one pack. Never offer to retry it from
    // the settings or prompt controls for another selected language.
    let last_error = st.error.lock().ok().and_then(|g| g.clone())
        .filter(|_| current.as_deref() == Some(selected.as_str()));
    let speed = if installing && !paused { st.speed_bps.load(Ordering::Relaxed) } else { 0 };
    let download = if installing {
        current.map(|pack| DownloadStatus {
            pack,
            phase: if phase.is_empty() { "download".to_string() } else { phase.clone() },
            downloaded: done,
            total,
            speed_bps: speed,
            paused,
            error: None,
        })
    } else {
        last_error.clone().and_then(|error| {
            current.map(|pack| DownloadStatus {
                pack,
                phase: String::new(),
                downloaded: done,
                total,
                speed_bps: 0,
                paused: false,
                error: Some(error),
            })
        })
    };
    let install_pct = if installing && phase == "extract" {
        100
    } else {
        (done.min(total) * 100).checked_div(total).unwrap_or(0) as u8
    };

    VoiceStatus {
        devices: input_devices(),
        recording: snap.recording,
        seconds: snap.seconds,
        level: snap.level,
        asr_installed: selected_installed && vad_installed,
        asr_model: selected_installed.then(|| selected.clone()),
        shared_from: None,
        download_bytes: missing,
        installing,
        install_pct,
        install_error: last_error,
        selected_pack: selected,
        packs,
        vad_installed,
        models_dir: voice_dir(models_root).display().to_string(),
        free_bytes: crate::setup::free_bytes(models_root),
        download,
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

fn join_words(words: &[tinyasr::Word]) -> String {
    let mut out = String::new();
    for (i, word) in words.iter().enumerate() {
        if i > 0 && !word.join && !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&word.text);
    }
    out.trim().to_string()
}

#[derive(PartialEq, Eq)]
struct VoiceFile {
    path: PathBuf,
    bytes: u64,
    modified: std::time::SystemTime,
}

impl VoiceFile {
    fn identify(path: &Path) -> Result<Self, String> {
        let meta = path.metadata().map_err(|e| format!("{}: {e}", path.display()))?;
        let modified = meta.modified().map_err(|e| format!("{}: {e}", path.display()))?;
        Ok(Self { path: path.to_path_buf(), bytes: meta.len(), modified })
    }
}

struct WarmVoice {
    files: [VoiceFile; 2],
    models: std::sync::Arc<tinyasr::Models>,
    used: Instant,
}

static WARM_VOICE: Mutex<Option<WarmVoice>> = Mutex::new(None);
const VOICE_IDLE: Duration = Duration::from_secs(60);

fn load_voice(asr_file: &Path, vad_file: &Path) -> Result<tinyasr::Models, String> {
    let asr = std::fs::read(asr_file).map_err(|e| format!("{}: {e}", asr_file.display()))?;
    let vad = std::fs::read(vad_file).map_err(|e| format!("{}: {e}", vad_file.display()))?;
    let mut models = tinyasr::Models::load(tinyasr::Files { asr: &asr, vad: &vad }).map_err(|e| format!("tinyasr: {e}"))?;
    let threads = std::thread::available_parallelism().map(|n| n.get().min(16)).unwrap_or(4);
    models.set_threads(threads);
    Ok(models)
}

// The blocking voice endpoint shares only read-only weights, never audio or session state.
fn voice_models(asr: &Path, vad: &Path) -> Result<std::sync::Arc<tinyasr::Models>, String> {
    use std::sync::Arc;
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return load_voice(asr, vad).map(Arc::new);
    };
    let files = [VoiceFile::identify(asr)?, VoiceFile::identify(vad)?];
    let mut cache = WARM_VOICE.lock().map_err(|_| "voice model cache poisoned".to_string())?;
    let models = match cache.as_ref() {
        Some(entry) if entry.files == files => Arc::clone(&entry.models),
        _ => {
            *cache = None;
            Arc::new(load_voice(asr, vad)?)
        }
    };
    let used = Instant::now();
    *cache = Some(WarmVoice { files, models: Arc::clone(&models), used });
    runtime.spawn(async move {
        tokio::time::sleep(VOICE_IDLE).await;
        // Each newer access schedules its own expiry. Never block a runtime thread on a model load.
        if let Ok(mut cache) = WARM_VOICE.try_lock() {
            if cache.as_ref().is_some_and(|entry| entry.used == used) {
                let expired = cache.take();
                tokio::task::spawn_blocking(move || drop(expired));
            }
        }
    });
    Ok(models)
}

pub fn transcribe_wav(models_root: &Path, wav: &Path) -> Result<String, String> {
    let pack = selected_pack(models_root);
    let asr_file = pack_path(models_root, &pack);
    let vad_file = vad_path(models_root);
    if !file_ready(&asr_file) || !file_ready(&vad_file) {
        return Err("asr_not_installed".to_string());
    }
    let pcm = read_wav_16k_mono(wav)?;
    if pcm.is_empty() {
        return Ok(String::new());
    }
    let models = voice_models(&asr_file, &vad_file)?;
    let mut transcription = tinyasr::Transcription::new(&models, &[], tinyasr::DEFAULT_BEAM);
    transcription.push(&pcm);
    transcription.finish();
    let mut words: Vec<tinyasr::Word> = Vec::new();
    for piece in transcription {
        words.extend(piece);
    }
    Ok(join_words(&words))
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
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn extract_gzip(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|e| format!("open {}: {e}", archive.display()))?;
    let mut gz = flate2::read::GzDecoder::new(file);
    let tmp = dest.with_file_name(format!("{}.part", dest.file_name().and_then(|n| n.to_str()).unwrap_or("voice")));
    let mut out = std::fs::File::create(&tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
    let mut buf = vec![0u8; 256 * 1024];
    let copied = (|| -> Result<(), String> {
        loop {
            let n = gz.read(&mut buf).map_err(|e| format!("unpack {}: {e}", archive.display()))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| format!("write {}: {e}", tmp.display()))?;
        }
        out.flush().map_err(|e| format!("flush {}: {e}", tmp.display()))
    })();
    drop(out);
    if let Err(e) = copied {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&tmp, dest).map_err(|e| format!("rename {}: {e}", dest.display()))
}

fn reset_part(part: &Path, out: &mut std::fs::File, hasher: &mut Sha256, file_done: &mut u64) -> Result<(), String> {
    *file_done = 0;
    *hasher = Sha256::new();
    *out = std::fs::File::create(part).map_err(|e| format!("{}: {e}", part.display()))?;
    Ok(())
}

fn open_part_stream(
    agent: &ureq::Agent,
    url: &str,
    part: &Path,
    out: &mut std::fs::File,
    hasher: &mut Sha256,
    file_done: &mut u64,
) -> Result<ureq::http::Response<ureq::Body>, String> {
    let mut start = *file_done;
    loop {
        let request = agent.get(url);
        let request = if start > 0 {
            let range = format!("bytes={start}-");
            request.header("Range", range.as_str())
        } else {
            request
        };
        match request.call() {
            Ok(resp) => {
                let status = resp.status().as_u16();
                if start > 0 && status == 416 {
                    reset_part(part, out, hasher, file_done)?;
                    start = 0;
                    continue;
                }
                if start > 0 && status == 206 {
                    return Ok(resp);
                }
                if start > 0 {
                    if !(200..300).contains(&status) {
                        return Err(format!("download {url}: HTTP {status}"));
                    }
                    // The server ignored Range and sent the whole body: start the file over.
                    reset_part(part, out, hasher, file_done)?;
                }
                if !(200..300).contains(&status) {
                    return Err(format!("download {url}: HTTP {status}"));
                }
                return Ok(resp);
            }
            Err(ureq::Error::StatusCode(416)) if start > 0 => {
                reset_part(part, out, hasher, file_done)?;
                start = 0;
            }
            Err(e) => return Err(format!("download {url}: {e}")),
        }
    }
}

fn fetch_part(
    agent: &ureq::Agent,
    url: &str,
    expected_size: u64,
    expected_sha256: &str,
    part: &Path,
    done_base: u64,
) -> Result<(), String> {
    let st = install_state();
    let existing = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    let mut file_done = if existing > 0 && existing < expected_size { existing } else { 0 };
    if existing == expected_size {
        let actual = sha256_file_hex(part)?;
        if actual.eq_ignore_ascii_case(expected_sha256) {
            st.done_bytes.store(done_base + expected_size, Ordering::Relaxed);
            return Ok(());
        }
        let _ = std::fs::remove_file(part);
    } else if existing > expected_size {
        let _ = std::fs::remove_file(part);
    }

    let mut hasher = Sha256::new();
    let mut out = if file_done > 0 {
        let mut previous = std::fs::File::open(part).map_err(|e| format!("{}: {e}", part.display()))?;
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = previous.read(&mut buf).map_err(|e| format!("read {}: {e}", part.display()))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        std::fs::OpenOptions::new().append(true).open(part).map_err(|e| format!("{}: {e}", part.display()))?
    } else {
        std::fs::File::create(part).map_err(|e| format!("{}: {e}", part.display()))?
    };
    st.done_bytes.store(done_base + file_done, Ordering::Relaxed);

    let mut buf = vec![0u8; 256 * 1024];
    loop {
        while st.paused.load(Ordering::SeqCst) {
            st.speed_bps.store(0, Ordering::Relaxed);
            std::thread::sleep(Duration::from_millis(100));
        }
        if file_done >= expected_size {
            break;
        }
        let mut resp = open_part_stream(agent, url, part, &mut out, &mut hasher, &mut file_done)?;
        st.done_bytes.store(done_base + file_done, Ordering::Relaxed);
        let mut last_time = Instant::now();
        let mut last_bytes = file_done;
        let interrupted = {
            let mut reader = resp.body_mut().as_reader();
            let mut interrupted = false;
            loop {
                let n = reader.read(&mut buf).map_err(|e| format!("read {url}: {e}"))?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n]).map_err(|e| format!("write {}: {e}", part.display()))?;
                hasher.update(&buf[..n]);
                file_done += n as u64;
                st.done_bytes.store(done_base + file_done, Ordering::Relaxed);
                let elapsed = last_time.elapsed().as_secs_f64();
                if elapsed >= 0.5 {
                    let delta = file_done.saturating_sub(last_bytes);
                    st.speed_bps.store((delta as f64 / elapsed) as u64, Ordering::Relaxed);
                    last_time = Instant::now();
                    last_bytes = file_done;
                }
                if st.paused.load(Ordering::SeqCst) {
                    interrupted = true;
                    break;
                }
            }
            interrupted
        };
        drop(resp);
        if interrupted {
            st.speed_bps.store(0, Ordering::Relaxed);
            continue;
        }
        if file_done < expected_size {
            return Err(format!("download {url}: stream ended at {file_done} of {expected_size} bytes"));
        }
        break;
    }
    out.flush().map_err(|e| format!("flush {}: {e}", part.display()))?;
    drop(out);

    let actual: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        let _ = std::fs::remove_file(part);
        return Err(format!("SHA-256 mismatch for {url}: got {actual}, expected {expected_sha256}"));
    }
    Ok(())
}

fn fetch_and_extract(url: &str, expected_size: u64, expected_sha256: &str, dest: &Path, done_base: u64) -> Result<(), String> {
    let st = install_state();
    let part = part_path(dest);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let agent = crate::setup::dl_agent().map_err(|e| format!("download agent: {e}"))?;
    if let Ok(mut g) = st.phase.lock() {
        *g = "download".to_string();
    }
    fetch_part(&agent, url, expected_size, expected_sha256, &part, done_base)?;
    if let Ok(mut g) = st.phase.lock() {
        *g = "extract".to_string();
    }
    st.speed_bps.store(0, Ordering::Relaxed);
    extract_gzip(&part, dest)?;
    let _ = std::fs::remove_file(&part);
    Ok(())
}

fn run_install(models_root: &Path, pack: &str) -> Result<(), String> {
    let dir = voice_dir(models_root);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let def = pack_def(pack).ok_or_else(|| "unknown_pack".to_string())?;
    let st = install_state();
    let mut done_base = 0u64;
    if !file_ready(&pack_path(models_root, pack)) {
        let dest = pack_path(models_root, pack);
        let url = format!("{HF_BASE}{pack}.tzf.gz");
        let existing = std::fs::metadata(part_path(&dest)).map(|m| m.len().min(def.size)).unwrap_or(0);
        st.done_bytes.store(done_base + existing, Ordering::Relaxed);
        fetch_and_extract(&url, def.size, def.sha256, &dest, done_base)?;
        done_base += def.size;
        st.done_bytes.store(done_base, Ordering::Relaxed);
    }
    if !file_ready(&vad_path(models_root)) {
        let dest = vad_path(models_root);
        let url = format!("{HF_BASE}{VAD_GZ_FILE}");
        let existing = std::fs::metadata(part_path(&dest)).map(|m| m.len().min(VAD_GZ_SIZE)).unwrap_or(0);
        st.done_bytes.store(done_base + existing, Ordering::Relaxed);
        fetch_and_extract(&url, VAD_GZ_SIZE, VAD_GZ_SHA256, &dest, done_base)?;
        done_base += VAD_GZ_SIZE;
        st.done_bytes.store(done_base, Ordering::Relaxed);
    }
    Ok(())
}

/// Starts downloading the selected (or named) pack and Silero VAD into `models/voice`.
/// Returns true when a download runs (or resumes from pause), false when everything needed is already installed.
pub fn start_install(models_root: &Path, pack: Option<String>) -> Result<bool, String> {
    if crate::netpolicy::offline(models_root) {
        return Err("offline".into());
    }
    let pack = pack.unwrap_or_else(|| selected_pack(models_root));
    let def = pack_def(&pack).ok_or_else(|| "unknown_pack".to_string())?;
    let needs_pack = !file_ready(&pack_path(models_root, &pack));
    let needs_vad = !file_ready(&vad_path(models_root));
    if !needs_pack && !needs_vad {
        return Ok(false);
    }
    let total = (if needs_pack { def.size } else { 0 }) + (if needs_vad { VAD_GZ_SIZE } else { 0 });
    // Progress counts the full archives. Disk space only needs the unread
    // part of each archive, including after a restart or a pause.
    if let Some(free) = crate::setup::free_bytes(models_root) {
        let pack_left = if needs_pack { remaining_archive_bytes(&pack_path(models_root, &pack), def.size) } else { 0 };
        let vad_left = if needs_vad { remaining_archive_bytes(&vad_path(models_root), VAD_GZ_SIZE) } else { 0 };
        if free < pack_left + vad_left {
            return Err("disk_space".into());
        }
    }
    let st = install_state();
    if st.running.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        let current = st.pack.lock().ok().and_then(|g| g.clone());
        if current.as_deref() == Some(pack.as_str()) {
            st.paused.store(false, Ordering::SeqCst);
            return Ok(true);
        }
        return Err("voice_download_busy".into());
    }
    st.paused.store(false, Ordering::SeqCst);
    st.done_bytes.store(0, Ordering::Relaxed);
    st.total_bytes.store(total, Ordering::Relaxed);
    st.speed_bps.store(0, Ordering::Relaxed);
    if let Ok(mut g) = st.phase.lock() {
        *g = "download".to_string();
    }
    if let Ok(mut g) = st.pack.lock() {
        *g = Some(pack.clone());
    }
    if let Ok(mut g) = st.error.lock() {
        *g = None;
    }
    let root = models_root.to_path_buf();
    let spawned = std::thread::Builder::new()
        .name("voice-install".into())
        .spawn(move || {
            let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_install(&root, &pack)))
                .unwrap_or_else(|_| Err("voice-install panicked".into()));
            if let Err(e) = &res {
                tracing::warn!("[ERROR] voice pack install failed: {e}");
                if let Ok(mut g) = st.error.lock() {
                    *g = Some(e.clone());
                }
            }
            if let Ok(mut g) = st.phase.lock() {
                g.clear();
            }
            st.speed_bps.store(0, Ordering::Relaxed);
            st.running.store(false, Ordering::SeqCst);
        });
    if let Err(e) = spawned {
        st.running.store(false, Ordering::SeqCst);
        return Err(format!("voice-install thread: {e}"));
    }
    Ok(true)
}

/// Pauses the running download; the `.part` file keeps what has come and `start_install` with the same pack resumes it.
pub fn pause_install() -> bool {
    let st = install_state();
    if !st.running.load(Ordering::SeqCst) {
        return false;
    }
    st.paused.store(true, Ordering::SeqCst);
    st.speed_bps.store(0, Ordering::Relaxed);
    true
}

/// Moves an installed pack (and Silero VAD when no pack is left) to the system recycle bin.
pub fn remove_pack(models_root: &Path, pack: &str) -> Result<bool, String> {
    if pack_def(pack).is_none() {
        return Err("unknown_pack".into());
    }
    let st = install_state();
    if st.running.load(Ordering::SeqCst) {
        return Err("voice_download_busy".into());
    }
    let mut removed = false;
    let path = pack_path(models_root, pack);
    let part = part_path(&path);
    if part.is_file() {
        let _ = std::fs::remove_file(&part);
    }
    if path.is_file() {
        trash::delete(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        removed = true;
    }
    let any_installed = PACKS.iter().any(|def| file_ready(&pack_path(models_root, def.id)));
    if !any_installed {
        let vad = vad_path(models_root);
        if vad.is_file() {
            trash::delete(&vad).map_err(|e| format!("{}: {e}", vad.display()))?;
            removed = true;
        }
    }
    if let Ok(mut g) = st.error.lock() {
        *g = None;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_cache_distinguishes_packs_and_replaced_files() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("en.tzf");
        let other = dir.path().join("ru.tzf");
        std::fs::write(&first, b"abc").unwrap();
        std::fs::write(&other, b"abc").unwrap();
        let before = VoiceFile::identify(&first).unwrap();
        assert!(before == VoiceFile::identify(&first).unwrap());
        assert!(before != VoiceFile::identify(&other).unwrap());
        std::fs::write(&first, b"abcd").unwrap();
        assert!(before != VoiceFile::identify(&first).unwrap());
        std::fs::remove_file(&first).unwrap();
        assert!(VoiceFile::identify(&first).is_err());
    }

    #[test]
    fn catalogue_lists_packs_with_pinned_sizes_and_hashes() {
        assert!(PACKS.len() >= 30);
        let mut ids: Vec<&str> = PACKS.iter().map(|pack| pack.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), PACKS.len());
        let default = pack_def(DEFAULT_PACK).expect("default pack");
        assert_eq!(default.size, 33_400_935);
        assert_eq!(default.sha256, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53");
        for pack in PACKS {
            assert!(pack.size > 1_000_000, "{}", pack.id);
            assert_eq!(pack.sha256.len(), 64, "{}", pack.id);
            assert!(pack.sha256.bytes().all(|b| b.is_ascii_hexdigit()), "{}", pack.id);
        }
        assert_eq!(VAD_GZ_SHA256.len(), 64);
    }

    #[test]
    fn selected_pack_is_saved_and_invalid_ids_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(selected_pack(root), DEFAULT_PACK);
        set_selected_pack(root, "zh").unwrap();
        assert_eq!(selected_pack(root), "zh");
        assert_eq!(set_selected_pack(root, "not-a-pack").unwrap_err(), "unknown_pack");
        crate::engines::selection::set_selection(root, SELECTION_KEY, "bogus").unwrap();
        assert_eq!(selected_pack(root), DEFAULT_PACK);
    }

    #[test]
    fn remaining_voice_bytes_exclude_partial_archives_but_not_oversized_files() {
        let root = tempfile::tempdir().unwrap();
        let dest = root.path().join("voice.tzf");
        let part = part_path(&dest);
        assert_eq!(remaining_archive_bytes(&dest, 10), 10);
        std::fs::write(&part, [0u8; 6]).unwrap();
        assert_eq!(remaining_archive_bytes(&dest, 10), 4);
        assert_eq!(remaining_archive_bytes(&dest, 6), 0);
        assert_eq!(remaining_archive_bytes(&dest, 5), 5);
    }

    #[test]
    fn status_reports_missing_selected_pack_and_vad_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let st = status(root);
        assert!(!st.asr_installed);
        assert_eq!(st.selected_pack, DEFAULT_PACK);
        let def = pack_def(DEFAULT_PACK).unwrap();
        assert_eq!(st.download_bytes, def.size + VAD_GZ_SIZE);
        assert!(!st.vad_installed);
        let pack = st.packs.iter().find(|pack| pack.id == DEFAULT_PACK).unwrap();
        assert!(!pack.installed);
        assert_eq!(pack.languages, vec!["en", "ru", "uk"]);
        assert!(st.packs.iter().all(|pack| !pack.installed));
        assert_eq!(transcribe_wav(root, &root.join("missing.wav")).unwrap_err(), "asr_not_installed");

        let dir_voice = voice_dir(root);
        std::fs::create_dir_all(&dir_voice).unwrap();
        std::fs::write(dir_voice.join("en-ru-uk.tzf"), b"pack").unwrap();
        let st = status(root);
        assert!(!st.asr_installed);
        assert_eq!(st.download_bytes, VAD_GZ_SIZE);

        std::fs::write(dir_voice.join(VAD_FILE), b"vad").unwrap();
        let st = status(root);
        assert!(st.asr_installed);
        assert_eq!(st.download_bytes, 0);
        assert_eq!(st.asr_model.as_deref(), Some(DEFAULT_PACK));
    }

    #[test]
    fn joining_tinyasr_words_respects_spaces_and_punctuation() {
        let word = |text: &str, join: bool| tinyasr::Word { text: text.into(), start: 0.0, end: 1.0, join };
        let words = vec![word("Hello", false), word(",", true), word("world", false), word("!", true)];
        assert_eq!(join_words(&words), "Hello, world!");
        assert_eq!(join_words(&[word("  ", false)]), "");
        assert_eq!(join_words(&[]), "");
    }

    #[test]
    fn stop_waits_for_the_recording_to_be_finalized_before_the_peak_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("tone.wav");
        let spec = hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(&source, spec).unwrap();
        for index in 0..1600 { writer.write_sample(((index as f32 * 0.1).sin() * 12_000.0) as i16).unwrap(); }
        writer.finalize().unwrap();
        let destination = dir.path().join("out.wav");
        std::env::set_var("ART_STUDIO_MIC_FILE", &source);
        start(&destination, None).unwrap();
        std::env::remove_var("ART_STUDIO_MIC_FILE");
        let (path, _) = stop().unwrap();
        assert_eq!(path, destination);
        assert!(wav_peak(&path).unwrap() > SILENT_PEAK);
        let reader = hound::WavReader::open(&path).unwrap();
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.into_samples::<i16>().count(), 1600);
    }

    #[test]
    fn extract_gzip_unpacks_atomically_and_refuses_garbage() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("a.tzf.gz.part");
        let dest = dir.path().join("a.tzf");
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(b"tinyasr-payload").unwrap();
        std::fs::write(&archive, encoder.finish().unwrap()).unwrap();
        extract_gzip(&archive, &dest).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"tinyasr-payload");
        assert!(!dest.with_file_name("a.tzf.part").exists());

        let bad = dir.path().join("bad.part");
        let bad_dest = dir.path().join("bad.tzf");
        std::fs::write(&bad, b"not a gzip stream").unwrap();
        assert!(extract_gzip(&bad, &bad_dest).is_err());
        assert!(!bad_dest.exists());
    }
}
