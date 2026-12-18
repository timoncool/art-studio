//! Built-in VLM assistant runtime: optional `llama-server` sidecar (CUDA 13 / CUDA 12 / Vulkan / Metal / CPU),
//! pinned Qwen3.5-4B / Qwen3.5-2B / LFM3-VL-2B VLM downloads, and zero-duplicate-download reuse of Qwen3-VL /
//! Qwen3.5 text encoders already installed in `models/image/`.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use dub_llm::{LlamaServer, ServerOpts};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::engines::hw::{self, CudaBuild};

pub const CONFIG_FILE: &str = "assistant.json";
pub const DEFAULT_MODEL_ID: &str = "qwen35-4b-uncensored";
pub const DEFAULT_OPENROUTER_MODEL: &str = "qwen/qwen3.5-4b";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantConfig {
    /// `local`, `agent`, `openrouter`, or `external`.
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default)]
    pub semantic_review: bool,
    /// `auto`, dedicated model id (`qwen35-4b-uncensored`, `qwen35-4b`, `qwen35-2b-uncensored`, `lfm3-vl-2b`),
    /// or `shared:<filename>` for a Qwen encoder already in `models/image/`.
    #[serde(default = "default_model_id")]
    pub model_id: String,
    /// `auto`, `cuda13`, `cuda12`, `vulkan`, `metal`, or `cpu`.
    #[serde(default = "default_auto")]
    pub runtime_backend: String,
    #[serde(default = "default_external_url")]
    pub external_url: String,
    #[serde(default)]
    pub external_model: String,
    #[serde(default = "default_openrouter_model")]
    pub openrouter_model: String,
}

fn default_provider() -> String { "local".into() }
fn default_model_id() -> String { "auto".into() }
fn default_auto() -> String { "auto".into() }
fn default_external_url() -> String { "http://127.0.0.1:11434/v1".into() }
fn default_openrouter_model() -> String { DEFAULT_OPENROUTER_MODEL.into() }

impl Default for AssistantConfig {
    fn default() -> Self {
        Self {
            provider: default_provider(),
            semantic_review: false,
            model_id: default_model_id(),
            runtime_backend: default_auto(),
            external_url: default_external_url(),
            external_model: String::new(),
            openrouter_model: default_openrouter_model(),
        }
    }
}

impl AssistantConfig {
    pub fn load(models_root: &Path) -> Self {
        let path = models_root.join(CONFIG_FILE);
        match fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            Err(_) => Self::default(),
        }
    }

    pub fn save(&self, models_root: &Path) -> Result<(), String> {
        fs::create_dir_all(models_root).map_err(|e| format!("{}: {e}", models_root.display()))?;
        let path = models_root.join(CONFIG_FILE);
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PinnedFile {
    pub url: &'static str,
    pub rel_path: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

#[derive(Debug, Clone, Copy)]
pub struct DedicatedModel {
    pub id: &'static str,
    pub name: &'static str,
    pub vram_gb: u32,
    pub uncensored: bool,
    pub vision: bool,
    pub default_pick: bool,
    pub model: PinnedFile,
    pub mmproj: PinnedFile,
}

pub const DEDICATED_MODELS: &[DedicatedModel] = &[
    DedicatedModel {
        id: "qwen35-4b-uncensored",
        name: "Qwen3.5-4B Uncensored (VLM, Q4_K_M)",
        vram_gb: 4,
        uncensored: true,
        vision: true,
        default_pick: true,
        model: PinnedFile {
            url: "https://huggingface.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive/resolve/c09cdbcdb1fefad6d335809d445621b5f5ba0c6e/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q4_K_M.gguf",
            rel_path: "assistant/models/Qwen3.5-4B-Uncensored-Q4_K_M.gguf",
            bytes: 2_707_513_696,
            sha256: "79e28ecacf84e75b6056cf4059636d435aa9eb67795780f7b7dbc7d32a962741",
        },
        mmproj: PinnedFile {
            url: "https://huggingface.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive/resolve/c09cdbcdb1fefad6d335809d445621b5f5ba0c6e/mmproj-Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-BF16.gguf",
            rel_path: "assistant/models/mmproj-Qwen3.5-4B-Uncensored-BF16.gguf",
            bytes: 675_568_768,
            sha256: "a1e32e86ea99aa7a56f3dcfe7e63c1d0be9439d31fd07087099f15bc0fda0f22",
        },
    },
    DedicatedModel {
        id: "qwen35-4b",
        name: "Qwen3.5-4B Official (VLM, Q4_K_M)",
        vram_gb: 4,
        uncensored: false,
        vision: true,
        default_pick: false,
        model: PinnedFile {
            url: "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf",
            rel_path: "assistant/models/Qwen3.5-4B-Q4_K_M.gguf",
            bytes: 2_740_937_888,
            sha256: "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4",
        },
        mmproj: PinnedFile {
            url: "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/mmproj-F16.gguf",
            rel_path: "assistant/models/mmproj-Qwen3.5-4B-F16.gguf",
            bytes: 672_423_616,
            sha256: "cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864",
        },
    },
    DedicatedModel {
        id: "qwen35-2b-uncensored",
        name: "Qwen3.5-2B Uncensored (VLM, Q4_K_M)",
        vram_gb: 2,
        uncensored: true,
        vision: true,
        default_pick: false,
        model: PinnedFile {
            url: "https://huggingface.co/HauhauCS/Qwen3.5-2B-Uncensored-HauhauCS-Aggressive/resolve/2bcf35c1ebf62c837c12c1aa90b578ff4717e831/Qwen3.5-2B-Uncensored-HauhauCS-Aggressive-Q4_K_M.gguf",
            rel_path: "assistant/models/Qwen3.5-2B-Uncensored-Q4_K_M.gguf",
            bytes: 1_270_808_032,
            sha256: "be3ccca13a9d1bc8b67165ea80bd103cd6151a37ad131183cc7ca388f78d9517",
        },
        mmproj: PinnedFile {
            url: "https://huggingface.co/HauhauCS/Qwen3.5-2B-Uncensored-HauhauCS-Aggressive/resolve/2bcf35c1ebf62c837c12c1aa90b578ff4717e831/mmproj-Qwen3.5-2B-Uncensored-HauhauCS-Aggressive-f16.gguf",
            rel_path: "assistant/models/mmproj-Qwen3.5-2B-Uncensored-F16.gguf",
            bytes: 668_226_688,
            sha256: "a86ac75fbd9a11d1883c688969d88a11d3d24a729cc7e181833fd2e1b3865c9d",
        },
    },
    DedicatedModel {
        id: "lfm3-vl-2b",
        name: "LiquidAI LFM3-VL-2B (Ultra-light VLM, Q4_K_M)",
        vram_gb: 2,
        uncensored: false,
        vision: true,
        default_pick: false,
        model: PinnedFile {
            url: "https://huggingface.co/LiquidAI/LFM3-VL-2B-GGUF/resolve/1add221a5ea6c047fcf1eaaf2d247939d7cf8849/LFM3-VL-2B-Q4_K_M.gguf",
            rel_path: "assistant/models/LFM3-VL-2B-Q4_K_M.gguf",
            bytes: 1_099_627_808,
            sha256: "56dac2e192ff0d9ab8507f4f1aeb4aed0463449bbbefaac79497f041c95f21eb",
        },
        mmproj: PinnedFile {
            url: "https://huggingface.co/LiquidAI/LFM3-VL-2B-GGUF/resolve/1add221a5ea6c047fcf1eaaf2d247939d7cf8849/mmproj-LFM3-VL-2B-Q8_0.gguf",
            rel_path: "assistant/models/mmproj-LFM3-VL-2B-Q8_0.gguf",
            bytes: 203_031_872,
            sha256: "c5c5b58d544a18da919172d2d0368090ea1a4a351b6feb7f8a326a264a5918ab",
        },
    },
];

#[derive(Debug, Clone, Copy)]
pub struct RuntimeBundle {
    pub backend: &'static str,
    pub label: &'static str,
    pub subdir: &'static str,
    pub archives: &'static [PinnedFile],
}

#[cfg(windows)]
pub const RUNTIME_BUNDLES: &[RuntimeBundle] = &[
    RuntimeBundle {
        backend: "cuda13",
        label: "llama.cpp b13023 (CUDA 13.5)",
        subdir: "assistant/runtime/cuda13",
        archives: &[
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-win-cuda-13.5-x64.zip",
                rel_path: "assistant/runtime/cuda13/_llama.zip",
                bytes: 234_970_348,
                sha256: "ecf64a108432d582b4a448455a3e26db29e05a31391337c9b7c094dfa00f48cf",
            },
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/cudart-llama-bin-win-cuda-13.5-x64.zip",
                rel_path: "assistant/runtime/cuda13/_cudart.zip",
                bytes: 426_314_199,
                sha256: "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba",
            },
        ],
    },
    RuntimeBundle {
        backend: "cuda12",
        label: "llama.cpp b13023 (CUDA 12.4)",
        subdir: "assistant/runtime/cuda12",
        archives: &[
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-win-cuda-12.4-x64.zip",
                rel_path: "assistant/runtime/cuda12/_llama.zip",
                bytes: 375_825_095,
                sha256: "78a501b5dd5603aaa9228e50e91d18124e1ddd4f66525d9f7743e22cba670296",
            },
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/cudart-llama-bin-win-cuda-12.4-x64.zip",
                rel_path: "assistant/runtime/cuda12/_cudart.zip",
                bytes: 391_443_627,
                sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6",
            },
        ],
    },
    RuntimeBundle {
        backend: "vulkan",
        label: "llama.cpp b13023 (Vulkan)",
        subdir: "assistant/runtime/vulkan",
        archives: &[PinnedFile {
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-win-vulkan-x64.zip",
            rel_path: "assistant/runtime/vulkan/_llama.zip",
            bytes: 38_669_462,
            sha256: "9218ccb629623c4ce29e6ec4f0c41a49996c3d991d5342d42896de65f71fa21e",
        }],
    },
    RuntimeBundle {
        backend: "cpu",
        label: "llama.cpp b13023 (CPU)",
        subdir: "assistant/runtime/cpu",
        archives: &[PinnedFile {
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-win-cpu-x64.zip",
            rel_path: "assistant/runtime/cpu/_llama.zip",
            bytes: 25_622_384,
            sha256: "f82fe1590fae667387a3700be3f91430d489ef65ae8855db50af7112c7e903dd",
        }],
    },
];

#[cfg(target_os = "linux")]
pub const RUNTIME_BUNDLES: &[RuntimeBundle] = &[
    RuntimeBundle {
        backend: "cuda13",
        label: "llama.cpp b13023 (CUDA 13.5)",
        subdir: "assistant/runtime/cuda13",
        archives: &[
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-ubuntu-cuda-13.5-x64.tar.gz",
                rel_path: "assistant/runtime/cuda13/_llama.tar.gz",
                bytes: 233_870_844,
                sha256: "090c3e7d120b3f96553342b9627aee0c911d35546cde52394281a76dfd65db02",
            },
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/cudart-llama-b13023-bin-ubuntu-cuda-13.5-x64.tar.gz",
                rel_path: "assistant/runtime/cuda13/_cudart.tar.gz",
                bytes: 444_080_290,
                sha256: "dcaf53a77192b0a5f3e8831d89ec3467aa9b75729e54dd80f7b1d77eddb02666",
            },
        ],
    },
    RuntimeBundle {
        backend: "cuda12",
        label: "llama.cpp b13023 (CUDA 12.8)",
        subdir: "assistant/runtime/cuda12",
        archives: &[
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-ubuntu-cuda-12.8-x64.tar.gz",
                rel_path: "assistant/runtime/cuda12/_llama.tar.gz",
                bytes: 229_947_602,
                sha256: "de05c61d09e1d9f91305464ec7d645243c23b0de4ad8da5d8f25b44c584baa46",
            },
            PinnedFile {
                url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/cudart-llama-b13023-bin-ubuntu-cuda-12.8-x64.tar.gz",
                rel_path: "assistant/runtime/cuda12/_cudart.tar.gz",
                bytes: 594_373_365,
                sha256: "697ff7e9c5acfcc49c01198fe888529afdc61cf7f0592e3ecd3be359ec3bdc3c",
            },
        ],
    },
    RuntimeBundle {
        backend: "vulkan",
        label: "llama.cpp b13023 (Vulkan)",
        subdir: "assistant/runtime/vulkan",
        archives: &[PinnedFile {
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-ubuntu-vulkan-x64.tar.gz",
            rel_path: "assistant/runtime/vulkan/_llama.tar.gz",
            bytes: 36_582_686,
            sha256: "b798b2289dd9c1e9647a8749f37e5f92f224916fd1d82fa24160bcd0936e35f9",
        }],
    },
    RuntimeBundle {
        backend: "cpu",
        label: "llama.cpp b13023 (CPU)",
        subdir: "assistant/runtime/cpu",
        archives: &[PinnedFile {
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-ubuntu-x64.tar.gz",
            rel_path: "assistant/runtime/cpu/_llama.tar.gz",
            bytes: 23_802_273,
            sha256: "f5bdd1bd1d7eec4619564063e03dbfb6ed454bc504bd6f93d1ba49d69504c648",
        }],
    },
];

#[cfg(target_os = "macos")]
pub const RUNTIME_BUNDLES: &[RuntimeBundle] = &[RuntimeBundle {
    backend: "metal",
    label: "llama.cpp b13023 (Apple Silicon Metal)",
    subdir: "assistant/runtime/metal",
    archives: &[PinnedFile {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b13023/llama-b13023-bin-macos-arm64.tar.gz",
        rel_path: "assistant/runtime/metal/_llama.tar.gz",
        bytes: 17_087_465,
        sha256: "aa01858e84cb7fd320f0f99283acdccc39e715d3b49c3fc3c93649bfb1ed76a4",
    }],
}];

pub fn preferred_runtime_backend() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        return "metal";
    }
    #[cfg(not(target_os = "macos"))]
    {
        match hw::gpu_report().cuda_build {
            Some(CudaBuild::Cuda13) => "cuda13",
            Some(CudaBuild::Cuda12) => "cuda12",
            None => "vulkan",
        }
    }
}

pub fn runtime_binary_path(models_root: &Path, backend: &str) -> Option<PathBuf> {
    let bundle = RUNTIME_BUNDLES.iter().find(|b| b.backend == backend)?;
    let exe = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };
    let path = models_root.join(bundle.subdir).join(exe);
    path.is_file().then_some(path)
}

pub fn active_runtime_binary(models_root: &Path, configured: &str) -> Option<(&'static str, PathBuf)> {
    if configured != "auto" {
        if let Some(p) = runtime_binary_path(models_root, configured) {
            if let Some(b) = RUNTIME_BUNDLES.iter().find(|b| b.backend == configured) {
                return Some((b.backend, p));
            }
        }
        return None;
    }
    let pref = preferred_runtime_backend();
    if let Some(p) = runtime_binary_path(models_root, pref) {
        if let Some(b) = RUNTIME_BUNDLES.iter().find(|b| b.backend == pref) {
            return Some((b.backend, p));
        }
    }
    for b in RUNTIME_BUNDLES {
        if let Some(p) = runtime_binary_path(models_root, b.backend) {
            return Some((b.backend, p));
        }
    }
    None
}

/// A full-head Qwen GGUF text encoder already downloaded in `models/image/` for an image family
/// (zero extra disk space to reuse it with `llama-server`).
#[derive(Debug, Clone, Serialize)]
pub struct SharedEncoder {
    pub id: String,
    pub name: String,
    pub model_path: PathBuf,
    pub mmproj_path: Option<PathBuf>,
    pub vision: bool,
    pub bytes: u64,
}

pub fn discover_shared_encoders(models_root: &Path) -> Vec<SharedEncoder> {
    let dir = models_root.join("image");
    let Ok(entries) = fs::read_dir(&dir) else { return Vec::new() };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let lower = fname.to_ascii_lowercase();
        if !lower.ends_with(".gguf") || lower.contains("mmproj") {
            continue;
        }
        let (is_qwen_llm, mmproj_candidates): (bool, &[&str]) = if lower.starts_with("qwen3-vl-4b") {
            (true, &["qwen3-vl-4b-abliterated-mmproj-F16.gguf"])
        } else if lower.starts_with("qwen3-vl-8b-abliterated") {
            (true, &["qwen3-vl-8b-abliterated-mmproj-F16.gguf", "mmproj-Qwen3VL-8B-Instruct-F16.gguf"])
        } else if lower.starts_with("qwen3vl-8b-instruct") {
            (true, &["mmproj-Qwen3VL-8B-Instruct-F16.gguf", "qwen3-vl-8b-abliterated-mmproj-F16.gguf"])
        } else if lower.starts_with("qwen3.5-9b") || lower.starts_with("qwen3-4b-z-abliterated") {
            (true, &[])
        } else {
            (false, &[])
        };
        if !is_qwen_llm {
            continue;
        }
        let mmproj_path = mmproj_candidates.iter().map(|c| dir.join(c)).find(|p| p.is_file());
        let bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let label = format!("Shared encoder: {}", fname.trim_end_matches(".gguf"));
        found.push(SharedEncoder {
            id: format!("shared:{fname}"),
            name: label,
            model_path: path,
            vision: mmproj_path.is_some(),
            mmproj_path,
            bytes,
        });
    }
    found.sort_by(|a, b| b.vision.cmp(&a.vision).then_with(|| a.bytes.cmp(&b.bytes)));
    found
}

#[derive(Debug, Clone)]
pub struct ResolvedLocalModel {
    pub id: String,
    pub label: String,
    pub model_path: PathBuf,
    pub mmproj_path: Option<PathBuf>,
}

pub fn resolve_local_model(models_root: &Path, model_id: &str) -> Option<ResolvedLocalModel> {
    let shared = discover_shared_encoders(models_root);
    let check_dedicated = |m: &DedicatedModel| -> Option<ResolvedLocalModel> {
        let mp = models_root.join(m.model.rel_path);
        let vp = models_root.join(m.mmproj.rel_path);
        if mp.is_file() {
            Some(ResolvedLocalModel {
                id: m.id.into(),
                label: m.name.into(),
                model_path: mp,
                mmproj_path: vp.is_file().then_some(vp),
            })
        } else {
            None
        }
    };
    if let Some(rest) = model_id.strip_prefix("shared:") {
        return shared.into_iter().find(|s| s.id == format!("shared:{rest}")).map(|s| ResolvedLocalModel {
            id: s.id,
            label: s.name,
            model_path: s.model_path,
            mmproj_path: s.mmproj_path,
        });
    }
    if model_id != "auto" {
        return DEDICATED_MODELS.iter().find(|m| m.id == model_id).and_then(check_dedicated);
    }
    for m in DEDICATED_MODELS {
        if let Some(found) = check_dedicated(m) {
            return Some(found);
        }
    }
    shared.into_iter().next().map(|s| ResolvedLocalModel {
        id: s.id,
        label: s.name,
        model_path: s.model_path,
        mmproj_path: s.mmproj_path,
    })
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct DownloadStatus {
    pub active: bool,
    pub label: String,
    pub done_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub error: Option<String>,
}

struct RunningLlama {
    _server: LlamaServer,
    base_url: String,
    model_id: String,
    model_path: PathBuf,
    mmproj_path: Option<PathBuf>,
    backend: String,
}

#[derive(Clone)]
pub struct AssistantRuntime {
    running: Arc<tokio::sync::Mutex<Option<RunningLlama>>>,
    download: Arc<Mutex<DownloadStatus>>,
    cancel_dl: Arc<AtomicBool>,
    review_enabled: Arc<AtomicBool>,
}

impl AssistantRuntime {
    pub fn new() -> Self {
        Self {
            running: Arc::new(tokio::sync::Mutex::new(None)),
            download: Arc::new(Mutex::new(DownloadStatus::default())),
            cancel_dl: Arc::new(AtomicBool::new(false)),
            review_enabled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(super) fn configure_review(&self, cfg: &AssistantConfig) {
        self.review_enabled.store(cfg.semantic_review && cfg.provider == "local", Ordering::Release);
    }

    /// Never start a model or consult an external endpoint for background work.
    pub(super) fn review_target(&self) -> Option<(String, String)> {
        if !self.review_enabled.load(Ordering::Acquire) { return None; }
        let guard = self.running.try_lock().ok()?;
        let live = guard.as_ref()?;
        live.mmproj_path.as_ref()?;
        let port = live.base_url.strip_prefix("http://127.0.0.1:")?.parse::<u16>().ok()?;
        Some((format!("http://127.0.0.1:{port}/v1/chat/completions"), live.model_id.clone()))
    }

    pub fn download_status(&self) -> DownloadStatus {
        self.download.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub async fn running_info(&self) -> Option<(String, String, bool)> {
        let g = self.running.lock().await;
        g.as_ref().map(|r| (r.model_id.clone(), r.backend.clone(), r.mmproj_path.is_some()))
    }

    pub async fn stop(&self) {
        self.cancel_dl.store(true, Ordering::Relaxed);
        let mut g = self.running.lock().await;
        if let Some(old) = g.take() {
            let _ = tokio::task::spawn_blocking(move || drop(old)).await;
        }
    }

    pub async fn ensure_running(
        &self,
        repo_root: &Path,
        models_root: &Path,
        cfg: &AssistantConfig,
        need_vision: bool,
    ) -> Result<(String, String, bool), String> {
        let Some((backend, bin)) = active_runtime_binary(models_root, &cfg.runtime_backend) else {
            return Err("Assistant runtime (llama-server) is not installed yet. Download it from the Assistant panel.".into());
        };
        let Some(model) = resolve_local_model(models_root, &cfg.model_id) else {
            return Err("No local assistant model is installed. Download Qwen3.5-4B Uncensored or install a Qwen-based image family.".into());
        };
        if need_vision && model.mmproj_path.is_none() {
            return Err(format!("Model '{}' has no vision projector (mmproj). Choose Qwen3.5-4B or a Qwen3-VL shared encoder.", model.label));
        }
        let mut guard = self.running.lock().await;
        if let Some(cur) = guard.as_ref() {
            if cur.model_path == model.model_path && cur.mmproj_path == model.mmproj_path && cur.backend == backend {
                return Ok((cur.base_url.clone(), model.label, cur.mmproj_path.is_some()));
            }
        }
        if let Some(old) = guard.take() {
            let _ = tokio::task::spawn_blocking(move || drop(old)).await;
        }
        let log_path = repo_root.join("data").join("logs").join("assistant-llama.log");
        let _ = fs::create_dir_all(log_path.parent().unwrap_or(repo_root));
        let bin_c = bin.clone();
        let mp_c = model.model_path.clone();
        let vp_c = model.mmproj_path.clone();
        let is_cpu = backend == "cpu";
        let server = tokio::task::spawn_blocking(move || {
            let mut opts = ServerOpts::new(&bin_c, &mp_c).with_log_file(log_path);
            opts.ctx_size = 8192;
            if is_cpu {
                opts.n_gpu_layers = 0;
            }
            if let Some(ref vp) = vp_c {
                opts = opts.with_mmproj(vp);
            }
            LlamaServer::start(&opts).map_err(|e| format!("llama-server start failed: {e}"))
        })
        .await
        .map_err(|e| e.to_string())??;
        let base_url = server.base_url().to_string();
        let has_vision = model.mmproj_path.is_some();
        let label = model.label.clone();
        *guard = Some(RunningLlama {
            _server: server,
            base_url: base_url.clone(),
            model_id: model.id,
            model_path: model.model_path,
            mmproj_path: model.mmproj_path,
            backend: backend.to_string(),
        });
        Ok((base_url, label, has_vision))
    }

    pub fn start_download(
        &self,
        models_root: PathBuf,
        backend_req: Option<String>,
        model_req: Option<String>,
    ) -> Result<(), String> {
        {
            let mut st = self.download.lock().unwrap_or_else(|p| p.into_inner());
            if st.active {
                return Err("An assistant download is already in progress.".into());
            }
            st.active = true;
            st.error = None;
            st.done_bytes = 0;
            st.total_bytes = 0;
            st.percent = 0.0;
            st.label = "Preparing download...".into();
        }
        self.cancel_dl.store(false, Ordering::Relaxed);

        let backend = match backend_req.as_deref() {
            Some("auto") | None => preferred_runtime_backend(),
            Some(other) => RUNTIME_BUNDLES
                .iter()
                .find(|b| b.backend == other)
                .map(|b| b.backend)
                .ok_or_else(|| format!("Unknown runtime backend: {other}"))?,
        };
        let bundle = RUNTIME_BUNDLES
            .iter()
            .find(|b| b.backend == backend)
            .ok_or_else(|| format!("No runtime bundle for {backend}"))?;

        let mut tasks: Vec<(String, PinnedFile, Option<PathBuf>)> = Vec::new();
        if runtime_binary_path(&models_root, backend).is_none() {
            let dest_dir = models_root.join(bundle.subdir);
            for arch in bundle.archives {
                tasks.push((bundle.label.into(), *arch, Some(dest_dir.clone())));
            }
        }
        if let Some(mid) = model_req.as_deref().filter(|m| !m.is_empty() && *m != "none" && !m.starts_with("shared:")) {
            let target_id = if mid == "auto" { DEFAULT_MODEL_ID } else { mid };
            let m = DEDICATED_MODELS
                .iter()
                .find(|d| d.id == target_id)
                .ok_or_else(|| format!("Unknown assistant model: {target_id}"))?;
            if !models_root.join(m.model.rel_path).is_file() {
                tasks.push((m.name.into(), m.model, None));
            }
            if !models_root.join(m.mmproj.rel_path).is_file() {
                tasks.push((format!("{} vision projector", m.name), m.mmproj, None));
            }
        }

        if tasks.is_empty() {
            let mut st = self.download.lock().unwrap_or_else(|p| p.into_inner());
            st.active = false;
            st.percent = 100.0;
            st.label = "Already installed".into();
            return Ok(());
        }

        let total_all: u64 = tasks.iter().map(|(_, f, _)| f.bytes).sum();
        {
            let mut st = self.download.lock().unwrap_or_else(|p| p.into_inner());
            st.total_bytes = total_all;
        }
        let state = self.download.clone();
        let cancel = self.cancel_dl.clone();
        std::thread::spawn(move || {
            let mut done_before = 0u64;
            let result = (|| -> Result<(), String> {
                let client = reqwest::blocking::Client::builder()
                    .user_agent("art-studio/0.0.1")
                    .timeout(std::time::Duration::from_secs(3600))
                    .build()
                    .map_err(|e| e.to_string())?;
                for (label, file, unpack_dir) in tasks {
                    if cancel.load(Ordering::Relaxed) {
                        return Err("Download cancelled.".into());
                    }
                    {
                        let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                        st.label = label.clone();
                    }
                    let dest = models_root.join(file.rel_path);
                    download_and_verify(&client, &file, &dest, done_before, total_all, &state, &cancel)?;
                    if let Some(dir) = unpack_dir {
                        {
                            let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                            st.label = format!("Unpacking {label}...");
                        }
                        unpack_flat(&dest, &dir)?;
                        let _ = fs::remove_file(&dest);
                    }
                    done_before += file.bytes;
                }
                Ok(())
            })();
            let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
            st.active = false;
            match result {
                Ok(()) => {
                    st.done_bytes = total_all;
                    st.percent = 100.0;
                    st.label = "Ready".into();
                    st.error = None;
                }
                Err(e) => {
                    st.error = Some(e);
                }
            }
        });
        Ok(())
    }
}

fn download_and_verify(
    client: &reqwest::blocking::Client,
    file: &PinnedFile,
    dest: &Path,
    done_before: u64,
    total_all: u64,
    state: &Arc<Mutex<DownloadStatus>>,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let part = dest.with_extension("part");
    let mut existing = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if existing > file.bytes {
        let _ = fs::remove_file(&part);
        existing = 0;
    }
    let mut req = client.get(file.url);
    if existing > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut resp = req.send().map_err(|e| format!("download {}: {e}", file.url))?;
    let status = resp.status();
    let resumed = status == reqwest::StatusCode::PARTIAL_CONTENT && existing > 0;
    if !status.is_success() && !resumed {
        return Err(format!("HTTP {} downloading {}", status.as_u16(), file.url));
    }
    let mut out = if resumed {
        fs::OpenOptions::new().append(true).open(&part)
    } else {
        existing = 0;
        fs::File::create(&part)
    }
    .map_err(|e| format!("{}: {e}", part.display()))?;

    let mut written = existing;
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("Download cancelled.".into());
        }
        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        written += n as u64;
        let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
        st.done_bytes = done_before + written;
        st.percent = if total_all > 0 {
            ((st.done_bytes as f64 / total_all as f64) * 100.0).min(99.9)
        } else {
            0.0
        };
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);

    let mut hasher = Sha256::new();
    let mut check = fs::File::open(&part).map_err(|e| e.to_string())?;
    loop {
        let n = check.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if digest != file.sha256 {
        let _ = fs::remove_file(&part);
        return Err(format!("SHA-256 mismatch for {}: expected {}, got {}", file.rel_path, file.sha256, digest));
    }
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&part, dest).map_err(|e| format!("rename {}: {e}", dest.display()))
}

fn unpack_flat(archive: &Path, dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = archive.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if name.ends_with(".zip") {
        let file = fs::File::open(archive).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
            if entry.is_dir() {
                continue;
            }
            let Ok(entry_name) = entry.name() else { continue };
            let Some(fname) = Path::new(entry_name.as_ref()).file_name().map(|n| n.to_os_string()) else { continue };
            let target = dir.join(fname);
            let mut out = fs::File::create(&target).map_err(|e| format!("{}: {e}", target.display()))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        }
    } else if name.ends_with(".tar.gz") {
        let file = fs::File::open(archive).map_err(|e| e.to_string())?;
        let gz = flate2::read::GzDecoder::new(file);
        let mut tar = tar::Archive::new(gz);
        for entry in tar.entries().map_err(|e| e.to_string())? {
            let mut entry = entry.map_err(|e| e.to_string())?;
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let path = entry.path().map_err(|e| e.to_string())?.into_owned();
            let Some(fname) = path.file_name().map(|n| n.to_os_string()) else { continue };
            let target = dir.join(fname);
            let mut out = fs::File::create(&target).map_err(|e| format!("{}: {e}", target.display()))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(mode) = entry.header().mode() {
                    let _ = fs::set_permissions(&target, fs::Permissions::from_mode(mode));
                }
            }
        }
    } else {
        return Err(format!("Unsupported archive format: {name}"));
    }
    Ok(())
}
