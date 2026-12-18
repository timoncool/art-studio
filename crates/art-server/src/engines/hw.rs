//! Resource monitor: a snapshot of the GPU (NVML) and RAM (sysinfo), served by GET /hw/snapshot, which the window
//! polls once a second. NVML and System live in lazy statics, not in AppState.

use std::sync::{Mutex, OnceLock};

use nvml_wrapper::enum_wrappers::device::TemperatureSensor;
use nvml_wrapper::Nvml;
use serde::Serialize;
use sysinfo::{Pid, System};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareSnapshot {
    pub gpu_name: String,
    pub total_vram: u64,
    pub used_vram: u64,
    pub free_vram: u64,
    pub gpu_utilization: f64,
    pub temperature: f64,
    pub power_draw: f64,
    pub power_limit: f64,
    pub process_ram: u64,
    pub total_ram: u64,
    pub used_ram: u64,
    pub message: String,
    gpu_segments: Option<GpuSegmentSample>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdapterIdentity {
    pci_bus_id: Option<String>,
    luid: Option<String>,
}

impl AdapterIdentity {
    fn matches(&self, other: &Self) -> bool {
        let pci = self.pci_bus_id.as_ref().zip(other.pci_bus_id.as_ref());
        let luid = self.luid.as_ref().zip(other.luid.as_ref());
        (pci.is_some() || luid.is_some())
            && pci.is_none_or(|(left, right)| !left.is_empty() && left == right)
            && luid.is_none_or(|(left, right)| !left.is_empty() && left == right)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GpuSegmentSample {
    adapter: AdapterIdentity,
    timestamp_ms: u64,
    source: &'static str,
    scope: &'static str,
    dedicated_used_bytes: Option<u64>,
    dedicated_total_bytes: Option<u64>,
    shared_used_bytes: Option<u64>,
    shared_limit_bytes: Option<u64>,
    processes: Option<Vec<GpuProcessSample>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GpuProcessSample {
    adapter: AdapterIdentity,
    pid: u32,
    basename: Option<String>,
    dedicated_used_bytes: Option<u64>,
    shared_used_bytes: Option<u64>,
}

fn map_gpu_segments(active: &AdapterIdentity, samples: &[GpuSegmentSample]) -> Option<GpuSegmentSample> {
    let mut matches = samples.iter().filter(|sample| active.matches(&sample.adapter));
    let mut sample = matches.next()?.clone();
    if matches.next().is_some() {
        return None;
    }
    if let Some(processes) = sample.processes.as_mut() {
        processes.retain(|process| {
            sample.adapter.matches(&process.adapter) && active.matches(&process.adapter)
        });
        for process in processes {
            process.basename = process.basename.as_deref()
                .and_then(|name| name.rsplit(['/', '\\']).next())
                .map(|name| match name.as_bytes() {
                    [drive, b':', ..] if drive.is_ascii_alphabetic() => &name[2..],
                    _ => name,
                })
                .filter(|name| !name.is_empty() && *name != "." && *name != "..")
                .map(str::to_owned);
        }
    }
    Some(sample)
}

fn nvml() -> &'static Mutex<Option<Nvml>> {
    static N: OnceLock<Mutex<Option<Nvml>>> = OnceLock::new();
    N.get_or_init(|| Mutex::new(None))
}

fn sysinfo() -> &'static Mutex<System> {
    static S: OnceLock<Mutex<System>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(System::new().expect("sysinfo has Windows, Linux and macOS")))
}

pub fn snapshot() -> HardwareSnapshot {
    let mut snap = HardwareSnapshot::default();

    // GPU через NVML (ленивая инициализация на первом опросе); карта — та, что у CUDA.
    let pci = gpu_report().pci_bus_id;
    // The legacy counters have no provider-validated segment classification.
    snap.gpu_segments = map_gpu_segments(
        &AdapterIdentity { pci_bus_id: pci.clone(), luid: None },
        &[],
    );
    let mut ng = nvml().lock().unwrap();
    if ng.is_none() {
        match Nvml::init() {
            Ok(n) => *ng = Some(n),
            Err(e) => snap.message = format!("NVML init: {e}"),
        }
    }
    if let Some(n) = ng.as_ref() {
        match our_device(n, pci.as_deref()) {
            Ok(d) => {
                snap.gpu_name = d.name().unwrap_or_else(|_| "NVIDIA GPU".into());
                if let Ok(m) = d.memory_info() {
                    snap.total_vram = m.total;
                    snap.used_vram = m.used;
                    snap.free_vram = m.free;
                }
                if let Ok(u) = d.utilization_rates() {
                    snap.gpu_utilization = u.gpu as f64;
                }
                if let Ok(t) = d.temperature(TemperatureSensor::Gpu) {
                    snap.temperature = t as f64;
                }
                if let Ok(p) = d.power_usage() {
                    snap.power_draw = p as f64 / 1000.0;
                }
                if let Ok(l) = d.power_management_limit() {
                    snap.power_limit = l as f64 / 1000.0;
                }
            }
            Err(e) => snap.message = format!("NVML device: {e}"),
        }
    } else if snap.message.is_empty() {
        snap.message = t!("hw-no-nvidia");
    }
    drop(ng);

    // RAM системы + процесса через sysinfo.
    let mut sg = sysinfo().lock().unwrap();
    sg.refresh_memory();
    snap.total_ram = sg.total_memory();
    snap.used_ram = sg.used_memory();
    let mut pids=vec![Pid::from(std::process::id() as usize)];
    let worker=super::runtime::PID.load(std::sync::atomic::Ordering::Acquire);
    if worker!=0 {pids.push(Pid::from(worker as usize));}
    sg.refresh_processes(sysinfo::ProcessesToUpdate::Some(&pids), true);
    snap.process_ram=pids.iter().filter_map(|pid|sg.process(*pid)).map(|p|p.memory()).sum();

    snap
}

/// Видеопамять карты, на которой считает CUDA, байт (NVML); 0 — карты нет или NVML не ответил.
pub fn total_vram() -> u64 {
    let pci = gpu_report().pci_bus_id;
    let mut ng = nvml().lock().unwrap();
    if ng.is_none() {
        *ng = Nvml::init().ok();
    }
    ng.as_ref()
        .and_then(|n| our_device(n, pci.as_deref()).ok())
        .and_then(|d| d.memory_info().ok())
        .map_or(0, |m| m.total)
}

/// Every NVIDIA card with its memory now, the card CUDA computes on first; empty without the driver.
pub(crate) fn cards_now() -> Vec<super::arbiter::CardNow> {
    let pci = gpu_report().pci_bus_id;
    let mut ng = nvml().lock().unwrap_or_else(|e| e.into_inner());
    if ng.is_none() {
        *ng = Nvml::init().ok();
    }
    let Some(n) = ng.as_ref() else { return Vec::new() };
    let ours = our_device(n, pci.as_deref()).ok().and_then(|d| d.index().ok());
    let mut cards: Vec<super::arbiter::CardNow> = (0..n.device_count().unwrap_or(0))
        .filter_map(|index| {
            let device = n.device_by_index(index).ok()?;
            let memory = device.memory_info().ok()?;
            Some(super::arbiter::CardNow { index, name: device.name().unwrap_or_else(|_| "NVIDIA GPU".into()), total: memory.total, free: memory.free, shared: false, live: true })
        })
        .collect();
    cards.sort_by_key(|card| (Some(card.index) != ours, card.index));
    cards
}

/// The memory of the card this process holds, as the driver counts it per process (NVML); `None` where the
/// driver does not say, which is every Windows card in the default WDDM mode (the system manages the memory,
/// not the driver): then the card's memory in use is what a run's peak is read from.
pub fn process_vram() -> Option<u64> {
    let pci = gpu_report().pci_bus_id;
    let mut ng = nvml().lock().unwrap_or_else(|e| e.into_inner());
    if ng.is_none() {
        *ng = Nvml::init().ok();
    }
    let device = our_device(ng.as_ref()?, pci.as_deref()).ok()?;
    let mut held = 0u64;
    let mut seen = false;
    for list in [device.running_compute_processes(), device.running_graphics_processes()] {
        for process in list.ok()?.into_iter().filter(|process| super::runtime::ours(process.pid)) {
            match process.used_gpu_memory {
                nvml_wrapper::enums::device::UsedGpuMemory::Used(bytes) => {
                    held += bytes;
                    seen = true;
                }
                nvml_wrapper::enums::device::UsedGpuMemory::Unavailable => return None,
            }
        }
    }
    seen.then_some(held)
}

// The graphics card against the CUDA 13 requirements: the GPU stack is built for CUDA 13, so it needs a driver
// that supports it (branch 580+) and a card no older than Turing (compute capability 7.5). The verdict comes from
// the CUDA driver itself (nvcuda.dll: cuDriverGetVersion and the attributes of device 0, the card the engines
// take); NVML only supplies the card name and driver version for display.

/// Bytes in the gigabyte memory is counted in: a "24 GB" card has 24 × 2³⁰ bytes, not 24 × 10⁹.
pub const GIB: f64 = (1u64 << 30) as f64;

/// The first driver of the CUDA 13 branch (Windows and Linux).
pub const CUDA13_DRIVER: u32 = 580;
/// The oldest architecture: CUDA 13 builds from Turing, and the engines are built for it on both platforms.
pub const CUDA13_OLDEST: (u32, u32) = (7, 5);
/// cuDriverGetVersion of a driver that supports CUDA 13.0 (1000 * major + 10 * minor).
const CUDA13_DRIVER_API: u32 = 13_000;
pub const CUDA12_OLDEST: (u32, u32) = (5, 2);
const CUDA12_DRIVER_API: u32 = 12_000;

/// Which CUDA build of an engine runs on this card: CUDA 13 where it can, else CUDA 12.9.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CudaBuild {
    Cuda13,
    Cuda12,
}

/// The CUDA build for a card of this compute capability on a driver of this CUDA version; None — neither runs.
pub fn cuda_build(compute: (u32, u32), cuda_driver: u32) -> Option<CudaBuild> {
    if cuda13_verdict(compute, cuda_driver).is_ok() {
        Some(CudaBuild::Cuda13)
    } else if compute >= CUDA12_OLDEST && cuda_driver >= CUDA12_DRIVER_API {
        Some(CudaBuild::Cuda12)
    } else {
        None
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuReport {
    /// Драйвер NVIDIA есть (nvcuda.dll грузится).
    pub nvidia: bool,
    pub name: Option<String>,
    /// Версия драйвера для показа, например "581.29" (NVML).
    pub driver_version: Option<String>,
    /// Какую CUDA поддерживает драйвер, например "13.0".
    pub cuda_driver: Option<String>,
    /// Compute capability карты 0, например "8.9".
    pub compute: Option<String>,
    /// Локальные стадии можно считать на GPU этой сборкой.
    pub cuda13_ok: bool,
    /// The CUDA build the card runs (engines that have both); None — neither.
    pub cuda_build: Option<CudaBuild>,
    /// Почему нельзя: no_nvidia | no_device | cuda_init | driver_old | gpu_old | gpu_missing.
    pub reason: Option<&'static str>,
    pub min_driver: u32,
    pub min_compute: String,
    /// PCI bus id of the card CUDA uses, by which NVML names it: NVML does not follow CUDA_VISIBLE_DEVICES.
    pub pci_bus_id: Option<String>,
    /// Every NVIDIA card in PCI bus order, the order CUDA_VISIBLE_DEVICES counts in with CUDA_DEVICE_ORDER=PCI_BUS_ID.
    pub cards: Vec<GpuCard>,
    /// The card chosen in the settings, when one is.
    pub chosen: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuCard {
    pub index: u32,
    pub name: String,
    pub memory_mb: u64,
}

impl GpuReport {
    /// Строка для колонки «драйвер» в «Первом запуске».
    pub fn summary(&self) -> Option<String> {
        let parts: Vec<String> = [
            self.name.clone(),
            self.driver_version.clone(),
            self.cuda_driver.as_ref().map(|c| format!("CUDA {c}")),
            self.compute.as_ref().map(|c| format!("CC {c}")),
        ]
        .into_iter()
        .flatten()
        .collect();
        (!parts.is_empty()).then(|| parts.join(" · "))
    }
}

/// Годится ли карта с этой compute capability на драйвере с этой версией CUDA (cuDriverGetVersion) под
/// сборку CUDA 13. Старая карта важнее старого драйвера: обновление драйвера её не спасёт.
pub fn cuda13_verdict(compute: (u32, u32), cuda_driver: u32) -> Result<(), &'static str> {
    if compute < CUDA13_OLDEST {
        Err("gpu_old")
    } else if cuda_driver < CUDA13_DRIVER_API {
        Err("driver_old")
    } else {
        Ok(())
    }
}

/// The display adapter that is not Microsoft's software one (Windows: the adapter with the most memory in the display
/// class of the registry; Linux: the first DRM card on PCI, or the one with the most memory of its own), named for the
/// log, as YuE2 Studio finds it. None without one, and on a Mac, whose one build is the processor's.
pub fn display_adapter() -> Option<String> {
    adapter().map(|adapter| adapter.name)
}

/// A display adapter as the system describes it: its name and the memory of its own, where the system says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Adapter {
    pub(crate) name: String,
    pub(crate) dedicated: Option<u64>,
}

/// The memory of the display adapter, bytes; 0 when the system does not say or when it is an integrated one. None
/// without an adapter.
pub fn display_adapter_memory() -> Option<u64> {
    adapter().map(|adapter| own_memory(adapter.dedicated.unwrap_or(0)))
}

/// An adapter that reports less than this has no memory of its own: an integrated one, whose few hundred
/// megabytes are a corner of the computer's memory, and which runs a model no better than the processor does.
const OWN_MEMORY_FLOOR: u64 = 1 << 30;

fn own_memory(bytes: u64) -> u64 {
    if bytes >= OWN_MEMORY_FLOOR {
        bytes
    } else {
        0
    }
}

static ADAPTER: Mutex<Option<Option<Adapter>>> = Mutex::new(None);

/// The adapter of `display_adapter` with its own memory. Probed once a process, and again by `probe_again`.
pub(crate) fn adapter() -> Option<Adapter> {
    ADAPTER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert_with(probe_adapter).clone()
}

/// The memory of the card the sets and the first run are chosen for: the card CUDA computes on (NVML), else the
/// display adapter's own memory, which is the card of the Vulkan build (AMD, Intel Arc). 0 — no card with memory
/// of its own is known.
pub fn card_memory() -> u64 {
    match total_vram() {
        0 => display_adapter_memory().unwrap_or(0),
        bytes => bytes,
    }
}

#[cfg(windows)]
fn probe_adapter() -> Option<Adapter> {
    use std::os::windows::process::CommandExt;
    const CLASS: &str = r"HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    let query = |value: &str| -> Option<String> {
        let output = std::process::Command::new("reg").args(["query", CLASS, "/s", "/v", value]).creation_flags(0x0800_0000).output().ok()?;
        output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    };
    best_adapter(&query("DriverDesc")?, &query("HardwareInformation.qwMemorySize")?)
}

#[cfg(any(windows, test))]
fn best_adapter(names: &str, sizes: &str) -> Option<Adapter> {
    best_adapter_with_memory(names, sizes).map(|(name, bytes)| Adapter { name, dedicated: Some(bytes) })
}

/// Joins `reg query /s` listings of the adapter names and memory sizes by their subkey and keeps the adapter with the
/// most memory that is not Microsoft's; the size is the adapter's own memory.
#[cfg(any(windows, test))]
fn best_adapter_with_memory(names: &str, sizes: &str) -> Option<(String, u64)> {
    fn values(listing: &str) -> Vec<(String, String)> {
        let mut key = String::new();
        let mut out = Vec::new();
        for line in listing.lines() {
            if line.starts_with("HKEY_") {
                key = line.trim().to_owned();
            } else if let Some((_, value)) = line.trim().split_once("    REG_") {
                if let Some((_, data)) = value.split_once("    ") {
                    out.push((key.clone(), data.trim().to_owned()));
                }
            }
        }
        out
    }
    let names = values(names);
    values(sizes)
        .into_iter()
        .filter_map(|(key, size)| {
            let bytes = u64::from_str_radix(size.trim_start_matches("0x"), 16).ok()?;
            let name = names.iter().find(|(name_key, _)| *name_key == key)?.1.clone();
            (!name.starts_with("Microsoft")).then_some((name, bytes))
        })
        .max_by_key(|(_, bytes)| *bytes)
}

/// The first DRM card on PCI, unless a later one names more memory of its own: amdgpu tells it in
/// `mem_info_vram_total`, other drivers leave it unknown.
#[cfg(all(unix, not(target_os = "macos")))]
fn probe_adapter() -> Option<Adapter> {
    let mut cards: Vec<std::path::PathBuf> = std::fs::read_dir("/sys/class/drm")
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("card") && n.len() > 4 && n[4..].chars().all(|c| c.is_ascii_digit())))
        .collect();
    cards.sort();
    let found: Vec<Adapter> = cards
        .into_iter()
        .filter_map(|path| {
            let read = |name: &str| std::fs::read_to_string(path.join("device").join(name)).ok().map(|v| v.trim().to_owned());
            let vendor = read("vendor")?;
            let device = read("device").unwrap_or_default();
            let who = match vendor.trim_start_matches("0x").to_ascii_lowercase().as_str() {
                "8086" => "Intel",
                "1002" | "1022" => "AMD",
                "10de" => "NVIDIA",
                _ => "PCI",
            };
            let dedicated = read("mem_info_vram_total").and_then(|bytes| bytes.parse::<u64>().ok());
            Some(Adapter { name: format!("{who} display adapter ({vendor}:{device})"), dedicated })
        })
        .collect();
    let first = found.first().cloned();
    found.into_iter().filter(|adapter| adapter.dedicated.is_some()).max_by_key(|adapter| adapter.dedicated).or(first)
}

#[cfg(target_os = "macos")]
fn probe_adapter() -> Option<Adapter> {
    None
}

/// Отчёт о видеокарте (считается один раз за процесс: драйвер не меняется без перезапуска приложения).
pub fn gpu_report() -> GpuReport {
    gpu_cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert_with(probe_gpu).clone()
}

fn gpu_cache() -> &'static Mutex<Option<GpuReport>> {
    static R: OnceLock<Mutex<Option<GpuReport>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(None))
}

/// Looks at the card and the driver again ("check again" of the first run): a card that was plugged in or a
/// driver that was installed since the start is seen here, display adapter included, though a driver the process
/// already loaded stays.
pub fn probe_again() -> GpuReport {
    *ADAPTER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    let report = probe_gpu();
    *gpu_cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(report.clone());
    report
}

fn probe_gpu() -> GpuReport {
    let mut r = GpuReport { min_driver: CUDA13_DRIVER, min_compute: format!("{}.{}", CUDA13_OLDEST.0, CUDA13_OLDEST.1), ..Default::default() };
    r.chosen = chosen_card();
    match cuda_driver_probe() {
        CudaProbe::NoDriver => {
            r.reason = Some("no_nvidia");
            return r;
        }
        CudaProbe::NoDevice => {
            r.nvidia = true;
            r.reason = Some("no_device");
        }
        CudaProbe::Failed(what) => {
            r.nvidia = true;
            tracing::warn!("the CUDA driver does not answer: {what}");
            r.reason = Some("cuda_init");
        }
        CudaProbe::Ok { version, compute, pci } => {
            r.nvidia = true;
            r.pci_bus_id = pci;
            r.cuda_driver = Some(format!("{}.{}", version / 1000, (version % 1000) / 10));
            r.compute = Some(format!("{}.{}", compute.0, compute.1));
            match cuda13_verdict(compute, version) {
                Ok(()) => r.cuda13_ok = true,
                Err(why) => r.reason = Some(why),
            }
            r.cuda_build = cuda_build(compute, version);
        }
    }
    let mut ng = nvml().lock().unwrap_or_else(|e| e.into_inner());
    if ng.is_none() {
        match Nvml::init() {
            Ok(n) => *ng = Some(n),
            Err(e) => tracing::warn!("NVML init: {e}; the card name and driver version are not shown"),
        }
    }
    if let Some(n) = ng.as_ref() {
        r.driver_version = n.sys_driver_version().ok();
        let count = n.device_count().unwrap_or(0);
        r.cards = (0..count)
            .filter_map(|i| {
                let d = n.device_by_index(i).ok()?;
                Some(GpuCard { index: i, name: d.name().ok()?, memory_mb: d.memory_info().map(|m| m.total >> 20).unwrap_or(0) })
            })
            .collect();
        r.name = our_device(n, r.pci_bus_id.as_deref()).and_then(|d| d.name()).ok();
        if let Some(i) = r.chosen.filter(|i| *i >= count) {
            tracing::warn!("the graphics card {i} chosen in the settings is not in this computer ({count} NVIDIA cards)");
            r.reason = Some("gpu_missing");
            r.cuda13_ok = false;
            r.cuda_build = None;
        }
    }
    r
}

/// The card chosen in the settings, as the process environment carries it (see app::runtime::apply_gpu_choice).
fn chosen_card() -> Option<u32> {
    (std::env::var("CUDA_DEVICE_ORDER").as_deref() == Ok("PCI_BUS_ID"))
        .then(|| std::env::var("CUDA_VISIBLE_DEVICES").ok()?.trim().parse().ok())
        .flatten()
}

/// The NVML device of the card CUDA uses: by its PCI bus id; with no id (a driver without cuDeviceGetPCIBusId) only a
/// single card is unambiguous.
fn our_device<'a>(n: &'a Nvml, pci: Option<&str>) -> Result<nvml_wrapper::Device<'a>, nvml_wrapper::error::NvmlError> {
    match pci {
        Some(id) => n.device_by_pci_bus_id(id),
        None if n.device_count()? == 1 => n.device_by_index(0),
        None => Err(nvml_wrapper::error::NvmlError::NotFound),
    }
}

enum CudaProbe {
    NoDriver,
    NoDevice,
    Failed(String),
    Ok { version: u32, compute: (u32, u32), pci: Option<String> },
}

#[cfg(windows)]
fn cuda_driver_probe() -> CudaProbe {
    use std::os::windows::ffi::OsStrExt;

    let wide: Vec<u16> = std::ffi::OsStr::new("nvcuda.dll").encode_wide().chain(std::iter::once(0)).collect();
    // Модуль не выгружаем: движки процесса всё равно работают через тот же драйвер.
    let module = unsafe { LoadLibraryW(wide.as_ptr()) };
    if module.is_null() {
        return CudaProbe::NoDriver;
    }
    driver_api_probe(|name| unsafe { GetProcAddress(module, name.as_ptr()) })
}

#[cfg(windows)]
extern "system" {
    fn LoadLibraryW(name: *const u16) -> *mut std::ffi::c_void;
    fn GetProcAddress(module: *mut std::ffi::c_void, name: *const u8) -> *mut std::ffi::c_void;
}

/// Linux: тот же API драйвера из libcuda.so.1, которую ставит драйвер NVIDIA.
#[cfg(not(windows))]
fn cuda_driver_probe() -> CudaProbe {
    // Модуль не выгружаем: движки процесса всё равно работают через тот же драйвер.
    let module = unsafe { libc::dlopen(c"libcuda.so.1".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
    if module.is_null() {
        return CudaProbe::NoDriver;
    }
    driver_api_probe(|name| unsafe { libc::dlsym(module, name.as_ptr().cast()) })
}

/// Версия драйвера, наличие карты и compute capability карты 0 через CUDA driver API; `sym` даёт адрес функции
/// по имени с нулём на конце.
fn driver_api_probe(sym: impl Fn(&[u8]) -> *mut std::ffi::c_void) -> CudaProbe {
    use std::ffi::c_void;
    type CuInit = unsafe extern "system" fn(u32) -> i32;
    type CuDriverGetVersion = unsafe extern "system" fn(*mut i32) -> i32;
    type CuDeviceGetCount = unsafe extern "system" fn(*mut i32) -> i32;
    type CuDeviceGetAttribute = unsafe extern "system" fn(*mut i32, i32, i32) -> i32;
    // CUdevice_attribute из cuda.h.
    const COMPUTE_CAPABILITY_MAJOR: i32 = 75;
    const COMPUTE_CAPABILITY_MINOR: i32 = 76;

    let (init, version, count, attr) = (sym(b"cuInit\0"), sym(b"cuDriverGetVersion\0"), sym(b"cuDeviceGetCount\0"), sym(b"cuDeviceGetAttribute\0"));
    if init.is_null() || version.is_null() || count.is_null() || attr.is_null() {
        return CudaProbe::Failed("the CUDA driver library without the driver API functions".into());
    }
    unsafe {
        let init = std::mem::transmute::<*mut c_void, CuInit>(init);
        let version = std::mem::transmute::<*mut c_void, CuDriverGetVersion>(version);
        let count = std::mem::transmute::<*mut c_void, CuDeviceGetCount>(count);
        let attr = std::mem::transmute::<*mut c_void, CuDeviceGetAttribute>(attr);
        let mut v = 0i32;
        let rc = version(&mut v);
        if rc != 0 {
            return CudaProbe::Failed(format!("cuDriverGetVersion: CUresult {rc}"));
        }
        let rc = init(0);
        if rc == 100 {
            return CudaProbe::NoDevice; // CUDA_ERROR_NO_DEVICE
        }
        if rc != 0 {
            return CudaProbe::Failed(format!("cuInit: CUresult {rc}"));
        }
        let mut n = 0i32;
        let rc = count(&mut n);
        if rc != 0 {
            return CudaProbe::Failed(format!("cuDeviceGetCount: CUresult {rc}"));
        }
        if n < 1 {
            return CudaProbe::NoDevice;
        }
        let (mut major, mut minor) = (0i32, 0i32);
        let rc = attr(&mut major, COMPUTE_CAPABILITY_MAJOR, 0);
        let rc2 = attr(&mut minor, COMPUTE_CAPABILITY_MINOR, 0);
        if rc != 0 || rc2 != 0 {
            return CudaProbe::Failed(format!("cuDeviceGetAttribute: CUresult {rc}/{rc2}"));
        }
        let bus = sym(b"cuDeviceGetPCIBusId\0");
        let pci = (!bus.is_null()).then(|| {
            type CuDeviceGetPciBusId = unsafe extern "system" fn(*mut u8, i32, i32) -> i32;
            let bus = std::mem::transmute::<*mut c_void, CuDeviceGetPciBusId>(bus);
            let mut buf = [0u8; 32];
            (bus(buf.as_mut_ptr(), buf.len() as i32, 0) == 0)
                .then(|| String::from_utf8_lossy(&buf[..buf.iter().position(|b| *b == 0).unwrap_or(buf.len())]).into_owned())
        }).flatten();
        CudaProbe::Ok { version: v.max(0) as u32, compute: (major.max(0) as u32, minor.max(0) as u32), pci }
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn gpu_segment_fixture_mapping() {
        const MIB: u64 = 1 << 20;
        let active = AdapterIdentity {
            pci_bus_id: Some("0000:01:00.0".into()),
            luid: Some("00000000:00000001".into()),
        };
        let wddm_identity = AdapterIdentity { pci_bus_id: None, luid: active.luid.clone() };
        let inactive = AdapterIdentity { pci_bus_id: Some("0000:03:00.0".into()), luid: None };
        let process = GpuProcessSample {
            adapter: wddm_identity.clone(),
            pid: 1234,
            basename: Some(r"C:\Users\fixture\studio.exe".into()),
            dedicated_used_bytes: Some(4608 * MIB),
            shared_used_bytes: Some(320 * MIB),
        };
        let wddm = GpuSegmentSample {
            adapter: wddm_identity,
            timestamp_ms: 1000,
            source: "wddm",
            scope: "adapter",
            dedicated_used_bytes: Some(6144 * MIB),
            dedicated_total_bytes: Some(12288 * MIB),
            shared_used_bytes: Some(640 * MIB),
            shared_limit_bytes: None,
            processes: Some(vec![
                GpuProcessSample { adapter: inactive.clone(), ..process.clone() },
                process,
            ]),
        };
        let linux = GpuSegmentSample {
            adapter: inactive.clone(),
            timestamp_ms: 1000,
            source: "drm",
            scope: "adapter",
            dedicated_used_bytes: Some(3584 * MIB),
            dedicated_total_bytes: Some(8192 * MIB),
            shared_used_bytes: None,
            shared_limit_bytes: None,
            processes: None,
        };
        let larger = GpuSegmentSample { dedicated_total_bytes: Some(24576 * MIB), ..linux.clone() };
        let snap = HardwareSnapshot {
            gpu_segments: map_gpu_segments(&active, &[larger, wddm.clone()]),
            used_ram: 4096 * MIB,
            ..HardwareSnapshot::default()
        };
        let wire = serde_json::to_value(snap).unwrap();
        assert_eq!(wire["usedRam"], json!(4096 * MIB));
        assert_eq!(wire["gpuSegments"], json!({
            "adapter": { "pciBusId": null, "luid": "00000000:00000001" },
            "timestampMs": 1000,
            "source": "wddm",
            "scope": "adapter",
            "dedicatedUsedBytes": 6144 * MIB,
            "dedicatedTotalBytes": 12288 * MIB,
            "sharedUsedBytes": 640 * MIB,
            "sharedLimitBytes": null,
            "processes": [{
                "adapter": { "pciBusId": null, "luid": "00000000:00000001" },
                "pid": 1234,
                "basename": "studio.exe",
                "dedicatedUsedBytes": 4608 * MIB,
                "sharedUsedBytes": 320 * MIB
            }]
        }));

        let wddm_without_process_source = GpuSegmentSample { processes: None, ..wddm.clone() };
        let wire = serde_json::to_value(map_gpu_segments(&active, &[wddm_without_process_source])).unwrap();
        assert_eq!(wire["processes"], json!(null));
        assert!(map_gpu_segments(&active, &[wddm.clone(), wddm.clone()]).is_none());
        let conflicting = AdapterIdentity { pci_bus_id: inactive.pci_bus_id.clone(), ..active.clone() };
        let conflicting_sample = GpuSegmentSample { adapter: conflicting, ..wddm.clone() };
        assert!(map_gpu_segments(&active, &[conflicting_sample]).is_none());
        let pci_only = AdapterIdentity { luid: None, ..active };
        assert!(map_gpu_segments(&pci_only, &[wddm]).is_none());

        let wire = serde_json::to_value(map_gpu_segments(&inactive, &[linux])).unwrap();
        assert_eq!(wire["dedicatedUsedBytes"], json!(3584 * MIB));
        assert_eq!(wire["sharedUsedBytes"], json!(null));
        assert_eq!(wire["processes"], json!(null));

        let integrated = AdapterIdentity { pci_bus_id: Some("0000:00:02.0".into()), luid: None };
        let igpu = GpuSegmentSample {
            adapter: integrated.clone(),
            timestamp_ms: 2000,
            source: "wddm",
            scope: "adapter",
            dedicated_used_bytes: Some(96 * MIB),
            dedicated_total_bytes: Some(128 * MIB),
            shared_used_bytes: Some(1408 * MIB),
            shared_limit_bytes: None,
            processes: Some(vec![GpuProcessSample {
                adapter: integrated.clone(),
                pid: 1234,
                basename: None,
                dedicated_used_bytes: None,
                shared_used_bytes: Some(768 * MIB),
            }]),
        };
        let wire = serde_json::to_value(map_gpu_segments(&integrated, std::slice::from_ref(&igpu))).unwrap();
        assert_eq!(wire["sharedUsedBytes"], json!(1408 * MIB));
        assert_eq!(wire["processes"][0]["sharedUsedBytes"], json!(768 * MIB));

        let idle = GpuSegmentSample {
            dedicated_used_bytes: Some(0),
            shared_used_bytes: None,
            processes: Some(vec![]),
            ..igpu
        };
        let wire = serde_json::to_value(map_gpu_segments(&integrated, &[idle])).unwrap();
        assert_eq!(wire["dedicatedUsedBytes"], json!(0));
        assert_eq!(wire["sharedUsedBytes"], json!(null));
        assert_eq!(wire["processes"], json!([]));
        assert!(map_gpu_segments(&integrated, &[]).is_none());
        assert_eq!(serde_json::to_value(HardwareSnapshot::default()).unwrap()["gpuSegments"], json!(null));
    }

    #[test]
    fn the_adapter_with_the_most_memory_is_named_with_its_memory() {
        let names = "HKEY_X\\0000\n    DriverDesc    REG_SZ    Microsoft Basic Display\nHKEY_X\\0001\n    DriverDesc    REG_SZ    AMD Radeon RX 7800 XT\nHKEY_X\\0002\n    DriverDesc    REG_SZ    Intel UHD\n";
        let sizes = "HKEY_X\\0000\n    HardwareInformation.qwMemorySize    REG_QWORD    0x40000000\nHKEY_X\\0001\n    HardwareInformation.qwMemorySize    REG_QWORD    0x400000000\nHKEY_X\\0002\n    HardwareInformation.qwMemorySize    REG_QWORD    0x10000000\n";
        assert_eq!(best_adapter_with_memory(names, sizes), Some(("AMD Radeon RX 7800 XT".to_string(), 16 << 30)));
    }

    #[test]
    fn an_integrated_adapter_has_no_memory_of_its_own() {
        assert_eq!(own_memory(256 << 20), 0);
        assert_eq!(own_memory(0), 0);
        assert_eq!(own_memory(8 << 30), 8 << 30);
    }

    #[test]
    fn cuda13_needs_turing_and_a_cuda13_driver() {
        assert_eq!(cuda13_verdict(CUDA13_OLDEST, 13_000), Ok(()), "самая старая карта сборки на драйвере 580");
        assert_eq!(cuda13_verdict((8, 9), 13_040), Ok(()));
        assert_eq!(cuda13_verdict((12, 0), 13_000), Ok(()));
        assert_eq!(cuda13_verdict((8, 6), 12_080), Err("driver_old"), "RTX 30 на драйвере 566");
        assert_eq!(cuda13_verdict((6, 1), 13_000), Err("gpu_old"), "Pascal CUDA 13 не поддерживает");
        assert_eq!(cuda13_verdict((7, 0), 12_000), Err("gpu_old"), "старая карта важнее старого драйвера");
        assert_eq!(cuda13_verdict((5, 2), 13_040), Err("gpu_old"));
    }

    #[test]
    fn cuda12_takes_the_cards_and_drivers_cuda13_left() {
        assert_eq!(cuda_build((8, 9), 13_040), Some(CudaBuild::Cuda13));
        assert_eq!(cuda_build((8, 6), 12_080), Some(CudaBuild::Cuda12), "RTX 30 on driver 566");
        assert_eq!(cuda_build((6, 1), 13_000), Some(CudaBuild::Cuda12), "Pascal");
        assert_eq!(cuda_build((7, 0), 12_020), Some(CudaBuild::Cuda12), "V100");
        assert_eq!(cuda_build(CUDA12_OLDEST, 12_000), Some(CudaBuild::Cuda12), "Maxwell 2 on driver 525");
        assert_eq!(cuda_build((5, 0), 13_000), None, "Maxwell 1");
        assert_eq!(cuda_build((8, 6), 11_080), None, "driver of the CUDA 11 branch");
    }

    #[test]
    fn the_report_is_consistent_on_this_machine() {
        let r = gpu_report();
        assert_eq!(r.cuda13_ok, r.reason.is_none(), "{r:?}");
        if !r.nvidia {
            assert_eq!(r.reason, Some("no_nvidia"));
        }
    }

    #[test]
    fn a_card_reads_as_its_box_says() {
        let rtx4090 = 24_564u64 << 20;
        assert_eq!(format!("{:.0}", rtx4090 as f64 / GIB), "24");
        let rtx4060 = 8_188u64 << 20;
        assert_eq!(format!("{:.0}", rtx4060 as f64 / GIB), "8");
    }

    #[test]
    fn the_registry_names_the_adapter_with_the_most_memory_of_its_own() {
        let key = r"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
        let names = format!(
            "\r\n{key}\\0000\r\n    DriverDesc    REG_SZ    Intel(R) UHD Graphics 770\r\n\r\n{key}\\0001\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7900 XTX\r\n\r\n{key}\\0002\r\n    DriverDesc    REG_SZ    Microsoft Basic Display Adapter\r\n"
        );
        let sizes = format!(
            "\r\n{key}\\0000\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x8000000\r\n\r\n{key}\\0001\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x600000000\r\n\r\n{key}\\0002\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x800000000\r\n"
        );
        assert_eq!(best_adapter(&names, &sizes), Some(Adapter { name: "AMD Radeon RX 7900 XTX".into(), dedicated: Some(24 << 30) }));
        let only_intel = format!("\r\n{key}\\0000\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x8000000\r\n");
        assert_eq!(best_adapter(&names, &only_intel), Some(Adapter { name: "Intel(R) UHD Graphics 770".into(), dedicated: Some(128 << 20) }));
    }

}
