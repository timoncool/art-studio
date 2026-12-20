//! First-run setup: the manifest of every external component (models, engine runtimes, system libraries), a check
//! of what is on disk, and a one-button download.
//!
//! Every downloaded file is pinned: Hugging Face by a commit in the URL, GitHub/PyPI/NVIDIA by a version in the path,
//! each with an exact size and SHA-256. A file is published only after its hash matches; an archive is unpacked and
//! leaves `<archive>.json` beside it (the archive's sha256 and what it put where), so "installed" means installed
//! at exactly the pinned version and removal takes away exactly what was put.
//!
//! Downloads run outside the GPU queue (the `downloads` manager; an on-demand fetch runs inside a job), in Range
//! chunks that resume after a break or restart; 429/5xx wait instead of failing; one connection budget is shared
//! by all downloads of the process.
//!
//! Delivery classes: direct files, archives (flat, picked or with their subtree), bundled files that ship beside
//! the exe and are only reported, and external components (the NVIDIA driver: a diagnostic, "download" opens a
//! site). Runtimes differ per platform (module `platform`).

mod installed;
mod selection;
pub use installed::component_status;
pub use selection::component_selection;
use installed::{archive_installed, file_installed, is_program};
#[cfg(windows)]
pub(crate) mod dll_imports;
#[cfg(test)]
pub(crate) mod testserver;

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

// ── Тип файла-члена компонента ──────────────────────────────────────────────

/// Одна закачиваемая единица компонента: закреплённый URL + относительный путь назначения (от repo_root) +
/// точный размер и SHA-256 того, что отдаёт этот URL. Для zip/wheel dest_rel задаёт каталог распаковки и имя
/// записи об установке (`<dest_rel>.json`), сам архив лежит только на время закачки (см. `Extract`).
#[derive(Clone, Debug)]
pub struct FileSpec {
    pub url: &'static str,
    /// Куда лечь ФАЙЛУ (для прямых файлов) ИЛИ имя архива в каталоге распаковки (для zip/wheel).
    pub dest_rel: &'static str,
    /// Точный размер в байтах.
    pub size: u64,
    /// SHA-256 (hex, нижний регистр): HF — lfs.oid закреплённой ревизии, GitHub — digest ассета, PyPI/NVIDIA —
    /// их манифесты.
    pub sha256: &'static str,
    pub extract: Extract,
}


/// The owned twin of `FileSpec`: a file the same machinery fetches that is not a manifest component (a file of
/// the model sites). Its strings are owned, and what the site did not state is absent instead of pinned.
#[derive(Clone, Debug, PartialEq, Serialize, serde::Deserialize)]
pub(crate) struct LooseFile {
    /// Names the file in a job's parts and keeps two downloads off one destination.
    pub(crate) id: String,
    pub(crate) url: String,
    /// Relative to the root, with `/`.
    pub(crate) dest_rel: String,
    pub(crate) size: Option<u64>,
    pub(crate) sha256: Option<String>,
    /// The site whose key the download may carry. The key itself is never kept with the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) key_of: Option<String>,
    /// What the caller finishes the install with; nothing here reads it.
    #[serde(default)]
    pub(crate) meta: Value,
}

/// A loose file on disk after its download.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Fetched {
    pub(crate) path: PathBuf,
    pub(crate) sha256: String,
    pub(crate) bytes: u64,
}

/// One file as the download machinery takes it: a pinned manifest file or a loose one, borrowed.
#[derive(Clone, Copy)]
struct Wanted<'a> {
    url: &'a str,
    dest_rel: &'a str,
    size: Option<u64>,
    sha256: Option<&'a str>,
    extract: Extract,
    bearer: Option<&'a str>,
    /// The manifest file behind it: archives and install records exist only for these.
    pinned: Option<&'a FileSpec>,
}

impl<'a> From<&'a FileSpec> for Wanted<'a> {
    fn from(f: &'a FileSpec) -> Self {
        Wanted { url: f.url, dest_rel: f.dest_rel, size: Some(f.size), sha256: Some(f.sha256), extract: f.extract, bearer: None, pinned: Some(f) }
    }
}

impl LooseFile {
    fn wanted<'a>(&'a self, bearer: Option<&'a str>) -> Wanted<'a> {
        Wanted { url: &self.url, dest_rel: &self.dest_rel, size: self.size, sha256: self.sha256.as_deref(), extract: Extract::None, bearer, pinned: None }
    }
}

/// Что делать со скачанным файлом. Архив — zip/wheel, tar.gz или tar.xz (формат по имени в dest_rel), после
/// раскладки он удаляется.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Extract {
    /// Прямой файл — оставить как есть (dest_rel = финальный путь).
    None,
    /// Все файлы плоско (только имена) в каталог dest_rel-родителя: движки-сайдкары (программа + библиотеки).
    Flat,
    /// Only ffmpeg and ffprobe, flat in a folder.
    Pick,
    /// Весь архив с сохранением поддерева: onnxruntime, чтобы `onnxruntime-*/lib/…` лёг ровно там, где его
    /// ищет dub_core::runtime::ensure_ort_dylib.
    Tree,
    /// Только динамические библиотеки платформы (*.dll / *.so*), плоско в каталог: CUDA runtime, cuDNN, cuFFT.
    Libs,
}

/// Обязательность компонента для запуска пайплайна.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Requirement {
    /// Без него analyze/render не работает — блокирует «первый запуск».
    Required,
    /// Улучшает результат, но пайплайн деградирует gracefully (напр. OCR-блюр).
    Recommended,
    /// Альтернативный вариант/квант (качается по выбору в настройках, не преселектится, не гейтит).
    Optional,
}

/// Как компонент попадает на диск.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Delivery {
    /// Качается сетью (есть file_specs с URL).
    Download,
    /// Идёт в комплекте релиза рядом с exe (VC++, OCR-модели). Не качаем; если нет — просим переустановить.
    Bundled,
    /// Часть системы, ставится вне приложения (драйвер NVIDIA). «Скачать» = открыть сайт.
    External,
}

/// Описание одного компонента манифеста.
#[derive(Clone, Debug)]
pub struct Component {
    pub id: &'static str,
    /// Человекочитаемое имя на языке окна.
    pub name: String,
    /// Назначение (что сломается без него) на языке окна.
    pub purpose: String,
    pub requirement: Requirement,
    pub delivery: Delivery,
    /// Совокупный размер компонента, байт (сумма файлов; для rolling-релизов — оценка).
    pub size: u64,
    /// Файлы к закачке (для Delivery::Download). Пусто у Bundled/External.
    pub files: &'static [FileSpec],
    /// Пути-«маркеры» (относительно repo_root): ключевые файлы, по которым видно компонент на диске. Для
    /// скачиваемого компонента установленность решают его files (см. `component_status`), маркеры —
    /// дополнительное условие и то, что снимает удаление старой установки без записи об архиве.
    pub markers: &'static [Marker],
    /// URL внешней страницы (для Delivery::External — сайт драйвера).
    pub external_url: Option<&'static str>,
}

/// Маркер наличия: путь + точный размер (0 = только существование).
#[derive(Clone, Copy, Debug)]
pub struct Marker {
    pub rel: &'static str,
    /// Точный размер (0 = не проверять).
    pub expect: u64,
}

pub const NVIDIA_DRIVER_URL: &str = "https://www.nvidia.com/Download/index.aspx";

/// Every external file the program downloads and every part of the system it needs. An engine build or a model
/// set becomes an entry here in the stage that turns it on; nothing is downloaded that is not listed.
pub fn manifest() -> Vec<Component> {
    let all = production_manifest();
    #[cfg(test)]
    let all = all.into_iter().chain(test_components()).collect();
    all
}

fn production_manifest() -> Vec<Component> {
    let mut all = vec![Component {
        id: "nvidia-driver",
        name: t!("setup-comp-nvidia-driver-name"),
        purpose: t!("setup-comp-nvidia-driver-purpose"),
        requirement: Requirement::Recommended,
        delivery: Delivery::External,
        size: 0,
        files: &[],
        markers: &[],
        external_url: Some(NVIDIA_DRIVER_URL),
    }];
    if cfg!(target_os = "macos") {
        all.retain(|c| c.id != "nvidia-driver");
    }
    all.extend(picture_components(crate::families::current()));
    all
}

/// The files pictures are made with: every file of the catalogue (`families`), one record each, and the engine
/// builds of this platform the catalogue publishes with the runtimes they need. A file another program of the
/// studios also downloads has the same address, name, size and checksum there (Dungeon Ultimate's `setup.rs`, the
/// CUDA 12 runtime of the audio.cpp server), so one copy serves both.
fn picture_components(catalogue: &crate::families::Loaded) -> Vec<Component> {
    let downloaded = |id: &'static str, name: String, purpose: String, files: &'static [FileSpec], markers: &'static [Marker]| Component {
        id,
        name,
        purpose,
        requirement: Requirement::Optional,
        delivery: Delivery::Download,
        size: files.iter().map(|file| file.size).sum(),
        files,
        markers,
        external_url: None,
    };
    let mut all: Vec<Component> = catalogue
        .downloads
        .iter()
        .map(|download| downloaded(download.id, crate::families::title(download.role, download.name), crate::families::purpose(download.role, &catalogue.doc.users(download.id)), download.files, download.markers))
        .collect();
    all.extend(catalogue.programs.iter().map(|program| downloaded(&program.program.id, in_language(&program.program.label), in_language(&program.program.purpose), program.files, program.markers)));
    all
}

/// A text of the catalogue in the window's language, else in English.
fn in_language(texts: &std::collections::BTreeMap<String, String>) -> String {
    let language = crate::i18n::language().language.to_string();
    texts.get(&language).or_else(|| texts.get("en")).cloned().unwrap_or_default()
}

/// Stand-ins the tests of the downloader run on, in the manifest only in a test build: a model of two direct
/// files, a variant of one file, a runtime that comes as an archive, a component a test keeps claimed, an
/// archive that puts a library into another component's search folder, and a runtime the installer brings.
#[cfg(test)]
fn test_components() -> Vec<Component> {
    const SMALL: &[FileSpec] = &[
        FileSpec {
            url: "https://huggingface.co/timoncool/art-studio-test/resolve/0000000000000000000000000000000000000000/test-small/model.bin",
            dest_rel: "models/test-small/model.bin",
            size: 4096,
            sha256: "1111111111111111111111111111111111111111111111111111111111111111",
            extract: Extract::None,
        },
        FileSpec {
            url: "https://huggingface.co/timoncool/art-studio-test/resolve/0000000000000000000000000000000000000000/test-small/config.json",
            dest_rel: "models/test-small/config.json",
            size: 128,
            sha256: "2222222222222222222222222222222222222222222222222222222222222222",
            extract: Extract::None,
        },
    ];
    const VARIANT: &[FileSpec] = &[FileSpec {
        url: "https://huggingface.co/timoncool/art-studio-test/resolve/0000000000000000000000000000000000000000/test-variant/model.bin",
        dest_rel: "models/test-variant/model.bin",
        size: 8192,
        sha256: "3333333333333333333333333333333333333333333333333333333333333333",
        extract: Extract::None,
    }];
    const RUNTIME: &[FileSpec] = &[FileSpec {
        url: "https://github.com/timoncool/art-studio/releases/download/test-1.0.0/test-runtime.zip",
        dest_rel: "models/test-runtime/_runtime.zip",
        size: 2048,
        sha256: "4444444444444444444444444444444444444444444444444444444444444444",
        extract: Extract::Flat,
    }];
    const BUSY: &[FileSpec] = &[FileSpec {
        url: "https://huggingface.co/timoncool/art-studio-test/resolve/0000000000000000000000000000000000000000/test-busy/model.bin",
        dest_rel: "models/test-busy/model.bin",
        size: 1024,
        sha256: "5555555555555555555555555555555555555555555555555555555555555555",
        extract: Extract::None,
    }];
    const PROVIDER: &[FileSpec] = &[FileSpec {
        url: "https://github.com/timoncool/art-studio/releases/download/test-1.0.0/test-provider.zip",
        dest_rel: "models/cuda-runtime/_test-provider.zip",
        size: 1024,
        sha256: "6666666666666666666666666666666666666666666666666666666666666666",
        extract: Extract::Flat,
    }];
    let component = |id, requirement, size, files, markers| Component {
        id,
        name: id.to_string(),
        purpose: String::new(),
        requirement,
        delivery: Delivery::Download,
        size,
        files,
        markers,
        external_url: None,
    };
    vec![
        component(
            "test-small",
            Requirement::Required,
            4224,
            SMALL,
            &[Marker { rel: "models/test-small/model.bin", expect: 4096 }, Marker { rel: "models/test-small/config.json", expect: 128 }],
        ),
        component("test-variant", Requirement::Optional, 8192, VARIANT, &[Marker { rel: "models/test-variant/model.bin", expect: 8192 }]),
        component("test-runtime", Requirement::Required, 2048, RUNTIME, &[Marker { rel: "models/test-runtime/runtime.dll", expect: 0 }]),
        component("test-busy", Requirement::Optional, 1024, BUSY, &[Marker { rel: "models/test-busy/model.bin", expect: 1024 }]),
        component("test-provider", Requirement::Required, 1024, PROVIDER, &[Marker { rel: "models/cuda-runtime/cublas64_test.dll", expect: 0 }]),
        Component {
            delivery: Delivery::Bundled,
            ..component(
                "test-system",
                Requirement::Required,
                0,
                &[],
                &[
                    Marker { rel: "models/test-system/first.dll", expect: 0 },
                    Marker { rel: "models/test-system/second.dll", expect: 0 },
                    Marker { rel: "models/test-system/third.dll", expect: 0 },
                ],
            )
        },
    ]
}

/// A component as the README tables name it: its identity, display name, requirement and files.
pub struct Download {
    pub id: &'static str,
    pub name: String,
    pub requirement: Requirement,
    pub files: &'static [FileSpec],
}

/// What the app downloads on Windows, for the README tables of `scripts/readme-downloads.rs`.
#[cfg(windows)]
pub fn windows_downloads() -> Vec<Download> {
    manifest()
        .into_iter()
        .filter(|c| c.delivery == Delivery::Download)
        .map(|c| Download { id: c.id, name: c.name, requirement: c.requirement, files: c.files })
        .collect()
}

// ── Статус одного компонента ────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentStatus {
    pub id: String,
    pub name: String,
    pub purpose: String,
    pub requirement: Requirement,
    pub delivery: Delivery,
    /// Размер закачки компонента, байт (сумма files).
    pub size: u64,
    /// External — драйвер и видеокарта годятся под CUDA 13; Download — все files закреплённой версии на месте
    /// (прямые файлы точного размера, архивы с записью об установке) и маркеры целы.
    pub installed: bool,
    /// Сколько байт закачки уже на диске: целые файлы, принятые архивы и докачанные куски .part.
    pub bytes_on_disk: u64,
    /// Сколько места на томе моделей нужно, чтобы докачать компонент (остаток + распаковка архивов).
    pub space_needed: u64,
    /// Чего не хватает (пути относительно repo_root).
    pub missing: Vec<String>,
    /// External: the graphics card, driver, CUDA and compute capability; ffmpeg: "PATH" when taken from there;
    /// vcruntime: "system" when the system folder supplies part of the DLLs.
    pub detail: Option<String>,
    /// URL внешней страницы (драйвер).
    pub external_url: Option<String>,
    /// Оценка VRAM при загрузке модели, байт (0 для движков/рантаймов без весов).
    pub vram: u64,
    /// Влезает ли модель в видеопамять карты; None — модель без весов, карты нет или стадии идут на CPU.
    pub fits_vram: Option<bool>,
    /// Программа (id из CONTRACT.md), у которой файл компонента взят в этом запуске вместо закачки.
    pub taken_from: Option<String>,
}

/// A program's name by its id (CONTRACT.md, "Program ids").
pub fn program_name(id: &str) -> &str {
    match id {
        "yue2" => "YuE2 Studio",
        "minimax" => "MiniMax Music3 Studio",
        "ace" => "ACE-Step Studio",
        "dub" => "Dub Studio",
        "speech" => "Speech Studio",
        "art" => "Art Studio",
        "dungeon" => "Dungeon Ultimate",
        "bulka" => "Bulka",
        "videosos" => "VideoSOS",
        other => other,
    }
}

fn taken() -> &'static Mutex<std::collections::BTreeMap<String, String>> {
    static TAKEN: std::sync::OnceLock<Mutex<std::collections::BTreeMap<String, String>>> = std::sync::OnceLock::new();
    TAKEN.get_or_init(Default::default)
}

/// A file another program of timoncool's has (same name and size, the folder name too), taken instead of downloaded
/// and accepted only when its SHA-256 is the pinned one; the program's id, or None when nobody has it.
fn take_from_neighbor(dest: &Path, f: &FileSpec, cancel: &dyn Fn() -> bool) -> Option<String> {
    take_neighbor_file(dest, f.size, f.sha256, cancel)
}

/// `dest` from another program of timoncool's that has a file of its name in a folder of its folder's name, of `size`
/// bytes and SHA-256 `sha256`: linked, or copied from another disk; the program's id, or None when nobody has it.
pub(crate) fn take_neighbor_file(dest: &Path, size: u64, sha256: &str, cancel: &dyn Fn() -> bool) -> Option<String> {
    let (source, app) = studio_hub_client::neighbors::find_file(dest.file_name()?, size, dest.parent().and_then(Path::file_name))?;
    let accept = |p: &Path| matches!(sha256_file(p, cancel), Ok(Some(h)) if h == sha256);
    match studio_hub_client::neighbors::take_file(&source, dest, true, accept) {
        Ok(()) => {
            tracing::info!("[OK] {} taken from {app} instead of downloading", dest.display());
            Some(app)
        }
        Err(e) => {
            tracing::warn!("{} from {app} ({}): {e}", dest.display(), source.display());
            None
        }
    }
}

/// The video memory a loaded model takes, by component id: the weights of a quantization of the catalogue count
/// with the encoder, the decoder and the working memory of their family; 0 for every other file.
fn vram_estimate(id: &str) -> u64 {
    let doc = crate::families::doc();
    let quant_of = |family: &'static crate::families::Family| family.variants.iter().find(|variant| variant.files.values().any(|file| file == id)).map(|variant| (family, variant.quant.as_str()));
    match doc.families.iter().find_map(quant_of) {
        Some((family, quant)) => crate::families::resident_bytes(doc, family, quant).unwrap_or(0),
        None => 0,
    }
}

/// The model a component is a quantization of: the family of the catalogue whose variant it is, else its id
/// up to the first `-` (`alpha`, `alpha-q6_k`).
pub(crate) fn model_group(id: &str) -> String {
    crate::families::doc()
        .families
        .iter()
        .find(|family| family.variants.iter().any(|variant| variant.files.values().any(|file| file == id)))
        .map_or_else(|| id.split('-').next().unwrap_or(id).to_string(), |family| family.id.clone())
}

/// Файл на месте и (если размер задан) ровно этого размера. Ревизии закреплены, поэтому допуска нет:
/// другой размер — другой или оборванный файл.
fn file_ok(path: &Path, size: u64) -> bool {
    std::fs::metadata(path)
        .map(|m| m.is_file() && (size == 0 || m.len() == size))
        .unwrap_or(false)
}

fn marker_ok(repo_root: &Path, m: &Marker) -> bool {
    file_ok(&repo_root.join(m.rel), m.expect)
}

/// Components whose DLLs count from the system folder too: the loader looks there before the engine's own
/// folder, so a runtime the system already has is not a missing one.
const FOUND_IN_SYSTEM_DIR: &[&str] = &[
    #[cfg(test)]
    "test-system",
];

/// Маркер-DLL лежит в системном каталоге.
fn in_system_dir(system: &Path, m: &Marker) -> bool {
    Path::new(m.rel).file_name().is_some_and(|name| file_ok(&system.join(name), m.expect))
}

#[cfg(windows)]
fn system_dir() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    let mut buf = [0u16; 1024];
    let n = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if n == 0 || n >= buf.len() {
        tracing::warn!("GetSystemDirectoryW did not answer ({}); DLLs of the system folder are not counted", std::io::Error::last_os_error());
        return None;
    }
    Some(PathBuf::from(std::ffi::OsString::from_wide(&buf[..n])))
}

#[cfg(not(windows))]
fn system_dir() -> Option<PathBuf> {
    None
}

fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

/// Каталог архивов на время закачки — на томе моделей: не забивает системный диск и переживает чистку %TEMP%.
fn download_dir(repo_root: &Path) -> PathBuf {
    repo_root.join("models").join(".download")
}

/// Куда качается файл до проверки: прямой — рядом с финальным (публикация = rename на том же томе), архив —
/// в каталог закачек.
fn part_path(repo_root: &Path, f: &FileSpec) -> PathBuf {
    part_of(repo_root, f.dest_rel, f.extract)
}

fn part_of(repo_root: &Path, dest_rel: &str, extract: Extract) -> PathBuf {
    match extract {
        Extract::None => with_suffix(&repo_root.join(dest_rel), ".part"),
        _ => download_dir(repo_root).join(format!("{}.part", dest_rel.replace('/', "_"))),
    }
}

/// Манифест завершённых чанков рядом с .part: офсеты готовых чанков (u64 LE) для докачки.
fn done_manifest_path(part: &Path) -> PathBuf {
    with_suffix(part, ".done")
}

/// Офсеты готовых чанков из манифеста (нет манифеста — ничего не готово).
fn completed_offsets(part: &Path, total: u64) -> std::collections::HashSet<u64> {
    std::fs::read(done_manifest_path(part))
        .map(|b| {
            b.as_chunks::<8>() // рваный хвост (<8 байт при килле) отбрасывается
                .0
                .iter()
                .map(|c| u64::from_le_bytes(*c))
                .filter(|off| *off < total && off % CHUNK == 0)
                .collect()
        })
        .unwrap_or_default()
}

/// Сколько байт файла уже докачано в .part (по манифесту готовых чанков).
fn resumed_bytes(part: &Path, total: u64) -> u64 {
    if total == 0 || file_len(part) != total {
        return 0;
    }
    completed_offsets(part, total).iter().map(|off| CHUNK.min(total - off)).sum()
}

// ── Запись об установке архива ───────────────────────────────────────────────

#[derive(Serialize, serde::Deserialize)]
struct ArchiveRecord {
    sha256: String,
    url: String,
    files: Vec<RecordedFile>,
    #[serde(default)]
    owned: bool,
}

#[derive(Serialize, serde::Deserialize)]
struct RecordedFile {
    /// Относительно repo_root, через '/'.
    path: String,
    size: u64,
    /// Unix seconds of the file's last change when the record was written; 0 in a record written before the
    /// time was kept.
    #[serde(default)]
    modified: u64,
}

fn record_path(repo_root: &Path, f: &FileSpec) -> PathBuf {
    with_suffix(&repo_root.join(f.dest_rel), ".json")
}

fn read_record(repo_root: &Path, f: &FileSpec) -> Option<ArchiveRecord> {
    read_record_at(&record_path(repo_root, f))
}

/// The address of the archive the install record of `f` names: what is on the disk, whatever the manifest lists now.
pub(crate) fn recorded_url(repo_root: &Path, f: &FileSpec) -> Option<String> {
    read_record(repo_root, f).map(|record| record.url)
}

fn read_record_at(p: &Path) -> Option<ArchiveRecord> {
    let text = std::fs::read_to_string(p).ok()?;
    match serde_json::from_str(&text) {
        Ok(r) => Some(r),
        Err(e) => {
            tracing::warn!("the install record {} is unreadable ({e}); the archive counts as not installed", p.display());
            None
        }
    }
}

fn modified_secs(path: &Path) -> u64 {
    std::fs::metadata(path).and_then(|meta| meta.modified()).ok().and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |since| since.as_secs())
}

/// The SHA-256 the file at `dest_rel` had when it was last read whole (a download, a file taken from a
/// neighbour, `read_and_keep_sha256`), as long as its length and its time of change are the same. None for a
/// file never read or changed since: nothing is read here but the record.
pub(crate) fn kept_sha256(repo_root: &Path, dest_rel: &str) -> Option<String> {
    let path = repo_root.join(dest_rel);
    let record = read_record_at(&with_suffix(&path, ".json"))?;
    let [file] = record.files.as_slice() else { return None };
    let same = file.path == dest_rel && file.size == file_len(&path) && file.modified != 0 && file.modified == modified_secs(&path);
    same.then_some(record.sha256)
}

/// Reads the file at `dest_rel` whole and keeps its SHA-256 beside it for `kept_sha256`. Blocks for as long as
/// the file takes to read.
pub(crate) fn read_and_keep_sha256(repo_root: &Path, dest_rel: &str, url: &str) -> Result<String, DlError> {
    let path = repo_root.join(dest_rel);
    let sha256 = sha256_file(&path, &|| false)
        .map_err(|e| DlError::new("io", t!("common-read", path = path.display().to_string(), error = e.to_string())))?
        .expect("a hash that nothing stops ends");
    write_record_at(repo_root, dest_rel, url, &sha256, std::slice::from_ref(&path))?;
    Ok(sha256)
}

fn write_record(repo_root: &Path, f: &FileSpec, written: &[PathBuf]) -> Result<(), DlError> {
    write_record_of(repo_root, f, f.sha256, written)
}

/// The record with the sha256 the file on disk has, which is the pinned one unless the file is another build.
fn write_record_of(repo_root: &Path, f: &FileSpec, sha256: &str, written: &[PathBuf]) -> Result<(), DlError> {
    write_record_at(repo_root, f.dest_rel, f.url, sha256, written)
}

fn write_record_at(repo_root: &Path, dest_rel: &str, url: &str, sha256: &str, written: &[PathBuf]) -> Result<(), DlError> {
    write_install_record(repo_root, dest_rel, url, sha256, written, false)
}

pub(crate) fn write_install_record(repo_root: &Path, dest_rel: &str, url: &str, sha256: &str, written: &[PathBuf], owned: bool) -> Result<(), DlError> {
    let files = written
        .iter()
        .map(|p| RecordedFile {
            path: p.strip_prefix(repo_root).unwrap_or(p).to_string_lossy().replace('\\', "/"),
            size: file_len(p),
            modified: modified_secs(p),
        })
        .collect();
    let rec = ArchiveRecord { sha256: sha256.to_string(), url: url.to_string(), files, owned };
    let path = with_suffix(&repo_root.join(dest_rel), ".json");
    let body = serde_json::to_vec_pretty(&rec).map_err(|e| DlError::new("io", t!("setup-install-record", error = e.to_string())))?;
    crate::platform::fs::write_atomic(&path, &body)
        .map_err(|error| DlError::new("io", t!("common-write", what = path.display().to_string(), error = error)))
}

/// Are ffmpeg and ffprobe on the system PATH? The studio calls both by name, and ffmpeg without ffprobe beside it
/// fails the first duration probe.
pub(crate) fn ffmpeg_on_path() -> bool {
    let names: &[&str] = if cfg!(windows) { &["ffmpeg.exe", "ffprobe.exe"] } else { &["ffmpeg", "ffprobe"] };
    let Some(paths) = std::env::var_os("PATH") else { return false };
    let dirs: Vec<PathBuf> = std::env::split_paths(&paths).collect();
    names.iter().all(|name| dirs.iter().any(|dir| dir.join(name).is_file()))
}

/// Место под докачку одного файла: чего ещё не занял его .part (под докачку по Range он сразу занимает полный
/// размер) плюс, для архива, двойной его размер под распаковку.
fn file_space_needed(repo_root: &Path, f: &FileSpec) -> u64 {
    if file_installed(repo_root, f) {
        return 0;
    }
    let rest = f.size - file_len(&part_path(repo_root, f)).min(f.size);
    if f.extract == Extract::None { rest } else { rest + 2 * f.size }
}

// ── Импорт готовых моделей из выбранной папки ────────────────────────────────

/// Рекурсивно собрать карту basename(lower) -> [(path, size)] под dir (лимит глубины/файлов, чтоб не уйти в
/// бесконечность на большом диске). Скрытые каталоги (.git, .download, .cache) пропускаем.
fn index_dir(dir: &Path, map: &mut std::collections::HashMap<String, Vec<(PathBuf, u64)>>, depth: usize, budget: &mut usize,
) {
    if depth > 8 || *budget == 0 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return;
    };
    for e in rd.flatten() {
        if *budget == 0 {
            return;
        }
        let p = e.path();
        let Some(name) = p.file_name().and_then(|s| s.to_str()).map(str::to_string) else { continue;
        };
        if p.is_dir() {
            if !name.starts_with('.') {
                index_dir(&p, map, depth + 1, budget);
            }
        } else {
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            map.entry(name.to_lowercase()).or_default().push((p, size));
            *budget -= 1;
        }
    }
}

/// Итог импорта: компоненты, ставшие установленными, число положенных файлов и ошибки по файлам.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub imported: Vec<String>,
    pub files: usize,
    pub errors: Vec<String>,
}

/// Положить src на место dest: жёсткая ссылка (тот же том — мгновенно и без второй копии гигабайт), иначе
/// копия через .part + rename (частичной копии под финальным именем не бывает). The file already at dest is replaced
/// only by a finished link or copy: a link that fails (another drive) leaves it as it was.
fn adopt_file(src: &Path, dest: &Path, copy: bool) -> std::io::Result<()> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = with_suffix(dest, ".import");
    if tmp.exists() {
        std::fs::remove_file(&tmp)?;
    }
    if let Err(e) = std::fs::hard_link(src, &tmp) {
        if !copy {
            return Err(e);
        }
        std::fs::copy(src, &tmp)?;
    }
    std::fs::rename(&tmp, dest).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Импорт готовых весов из папки без закачки: для каждого недостающего ПРЯМОГО файла компонента ищем в src_dir
/// файл того же имени и ТОЧНО того же размера. Архивные компоненты (движки, CUDA) не импортируются: по россыпи
/// файлов не проверить, что это закреплённая версия, — их докачивает «Первый запуск».
pub fn import_from_dir(repo_root: &Path, src_dir: &Path, only: Option<&str>, copy: bool, same_folder: bool) -> ImportReport {
    let mut map = std::collections::HashMap::new();
    let mut budget = 200_000usize;
    index_dir(src_dir, &mut map, 0, &mut budget);
    let mut report = ImportReport::default();
    for c in manifest() {
        if c.delivery != Delivery::Download || only.is_some_and(|id| c.id != id) {
            continue;
        }
        let mut any = false;
        for f in c.files.iter().filter(|f| f.extract == Extract::None) {
            let dest = repo_root.join(f.dest_rel);
            if file_ok(&dest, f.size) {
                continue;
            }
            // у соседней программы — ещё и та же папка модели: config.json и словари совпадают по имени и размеру у
            // разных моделей, а контрольной суммы, которая отличила бы их, здесь нет
            let folder = dest.parent().and_then(Path::file_name);
            let in_place = |p: &Path| !same_folder || p.parent().and_then(Path::file_name) == folder;
            let src = match c.markers.iter().find(|m| m.rel == f.dest_rel) {
                Some(m) => pick_import_source(&c, m, &map).filter(|p| file_len(p) == f.size && in_place(p)),
                None => Path::new(f.dest_rel)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_lowercase())
                    .and_then(|base| map.get(&base))
                    .and_then(|cands| cands.iter().find(|(p, sz)| *sz == f.size && in_place(p)))
                    .map(|(p, _)| p),
            };
            let Some(src) = src else { continue };
            match adopt_file(src, &dest, copy) {
                Ok(()) => {
                    let part = part_path(repo_root, f);
                    let _ = std::fs::remove_file(done_manifest_path(&part));
                    let _ = std::fs::remove_file(&part);
                    report.files += 1;
                    any = true;
                }
                Err(e) => {
                    report.errors.push(format!("{} -> {}: {e}", src.display(), dest.display()))
                }
            }
        }
        if any && component_status(repo_root, &c).installed {
            report.imported.push(c.id.to_string());
        }
    }
    report
}

/// Missing weights from the folders of neighbouring programs (YuE2, MiniMax, ...) by the same import as from the
/// user's folder: file name, exact size and the same model folder. At startup only hard links (no space is spent);
/// before a download, and by copy when the program is on another disk, it is still faster than the network. Returns
/// (component, program).
pub fn import_from_neighbors(repo_root: &Path, neighbors: &[(String, PathBuf)], copy: bool) -> Vec<(String, String)> {
    let mut took = Vec::new();
    for (app, dir) in neighbors {
        for id in import_from_dir(repo_root, dir, None, copy, true).imported {
            lock(taken()).insert(id.clone(), app.clone());
            took.push((id, app.clone()));
        }
    }
    took
}

// ── Место на диске ───────────────────────────────────────────────────────────

/// Свободное место на томе пути (для пользователя, с учётом квот), байт. Путь может ещё не существовать —
/// берём ближайший существующий каталог. None — ОС не ответила: место тогда не проверяем.
#[cfg(windows)]
pub fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let dir = path.ancestors().find(|p| p.is_dir())?;
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut avail = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, std::ptr::null_mut(), std::ptr::null_mut(),
        ) };
    (ok != 0).then_some(avail)
}

#[cfg(windows)]
extern "system" {
    fn GetDiskFreeSpaceExW(dir: *const u16, free_to_caller: *mut u64, total: *mut u64, total_free: *mut u64,
    ) -> i32;
    fn GetSystemDirectoryW(buf: *mut u16, size: u32) -> u32;
}

#[cfg(not(windows))]
pub fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let dir = path.ancestors().find(|p| p.is_dir())?;
    let c_path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let ok = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) } == 0;
    ok.then(|| stat.f_bavail as u64 * stat.f_frsize as u64)
}

/// Отказ, если на томе моделей меньше места, чем нужно под докачку `need` байт.
fn ensure_space(repo_root: &Path, need: u64) -> Result<(), DlError> {
    ensure_space_at(&repo_root.join("models"), need)
}

fn ensure_space_at(path: &Path, need: u64) -> Result<(), DlError> {
    match free_bytes(path) {
        Some(free) if free < need => Err(DlError::new(
            "disk_space",
            t!("setup-disk-space", need = format!("{:.1}", need as f64 / 1e9), free = format!("{:.1}", free as f64 / 1e9), path = path.display().to_string()),
        )
        .with(json!({ "need_bytes": need, "free_bytes": free, "path": path.display().to_string() }))),
        _ => Ok(()),
    }
}

/// Проверка места под докачку выбранных компонентов до старта (без хэширования — по размерам и записям).
pub fn check_space(repo_root: &Path, ids: &[String]) -> Result<(), DlError> {
    let need: u64 = manifest()
        .iter()
        .filter(|c| c.delivery == Delivery::Download && ids.iter().any(|x| x == c.id))
        .flat_map(|c| c.files.iter())
        .map(|f| file_space_needed(repo_root, f))
        .sum();
    ensure_space(repo_root, need)
}

/// Размер `sz` годится для маркера: неизвестный expect — любой, иначе в пределах ±3% от expect.
fn import_size_fits(m: &Marker, sz: u64) -> bool {
    m.expect == 0 || sz.abs_diff(m.expect).saturating_mul(100) <= m.expect.saturating_mul(3)
}

/// The source file for marker `m` of component `c` from the index `map` (lower-case basename -> files).
/// A candidate is a file with the same name and a fitting size (an exact one first). A source folder is dropped when
/// it holds a same-named file of ANOTHER marker of the same destination folder with an unfitting size: those are
/// files of another model, so two variants with equal file names never mix in one folder.
fn pick_import_source<'a>(
    c: &Component,
    m: &Marker,
    map: &'a std::collections::HashMap<String, Vec<(PathBuf, u64)>>,
) -> Option<&'a PathBuf> {
    let base_of = |rel: &str| {
        Path::new(rel).file_name().and_then(|s| s.to_str()).map(|s| s.to_lowercase())
    };
    let cands = map.get(&base_of(m.rel)?)?;
    let others: Vec<Marker> = manifest().into_iter().filter(|o| o.id != c.id).flat_map(|o| o.markers.iter().copied()).collect();
    let fits = |marker: &Marker, sz: u64| {
        import_size_fits(marker, sz)
            && !others.iter().any(|o| o.expect == sz && o.expect != marker.expect && base_of(o.rel) == base_of(marker.rel))
    };
    let dest_dir = Path::new(m.rel).parent();
    let siblings: Vec<&Marker> = c
        .markers
        .iter()
        .filter(|s| s.rel != m.rel && Path::new(s.rel).parent() == dest_dir)
        .collect();
    let dir_conflicts = |dir: Option<&Path>| {
        siblings.iter().any(|s| {
            base_of(s.rel)
                .and_then(|b| map.get(&b))
                .is_some_and(|files| {
                    files.iter().any(|(p, sz)| p.parent() == dir && !fits(s, *sz))
                })
        })
    };
    let ok: Vec<&(PathBuf, u64)> = cands
        .iter()
        .filter(|(p, sz)| fits(m, *sz) && !dir_conflicts(p.parent()))
        .collect();
    ok.iter()
        .find(|(_, sz)| m.expect != 0 && *sz == m.expect)
        .or_else(|| ok.first())
        .map(|(p, _)| p)
}

// ── Удаление компонентов ─────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalReport {
    pub removed: Vec<String>,
    pub freed_bytes: u64,
    /// Файлы, которые не удалось снять (например, заняты работающим движком).
    pub errors: Vec<String>,
}

/// Removes downloaded components and frees the space: direct files, everything their archives put (by the install
/// record: in shared folders only a component's own files go), unfinished .part/.done files and markers of an old
/// install without a record. `after_remove` runs under the same claim for each component, even when its files are
/// gone. A running download of these components is left alone (refused as "busy").
pub(crate) fn remove_files(repo_root: &Path, ids: &[String], after_remove: impl Fn(&str) -> Vec<String>) -> Result<RemovalReport, DlError> {
    let all = manifest();
    let mut targets: Vec<&Component> = Vec::new();
    for id in ids {
        let c = all
            .iter()
            .find(|c| c.id == id)
            .ok_or_else(|| DlError::new("unknown_component", t!("setup-unknown-component", id = id.to_string())))?;
        if c.delivery != Delivery::Download {
            return Err(DlError::new("not_removable", t!("setup-not-removable", id = id.to_string()),
            ));
        }
        targets.push(c);
    }
    let claim_ids: Vec<String> = targets.iter().map(|c| c.id.to_string()).collect();
    let Some(_claim) = try_claim(&claim_ids) else {
        return Err(DlError::new("busy", t!("setup-component-busy"),
        ));
    };
    let mut report = RemovalReport::default();
    for c in targets {
        let before = report.freed_bytes;
        let mut touched: Vec<PathBuf> = Vec::new();
        let mut drop_file = |p: &Path, report: &mut RemovalReport| {
            let Ok(meta) = std::fs::metadata(p) else { return;
            };
            if !meta.is_file() {
                return;
            }
            match std::fs::remove_file(p) {
                Ok(()) => {
                    report.freed_bytes += meta.len();
                    touched.push(p.to_path_buf());
                }
                Err(e) => report.errors.push(format!("{}: {e}", p.display())),
            }
        };
        for f in c.files {
            let part = part_path(repo_root, f);
            drop_file(&part, &mut report);
            drop_file(&done_manifest_path(&part), &mut report);
            if f.extract == Extract::None {
                drop_file(&repo_root.join(f.dest_rel), &mut report);
                drop_file(&record_path(repo_root, f), &mut report);
            } else {
                if let Some(rec) = read_record(repo_root, f) {
                    for x in &rec.files {
                        drop_file(&repo_root.join(&x.path), &mut report);
                    }
                }
                drop_file(&record_path(repo_root, f), &mut report);
            }
        }
        for m in c.markers {
            drop_file(&repo_root.join(m.rel), &mut report);
        }
        prune_empty_dirs(repo_root, &touched);
        if report.freed_bytes > before {
            report.removed.push(c.id.to_string());
        }
        report.errors.extend(after_remove(c.id));
    }
    Ok(report)
}

/// Снять опустевшие каталоги после удаления (вверх до models/ или tools/, сами они остаются).
fn prune_empty_dirs(repo_root: &Path, removed: &[PathBuf]) {
    let stops = [repo_root.join("models"), repo_root.join("tools"), repo_root.to_path_buf(),
    ];
    for p in removed {
        let mut dir = p.parent();
        while let Some(d) = dir {
            if stops.iter().any(|s| s == d) || !d.starts_with(repo_root) {
                break;
            }
            if std::fs::remove_dir(d).is_err() {
                break; // не пуст (или занят) — выше тем более не пуст
            }
            dir = d.parent();
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
//  ЗАКАЧКА (фоновый менеджер downloads или on-demand догрузка внутри джобы)
// ═══════════════════════════════════════════════════════════════════════════

/// Колбэк прогресса скачивания: менеджер пишет его в своё состояние, джоба — в SSE.
pub type ProgressCb<'a> = dyn Fn(Value) + 'a;

/// Ошибка закачки: код для UI/агента и подробность для журнала.
#[derive(Clone, Debug)]
pub struct DlError {
    pub code: &'static str,
    pub detail: String,
    /// What a program acts on beside the words: the bytes needed and free of `disk_space`, the status and the
    /// address of `http_status` and `link_expired`.
    pub details: Option<Value>,
}

impl DlError {
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        DlError { code, detail: detail.into(), details: None }
    }

    pub(crate) fn with(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }
}

/// A file outside the manifest whose address stopped answering (403 or 410, as a signed link of a model site
/// does when it runs out): the site is asked for the address again and the download goes on.
pub(crate) const LINK_EXPIRED: &str = "link_expired";

impl std::fmt::Display for DlError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.detail)
    }
}

/// Код «остановлено пользователем»: закачка на паузе, .part и манифесты чанков остаются для докачки.
pub const CANCELLED: &str = "cancelled";

fn cancelled() -> DlError {
    DlError::new(CANCELLED, t!("setup-paused"))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ── Занятые компоненты: один писатель на компонент ───────────────────────────
//
// Фоновая закачка и on-demand догрузка внутри джобы могут идти одновременно; два писателя в один .part
// испортили бы файл. Компонент «занят» на всё время закачки — вторая закачка того же компонента ждёт первую
// (и затем видит файл готовым), закачки разных компонентов идут параллельно в общем бюджете соединений.

struct Claims {
    ids: Mutex<std::collections::HashSet<String>>,
    freed: Condvar,
}

fn claims() -> &'static Claims {
    static C: OnceLock<Claims> = OnceLock::new();
    C.get_or_init(|| Claims { ids: Mutex::new(Default::default()), freed: Condvar::new(),
    })
}

struct ClaimGuard {
    ids: Vec<String>,
}

impl Drop for ClaimGuard {
    fn drop(&mut self) {
        let c = claims();
        let mut held = lock(&c.ids);
        for id in &self.ids {
            held.remove(id);
        }
        c.freed.notify_all();
    }
}

fn try_claim(ids: &[String]) -> Option<ClaimGuard> {
    let mut held = lock(&claims().ids);
    if ids.iter().any(|id| held.contains(id)) {
        return None;
    }
    held.extend(ids.iter().cloned());
    Some(ClaimGuard { ids: ids.to_vec() })
}

fn claim(ids: &[String], stop: &dyn Fn() -> bool, on_wait: &dyn Fn(),
) -> Result<ClaimGuard, DlError> {
    let mut told = false;
    loop {
        if let Some(g) = try_claim(ids) {
            return Ok(g);
        }
        if stop() {
            return Err(cancelled());
        }
        if !told {
            on_wait();
            told = true;
        }
        let c = claims();
        let held = lock(&c.ids);
        let _ = c.freed.wait_timeout(held, Duration::from_millis(500));
    }
}

// ── Бюджет соединений и ожидание сервера ─────────────────────────────────────

// Общий пул соединений на ВЕСЬ процесс: сколько бы закачек ни шло, одновременно открыто не больше POOL_SLOTS
// соединений. 4, не 16: HF Xet-CAS (cas-bridge.xethub.hf.co — туда уехали все альт-кванты) роняет соединения
// при высокой параллели, файл собирается с дырами. Слот держится всё время передачи тела, а не только запроса.
const POOL_SLOTS: usize = 4;
const CHUNK: u64 = 16 * 1024 * 1024; // 16МБ на задачу — балансирует очередь между большими и мелкими файлами
/// Попыток на один кусок/пробу при сетевом сбое (экспоненциальная пауза 0.5, 1, 2… с). Ожидание по 429/5xx
/// попытки не тратит.
const RETRIES: u32 = 8;
/// Сколько всего можно ждать сервер, отвечающий 429/5xx, прежде чем сдаться: лимиты HF сбрасываются минутами.
const RATE_LIMIT_BUDGET_S: u64 = 20 * 60;
/// Ниже стольких оставшихся запросов в окне RateLimit закачка сама ждёт сброса окна, а не упирается в 429.
const KEEP_IN_RESERVE: u64 = 25;

struct Slots {
    used: Mutex<usize>,
    freed: Condvar,
}

fn slots() -> &'static Slots {
    static S: OnceLock<Slots> = OnceLock::new();
    S.get_or_init(|| Slots { used: Mutex::new(0), freed: Condvar::new(),
    })
}

struct SlotGuard;

impl Drop for SlotGuard {
    fn drop(&mut self) {
        let s = slots();
        *lock(&s.used) -= 1;
        s.freed.notify_one();
    }
}

fn acquire_slot(stop: &dyn Fn() -> bool) -> Result<SlotGuard, DlError> {
    let s = slots();
    let mut used = lock(&s.used);
    loop {
        if *used < POOL_SLOTS {
            *used += 1;
            return Ok(SlotGuard);
        }
        if stop() {
            return Err(cancelled());
        }
        used = s.freed.wait_timeout(used, Duration::from_millis(200)).unwrap_or_else(|e| e.into_inner()).0;
    }
}

/// До какого момента все закачки процесса не шлют запросов (сервер попросил подождать).
fn hold_until() -> &'static Mutex<Option<Instant>> {
    static H: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    H.get_or_init(|| Mutex::new(None))
}

/// Секунд, сколько закачка сейчас ждёт сервер (0 — не ждёт). Идёт в прогресс: очередь, а не зависание.
static WAITING: AtomicU64 = AtomicU64::new(0);

pub fn waiting_for_server() -> u64 {
    WAITING.load(Ordering::Relaxed)
}

fn hold_off(secs: u64) {
    let until = Instant::now() + Duration::from_secs(secs);
    let mut h = lock(hold_until());
    if h.is_none_or(|t| t < until) {
        *h = Some(until);
    }
}

fn wait_for_server(stop: &dyn Fn() -> bool) -> Result<(), DlError> {
    loop {
        let until = *lock(hold_until());
        match until {
            Some(t) if t > Instant::now() => {
                WAITING.store((t - Instant::now()).as_secs().max(1), Ordering::Relaxed);
                if stop() {
                    return Err(cancelled());
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            _ => {
                WAITING.store(0, Ordering::Relaxed);
                return Ok(());
            }
        }
    }
}

fn sleep_or_stop(d: Duration, stop: &dyn Fn() -> bool) -> Result<(), DlError> {
    let end = Instant::now() + d;
    while Instant::now() < end {
        if stop() {
            return Err(cancelled());
        }
        std::thread::sleep((end - Instant::now()).min(Duration::from_millis(100)));
    }
    Ok(())
}

/// Окно лимита из заголовка RateLimit (черновик IETF, так его шлёт HF): `"resolvers";r=2871;t=143` —
/// (запросов осталось, секунд до сброса).
fn parse_rate_limit(v: &str) -> Option<(u64, u64)> {
    let field = |name: &str| {
        v.split(';')
            .filter_map(|p| p.trim().split_once('='))
            .find(|(k, _)| k.trim() == name)
            .and_then(|(_, x)| x.trim().parse::<u64>().ok())
    };
    Some((field("r")?, field("t").unwrap_or(300)))
}

fn header_str<'a>(h: &'a ureq::http::HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).and_then(|v| v.to_str().ok())
}

/// Сколько ждать по ответу 429/5xx: Retry-After (секунды), иначе сброс окна RateLimit, иначе 30 с.
fn asked_to_wait(h: &ureq::http::HeaderMap) -> u64 {
    header_str(h, "retry-after")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .or_else(|| {
            header_str(h, "ratelimit").and_then(parse_rate_limit).map(|w| w.1)
        })
        .unwrap_or(30)
        .clamp(1, 310)
}

type Resp = ureq::http::Response<ureq::Body>;

/// Один GET со слотом из общего бюджета. 429/5xx — не ошибка, а очередь: ждём, сколько попросил сервер, не
/// тратя попыток; слот на время ожидания отпускается. Вернувшийся слот держать до конца чтения тела.
fn send(agent: &ureq::Agent, url: &str, bearer: Option<&str>, range: Option<(u64, u64)>, stop: &dyn Fn() -> bool,
) -> Result<(Resp, SlotGuard), DlError> {
    let mut waited = 0u64;
    loop {
        wait_for_server(stop)?;
        let slot = acquire_slot(stop)?;
        let mut req = agent.get(url);
        // the agent drops the header when the site redirects to its storage, so a key reaches only its own host
        if let Some(key) = bearer {
            req = req.header("Authorization", &format!("Bearer {key}"));
        }
        if let Some((a, b)) = range {
            // Заглохшее соединение (Xet под нагрузкой) иначе висит вечно: кусок — не дольше 10 минут, потом повтор.
            req = req
                .header("Range", &format!("bytes={a}-{b}"))
                .config()
                .timeout_recv_body(Some(Duration::from_secs(600)))
                .build();
        }
        let resp = req.call().map_err(|e| DlError::new("network", format!("{url}: {e}")))?;
        let status = resp.status().as_u16();
        if status == 429 || (500..600).contains(&status) {
            let pause = asked_to_wait(resp.headers());
            drop(resp);
            drop(slot);
            if waited + pause > RATE_LIMIT_BUDGET_S {
                return Err(DlError::new(
                    "rate_limited",
                    t!("setup-rate-limited", url = url.to_string(), status = status, minutes = waited / 60),
                ));
            }
            waited += pause;
            hold_off(pause);
            continue;
        }
        if let Some((left, resets)) = header_str(resp.headers(), "ratelimit").and_then(parse_rate_limit) {
            if left < KEEP_IN_RESERVE {
                hold_off(resets.clamp(1, 310));
            }
        }
        return Ok((resp, slot));
    }
}

/// Построить ureq-агента для закачки. Статусы 4xx/5xx читаем сами (429 и заголовки ожидания). Прокси из
/// active.json — все запросы через него; иначе Config::default берёт HTTP(S)_PROXY из env.
pub(crate) fn dl_agent() -> Result<ureq::Agent, DlError> {
    let mut cfg = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .accept_encoding("identity")
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        // certificates by the system's store, as reqwest does: a proxy or antivirus that re-signs HTTPS with its own
        // root installed in Windows is trusted there, not in the bundled webpki roots
        .tls_config(ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build());
    // Маршрут прокси для Hugging Face, откуда идут модели (свой / как в Windows / напрямую). ureq не спрашивает
    // прокси на каждый запрос, поэтому агент строится на каждую закачку — смена прокси действует со следующей.
    if let Some(url) = dub_llm::net::proxy_url_for("https://huggingface.co/") {
        cfg = cfg.proxy(Some(dl_proxy(&url).map_err(|e| DlError::new("proxy", e))?));
    }
    Ok(cfg.build().into())
}


/// An agent that goes straight to the address, for the loopback server of the tests.
#[cfg(test)]
pub(crate) fn direct_agent() -> ureq::Agent {
    ureq::Agent::config_builder().http_status_as_error(false).timeout_connect(Some(Duration::from_secs(5))).proxy(None).build().into()
}

/// ureq-прокси из адреса маршрута. Строителю ureq логин и пароль отдаются раскодированными: он сам кодирует их в
/// свой адрес и шлёт прокси как есть. Логин и пароль, которые ureq отдал бы прокси иными, — ошибка с причиной, а не
/// неверный пароль у прокси.
fn dl_proxy(url: &reqwest::Url) -> Result<ureq::Proxy, String> {
    use ureq::ProxyProtocol;
    let shown = dub_llm::net::masked(url.as_str());
    let protocol = match url.scheme() {
        "http" => ProxyProtocol::Http,
        "https" => ProxyProtocol::Https,
        "socks4" => ProxyProtocol::Socks4,
        "socks4a" => ProxyProtocol::Socks4A,
        "socks5" => ProxyProtocol::Socks5,
        "socks5h" => ProxyProtocol::Socks5h,
        other => return Err(t!("setup-proxy-scheme", proxy = shown.to_string(), scheme = other.to_string())),
    };
    let host = url.host_str().filter(|host| !host.is_empty()).ok_or_else(|| t!("setup-proxy-no-host", proxy = shown.to_string()))?;
    let port = url.port_or_known_default().ok_or_else(|| t!("setup-proxy-no-port", proxy = shown.to_string()))?;
    let user = dub_llm::net::decode_userinfo(url.username());
    let password = url.password().map(dub_llm::net::decode_userinfo);
    let mut builder = ureq::Proxy::builder(protocol).host(host).port(port);
    if !user.is_empty() || password.is_some() {
        builder = builder.username(&user);
    }
    if let Some(password) = &password {
        builder = builder.password(password);
    }
    let unfit = || t!("setup-proxy-credentials", proxy = shown.to_string());
    let proxy = builder.build().map_err(|e| format!("{} ({e})", unfit()))?;
    let sent_user = proxy.username().unwrap_or_default();
    let sent_password = proxy.password();
    let carried = match protocol {
        // CONNECT шлёт base64 от «логин:пароль»: прокси делит его по первому двоеточию.
        ProxyProtocol::Http | ProxyProtocol::Https => {
            format!("{sent_user}:{}", sent_password.unwrap_or_default()) == format!("{user}:{}", password.as_deref().unwrap_or_default())
        }
        _ => sent_user == user && sent_password == password.as_deref(),
    };
    if !carried || proxy.host() != host || proxy.port() != port {
        return Err(unfit());
    }
    Ok(proxy)
}

/// Размер файла + поддержка byte-range: 1-байтовый ranged-пробник. HF CDN (в т.ч. Xet-CAS) отдаёт 206 +
/// content-range на ureq-запрос (reqwest/curl-UA CAS душит 403). Сетевой сбой — повтор с паузой.
fn probe(agent: &ureq::Agent, url: &str, bearer: Option<&str>, stop: &dyn Fn() -> bool) -> Result<(u64, bool), DlError> {
    let mut last = String::new();
    for attempt in 0..RETRIES {
        match probe_once(agent, url, bearer, stop) {
            Ok(v) => return Ok(v),
            Err(e) if e.code != "network" => return Err(e),
            Err(e) => last = e.detail,
        }
        sleep_or_stop(Duration::from_millis(500 << attempt.min(7)), stop)?;
    }
    Err(DlError::new("network", t!("setup-start-failed", url = url.to_string(), retries = RETRIES, error = last.clone()),
    ))
}

fn probe_once(agent: &ureq::Agent, url: &str, bearer: Option<&str>, stop: &dyn Fn() -> bool,
) -> Result<(u64, bool), DlError> {
    let (resp, _slot) = send(agent, url, bearer, Some((0, 0)), stop)?;
    let status = resp.status().as_u16();
    let header_num = |name: &str, last_part: bool| {
        header_str(resp.headers(), name)
            .map(|s| {
                if last_part { s.rsplit('/').next().unwrap_or("") } else { s }
            })
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0)
    };
    if status == 206 {
        let total = header_num("content-range", true);
        if total > 0 {
            return Ok((total, true));
        }
    }
    if !(200..300).contains(&status) {
        return Err(DlError::new("http_status", t!("setup-http-status", url = url.to_string(), status = status)).with(json!({ "status": status, "url": url })));
    }
    Ok((header_num("content-length", false), false))
}

#[cfg(windows)]
fn write_at(f: &File, buf: &[u8], off: u64) -> std::io::Result<usize> {
    use std::os::windows::fs::FileExt;
    f.seek_write(buf, off)
}
#[cfg(not(windows))]
fn write_at(f: &File, buf: &[u8], off: u64) -> std::io::Result<usize> {
    use std::os::unix::fs::FileExt;
    f.write_at(buf, off)
}

/// Скачать ОДИН диапазон [start,end] в общий файл по офсету (write_at, без seek-гонок). HF Xet-CAS роняет
/// соединения под параллелью или отдаёт неполный range — это транзиентно, повтор спасает. downloaded —
/// счётчик прогресса; вклад неудачной попытки откатываем, чтобы повтор не задвоил прогресс. Принимается только
/// 206 + РОВНО (end-start+1) байт, иначе дыра в файле.
#[allow(clippy::too_many_arguments)]
fn download_range(
    agent: &ureq::Agent,
    url: &str,
    bearer: Option<&str>,
    file: &Arc<File>,
    start: u64,
    end: u64,
    downloaded: &Arc<AtomicU64>,
    abort: &Arc<AtomicBool>,
    done: &Arc<Mutex<File>>,
) -> Result<(), DlError> {
    let stop = || abort.load(Ordering::Relaxed);
    let want = end - start + 1;
    let mut last = String::new();
    for attempt in 0..RETRIES {
        if stop() {
            return Err(cancelled());
        }
        let mut got = 0u64;
        let res = download_range_once(agent, url, bearer, file, start, end, downloaded, &stop, &mut got);
        match res {
            Ok(()) if got == want => {
                // Сначала данные чанка на диск, потом отметка в манифесте: иначе при потере питания манифест
                // опередил бы данные, и докачка пропустила бы дыру.
                let _ = file.sync_data();
                let mut m = lock(done);
                use std::io::Write;
                m.write_all(&start.to_le_bytes())
                    .and_then(|_| m.sync_data())
                    .map_err(|e| DlError::new("io", t!("setup-chunk-manifest", error = e.to_string())))?;
                return Ok(());
            }
            Ok(()) => last = t!("setup-range-incomplete", got = got, want = want),
            Err(e) if e.code != "network" => {
                downloaded.fetch_sub(got.min(downloaded.load(Ordering::Relaxed)), Ordering::Relaxed,
                );
                return Err(e);
            }
            Err(e) => last = e.detail,
        }
        downloaded.fetch_sub(got.min(downloaded.load(Ordering::Relaxed)), Ordering::Relaxed,
        );
        sleep_or_stop(Duration::from_millis(500 << attempt.min(7)), &stop)?;
    }
    Err(DlError::new("network", t!("setup-range-failed", start = start, end = end, retries = RETRIES, error = last.clone()),
    ))
}

/// Одна попытка скачать диапазон. Пишет got = сколько байт реально записано (для отката прогресса).
#[allow(clippy::too_many_arguments)]
fn download_range_once(
    agent: &ureq::Agent,
    url: &str,
    bearer: Option<&str>,
    file: &Arc<File>,
    start: u64,
    end: u64,
    downloaded: &Arc<AtomicU64>,
    stop: &dyn Fn() -> bool,
    got: &mut u64,
) -> Result<(), DlError> {
    let (resp, _slot) = send(agent, url, bearer, Some((start, end)), stop)?;
    let status = resp.status().as_u16();
    if status != 206 {
        return Err(DlError::new("http_status", t!("setup-range-status", start = start, end = end, status = status)).with(json!({ "status": status, "url": url })));
    }
    let mut reader = resp.into_body().into_reader();
    let mut buf = vec![0u8; 262_144];
    let mut offset = start;
    loop {
        if stop() {
            return Err(cancelled());
        }
        let n = reader.read(&mut buf).map_err(|e| DlError::new("network", t!("setup-range-read", error = e.to_string())))?;
        if n == 0 {
            break;
        }
        let mut w = 0;
        while w < n {
            let k = write_at(file, &buf[w..n], offset + w as u64).map_err(|e| DlError::new("io", t!("setup-write", error = e.to_string())))?;
            if k == 0 {
                return Err(DlError::new("io", "short write"));
            }
            w += k;
        }
        offset += n as u64;
        *got += n as u64;
        downloaded.fetch_add(n as u64, Ordering::Relaxed);
        sleep_or_stop(crate::netpolicy::reserve(n as u64), stop)?;
    }
    Ok(())
}

/// Скачать файл целиком одним потоком (сервер без Range): каждая попытка начинает файл заново.
fn download_whole(
    agent: &ureq::Agent,
    url: &str,
    bearer: Option<&str>,
    dest: &Path,
    downloaded: &Arc<AtomicU64>,
    abort: &Arc<AtomicBool>,
) -> Result<(), DlError> {
    use std::io::Write;
    let stop = || abort.load(Ordering::Relaxed);
    let mut last = String::new();
    for attempt in 0..RETRIES {
        let mut got = 0u64;
        let res = (|| -> Result<(), DlError> {
            let (resp, _slot) = send(agent, url, bearer, None, &stop)?;
            let status = resp.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(DlError::new("http_status", t!("setup-http-status", url = url.to_string(), status = status)).with(json!({ "status": status, "url": url })));
            }
            let mut reader = resp.into_body().into_reader();
            let mut file = File::create(dest).map_err(|e| DlError::new("io", t!("setup-create", path = dest.display().to_string(), error = e.to_string())))?;
            let mut buf = vec![0u8; 262_144];
            loop {
                if stop() {
                    return Err(cancelled());
                }
                let n = reader.read(&mut buf).map_err(|e| DlError::new("network", t!("setup-read", error = e.to_string())))?;
                if n == 0 {
                    break;
                }
                file.write_all(&buf[..n]).map_err(|e| DlError::new("io", t!("setup-write", error = e.to_string())))?;
                got += n as u64;
                downloaded.fetch_add(n as u64, Ordering::Relaxed);
                sleep_or_stop(crate::netpolicy::reserve(n as u64), &stop)?;
            }
            file.flush().map_err(|e| DlError::new("io", format!("flush: {e}")))
        })();
        match res {
            Ok(()) => return Ok(()),
            Err(e) => {
                downloaded.fetch_sub(got.min(downloaded.load(Ordering::Relaxed)), Ordering::Relaxed,
                );
                if e.code != "network" {
                    return Err(e);
                }
                last = e.detail;
            }
        }
        sleep_or_stop(Duration::from_millis(500 << attempt.min(7)), &stop)?;
    }
    Err(DlError::new("network", t!("setup-download-failed", url = url.to_string(), retries = RETRIES, error = last.clone()),
    ))
}

/// Потоковый SHA-256 файла блоками по 1 МиБ. None — остановлено (stop): пауза не ждёт конца хэширования 12 ГБ.
pub(crate) fn sha256_file(path: &Path, stop: &dyn Fn() -> bool) -> std::io::Result<Option<String>> {
    sha256_file_with(path, stop, &|_| {})
}

/// `sha256_file`, сообщающий `hashed` (сколько байт файла уже прочитано) каждые 64 МиБ и в конце.
fn sha256_file_with(path: &Path, stop: &dyn Fn() -> bool, hashed: &dyn Fn(u64)) -> std::io::Result<Option<String>> {
    use sha2::{Digest, Sha256};
    let mut file = File::open(path)?;
    let mut digest = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut blocks = 0u32;
    let mut read = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
        read += n as u64;
        blocks += 1;
        if blocks.is_multiple_of(64) {
            hashed(read);
            if stop() {
                return Ok(None);
            }
        }
    }
    hashed(read);
    Ok(Some(digest.finalize().iter().map(|b| format!("{b:02x}")).collect(),
    ))
}

fn discard_part(part: &Path) {
    let _ = std::fs::remove_file(part);
    let _ = std::fs::remove_file(done_manifest_path(part));
}

/// Ход проверки SHA-256: `done` из `total` байт проверяемых файлов, имя того, что проверяется сейчас.
fn verify_progress(progress: &ProgressCb, file: &str, done: u64, total: u64) {
    let pct = if total > 0 { (done as f64 / total as f64 * 100.0).min(100.0) } else { 0.0 };
    progress(json!({
        "stage": "download",
        "phase": "verify",
        "file": file,
        "msg": t!("setup-verifying", file = file.to_string()),
        "downloaded": done,
        "total": total,
        "speed_bps": 0,
        "pct": pct,
    }));
}

/// Проверить скачанный .part (размер и SHA-256 против закреплённых) и опубликовать: прямой файл — rename в
/// финал, архив — распаковка + запись об установке. Несовпадение — .part удаляется, следующая попытка с нуля.
/// `checked` — сколько байт из `check_total` уже проверено до этого файла: полоса идёт по проверке, а не стоит на 100 %.
/// A size or a hash the file's source did not state is not compared. Answers the SHA-256 the file has.
fn publish(repo_root: &Path, f: Wanted, part: &Path, cancel: &dyn Fn() -> bool, progress: &ProgressCb, checked: u64, check_total: u64,
) -> Result<String, DlError> {
    let size = file_len(part);
    if let Some(want) = f.size.filter(|want| *want != size) {
        discard_part(part);
        return Err(DlError::new(
            "size_mismatch",
            t!("setup-size-mismatch", file = f.dest_rel.to_string(), got = size, want = want),
        ));
    }
    let hashed = |n: u64| verify_progress(progress, f.dest_rel, checked + n, check_total);
    let hash = sha256_file_with(part, cancel, &hashed).map_err(|e| DlError::new("io", t!("common-read", path = part.display().to_string(), error = e.to_string())))?;
    let Some(hash) = hash else { return Err(cancelled());
    };
    if let Some(want) = f.sha256.filter(|want| *want != hash) {
        discard_part(part);
        return Err(DlError::new(
            "hash_mismatch",
            t!("setup-hash-mismatch", file = f.dest_rel.to_string(), got = hash.clone(), want = want.to_string()),
        ));
    }
    let dest = repo_root.join(f.dest_rel);
    let Some(archive) = f.pinned.filter(|_| f.extract != Extract::None) else {
        if dest.is_file() && f.dest_rel.starts_with("models/presets/") && f.dest_rel.ends_with(".json") {
            let same = match (std::fs::read(&dest), std::fs::read(part)) {
                (Ok(old), Ok(new)) => old == new,
                _ => false,
            };
            if same {
                discard_part(part);
                return Ok(hash);
            }
            let name = dest.file_name().and_then(|name| name.to_str()).unwrap_or("preset.json");
            std::fs::copy(&dest, dest.with_file_name(format!("{name}.previous"))).map_err(|e| {
                DlError::new("io", t!("setup-finalize", path = dest.display().to_string(), error = e.to_string()))
            })?;
        }
        std::fs::rename(part, &dest).map_err(|e| {
            DlError::new("io", t!("setup-rename", path = dest.display().to_string(), error = e.to_string()))
        })?;
        // Прямой файл под tools/ — программа (yt-dlp): на Linux ей нужен бит запуска.
        #[cfg(unix)]
        if f.dest_rel.starts_with("tools/") {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755)).map_err(|e| {
                DlError::new("io", t!("setup-finalize", path = dest.display().to_string(), error = e.to_string()))
            })?;
        }
        let _ = std::fs::remove_file(done_manifest_path(part));
        if let Some(program) = f.pinned.filter(|spec| is_program(spec)) {
            write_record(repo_root, program, &[dest])?;
        } else if f.pinned.is_some() && crate::families::doc().files.iter().any(|entry| entry.dest == f.dest_rel && entry.sha256 == hash) {
            write_install_record(repo_root, f.dest_rel, f.url, &hash, &[dest], true)?;
        }
        return Ok(hash);
    };
    let dir = dest.parent().unwrap_or(repo_root);
    progress(json!({ "stage": "download", "phase": "extract", "file": f.dest_rel, "msg": t!("setup-unpacking", file = f.dest_rel.to_string()) }),
    );
    let before = read_record(repo_root, archive);
    let written = extract_archive(part, f.dest_rel, f.extract, dir).map_err(|e| DlError::new("extract", e))?;
    remove_left_behind(repo_root, before, &written);
    write_record(repo_root, archive, &written)?;
    discard_part(part);
    Ok(hash)
}

/// An archive unpacked over its earlier version leaves that version's files the new one does not have (a library
/// renamed between releases): the files the earlier install record lists and the new unpacking did not write are
/// removed, once the new ones are in place. Only the record's own files; what lies in the folder beside them stays.
fn remove_left_behind(repo_root: &Path, before: Option<ArchiveRecord>, written: &[PathBuf]) {
    let Some(before) = before else { return };
    for old in before.files.iter().map(|x| repo_root.join(&x.path)) {
        if written.iter().any(|w| w == &old) {
            continue;
        }
        match std::fs::remove_file(&old) {
            Ok(()) => tracing::info!("removed {}: the earlier version's file the update no longer has", old.display()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => tracing::error!("[ERROR] the earlier version's file {} is left: {e}", old.display()),
        }
    }
}

/// Whether an earlier version of the component is on disk: an archive of it recorded with another checksum than the
/// pinned one, or one of its marker files there. Such a component is an update, not a first download.
pub fn has_earlier_version(repo_root: &Path, c: &Component) -> bool {
    c.files.iter().any(|f| f.extract != Extract::None && read_record(repo_root, f).is_some_and(|r| r.sha256 != f.sha256))
        || c.markers.iter().any(|m| repo_root.join(m.rel).is_file())
}

/// Why this release updates the component, in the interface language: the release's own table of changes, and a plain
/// «newer version» for a component the table does not name.
pub fn update_reason(id: &str) -> String {
    let _ = id;
    t!("update-reason-newer")
}

/// `completed` runs after verification while the selected components are still claimed.
pub(crate) fn fetch_components<T>(
    repo_root: &Path,
    ids: &[String],
    cancel: &dyn Fn() -> bool,
    progress: &ProgressCb,
    completed: impl FnOnce(&[&Component]) -> T,
) -> Result<T, DlError> {
    let all = manifest();
    let selected: Vec<&Component> = all
        .iter()
        .filter(|c| ids.iter().any(|x| x == c.id) && c.delivery == Delivery::Download)
        .collect();
    if selected.is_empty() {
        return Err(DlError::new("nothing_to_download", t!("downloads-nothing-to-download"),
        ));
    }
    let selected_ids: Vec<String> = selected.iter().map(|c| c.id.to_string()).collect();
    let _claim = claim(&selected_ids, cancel, &|| {
        progress(json!({ "stage": "download", "phase": "waiting", "msg": t!("setup-waiting-other") }),
        )
    })?;
    let agent = dl_agent()?;

    // Что качать: прямые файлы не той версии/размера и архивы без записи об установке закреплённой версии.
    let mut planned: Vec<Planned> = Vec::new();
    for (ci, c) in selected.iter().enumerate() {
        for f in c.files {
            if cancel() {
                return Err(cancelled());
            }
            if f.extract == Extract::None {
                let dest = repo_root.join(f.dest_rel);
                if file_ok(&dest, f.size) {
                    let hashed = |n: u64| verify_progress(progress, f.dest_rel, n, f.size);
                    let hash = sha256_file_with(&dest, cancel, &hashed).map_err(|e| {
                        DlError::new("io", t!("common-read", path = dest.display().to_string(), error = e.to_string()))
                    })?;
                    match hash {
                        None => return Err(cancelled()),
                        Some(h) if h == f.sha256 => continue,
                        Some(h) => {
                            tracing::warn!("{}: SHA-256 {h} does not match the pinned one; downloading again", dest.display());
                            std::fs::remove_file(&dest).map_err(|e| {
                                DlError::new("io", t!("setup-delete", path = dest.display().to_string(), error = e.to_string()))
                            })?;
                        }
                    }
                }
                if let Some(app) = take_from_neighbor(&dest, f, cancel) {
                    // the program taken passed the pinned sha256; the record of the build it replaced would keep it uninstalled
                    if installed::is_program(f) {
                        write_record_of(repo_root, f, f.sha256, std::slice::from_ref(&dest))?;
                    }
                    lock(taken()).insert(c.id.to_string(), app.clone());
                    progress(json!({ "stage": "download", "phase": "taken", "file": f.dest_rel, "from": app, "msg": t!("setup-taken-from", file = f.dest_rel, app = program_name(&app).to_string()) }));
                    continue;
                }
            } else if archive_installed(repo_root, f) {
                continue;
            }
            // a file two components share (the Qwen codec of every build) is fetched once
            if planned.iter().any(|p| p.f.dest_rel == f.dest_rel) {
                continue;
            }
            planned.push(Planned { ci, f: f.into(), part: part_path(repo_root, f),
            });
        }
    }
    if !planned.is_empty() {
        let part_ids: Vec<&str> = selected.iter().map(|c| c.id).collect();
        fetch_planned(repo_root, &agent, &planned, &part_ids, cancel, progress)?;
    }
    // Every file of the catalogue of families that got here was read whole (found in place, taken from a
    // neighbour or fetched) and has the pinned SHA-256: the record lets its presence be told by the hash.
    for f in selected.iter().filter(|c| crate::families::doc().file(c.id).is_some()).flat_map(|c| c.files) {
        let dest = repo_root.join(f.dest_rel);
        if f.extract == Extract::None && file_ok(&dest, f.size) && kept_sha256(repo_root, f.dest_rel).is_none() {
            write_record_of(repo_root, f, f.sha256, std::slice::from_ref(&dest))?;
        }
    }
    #[cfg(unix)]
    make_programs_executable(repo_root, &selected);
    Ok(completed(&selected))
}

/// Loose files through the machinery of the components: the same claims, connection budget, Range chunks with
/// their resume manifest, waiting on 429/5xx, size and SHA-256 checks. A file already at its destination is
/// hashed and kept; a different file standing there is refused, never replaced.
pub(crate) fn fetch_files(
    repo_root: &Path,
    agent: &ureq::Agent,
    files: &[LooseFile],
    bearer: &dyn Fn(&LooseFile) -> Option<String>,
    cancel: &dyn Fn() -> bool,
    progress: &ProgressCb,
) -> Result<Vec<Fetched>, DlError> {
    if files.is_empty() {
        return Err(DlError::new("nothing_to_download", t!("downloads-nothing-to-download")));
    }
    let ids: Vec<String> = files.iter().map(|f| f.id.clone()).collect();
    let _claim = claim(&ids, cancel, &|| progress(json!({ "stage": "download", "phase": "waiting", "msg": t!("setup-waiting-other") })))?;
    let keys: Vec<Option<String>> = files.iter().map(bearer).collect();
    let mut hashes: Vec<Option<String>> = vec![None; files.len()];
    let mut planned: Vec<Planned> = Vec::new();
    for (at, f) in files.iter().enumerate() {
        if cancel() {
            return Err(cancelled());
        }
        let dest = repo_root.join(&f.dest_rel);
        if dest.exists() {
            let size = file_len(&dest);
            let hashed = |n: u64| verify_progress(progress, &f.dest_rel, n, size);
            let hash = sha256_file_with(&dest, cancel, &hashed)
                .map_err(|e| DlError::new("io", t!("common-read", path = dest.display().to_string(), error = e.to_string())))?
                .ok_or_else(cancelled)?;
            if f.size.is_some_and(|want| want != size) || f.sha256.as_deref().is_some_and(|want| want != hash) {
                return Err(DlError::new("destination_taken", t!("downloads-destination-taken", path = dest.display().to_string())));
            }
            hashes[at] = Some(hash);
            continue;
        }
        planned.push(Planned { ci: at, f: f.wanted(keys[at].as_deref()), part: part_of(repo_root, &f.dest_rel, Extract::None) });
    }
    if !planned.is_empty() {
        let part_ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        let fetched = fetch_planned(repo_root, agent, &planned, &part_ids, cancel, progress).map_err(|error| expired(error, files))?;
        for (p, hash) in planned.iter().zip(fetched) {
            hashes[p.ci] = Some(hash);
        }
    }
    Ok(files
        .iter()
        .zip(hashes)
        .map(|(f, hash)| {
            let path = repo_root.join(&f.dest_rel);
            Fetched { bytes: file_len(&path), path, sha256: hash.expect("every file was hashed or fetched above") }
        })
        .collect())
}

/// A refusal of a loose file's address with 403 or 410 as `LINK_EXPIRED`, naming the file; any other failure as
/// it is.
fn expired(error: DlError, files: &[LooseFile]) -> DlError {
    let status = error.details.as_ref().and_then(|details| details.get("status")).and_then(Value::as_u64);
    let url = error.details.as_ref().and_then(|details| details.get("url")).and_then(Value::as_str);
    match (error.code, status, url.and_then(|url| files.iter().find(|file| file.url == url))) {
        ("http_status", Some(403 | 410), Some(file)) => {
            DlError::new(LINK_EXPIRED, t!("downloads-link-expired", file = file.dest_rel.clone())).with(json!({ "status": status, "url": file.url, "id": file.id, "cause": error.detail }))
        }
        _ => error,
    }
}

/// The space loose files still need, checked before their download starts: what their `.part` has not taken yet.
pub(crate) fn check_space_files(repo_root: &Path, files: &[LooseFile]) -> Result<(), DlError> {
    ensure_space(repo_root, files.iter().map(|f| loose_space_needed(repo_root, &f.dest_rel, f.size)).sum())
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct Replacement {
    pub(crate) id: String,
    pub(crate) family: String,
    pub(crate) dest: String,
    pub(crate) old_bytes: u64,
    pub(crate) old_sha: String,
    pub(crate) next: String,
    pub(crate) next_bytes: u64,
    pub(crate) token: [u8; 16],
}

impl Replacement {
    pub(crate) fn changed(&self) -> DlError {
        DlError::new("replacement_changed", t!("families-replacement-changed", file = self.dest.clone()))
    }

    fn stage(&self) -> String {
        format!("{}.replacement-{}.stage", self.dest, uuid::Uuid::from_bytes(self.token).simple())
    }

    fn backup(&self, root: &Path) -> PathBuf {
        root.join(format!("{}.replacement-{}.previous", self.dest, uuid::Uuid::from_bytes(self.token).simple()))
    }
}

pub(crate) fn replacement_file(root: &Path, dest: &str) -> std::io::Result<PathBuf> {
    let rel = Path::new(dest);
    if !rel.components().all(|part| matches!(part, std::path::Component::Normal(_))) {
        return Err(std::io::Error::other("invalid replacement path"));
    }
    let path = root.canonicalize()?.join(rel);
    let meta = std::fs::symlink_metadata(&path)?;
    if !meta.is_file() || path.canonicalize()? != path {
        return Err(std::io::Error::other("replacement path is not a regular file inside the data folder"));
    }
    Ok(path)
}

fn owns_pin(root: &Path, rel: &str, path: &Path, bytes: u64, sha: &str) -> bool {
    let Ok(marker) = replacement_file(root, &format!("{rel}.json")) else { return false };
    let Some(record) = read_record_at(&marker) else { return false };
    let [file] = record.files.as_slice() else { return false };
    record.owned && record.sha256 == sha && file.path == rel && file.size == bytes
        && file.modified != 0 && file.modified == modified_secs(path) && file_len(path) == bytes
}

pub(crate) fn owns_predecessor(root: &Path, replacement: &Replacement) -> bool {
    replacement_file(root, &replacement.dest).is_ok_and(|path| {
        owns_pin(root, &replacement.dest, &path, replacement.old_bytes, &replacement.old_sha)
    })
}

pub(crate) fn check_space_replacements(root: &Path, replacements: &[Replacement]) -> Result<(), DlError> {
    let mut by_folder = std::collections::BTreeMap::<PathBuf, u64>::new();
    for replacement in replacements {
        let dest = replacement_file(root, &replacement.dest).map_err(|_| replacement.changed())?;
        if !owns_pin(root, &replacement.dest, &dest, replacement.next_bytes, &replacement.next) {
            let parent = dest.parent().ok_or_else(|| replacement.changed())?;
            let need = loose_space_needed(root, &replacement.stage(), Some(replacement.next_bytes));
            let total = by_folder.entry(parent.to_path_buf()).or_default();
            *total = total.saturating_add(need);
        }
    }
    for (folder, need) in by_folder {
        ensure_space_at(&folder, need)?;
    }
    Ok(())
}

pub(crate) fn stage_replacement(root: &Path, replacement: &Replacement, url: &str, cancel: &dyn Fn() -> bool, progress: &ProgressCb) -> Result<(), DlError> {
    let dest = replacement_file(root, &replacement.dest).map_err(|_| replacement.changed())?;
    if owns_pin(root, &replacement.dest, &dest, replacement.next_bytes, &replacement.next) {
        return Ok(());
    }
    let staged = LooseFile {
        id: replacement.id.clone(),
        dest_rel: replacement.stage(),
        url: url.to_string(),
        size: Some(replacement.next_bytes),
        sha256: Some(replacement.next.clone()),
        key_of: None,
        meta: Value::Null,
    };
    for suffix in ["", ".part", ".part.done"] {
        let path = format!("{}{suffix}", staged.dest_rel);
        match replacement_file(root, &path) {
            Ok(_) => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(replacement.changed()),
        }
    }
    let parent = dest.parent().ok_or_else(|| replacement.changed())?;
    ensure_space_at(parent, loose_space_needed(root, &staged.dest_rel, staged.size))?;
    #[cfg(test)]
    let agent = direct_agent();
    #[cfg(not(test))]
    let agent = dl_agent()?;
    fetch_files(root, &agent, &[staged], &|_| None, cancel, progress).map(|_| ())
}

pub(crate) type DiscardPredecessor = dyn Fn(&[PathBuf]) -> Result<(), String> + Send + Sync;

pub(crate) fn promote_replacement(
    root: &Path,
    replacement: &Replacement,
    url: &str,
    cancel: &dyn Fn() -> bool,
    admit: impl FnOnce(&mut dyn FnMut() -> Result<(), DlError>) -> Result<(), DlError>,
    discard: &DiscardPredecessor,
    #[cfg(test)] before_record: &dyn Fn() -> Result<(), DlError>,
) -> Result<(), DlError> {
    let _claim = claim(std::slice::from_ref(&replacement.id), cancel, &|| ())?;
    let stamp = |path: &Path| {
        let meta = std::fs::symlink_metadata(path).map_err(|_| replacement.changed())?;
        if !meta.is_file() {
            return Err(replacement.changed());
        }
        Ok((meta.len(), meta.modified().map_err(|_| replacement.changed())?))
    };
    let verify = |path: &Path, bytes: u64, sha: &str| {
        let before = stamp(path)?;
        if before.0 != bytes {
            return Err(replacement.changed());
        }
        let actual = sha256_file(path, cancel).map_err(|_| replacement.changed())?.ok_or_else(cancelled)?;
        if actual != sha || stamp(path)? != before {
            return Err(replacement.changed());
        }
        Ok(before)
    };
    let backup = replacement.backup(root);
    let io = |error: std::io::Error| DlError::new("io", t!("setup-rename", path = backup.display().to_string(), error = error.to_string()));
    if cancel() {
        return Err(cancelled());
    }
    let dest = replacement_file(root, &replacement.dest).map_err(|_| replacement.changed())?;
    let (dest_stamp, staged, predecessor_stamp) = if owns_pin(root, &replacement.dest, &dest, replacement.next_bytes, &replacement.next) {
        let dest_stamp = verify(&dest, replacement.next_bytes, &replacement.next)?;
        let predecessor_stamp = match std::fs::symlink_metadata(&backup) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io(error)),
            Ok(meta) if !meta.is_file() => return Err(replacement.changed()),
            Ok(_) => verify(&backup, replacement.old_bytes, &replacement.old_sha)?,
        };
        (dest_stamp, None, predecessor_stamp)
    } else {
        if !owns_predecessor(root, replacement) {
            return Err(replacement.changed());
        }
        let staged = replacement_file(root, &replacement.stage()).map_err(|_| replacement.changed())?;
        let staged_stamp = verify(&staged, replacement.next_bytes, &replacement.next)?;
        File::options().write(true).open(&staged).and_then(|file| file.sync_all()).map_err(|error| {
            DlError::new("io", t!("common-write", what = staged.display().to_string(), error = error.to_string()))
        })?;
        let old_stamp = verify(&dest, replacement.old_bytes, &replacement.old_sha)?;
        (old_stamp, Some((staged, staged_stamp)), old_stamp)
    };
    admit(&mut || {
        if cancel() {
            return Err(cancelled());
        }
        if stamp(&dest)? != dest_stamp {
            return Err(replacement.changed());
        }
        if let Some((staged, staged_stamp)) = &staged {
            if stamp(staged)? != *staged_stamp || !owns_predecessor(root, replacement) {
                return Err(replacement.changed());
            }
            // Keep the verified inode reachable until the new pin and its record have both been published.
            std::fs::hard_link(&dest, &backup).map_err(io)?;
            if stamp(&backup)? != predecessor_stamp {
                return Err(replacement.changed());
            }
            if let Err(error) = std::fs::rename(staged, &dest) {
                std::fs::remove_file(&backup).map_err(|cleanup| io(std::io::Error::other(format!("{error}; {cleanup}"))))?;
                return Err(io(error));
            }
            let record = || write_install_record(root, &replacement.dest, url, &replacement.next, &[root.join(&replacement.dest)], true);
            #[cfg(test)]
            let recorded = before_record().and_then(|()| record());
            #[cfg(not(test))]
            let recorded = record();
            if let Err(error) = recorded {
                if let Err(rollback) = std::fs::rename(&backup, &dest) {
                    return Err(io(std::io::Error::other(format!("{error}; rollback: {rollback}"))));
                }
                return Err(error);
            }
        }
        if stamp(&backup)? != predecessor_stamp {
            return Err(replacement.changed());
        }
        discard(std::slice::from_ref(&backup)).map_err(|error| {
            DlError::new("bin_failed", t!("assets-bin-failed", detail = format!("{}: {error}", backup.display())))
        })
    })
}

fn loose_space_needed(repo_root: &Path, dest_rel: &str, size: Option<u64>) -> u64 {
    let size = size.unwrap_or(0);
    if repo_root.join(dest_rel).exists() {
        return 0;
    }
    size - file_len(&part_of(repo_root, dest_rel, Extract::None)).min(size)
}

/// A file to download, the part of the job it counts in, and where it lies until it is verified.
struct Planned<'a> {
    ci: usize,
    f: Wanted<'a>,
    part: PathBuf,
}

/// [`fetch_planned_run`] that also stops, with the code `offline`, when the mode without the network is switched on
/// while it runs; what was read stays in `.part` for the next round.
fn fetch_planned(
    repo_root: &Path,
    agent: &ureq::Agent,
    planned: &[Planned],
    part_ids: &[&str],
    cancel: &dyn Fn() -> bool,
    progress: &ProgressCb,
) -> Result<Vec<String>, DlError> {
    let models_root = crate::app::models_root(repo_root);
    let went_offline = AtomicBool::new(false);
    let guarded = || {
        if cancel() {
            return true;
        }
        if crate::netpolicy::following() && crate::netpolicy::offline(&models_root) {
            went_offline.store(true, Ordering::SeqCst);
            return true;
        }
        false
    };
    match fetch_planned_run(repo_root, agent, planned, part_ids, &guarded, progress) {
        Err(error) if error.code == CANCELLED && went_offline.load(Ordering::SeqCst) && !cancel() => Err(DlError::new("offline", t!("network-offline"))),
        other => other,
    }
}

// Only public, hash-verified Hub artifacts may go through the optional mirror.
// Keep the canonical URL in the manifest, cache keys and install records.
fn hf_mirror_url(file: Wanted<'_>) -> Option<String> {
    let path = file.url.strip_prefix("https://huggingface.co/")?;
    if file.bearer.is_some() || path.contains(['?', '#']) || !path.contains("/resolve/")
        || !file.sha256.is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return None;
    }
    Some(format!("https://hf-mirror.com/{path}"))
}

/// Downloads, verifies and publishes the planned files; `part_ids[ci]` names a part in the progress. Answers
/// the SHA-256 of every file, in the order planned.
fn fetch_planned_run(
    repo_root: &Path,
    agent: &ureq::Agent,
    planned: &[Planned],
    part_ids: &[&str],
    cancel: &dyn Fn() -> bool,
    progress: &ProgressCb,
) -> Result<Vec<String>, DlError> {
    let models_root = crate::app::models_root(repo_root);
    crate::netpolicy::ensure_online(&models_root)?;
    crate::netpolicy::apply_limit(&models_root);
    let need: u64 = planned
        .iter()
        .map(|p| match p.f.pinned {
            Some(spec) => file_space_needed(repo_root, spec),
            None => loose_space_needed(repo_root, p.f.dest_rel, p.f.size),
        })
        .sum();
    ensure_space(repo_root, need)?;
    std::fs::create_dir_all(download_dir(repo_root))
        .map_err(|e| {
        DlError::new("io", t!("setup-create", path = download_dir(repo_root).display().to_string(), error = e.to_string()),
        )
    })?;

    progress(json!({ "msg": t!("setup-downloading"), "stage": "download", "phase": "download", "downloaded": 0, "total": 0 }));

    // Чанки всех файлов в ОДНУ очередь; счётчик прогресса — на КАЖДЫЙ компонент (comp_done[ci]).
    enum Task<'a> {
        // done — манифест завершённых чанков (дозапись offset при успехе) для РЕЗЮМА при следующем запуске.
        Range { file: Arc<File>, url: &'a str, bearer: Option<&'a str>, start: u64, end: u64, ci: usize, done: Arc<Mutex<File>>,
        },
        Whole { url: &'a str, bearer: Option<&'a str>, dest: PathBuf, ci: usize,
        },
    }
    let ncomp = part_ids.len();
    let comp_done: Vec<Arc<AtomicU64>> = (0..ncomp).map(|_| Arc::new(AtomicU64::new(0))).collect();
    let mut comp_total = vec![0u64; ncomp];
    let use_mirror = crate::engines::selection::load_selection(&models_root)["huggingface_mirror"] == "on";
    let mirrors: Vec<_> = planned.iter().map(|p| if use_mirror { hf_mirror_url(p.f) } else { None }).collect();
    let mut tasks: Vec<Task> = Vec::new();
    let mut open_files: Vec<Arc<File>> = Vec::new(); // держим хендлы живыми до конца пула
    for (p, mirror) in planned.iter().zip(&mirrors) {
        if cancel() {
            return Err(cancelled());
        }
        if let Some(parent) = p.part.parent() {
            std::fs::create_dir_all(parent).map_err(|e| DlError::new("io", t!("setup-create", path = parent.display().to_string(), error = e.to_string())))?;
        }
        let candidate = mirror.as_deref().and_then(|url| {
            let (size, ranged) = probe_once(agent, url, None, cancel).ok()?;
            (size > 0 && p.f.size.is_none_or(|want| size == want)).then_some((url, size, ranged))
        });
        let (url, total, ranged) = match candidate {
            Some(hit) => hit,
            None if cancel() => return Err(cancelled()),
            None => {
                let (size, ranged) = probe(agent, p.f.url, p.f.bearer, cancel)?;
                (p.f.url, size, ranged)
            }
        };
        if let Some(want) = p.f.size.filter(|want| total != 0 && total != *want) {
            return Err(DlError::new(
                "size_mismatch",
                t!("setup-source-changed", url = p.f.url.to_string(), got = total, want = want),
            ));
        }
        comp_total[p.ci] += p.f.size.unwrap_or(total);
        if !(ranged && total > 0) {
            tasks.push(Task::Whole { url, bearer: p.f.bearer, dest: p.part.clone(), ci: p.ci,
            });
            continue;
        }
        // Докачка: .part нужного размера и манифест рядом -> дочитываем только недостающие чанки.
        let done_path = done_manifest_path(&p.part);
        let resuming = file_len(&p.part) == total && done_path.is_file();
        let completed = if resuming {
            completed_offsets(&p.part, total)
        } else {
            let _ = std::fs::remove_file(&done_path);
            Default::default()
        };
        let file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(!resuming)
            .open(&p.part)
            .map_err(|e| DlError::new("io", t!("setup-create", path = p.part.display().to_string(), error = e.to_string())))?;
        if !resuming {
            file.set_len(total).map_err(|e| DlError::new("io", format!("set_len {}: {e}", p.part.display())))?;
        }
        let file = Arc::new(file);
        open_files.push(file.clone());
        let done = Arc::new(Mutex::new(
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&done_path)
                .map_err(|e| {
                    DlError::new("io", t!("setup-manifest-write", path = done_path.display().to_string(), error = e.to_string()))
                })?,
        ));
        let mut start = 0u64;
        while start < total {
            let end = (start + CHUNK - 1).min(total - 1);
            if completed.contains(&start) {
                comp_done[p.ci].fetch_add(end - start + 1, Ordering::Relaxed);
            } else {
                tasks.push(Task::Range { file: file.clone(), url, bearer: p.f.bearer, start, end, ci: p.ci, done: done.clone(),
                });
            }
            start += CHUNK;
        }
    }
    let grand_total: u64 = comp_total.iter().sum();

    // Воркеры разбирают ОДНУ очередь чанков всех файлов; соединений не больше общего бюджета процесса.
    let n = POOL_SLOTS.min(tasks.len()).max(1);
    let queue = Arc::new(Mutex::new(std::collections::VecDeque::from(tasks)));
    let finished = Arc::new(AtomicUsize::new(0));
    let abort = Arc::new(AtomicBool::new(false));
    let error: Arc<Mutex<Option<DlError>>> = Arc::new(Mutex::new(None));

    std::thread::scope(|sc| {
        for _ in 0..n {
            let (queue, comp_done, finished, abort, error, agent) =
                (queue.clone(), comp_done.clone(), finished.clone(), abort.clone(), error.clone(), agent.clone(),
            );
            sc.spawn(move || {
                loop {
                    if abort.load(Ordering::Relaxed) {
                        break;
                    }
                    let Some(task) = lock(&queue).pop_front() else { break;
                    };
                    let res = match &task {
                        Task::Range { file, url, bearer, start, end, ci, done,
                        } => download_range(&agent, url, *bearer, file, *start, *end, &comp_done[*ci], &abort, done,
                        ),
                        Task::Whole { url, bearer, dest, ci } => {
                            download_whole(&agent, url, *bearer, dest, &comp_done[*ci], &abort)
                        }
                    };
                    if let Err(e) = res {
                        if e.code != CANCELLED {
                            abort.store(true, Ordering::Relaxed);
                            let mut slot = lock(&error);
                            if slot.is_none() {
                                *slot = Some(e);
                            }
                        }
                        break;
                    }
                }
                finished.fetch_add(1, Ordering::SeqCst);
            });
        }
        // Главный поток: агрегатный + ПОКОМПОНЕНТНЫЙ прогресс + скорость по окну последних секунд + отмена.
        let mut window: std::collections::VecDeque<(Instant, u64)> = std::collections::VecDeque::new();
        loop {
            if cancel() {
                abort.store(true, Ordering::Relaxed);
            }
            let got: u64 = comp_done.iter().map(|a| a.load(Ordering::Relaxed)).sum();
            let now = Instant::now();
            window.push_back((now, got));
            while window.len() > 2 && now.duration_since(window[0].0) > Duration::from_secs(4) {
                window.pop_front();
            }
            let (t0, g0) = window[0];
            let dt = now.duration_since(t0).as_secs_f64();
            let bps = if dt > 0.5 { (got.saturating_sub(g0) as f64 / dt) as u64 } else { 0 };
            let overall = if grand_total > 0 { (got as f64 / grand_total as f64) * 100.0 } else { 0.0 };
            let parts: Vec<Value> = (0..ncomp)
                .filter(|&i| comp_total[i] > 0)
                .map(|i| {
                    let d = comp_done[i].load(Ordering::Relaxed).min(comp_total[i]);
                    let p = (d as f64 / comp_total[i] as f64 * 100.0).min(100.0);
                    json!({ "component": part_ids[i], "pct": p, "done": d, "total": comp_total[i] })
                })
                .collect();
            progress(json!({
                "stage": "download",
                "phase": "download",
                "msg": t!("setup-downloading"),
                "downloaded": got,
                "total": grand_total,
                "speed_bps": bps,
                "speed_mbps": bps as f64 / 1_000_000.0,
                "waiting_s": waiting_for_server(),
                "pct": overall.min(100.0),
                "parts": parts,
            }));
            if finished.load(Ordering::SeqCst) >= n {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    });

    drop(open_files); // закрыть хендлы до проверки и распаковки

    // Сбой и пауза: .part и манифесты чанков остаются — следующий запуск докачает недостающее.
    if let Some(e) = lock(&error).take() {
        return Err(e);
    }
    if cancel() {
        return Err(cancelled());
    }

    // Проверка и публикация каждого файла; удачные публикуются, даже если соседний не сошёлся.
    let mut first_err: Option<DlError> = None;
    let sizes: Vec<u64> = planned.iter().map(|p| p.f.size.unwrap_or_else(|| file_len(&p.part))).collect();
    let check_total: u64 = sizes.iter().sum();
    let mut checked = 0u64;
    let mut hashes = Vec::with_capacity(planned.len());
    for (p, size) in planned.iter().zip(&sizes) {
        let result = publish(repo_root, p.f, &p.part, cancel, progress, checked, check_total);
        checked += size;
        match result {
            Ok(hash) => hashes.push(hash),
            Err(e) if e.code == CANCELLED => return Err(e),
            Err(e) => {
                tracing::warn!("download {}: {}", p.f.dest_rel, e.detail);
                first_err.get_or_insert(e);
            }
        }
    }
    match first_err {
        Some(e) => Err(e),
        None => Ok(hashes),
    }
}

/// A marker naming a program: a file under tools/ without an extension, as Linux and macOS name programs.
#[cfg(any(unix, test))]
fn is_program_marker(rel: &str) -> bool {
    rel.starts_with("tools/") && Path::new(rel).extension().is_none()
}

/// The programs of the components (their markers) are made executable: an archive packed on Windows carries no
/// execute bit, and the program would answer «Permission denied».
#[cfg(unix)]
fn make_programs_executable(repo_root: &Path, selected: &[&Component]) {
    use std::os::unix::fs::PermissionsExt;
    for m in selected.iter().flat_map(|c| c.markers).filter(|m| is_program_marker(m.rel)) {
        let path = repo_root.join(m.rel);
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        let mode = meta.permissions().mode();
        if mode & 0o111 != 0o111 {
            if let Err(e) = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode | 0o755)) {
                tracing::error!("[ERROR] {} was not made executable: {e}", path.display());
            }
        }
    }
}

// ── Распаковка архивов (возвращают список положенных файлов для записи об установке) ──

/// Формат архива — по имени, под которым он закреплён: zip/wheel, tar.gz или tar.xz.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ArchiveFormat {
    Zip,
    TarGz,
    TarXz,
}

fn archive_format(name: &str) -> ArchiveFormat {
    let n = name.to_ascii_lowercase();
    if n.ends_with(".tar.gz") || n.ends_with(".tgz") {
        ArchiveFormat::TarGz
    } else if n.ends_with(".tar.xz") {
        ArchiveFormat::TarXz
    } else {
        ArchiveFormat::Zip
    }
}

/// The programs `Extract::Pick` takes from an ffmpeg build.
#[cfg(windows)]
const FFMPEG_PICK: &[&str] = &["ffmpeg.exe", "ffprobe.exe"];
#[cfg(not(windows))]
const FFMPEG_PICK: &[&str] = &["ffmpeg", "ffprobe"];

/// Динамическая библиотека платформы: *.dll на Windows, *.so и *.so.N на Linux.
fn is_shared_library(leaf: &str) -> bool {
    let n = leaf.to_ascii_lowercase();
    if cfg!(windows) {
        n.ends_with(".dll")
    } else {
        n.ends_with(".so") || n.contains(".so.")
    }
}

fn leaf_of(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

/// Путь записи внутри архива без `..`, `.` и корня (защита от zip-slip).
fn safe_relative(name: &str) -> Option<PathBuf> {
    let mut rel = PathBuf::new();
    for comp in name.split('/') {
        if comp.is_empty() || comp == "." || comp == ".." {
            continue;
        }
        rel.push(comp);
    }
    (!rel.as_os_str().is_empty()).then_some(rel)
}

/// Разложить архив по правилу `extract` в каталог `dir`. Символьные ссылки tar (libfoo.so -> libfoo.so.1)
/// ведут на соседний файл: на Linux они ссылками и остаются, на Windows становятся копией цели.
fn extract_archive(archive: &Path, name: &str, extract: Extract, dir: &Path) -> Result<Vec<PathBuf>, String> {
    std::fs::create_dir_all(dir).map_err(|e| t!("common-create-dir", path = dir.display().to_string(), error = e.to_string()))?;
    let place = |entry: &str| -> Option<PathBuf> {
        let leaf = leaf_of(entry);
        if leaf.is_empty() {
            return None;
        }
        match extract {
            Extract::None => None,
            Extract::Flat => Some(dir.join(leaf)),
            Extract::Pick => FFMPEG_PICK.iter().any(|w| w.eq_ignore_ascii_case(leaf)).then(|| dir.join(leaf)),
            Extract::Tree => safe_relative(entry).map(|rel| dir.join(rel)),
            // stubs/ redist NVIDIA — заглушки для линковки с теми же именами, что настоящие библиотеки.
            Extract::Libs => (is_shared_library(leaf) && !entry.contains("/stubs/")).then(|| dir.join(leaf)),
        }
    };
    let mut written = Vec::new();
    let mut links: Vec<(PathBuf, String)> = Vec::new();
    let format = archive_format(name);
    let file = std::fs::File::open(archive).map_err(|e| t!("setup-open", path = archive.display().to_string(), error = e.to_string()))?;
    match format {
        ArchiveFormat::Zip => {
            let mut zip = zip::ZipArchive::new(file).map_err(|e| t!("setup-not-zip", error = e.to_string()))?;
            for i in 0..zip.len() {
                let mut entry = zip.by_index(i).map_err(|e| t!("setup-zip-entry", error = e.to_string()))?;
                if entry.is_dir() {
                    continue;
                }
                let entry_name = entry.name().map_err(|e| t!("setup-zip-entry", error = e.to_string()))?.replace('\\', "/");
                let Some(out) = place(&entry_name) else { continue };
                let mode = entry.unix_mode();
                write_entry(&mut entry, &out, mode)?;
                written.push(out);
            }
        }
        ArchiveFormat::TarGz | ArchiveFormat::TarXz => {
            let reader: Box<dyn Read> = if format == ArchiveFormat::TarGz {
                Box::new(flate2::read::GzDecoder::new(std::io::BufReader::new(file)))
            } else {
                Box::new(lzma_rust2::XzReader::new(std::io::BufReader::new(file), true))
            };
            let mut tar = tar::Archive::new(reader);
            let entries = tar.entries().map_err(|e| t!("setup-zip-entry", error = e.to_string()))?;
            for entry in entries {
                let mut entry = entry.map_err(|e| t!("setup-zip-entry", error = e.to_string()))?;
                let kind = entry.header().entry_type();
                let entry_name = entry.path().map_err(|e| t!("setup-zip-entry", error = e.to_string()))?.to_string_lossy().replace('\\', "/");
                if !(kind.is_file() || kind.is_symlink() || kind.is_hard_link()) {
                    continue;
                }
                let Some(out) = place(&entry_name) else { continue };
                if kind.is_symlink() || kind.is_hard_link() {
                    let target = entry.link_name().ok().flatten().map(|t| t.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                    links.push((out, leaf_of(&target).to_string()));
                    continue;
                }
                let mode = entry.header().mode().ok();
                write_entry(&mut entry, &out, mode)?;
                written.push(out);
            }
        }
    }
    // Ссылка может указывать на другую ссылку (libcudnn.so -> libcudnn.so.8 -> libcudnn.so.8.9.7) в любом
    // порядке записей: проходы, пока каждая не встанет.
    while !links.is_empty() {
        let before = links.len();
        let mut rest = Vec::new();
        for (out, target) in links {
            let source = out.parent().unwrap_or(dir).join(&target);
            if target.is_empty() || !source.is_file() {
                rest.push((out, target));
                continue;
            }
            let _ = std::fs::remove_file(&out);
            #[cfg(unix)]
            std::os::unix::fs::symlink(&target, &out).map_err(|e| t!("setup-finalize", path = out.display().to_string(), error = e.to_string()))?;
            #[cfg(not(unix))]
            std::fs::copy(&source, &out).map_err(|e| t!("setup-finalize", path = out.display().to_string(), error = e.to_string()))?;
            written.push(out);
        }
        if rest.len() == before {
            return Err(t!("setup-archive-no-files", path = archive.display().to_string()));
        }
        links = rest;
    }
    #[cfg(unix)]
    if matches!(extract, Extract::Flat | Extract::Libs) {
        add_soname_links(&mut written)?;
    }
    if written.is_empty() {
        let path = archive.display().to_string();
        return Err(if extract == Extract::Libs { t!("setup-archive-no-dll", path = path) } else { t!("setup-archive-no-files", path = path) });
    }
    Ok(written)
}

/// Like `ldconfig -n`: a library that came under one full name (`libX.so.0.15.1`, `libX.0.15.1.dylib`) without a
/// neighbouring link under the name the loader asks for gets that link.
#[cfg(unix)]
fn add_soname_links(written: &mut Vec<PathBuf>) -> Result<(), String> {
    let mut added = Vec::new();
    for path in written.iter() {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let Some(soname) = soname_of(name) else { continue };
        let link = path.with_file_name(&soname);
        if link.exists() || written.contains(&link) || added.contains(&link) {
            continue;
        }
        std::os::unix::fs::symlink(name, &link).map_err(|e| t!("setup-finalize", path = link.display().to_string(), error = e.to_string()))?;
        added.push(link);
    }
    written.extend(added);
    Ok(())
}

/// The name the loader asks for of a library named by its full version: `libX.so.0.15.1` → `libX.so.0`,
/// `libX.0.15.1.dylib` → `libX.0.dylib`; None for a name without one.
#[cfg(any(unix, test))]
fn soname_of(name: &str) -> Option<String> {
    let numeric = |parts: &[&str]| parts.len() >= 2 && parts.iter().all(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()));
    if let Some(at) = name.find(".so.") {
        let version: Vec<&str> = name[at + 4..].split('.').collect();
        return numeric(&version).then(|| format!("{}.so.{}", &name[..at], version[0]));
    }
    let stem = name.strip_suffix(".dylib")?;
    let mut parts: Vec<&str> = stem.split('.').collect();
    let base = parts.remove(0);
    let first = parts.iter().position(|p| p.bytes().all(|b| b.is_ascii_digit()))?;
    let (named, version) = parts.split_at(first);
    numeric(version).then(|| format!("{}.{}.dylib", std::iter::once(base).chain(named.iter().copied()).collect::<Vec<_>>().join("."), version[0]))
}

/// Записать элемент архива в файл через .part+rename (атомарно); на Linux — с правами из архива (бит запуска).
fn write_entry(entry: &mut impl Read, out: &Path, mode: Option<u32>) -> Result<(), String> {
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent).map_err(|e| t!("common-create-dir", path = parent.display().to_string(), error = e.to_string()))?;
    }
    let tmp = with_suffix(out, ".part");
    {
        let mut fout = std::fs::File::create(&tmp).map_err(|e| t!("setup-create", path = tmp.display().to_string(), error = e.to_string()))?;
        std::io::copy(entry, &mut fout).map_err(|e| t!("setup-unpack", path = out.display().to_string(), error = e.to_string()))?;
    }
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(mode & 0o777));
    }
    #[cfg(not(unix))]
    let _ = mode;
    std::fs::rename(&tmp, out).map_err(|e| t!("setup-finalize", path = out.display().to_string(), error = e.to_string()))?;
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════
/// Models of a former version that nothing reads any more, under the models folder. A release that retires a
/// model adds its path here.
const RETIRED: &[&str] = &[];

/// Programs of a former version that nothing runs any more, under the program folder.
const RETIRED_TOOLS: &[&str] = &[];

/// Removes the retired models and programs (RETIRED under the models folder, RETIRED_TOOLS under the program folder),
/// so they do not keep gigabytes that no row of the setup screen shows. A link (another program's folder linked in)
/// loses only the link; a hard-linked file stays with the program that shares it.
pub fn remove_retired(repo_root: &Path, models_root: &Path) {
    retire(models_root, RETIRED);
    retire(repo_root, RETIRED_TOOLS);
}

fn retire(root: &Path, retired: &[&str]) {
    for rel in retired {
        let path = root.join(rel);
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        let removed = if meta.file_type().is_symlink() {
            std::fs::remove_dir(&path).or_else(|_| std::fs::remove_file(&path))
        } else if meta.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        match removed {
            Ok(()) => tracing::info!("removed the retired {}", path.display()),
            Err(e) => tracing::error!("[ERROR] could not remove the retired {}: {e}", path.display()),
        }
    }
}


#[cfg(test)]
mod tests {

    #[test]
    fn hf_mirror_is_limited_to_verified_public_hub_files() {
        let mut f = Wanted { url: "https://huggingface.co/org/repo/resolve/abc/file", dest_rel: "models/file",
            size: Some(7), sha256: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            extract: Extract::None, bearer: None, pinned: None };
        assert_eq!(hf_mirror_url(f).as_deref(), Some("https://hf-mirror.com/org/repo/resolve/abc/file"));
        f.bearer = Some("key");
        assert!(hf_mirror_url(f).is_none());
        f.bearer = None;
        assert!(hf_mirror_url(Wanted { sha256: None, ..f }).is_none());
        for url in ["https://huggingface.co.evil/org/r/resolve/x/y", "https://huggingface.co/r/resolve/x/y?token=a",
                    "https://huggingface.co/api/models/org/repo"] {
            assert!(hf_mirror_url(Wanted { url, ..f }).is_none());
        }
    }

    #[test]
    fn completion_and_removal_hooks_keep_the_component_claimed() {
        let root = tempfile::tempdir().unwrap();
        let c = manifest().into_iter().find(|c| c.id == "test-runtime").unwrap();
        let ids = vec![c.id.to_string()];
        assert!(c.files.iter().all(|f| f.extract != Extract::None));
        for marker in c.markers {
            sized(&root.path().join(marker.rel), marker.expect.max(1));
        }
        let paths: Vec<_> = c.markers.iter().map(|m| root.path().join(m.rel)).collect();
        for f in c.files {
            write_record(root.path(), f, &paths).unwrap();
        }
        let result = fetch_components(root.path(), &ids, &|| false, &|_| {}, |selected| {
            assert_eq!(selected.iter().map(|c| c.id).collect::<Vec<_>>(), [c.id]);
            assert!(component_status(root.path(), selected[0]).installed);
            assert!(try_claim(&ids).is_none(), "activation is still protected");
            37
        }).unwrap();
        assert_eq!(result, 37);
        assert!(try_claim(&ids).is_some(), "completion releases its claim");
        let report = remove_files(root.path(), &ids, |id| {
            assert_eq!(id, c.id);
            assert!(try_claim(&ids).is_none(), "selection cleanup is still protected");
            assert!(!component_status(root.path(), &c).installed);
            vec!["selection cleanup error".into()]
        }).unwrap();
        assert_eq!(report.removed, ids);
        assert_eq!(report.errors, ["selection cleanup error"]);
        assert!(try_claim(&ids).is_some());
    }

    #[test]
    fn cancelled_preparation_does_not_publish_completion_or_activate_a_model() {
        let root = tempfile::tempdir().unwrap();
        let result = fetch_components(root.path(), &["test-variant".into()], &|| true, &|_| {}, |_| panic!("cancelled"));
        assert_eq!(result.unwrap_err().code, CANCELLED);
        assert!(!root.path().join("models/active.json").exists());
    }

    #[test]
    fn retired_models_go_and_current_ones_stay() {
        let root = tempfile::tempdir().unwrap();
        let models = root.path().join("models");
        for rel in RETIRED {
            let path = models.join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            if rel.ends_with(".onnx") {
                std::fs::write(&path, b"x").unwrap();
            } else {
                std::fs::create_dir_all(&path).unwrap();
                std::fs::write(path.join("encoder-model.int8.onnx"), b"x").unwrap();
            }
        }
        for rel in RETIRED_TOOLS {
            std::fs::create_dir_all(root.path().join(rel).join("lib")).unwrap();
            std::fs::write(root.path().join(rel).join("lib").join("x.dll"), b"x").unwrap();
        }
        let kept = models.join("model-a").join("model-a-Q8_0.gguf");
        std::fs::create_dir_all(kept.parent().unwrap()).unwrap();
        std::fs::write(&kept, b"x").unwrap();
        let current: Vec<_> = dub_core::runtime::ort_candidates(&models);
        for c in &current {
            std::fs::create_dir_all(c.parent().unwrap()).unwrap();
            std::fs::write(c, b"x").unwrap();
        }
        remove_retired(root.path(), &models);
        assert!(RETIRED.iter().all(|rel| !models.join(rel).exists()));
        assert!(RETIRED_TOOLS.iter().all(|rel| !root.path().join(rel).exists()));
        assert!(kept.is_file());
        assert!(current.iter().all(|c| c.is_file()), "ONNX Runtime 1.31.1 stays");
        remove_retired(root.path(), &models);
    }
    use super::*;
    #[cfg(windows)]
    use super::installed::status_with_system_dir;
    use crate::app::setup_status;
    use crate::app::remove_components;

    /// A file a neighbouring program has is taken (copied here) only when its SHA-256 is the pinned one.
    #[test]
    fn a_neighbours_file_is_taken_when_its_checksum_matches() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path().join("shared");
        let neighbor = tmp.path().join("yue2");
        std::fs::create_dir_all(neighbor.join("models/same")).unwrap();
        std::fs::create_dir_all(&shared).unwrap();
        let bytes = b"model bytes of a neighbour";
        std::fs::write(neighbor.join("models/same/weights.bin"), bytes).unwrap();
        std::fs::write(neighbor.join("models/same/other.bin"), bytes).unwrap();
        let studios = serde_json::json!({ "studios": [{ "app": "yue2", "version": "1", "data_dir": neighbor, "seen": 1 }] });
        std::fs::write(shared.join("studios.json"), studios.to_string()).unwrap();
        let mut env = crate::test_env::EnvGuard::take_blocking();
        env.set("TIMONCOOL_SHARED_DIR", &shared);
        std::fs::create_dir_all(tmp.path().join("art")).unwrap();
        studio_hub_client::neighbors::register("art", "test", &tmp.path().join("art"));
        let sha: &'static str = Box::leak(<sha2::Sha256 as sha2::Digest>::digest(bytes).iter().map(|b| format!("{b:02x}")).collect::<String>().into_boxed_str());
        let spec = FileSpec { url: "https://example.invalid/weights.bin", dest_rel: "models/same/weights.bin", size: bytes.len() as u64, sha256: sha, extract: Extract::None };
        let dest = tmp.path().join("art/models/same/weights.bin");
        let other = tmp.path().join("art/models/same/other.bin");
        let wrong = FileSpec { dest_rel: "models/same/other.bin", sha256: "0000", ..spec };
        assert_eq!(take_from_neighbor(&other, &wrong, &|| false), None, "a wrong checksum is refused");
        assert!(!other.exists() && !PathBuf::from(format!("{}.neighbor", other.display())).exists());
        assert_eq!(take_from_neighbor(&dest, &spec, &|| false).as_deref(), Some("yue2"));
        assert_eq!(std::fs::read(&dest).unwrap(), bytes);
    }

    fn download_proxy(address: &str, kind: dub_llm::net::ProxyKind) -> Result<ureq::Proxy, String> {
        dl_proxy(&dub_llm::net::normalize(address, kind).map_err(|e| format!("{e:#}"))?)
    }

    #[test]
    fn a_download_hands_the_proxy_its_password_as_is() {
        use dub_llm::net::ProxyKind;
        use ureq::ProxyProtocol;
        for (address, kind, protocol) in [
            ("1.2.3.4:8000:bob:p@ss", ProxyKind::Socks5, ProxyProtocol::Socks5h,
            ),
            ("1.2.3.4:8000:bob:p@ss", ProxyKind::Http, ProxyProtocol::Http,
            ),
            ("socks5://bob:p%40ss@1.2.3.4:8000", ProxyKind::Http, ProxyProtocol::Socks5,
            ),
            ("http://bob:p@ss@1.2.3.4:8000", ProxyKind::Http, ProxyProtocol::Http,
            ),
        ] {
            let proxy = download_proxy(address, kind).unwrap();
            assert_eq!((proxy.protocol(), proxy.username(), proxy.password()), (protocol, Some("bob"), Some("p@ss")), "{address}");
            assert_eq!((proxy.host(), proxy.port()), ("1.2.3.4", 8000), "{address}");
        }
        let seller = download_proxy("1.2.3.4:8000:b@b:p;=!$&'()*+,ss", ProxyKind::Socks5).unwrap();
        assert_eq!((seller.username(), seller.password()), (Some("b@b"), Some("p;=!$&'()*+,ss")));

        let colon = download_proxy(&format!("http://bob:{}@1.2.3.4:8000", dub_llm::net::encode_userinfo("p@ss:1")), ProxyKind::Http,
        ).unwrap();
        assert_eq!(format!("{}:{}", colon.username().unwrap(), colon.password().unwrap()), "bob:p@ss:1", "CONNECT sends user:password whole");

        let plain = download_proxy("proxy.example:3128", ProxyKind::Http).unwrap();
        assert_eq!((plain.username(), plain.password(), plain.port()), (None, None, 3128));
        let v6 = download_proxy("[::1]:1080", ProxyKind::Socks5).unwrap();
        assert_eq!((v6.protocol(), v6.port()), (ProxyProtocol::Socks5h, 1080));

        for (password, kind) in [("p@ss:1/x", ProxyKind::Http), ("p@ss:1/x", ProxyKind::Socks5), ("pa:ss", ProxyKind::Socks5), ("pa ss", ProxyKind::Http), ("p\u{e4}ss", ProxyKind::Http),
        ] {
            let address = format!("bob:{}@1.2.3.4:8000", dub_llm::net::encode_userinfo(password));
            let proxy = download_proxy(&address, kind).unwrap();
            assert_eq!((proxy.username(), proxy.password(), proxy.host(), proxy.port()), (Some("bob"), Some(password), "1.2.3.4", 8000), "{password}");
        }
    }

    fn temp_root(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("art-setup-{tag}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// Файл нужного размера без записи содержимого (для проверок по размеру, не по хэшу).
    fn sized(path: &Path, size: u64) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        File::create(path).unwrap().set_len(size).unwrap();
    }

    #[test]
    fn the_free_space_of_a_folder_not_yet_made_is_read_from_its_volume() {
        let root = temp_root("free");
        let free = free_bytes(&root.join("models").join("not-yet"));
        let _ = std::fs::remove_dir_all(&root);
        assert!(free.is_some_and(|b| b > 0), "{free:?}");
    }

    #[test]
    fn a_program_marker_is_a_file_under_tools_without_an_extension() {
        assert!(is_program_marker("tools/audiocpp/audiocpp_server"));
        assert!(is_program_marker("tools/helper/helper-cli"));
        assert!(!is_program_marker("tools/audiocpp/audiocpp_server.exe"));
        assert!(!is_program_marker("tools/runtime/libggml.so"));
        assert!(!is_program_marker("models/engine-runtime/libcudart.so.13"));
        assert!(!is_program_marker("models/eng/engine"));
    }

    /// A Linux archive packed on Windows (no execute bit on its program) still installs a program that runs.
    #[cfg(unix)]
    #[test]
    fn a_program_unpacked_without_its_execute_bit_is_made_executable() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_root("exec-bit");
        let dir = root.join("tools/srv");
        std::fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("_server.tar.gz");
        {
            let gz = flate2::write::GzEncoder::new(std::fs::File::create(&archive).unwrap(), flate2::Compression::fast());
            let mut tar = tar::Builder::new(gz);
            let mut h = tar::Header::new_gnu();
            h.set_size(4);
            h.set_mode(0o644);
            h.set_cksum();
            tar.append_data(&mut h, "srv/prog", &b"#!/x"[..]).unwrap();
            tar.into_inner().unwrap().finish().unwrap();
        }
        let written = extract_archive(&archive, "tools/srv/_server.tar.gz", Extract::Flat, &dir).unwrap();
        let prog = dir.join("prog");
        assert!(written.contains(&prog), "{written:?}");
        assert_eq!(std::fs::metadata(&prog).unwrap().permissions().mode() & 0o111, 0, "the archive's own mode");
        let c = Component {
            id: "srv",
            name: "srv".into(),
            purpose: String::new(),
            requirement: Requirement::Required,
            delivery: Delivery::Download,
            size: 0,
            files: &[],
            markers: &[Marker { rel: "tools/srv/prog", expect: 0 }],
            external_url: None,
        };
        make_programs_executable(&root, &[&c]);
        assert_eq!(std::fs::metadata(&prog).unwrap().permissions().mode() & 0o777, 0o755);
        std::fs::remove_dir_all(&root).ok();
    }

/// An engine's new version unpacked over the old one: the old version's library the new archive does not have is
    /// removed, the files the new one wrote and a file that was never the archive's stay.
    #[test]
    fn an_update_removes_the_files_only_the_earlier_version_had() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("models/engine-runtime");
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["engine.dll", "ggml.dll", "ggml-base.dll", "engine-ggml.dll", "notes.txt"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let recorded = |name: &str| RecordedFile { path: format!("models/engine-runtime/{name}"), size: 1, modified: 0 };
        let before = ArchiveRecord { sha256: "old".into(), url: String::new(), files: vec![recorded("engine.dll"), recorded("ggml.dll"), recorded("ggml-base.dll")], owned: false };
        let written = vec![dir.join("engine.dll"), dir.join("engine-ggml.dll")];
        remove_left_behind(root.path(), Some(before), &written);
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["engine-ggml.dll", "engine.dll", "notes.txt"]);
        remove_left_behind(root.path(), None, &written);
    }

    /// A neighbour's file that cannot be linked (another drive) leaves the program's own file in place.
    #[test]
    fn a_link_that_fails_keeps_the_file_it_was_to_replace() {
        let root = tempfile::tempdir().unwrap();
        let dest = root.path().join("tools/yt-dlp/yt-dlp.exe");
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        std::fs::write(&dest, b"older build").unwrap();
        assert!(adopt_file(&root.path().join("nowhere/yt-dlp.exe"), &dest, false).is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), b"older build");
        let src = root.path().join("neighbour.exe");
        std::fs::write(&src, b"pinned build").unwrap();
        adopt_file(&src, &dest, false).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"pinned build");
        assert!(!with_suffix(&dest, ".import").exists());
    }

    /// Libraries of other makers that pick their kernels by the processor themselves: the CUDA and VC++ runtimes,
    /// ONNX Runtime (MLAS picks its kernels by the processor), denoland's deno (V8 and simdutf do the same).
    const VENDOR_DISPATCHED: &[&str] = &[
        "cublas64_", "cublaslt64_", "cufft64_", "cufftw64_", "cudnn", "cudart64_", "nvblas64_", "vcruntime140", "msvcp140", "vcomp140",
        "onnxruntime", "libonnxruntime", "deno",
    ];
    /// What a package brings that the studio never loads: ONNX Runtime's TensorRT provider (the studio takes its CUDA
    /// one), which imports TensorRT.
    const NEVER_LOADED: &[&str] = &["onnxruntime_providers_tensorrt.dll", "libonnxruntime_providers_tensorrt.so"];

    /// AVX-512 dub_core::compat does not yet see guarded: the aes crate's x86_vaes512 backend, which aes picks by
    /// cpufeatures in its caller, and aws-lc's ML-DSA loops (mld_*, mldsa_*), which MSVC vectorized behind
    /// `cmp [__isa_available], 6` and a jump a few instructions further than compat looks.
    fn dispatched_here(p: &dub_core::compat::Problem) -> bool {
        match p {
            dub_core::compat::Problem::Avx512 { place, .. } => {
                place.contains("3aes8backends11x86_vaes512") || place.starts_with("mld_") || place.starts_with("mldsa_")
            }
            _ => false,
        }
    }

    /// Every binary of a program folder (ART_COMPAT_ROOT: a dev root or an installed or unpacked release, read only)
    /// against the release checks of dub_core::compat: AVX-512 outside CPUID dispatchers, the Ubuntu 22.04 limits and
    /// RUNPATH of Linux libraries, imports Windows cannot resolve (the folders the studio puts on PATH count), and the
    /// execute bit of the components' programs. ART_COMPAT_MAPS: link maps of stripped binaries, `name=path` joined by
    /// `;` (`Art-Studio.exe=D:/…/art-studio-desktop.map`).
    #[test]
    #[ignore]
    fn a_program_folder_passes_the_release_checks() {
        let Ok(root) = std::env::var("ART_COMPAT_ROOT") else { return };
        let root = PathBuf::from(root);
        let mut maps = std::collections::BTreeMap::new();
        for pair in std::env::var("ART_COMPAT_MAPS").unwrap_or_default().split(';').filter(|p| !p.is_empty()) {
            let (name, path) = pair.split_once('=').expect("name=path");
            let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
            maps.insert(name.to_string(), dub_core::compat::Functions::from_link_map(&text));
        }
        // the VC++ runtime the studio takes from the system folder when it is there instead of downloading it
        let system = system_dir();
        let from_system: Vec<String> = manifest()
            .into_iter()
            .filter(|c| FOUND_IN_SYSTEM_DIR.contains(&c.id))
            .flat_map(|c| c.markers)
            .filter(|m| !root.join(m.rel).is_file())
            .filter_map(|m| Path::new(m.rel).file_name().map(|n| n.to_string_lossy().into_owned()))
            .filter(|name| system.as_ref().is_some_and(|dir| dir.join(name).is_file()))
            .collect();
        let provided: Vec<&str> = from_system.iter().map(String::as_str).collect();
        // the engine loaded into the process: its folders must ask for ggml by a name of their own (rule 15)
        let engine_folders: Vec<&str> = crate::engines::builds::builds().iter().map(|build| build.dir).collect();
        let how = dub_core::compat::Tree {
            path_folders: &["tools/ffmpeg", "models/engine", "models/cuda12-runtime", "models/cuda13-runtime", "models/engine-runtime"],
            provided: &provided,
            maps,
            vendor_dispatched: VENDOR_DISPATCHED,
            unused: NEVER_LOADED,
            own_ggml: &engine_folders,
        };
        let found = dub_core::compat::check_tree(&root, &how).unwrap();
        let mut lines: Vec<String> = Vec::new();
        for (path, problems) in &found {
            let rel = path.strip_prefix(&root).unwrap_or(path);
            // what WebView2 downloads into the person's data (its Widevine module) is not the program's
            if rel.starts_with("webview-data") {
                continue;
            }
            let rel = rel.display().to_string();
            lines.extend(problems.iter().filter(|p| !dispatched_here(p)).map(|p| format!("{rel}: {p}")));
        }
        for c in manifest() {
            for m in c.markers.iter().filter(|m| is_program_marker(m.rel)) {
                let path = root.join(m.rel);
                if path.is_file() && !dub_core::compat::executable(&path).unwrap() {
                    lines.push(format!("{}: {}", m.rel, dub_core::compat::Problem::NotExecutable));
                }
            }
        }
        for line in &lines {
            println!("[ERROR] {line}");
        }
        assert!(lines.is_empty(), "{} problems in {}", lines.len(), root.display());
        println!("[OK] {}", root.display());
    }

    fn assert_engine_builds_match_releases(catalogue: &crate::families::Loaded, components: &[Component]) {
        let platform = crate::families::platform();
        for build in &catalogue.builds {
            let release = catalogue.doc.engines[build.engine].releases.iter()
                .find(|release| release.version == build.version)
                .unwrap_or_else(|| panic!("{} has no release {}", build.engine, build.version));
            let published = release.builds.iter()
                .find(|asset| asset.platform == platform
                    && asset.program.id == build.component
                    && crate::engines::builds::backend_of(&asset.accelerator) == Some(build.backend))
                .unwrap_or_else(|| panic!("{} is not in release {} for {platform}", build.component, build.version));
            let component = components.iter().find(|component| component.id == build.component)
                .unwrap_or_else(|| panic!("{} is not in the manifest", build.component));
            let [file] = component.files else { panic!("{} must download one archive", build.component) };
            assert_eq!(file.url, published.program.url);
            assert_eq!(file.dest_rel, published.program.dest);
            assert_eq!(file.sha256, published.program.sha256);
            assert_eq!(component.markers[0].rel, published.program.marker);
            assert_eq!(file.size, published.program.bytes);
            assert_eq!(component.size, published.program.bytes);
        }
    }

    #[test]
    fn the_engine_builds_are_assets_of_their_own_releases_and_their_runtime_comes_with_the_program() {
        assert_engine_builds_match_releases(crate::families::current(), &manifest());
        let release = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/build-release.ps1")).expect("the release script");
        assert!(release.contains("'VCOMP140.DLL'"), "the CUDA build imports VCOMP140.DLL; the release brings it in models/engine");
    }

    #[test]
    fn a_newer_engine_release_for_another_platform_does_not_change_this_builds_archive() {
        use crate::families::{self, Store, Taken};

        let store = Store::shipped();
        let mut doc = store.current().doc.clone();
        doc.revision += 1;
        let engine = art_engine_sdcpp::ENGINE_ID;
        let releases = &mut doc.engines.get_mut(engine).unwrap().releases;
        let mut local = releases.iter().find(|release| {
            !release.withdrawn && release.builds.iter().any(|build| {
                build.program.id == "sd-engine-vulkan" && build.platform == "windows-x86_64"
            })
        }).expect("a published Vulkan archive to use as a fixture").clone();
        local.version = "c0ffee1".into();
        local.builds.retain(|build| build.program.id == "sd-engine-vulkan" && build.platform == "windows-x86_64");
        local.builds[0].platform = families::platform();
        local.builds[0].program.url = "https://mirror.example/releases/1/vulkan.zip".into();
        let mut other = local.clone();
        other.version = "c0ffee2".into();
        other.builds[0].platform = "plan9-mips".into();
        other.builds[0].program.url = "https://mirror.example/releases/2/vulkan.zip".into();
        releases.splice(..0, [other, local]);

        let text = serde_json::to_string(&doc).unwrap();
        let signature = families::test_signature(text.as_bytes());
        assert_eq!(store.take(&text, signature.as_bytes()), Ok(Taken::Newer));
        let catalogue = store.current();
        assert_eq!(catalogue.accepted.iter().find(|(id, _)| *id == engine), Some(&(engine, "c0ffee2")));
        let selected = catalogue.builds.iter().find(|build| build.component == "sd-engine-vulkan").unwrap();
        assert_eq!(selected.version, "c0ffee1");
        assert_engine_builds_match_releases(catalogue, &picture_components(catalogue));
    }

    #[test]
    fn manifest_ids_unique_and_nonempty() {
        let m = manifest();
        assert!(!m.is_empty());
        let mut ids: Vec<&str> = m.iter().map(|c| c.id).collect();
        ids.sort_unstable();
        let n = ids.len();
        ids.dedup();
        assert_eq!(ids.len(), n, "id компонентов должны быть уникальны");
    }

    #[test]
    fn each_quantization_of_the_catalogue_says_what_it_takes_on_the_card_and_groups_with_its_family() {
        let doc = crate::families::doc();
        let family = doc.family("qwen-image-21-turbo").unwrap();
        let estimates: Vec<(String, u64)> = family.variants.iter().map(|variant| (variant.quant.clone(), vram_estimate(variant.files.values().next().unwrap()))).collect();
        for (quant, bytes) in &estimates {
            let weights: u64 = family.variants.iter().find(|variant| &variant.quant == quant).unwrap().files.values().map(|id| doc.file(id).unwrap().bytes).sum();
            assert!(*bytes > weights + family.memory.work_bytes, "{quant}: {bytes} counts the encoder, the decoder and the work beside {weights}");
        }
        assert!(estimates.windows(2).all(|pair| pair[0].1 != pair[1].1), "{estimates:?}");
        let ids: Vec<&str> = family.variants.iter().flat_map(|variant| variant.files.values().map(String::as_str)).collect();
        assert!(ids.iter().all(|id| model_group(id) == "qwen-image-21-turbo"), "{ids:?}");
        assert_ne!(model_group("image-krea2-turbo"), model_group(ids[0]), "two families are two choices");
        assert_eq!(vram_estimate("image-vae-wan21"), 0, "a part of a model is not a model");
        assert_eq!((model_group("alpha-q6_k"), vram_estimate("sd-engine-vulkan")), ("alpha".to_string(), 0));
    }

    #[test]
    fn download_components_have_files_and_markers() {
        for c in manifest() {
            match c.delivery {
                Delivery::Download => {
                    assert!(!c.files.is_empty(), "{}: Download без files", c.id);
                    assert!(!c.markers.is_empty(), "{}: Download без markers", c.id);
                    for f in c.files {
                        assert!(f.url.starts_with("https://"), "{}: не https URL", c.id);
                    }
                }
                Delivery::Bundled => {
                    assert!(c.files.is_empty(), "{}: Bundled не качается", c.id);
                    assert!(!c.markers.is_empty(), "{}: Bundled без markers", c.id);
                }
                Delivery::External => {
                    assert!(c.external_url.is_some(), "{}: External без url", c.id);
                }
            }
        }
    }

    #[cfg(windows)]
    fn comp(id: &str) -> Component {
        manifest().into_iter().find(|c| c.id == id).unwrap_or_else(|| panic!("нет компонента {id}"))
    }

    /// Всё, что качает «Первый запуск», закреплено: HF — коммитом в URL, остальное — версией в пути; у каждого
    /// файла точный размер и SHA-256. Движущаяся цель (resolve/main, releases/latest) ломает установку у
    /// пользователей, как только апстрим перезальёт файл.
    #[test]
    fn every_downloaded_file_is_pinned() {
        let mut problems = Vec::new();
        for c in manifest() {
            for f in c.files {
                if f.size == 0 {
                    problems.push(format!("{}: {} без размера", c.id, f.dest_rel));
                }
                if f.sha256.len() != 64 || !f.sha256.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
                    problems.push(format!("{}: {} — sha256 не 64 hex в нижнем регистре", c.id, f.dest_rel));
                }
                if let Some(rest) = f.url.strip_prefix("https://huggingface.co/") {
                    let rev = rest.split('/').nth(3).unwrap_or("");
                    let pinned = rest.split('/').nth(2) == Some("resolve")
                        && rev.len() == 40
                        && rev.bytes().all(|b| b.is_ascii_hexdigit());
                    if !pinned {
                        problems.push(format!("{}: {} не закреплён коммитом", c.id, f.url));
                    }
                }
                if f.url.contains("/latest/") || f.url.contains("/resolve/main/") {
                    problems.push(format!("{}: {} — движущаяся цель", c.id, f.url));
                }
            }
        }
        assert!(problems.is_empty(), "не закреплено: {problems:#?}");
    }

    #[test]
    fn component_size_is_the_sum_of_its_files() {
        for c in manifest().iter().filter(|c| c.delivery == Delivery::Download) {
            let sum: u64 = c.files.iter().map(|f| f.size).sum();
            assert_eq!(c.size, sum, "{}: size компонента не равен сумме files", c.id);
        }
    }

    /// Маркер прямого файла и сам файл говорят об одном размере — иначе компонент не станет установленным никогда.
    #[test]
    fn markers_agree_with_files() {
        for c in manifest() {
            for m in c.markers {
                if let Some(f) = c.files.iter().find(|f| f.extract == Extract::None && f.dest_rel == m.rel) {
                    assert!(m.expect == 0 || m.expect == f.size, "{}: маркер {} {} != файл {}", c.id, m.rel, m.expect, f.size);
                }
            }
        }
    }

    /// Имена архивов в каталоге закачек не пересекаются (два _engine.zip разных движков); общий файл двух
    /// компонентов — один и тот же закреплённый файл.
    #[test]
    fn download_parts_do_not_collide() {
        let root = Path::new("R");
        let mut seen: std::collections::HashMap<PathBuf, &FileSpec> = std::collections::HashMap::new();
        for c in manifest() {
            for f in c.files {
                if let Some(other) = seen.insert(part_path(root, f), f) {
                    assert!(
                        (other.url, other.dest_rel, other.size, other.sha256) == (f.url, f.dest_rel, f.size, f.sha256),
                        "{}: .part совпадает с другим файлом",
                        f.dest_rel
                    );
                }
            }
        }
    }

    /// Архив установлен, только если его запись называет закреплённый sha256 и файлы на месте: у обновившихся
    /// пользователей CUDA-DLL прошлой версии (того же имени и даже размера) дают «недостающий компонент».
    #[test]
    #[cfg(not(target_os = "macos"))]
    fn an_archive_counts_only_with_the_pinned_version_recorded() {
        let root = temp_root("record");
        let all = manifest();
        let cuda = all.iter().find(|c| c.id == "test-runtime").unwrap();
        let wheel = &cuda.files[0];
        let dll = root.join("models/test-runtime/runtime.dll");
        sized(&dll, 551_024);
        assert!(!archive_installed(&root, wheel), "DLL без записи — старая установка");

        write_record(&root, wheel, std::slice::from_ref(&dll)).unwrap();
        assert!(archive_installed(&root, wheel));

        let mut rec = read_record(&root, wheel).unwrap();
        rec.sha256 = "0".repeat(64);
        std::fs::write(record_path(&root, wheel), serde_json::to_vec(&rec).unwrap()).unwrap();
        assert!(!archive_installed(&root, wheel), "запись о другой версии архива");

        write_record(&root, wheel, std::slice::from_ref(&dll)).unwrap();
        sized(&dll, 1);
        assert!(!archive_installed(&root, wheel), "файл из записи изменился");
        std::fs::remove_dir_all(&root).ok();
    }

    /// A program of one file counts by sha256, not by size: an earlier build of the same size is "not installed".
    #[test]
    fn a_program_counts_only_as_the_pinned_build() {
        const ENGINE: FileSpec = FileSpec { url: "https://example.invalid/e.dll", dest_rel: "models/eng/e.dll", size: 3, sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", extract: Extract::None };
        assert!(is_program(&ENGINE));
        let root = temp_root("program");
        let dll = root.join(ENGINE.dest_rel);
        std::fs::create_dir_all(dll.parent().unwrap()).unwrap();

        std::fs::write(&dll, b"abd").unwrap();
        assert!(!file_installed(&root, &ENGINE), "другая сборка того же размера");
        assert_eq!(read_record(&root, &ENGINE).unwrap().sha256, "a52d159f262b2c6ddb724a61840befc36eb30c88877a4030b65cbe86298449c9");
        assert!(!file_installed(&root, &ENGINE), "запись о другой сборке, без повторного хэша");

        std::fs::write(&dll, b"abc").unwrap();
        std::fs::remove_file(record_path(&root, &ENGINE)).unwrap();
        assert!(file_installed(&root, &ENGINE), "файл без записи хэшируется один раз");
        assert_eq!(read_record(&root, &ENGINE).unwrap().sha256, ENGINE.sha256);

        std::fs::write(&dll, b"ab").unwrap();
        assert!(!file_installed(&root, &ENGINE), "не тот размер");
        std::fs::remove_dir_all(&root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn a_bundled_runtime_counts_where_the_loader_finds_it() {
        let root = temp_root("sysrt");
        let system = temp_root("sysrt-system");
        let runtime = comp("test-system");
        let name = |m: &Marker| Path::new(m.rel).file_name().unwrap().to_owned();

        let st = status_with_system_dir(&root, &runtime, Some(&system));
        assert!(!st.installed);
        assert_eq!(st.missing.len(), runtime.markers.len());

        let (engine, rest) = runtime.markers.split_at(1);
        for m in engine {
            sized(&root.join(m.rel), 10);
        }
        for m in rest {
            sized(&system.join(name(m)), 10);
        }
        let st = status_with_system_dir(&root, &runtime, Some(&system));
        assert!(st.installed, "{:?}", st.missing);
        assert_eq!(st.detail.as_deref(), Some("system"));
        assert!(!status_with_system_dir(&root, &runtime, None).installed, "without the system folder only the bundled set counts");

        std::fs::remove_file(system.join(name(&rest[0]))).unwrap();
        let st = status_with_system_dir(&root, &runtime, Some(&system));
        assert!(!st.installed);
        assert_eq!(st.missing, vec![rest[0].rel.to_string()]);

        for m in rest {
            sized(&root.join(m.rel), 10);
        }
        let st = status_with_system_dir(&root, &runtime, Some(&system));
        assert!(st.installed);
        assert_eq!(st.detail, None, "the whole set is next to the engine");
        std::fs::remove_dir_all(&root).ok();
        std::fs::remove_dir_all(&system).ok();
    }

    #[test]
    #[cfg(windows)]
    fn the_system_dir_is_the_one_windows_loads_from() {
        let dir = system_dir().expect("GetSystemDirectoryW");
        assert!(dir.join("kernel32.dll").is_file(), "{}", dir.display());
        assert!(FOUND_IN_SYSTEM_DIR.iter().all(|id| manifest().iter().any(|c| c.id == *id && c.delivery == Delivery::Bundled)));
    }

    /// Комплект релиза: каждый файл Bundled-компонента лежит в staging установщика (или в распакованном
    /// портативе) по тому же пути, что после установки. Шаг сборки — desktop/src-tauri/STAGING.md.
    #[test]
    #[ignore]
    fn the_release_staging_carries_every_bundled_file() {
        let stage = PathBuf::from(std::env::var("ART_RELEASE_STAGING").expect("ART_RELEASE_STAGING = the staging or portable folder"));
        let absent: Vec<String> = production_manifest()
            .iter()
            .filter(|c| c.delivery == Delivery::Bundled)
            .flat_map(|c| c.markers.iter().map(move |m| (c.id, m)))
            .filter(|(_, m)| !marker_ok(&stage, m))
            .map(|(id, m)| format!("{id}: {}", m.rel))
            .collect();
        assert!(absent.is_empty(), "нет в {}: {absent:#?}", stage.display());
    }

    #[test]
    fn an_empty_root_reports_every_download_missing_with_its_size() {
        let root = temp_root("empty");
        let st = setup_status(&root);
        for c in st.components.iter().filter(|c| c.delivery == Delivery::Download && c.id != "ffmpeg") {
            assert!(!c.installed, "{} установлен в пустом корне", c.id);
            assert_eq!(c.bytes_on_disk, 0, "{}", c.id);
            assert!(c.space_needed >= c.size, "{}: места меньше размера закачки", c.id);
        }
        assert!(!st.ready);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn resumed_bytes_come_from_the_chunk_manifest() {
        let root = temp_root("resume");
        let part = root.join("x.part");
        let total = CHUNK * 2 + 10;
        sized(&part, total);
        assert_eq!(resumed_bytes(&part, total), 0, "без манифеста ничего не готово");
        let offs: Vec<u8> = [0u64, CHUNK * 2, CHUNK * 2].iter().flat_map(|o| o.to_le_bytes()).collect();
        std::fs::write(done_manifest_path(&part), offs).unwrap();
        assert_eq!(resumed_bytes(&part, total), CHUNK + 10, "повтор офсета не считается дважды, хвост — по размеру");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn removal_frees_the_files_and_the_partial_download() {
        let root = temp_root("remove");
        let all = manifest();
        let tiny = all.iter().find(|c| c.id == "test-small").unwrap();
        for f in tiny.files {
            sized(&root.join(f.dest_rel), f.size);
        }
        let leftover = part_path(&root, &all.iter().find(|c| c.id == "test-variant").unwrap().files[0],
        );
        sized(&leftover, 1000);
        assert!(component_status(&root, tiny).installed);

        let r = remove_components(&root, &["test-small".to_string(), "test-variant".to_string()],
        ).unwrap();
        assert_eq!(r.removed, vec!["test-small".to_string(), "test-variant".to_string()]);
        assert_eq!(r.freed_bytes, tiny.size + 1000);
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        assert!(!component_status(&root, tiny).installed);
        assert!(!root.join("models/test-small").exists(), "пустой каталог модели снят");
        assert!(root.join("models").is_dir(), "models/ остаётся");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn removal_refuses_what_the_app_does_not_install() {
        let root = temp_root("refuse");
        if !cfg!(target_os = "macos") {
            assert_eq!(remove_components(&root, &["nvidia-driver".to_string()]).unwrap_err().code, "not_removable");
        }
        assert_eq!(remove_components(&root, &["nope".to_string()]).unwrap_err().code, "unknown_component");
        let _busy = try_claim(&["test-busy".to_string()]).unwrap();
        assert_eq!(remove_components(&root, &["test-busy".to_string()]).unwrap_err().code, "busy");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn import_takes_only_files_of_the_exact_size() {
        let root = temp_root("import-dst");
        let src = temp_root("import-src");
        let all = manifest();
        let tiny = all.iter().find(|c| c.id == "test-small").unwrap();
        for f in tiny.files {
            let name = Path::new(f.dest_rel).file_name().unwrap();
            sized(&src.join("nested").join(name), f.size);
        }
        sized(&src.join(".hidden").join("model.bin"), 1);
        sized(&src.join("other").join("config.json"), 7);
        let r = import_from_dir(&root, &src, Some("test-small"), true, false);
        assert_eq!(r.imported, vec!["test-small".to_string()]);
        assert_eq!(r.files, tiny.files.len());
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        assert!(component_status(&root, tiny).installed);
        std::fs::remove_dir_all(&root).ok();
        std::fs::remove_dir_all(&src).ok();
    }

    #[test]
    fn claims_keep_one_writer_per_component() {
        let one = || vec!["claim-one".to_string()];
        let other = || vec!["claim-other".to_string()];
        let a = try_claim(&one()).unwrap();
        assert!(try_claim(&["claim-one".to_string(), "claim-other".to_string()]).is_none());
        assert!(try_claim(&other()).is_some(), "другой компонент качается параллельно");
        drop(a);
        assert!(try_claim(&one()).is_some());
    }

    #[test]
    fn a_model_another_program_has_is_linked_in_and_says_where_from() {
        let root = temp_root("neighbor-dst");
        let other = temp_root("neighbor-src");
        let tiny = manifest().into_iter().find(|c| c.id == "test-small").unwrap();
        // the neighbour keeps the model in a folder of the same name, under its own layout
        let in_neighbor = |rel: &str| {
            let rel = Path::new(rel);
            other.join("karaoke").join(rel.parent().unwrap().file_name().unwrap()).join(rel.file_name().unwrap())
        };
        for f in tiny.files {
            sized(&in_neighbor(f.dest_rel), f.size);
        }
        // the same names and sizes in another model's folder are not taken: nothing proves they are this model
        let decoy = temp_root("neighbor-decoy");
        for f in tiny.files {
            sized(&decoy.join("other-model").join(Path::new(f.dest_rel).file_name().unwrap()), f.size);
        }
        assert!(import_from_neighbors(&root, &[("ace".to_string(), decoy.clone())], false).is_empty());

        let took = import_from_neighbors(&root, &[("yue2".to_string(), other.clone())], false);
        assert!(took.contains(&("test-small".to_string(), "yue2".to_string())));
        let status = component_status(&root, &tiny);
        assert!(status.installed);
        assert_eq!(status.taken_from.as_deref(), Some("yue2"));
        let dest = root.join(tiny.files[0].dest_rel);
        std::fs::write(in_neighbor(tiny.files[0].dest_rel), vec![7u8; tiny.files[0].size as usize]).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap()[0], 7, "a hard link: one file on disk for both programs");
        std::fs::remove_dir_all(&root).ok();
        std::fs::remove_dir_all(&other).ok();
        std::fs::remove_dir_all(&decoy).ok();
    }

    /// Заголовок в том виде, в каком его шлёт Hugging Face.
    #[test]
    fn the_rate_limit_header_is_read_the_way_the_hub_writes_it() {
        assert_eq!(parse_rate_limit("\"resolvers\";r=2819;t=216"), Some((2819, 216)));
        assert_eq!(parse_rate_limit("\"api\";r=0"), Some((0, 300)));
        assert_eq!(parse_rate_limit("garbage"), None);
    }

    #[test]
    fn a_busy_server_is_waited_for_as_long_as_it_asks() {
        let mut h = ureq::http::HeaderMap::new();
        assert_eq!(asked_to_wait(&h), 30, "без заголовков — полминуты");
        h.insert("ratelimit", "\"resolvers\";r=0;t=143".parse().unwrap());
        assert_eq!(asked_to_wait(&h), 143);
        h.insert("retry-after", "7".parse().unwrap());
        assert_eq!(asked_to_wait(&h), 7, "Retry-After важнее окна");
        h.insert("retry-after", "100000".parse().unwrap());
        assert_eq!(asked_to_wait(&h), 310, "не дольше пяти минут за раз");
    }

    #[test]
    fn sha256_is_streamed_and_can_be_stopped() {
        let root = temp_root("sha");
        let p = root.join("f.bin");
        std::fs::write(&p, b"abc").unwrap();
        assert_eq!(
            sha256_file(&p, &|| false).unwrap().unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        std::fs::remove_dir_all(&root).ok();
    }


    fn sha_of(bytes: &[u8]) -> String {
        <sha2::Sha256 as sha2::Digest>::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    fn loose(id: &str, url: &str, dest_rel: &str, size: Option<u64>, sha256: Option<String>) -> LooseFile {
        LooseFile { id: id.into(), url: url.into(), dest_rel: dest_rel.into(), size, sha256, key_of: None, meta: Value::Null }
    }

    #[test]
    fn a_file_outside_the_manifest_goes_through_the_same_download_and_checks() {
        let tmp = tempfile::tempdir().unwrap();
        let body: Vec<u8> = (0..70_000u32).map(|n| (n % 251) as u8).collect();
        let served = testserver::serve(body.clone(), true);
        let agent = direct_agent();
        let file = loose("assets-a", &served.url, "models/lora/other/a.safetensors", Some(body.len() as u64), Some(sha_of(&body)));
        let events = Mutex::new(Vec::new());
        let progress = |event: Value| events.lock().unwrap().push(event);
        let fetched = fetch_files(tmp.path(), &agent, std::slice::from_ref(&file), &|_| Some("site-key".into()), &|| false, &progress).unwrap();
        let dest = tmp.path().join("models/lora/other/a.safetensors");
        assert_eq!(fetched, vec![Fetched { path: dest.clone(), sha256: sha_of(&body), bytes: body.len() as u64 }]);
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        assert!(!with_suffix(&dest, ".part").exists() && !with_suffix(&dest, ".part.done").exists(), "nothing of the download is left beside the file");
        let heads = served.heads();
        assert!(heads.iter().all(|head| head.contains("authorization: bearer site-key")), "{heads:?}");
        assert!(heads.iter().any(|head| head.contains("range: bytes=0-69999")), "the file came in a Range chunk: {heads:?}");
        let events = events.lock().unwrap();
        assert!(events.iter().any(|event| event["parts"][0]["component"] == "assets-a"), "a part is named by the file's id");
        assert!(events.iter().any(|event| event["phase"] == "verify"));

        let sent = served.heads().len();
        let again = fetch_files(tmp.path(), &agent, std::slice::from_ref(&file), &|_| None, &|| false, &|_| {}).unwrap();
        assert_eq!(again[0].sha256, sha_of(&body));
        assert_eq!(served.heads().len(), sent, "a file already at its destination is hashed, not fetched again");
    }

    #[test]
    fn a_loose_file_that_is_not_what_the_site_stated_is_not_published() {
        let tmp = tempfile::tempdir().unwrap();
        let body = b"not the stated bytes".to_vec();
        let served = testserver::serve(body.clone(), true);
        let agent = direct_agent();
        let wrong_hash = loose("assets-b", &served.url, "models/lora/other/b.safetensors", Some(body.len() as u64), Some("0".repeat(64)));
        let error = fetch_files(tmp.path(), &agent, &[wrong_hash], &|_| None, &|| false, &|_| {}).unwrap_err();
        assert_eq!(error.code, "hash_mismatch");
        let wrong_size = loose("assets-b", &served.url, "models/lora/other/b.safetensors", Some(7), Some(sha_of(&body)));
        let error = fetch_files(tmp.path(), &agent, &[wrong_size], &|_| None, &|| false, &|_| {}).unwrap_err();
        assert_eq!(error.code, "size_mismatch");
        let dir = tmp.path().join("models/lora/other");
        assert!(std::fs::read_dir(&dir).unwrap().next().is_none(), "neither the file nor its part is left");

        std::fs::write(dir.join("b.safetensors"), b"someone else's file").unwrap();
        let stated = loose("assets-b", &served.url, "models/lora/other/b.safetensors", Some(body.len() as u64), Some(sha_of(&body)));
        let error = fetch_files(tmp.path(), &agent, &[stated], &|_| None, &|| false, &|_| {}).unwrap_err();
        assert_eq!(error.code, "destination_taken");
        assert_eq!(std::fs::read(dir.join("b.safetensors")).unwrap(), b"someone else's file");
        assert_eq!(fetch_files(tmp.path(), &agent, &[], &|_| None, &|| false, &|_| {}).unwrap_err().code, "nothing_to_download");
    }

    #[test]
    fn a_file_the_site_stated_nothing_about_is_hashed_after_the_download() {
        let tmp = tempfile::tempdir().unwrap();
        let body: Vec<u8> = (0..9_000u32).map(|n| (n % 13) as u8).collect();
        for (ranged, name) in [(true, "c.safetensors"), (false, "d.safetensors")] {
            let served = testserver::serve(body.clone(), ranged);
            let file = loose(name, &served.url, &format!("models/lora/other/{name}"), None, None);
            let fetched = fetch_files(tmp.path(), &direct_agent(), &[file], &|_| None, &|| false, &|_| {}).unwrap();
            assert_eq!((fetched[0].sha256.clone(), fetched[0].bytes), (sha_of(&body), body.len() as u64), "ranged: {ranged}");
            assert!(served.heads().iter().all(|head| !head.contains("authorization")), "no key, no header");
        }
    }

    #[test]
    fn all_installed_on_this_machine() {
        // Манифест против реального диска. repo_root — из ART_STUDIO_ROOT (задаётся в CI/приёмке), иначе
        // CARGO_MANIFEST_DIR/../..; без models/ тест пропускается.
        let repo_root = std::env::var("ART_STUDIO_ROOT")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| {
                std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
            });
        if !repo_root.join("models").is_dir() {
            eprintln!("skip: нет {}/models (не приёмочная машина)", repo_root.display());
            return;
        }
        let st = setup_status(&repo_root);
        let mut broken = Vec::new();
        for c in &st.components {
            // Драйвер зависит от железа; опциональные кванты — взаимозаменяемые альтернативы дефолту.
            if c.delivery == Delivery::External || c.requirement == Requirement::Optional {
                continue;
            }
            if !c.installed {
                broken.push(format!("{} (missing: {:?})", c.id, c.missing));
            }
        }
        assert!(broken.is_empty(), "не установлены компоненты: {broken:?}");
    }

    /// tar.gz как у redist NVIDIA: ссылки раньше своих целей и цепочкой, заглушки stubs/ с теми же именами,
    /// заголовки рядом. Libs кладёт плоско одни библиотеки, и каждая ссылка читается как настоящий файл.
    #[test]
    fn a_tar_archive_unpacks_its_libraries_and_links() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = if cfg!(windows) { ("foo.dll", "foo64.dll") } else { ("libfoo.so.1.2.3", "libfoo.so.1") };
        let archive = tmp.path().join("pkg.tar.gz");
        {
            let gz = flate2::write::GzEncoder::new(File::create(&archive).unwrap(), flate2::Compression::fast());
            let mut tar = tar::Builder::new(gz);
            let link = |tar: &mut tar::Builder<_>, name: &str, target: &str| {
                let mut h = tar::Header::new_gnu();
                h.set_entry_type(tar::EntryType::Symlink);
                h.set_size(0);
                h.set_mode(0o777);
                tar.append_link(&mut h, name, target).unwrap();
            };
            let file = |tar: &mut tar::Builder<_>, name: &str, body: &[u8]| {
                let mut h = tar::Header::new_gnu();
                h.set_size(body.len() as u64);
                h.set_mode(0o755);
                tar.append_data(&mut h, name, body).unwrap();
            };
            link(&mut tar, &format!("pkg/lib/{}-alias", lib.1), lib.1);
            link(&mut tar, &format!("pkg/lib/{}", lib.1), &format!("./{}", lib.0));
            file(&mut tar, &format!("pkg/lib/stubs/{}", lib.1), b"stub");
            file(&mut tar, &format!("pkg/lib/{}", lib.0), b"real library");
            file(&mut tar, "pkg/include/foo.h", b"header");
            tar.into_inner().unwrap().finish().unwrap();
        }
        assert_eq!(archive_format("x/_engine.tar.xz"), ArchiveFormat::TarXz);
        assert_eq!(archive_format("models/runtime/_ort.tgz"), ArchiveFormat::TarGz);
        assert_eq!(archive_format("tools/helper/_helper.zip"), ArchiveFormat::Zip);
        let out = tmp.path().join("out");
        let written = extract_archive(&archive, "pkg.tar.gz", Extract::Libs, &out).unwrap();
        assert_eq!(std::fs::read(out.join(lib.0)).unwrap(), b"real library");
        assert_eq!(std::fs::read(out.join(lib.1)).unwrap(), b"real library", "the link, not the stub");
        assert!(!out.join("foo.h").exists() && !out.join("include").exists());
        assert!(written.iter().all(|p| p.parent() == Some(out.as_path())), "{written:?}");
        let tree = tmp.path().join("tree");
        extract_archive(&archive, "pkg.tar.gz", Extract::Tree, &tree).unwrap();
        assert_eq!(std::fs::read(tree.join("pkg/include/foo.h")).unwrap(), b"header");
    }

    /// A library that comes by its full version gets the name the loader asks for, on Linux and on macOS alike.
    #[test]
    fn a_library_by_its_full_version_gets_the_name_the_loader_asks_for() {
        assert_eq!(soname_of("libggml-base.so.0.15.1").as_deref(), Some("libggml-base.so.0"));
        assert_eq!(soname_of("libggml-base.0.15.1.dylib").as_deref(), Some("libggml-base.0.dylib"));
        assert_eq!(soname_of("libengine-common.0.7.0.dylib").as_deref(), Some("libengine-common.0.dylib"));
        for name in ["libggml.0.dylib", "libqwen.dylib", "libggml.so.0", "libfoo.so", "helper-cli", "libonnxruntime.dylib"] {
            assert_eq!(soname_of(name), None, "{name}");
        }
    }
}
