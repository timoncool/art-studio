//! Optional Windows ORT plugin. Only the two verified vision encoders run on
//! Vulkan. Decoders and text are CPU sessions; Auto never opts into this path.
use std::{path::{Path, PathBuf}, sync::OnceLock};

use ort::session::Session;
use sha2::{Digest, Sha256};

use super::{Graph, VisionError};

const PROVIDER: &str = "WebGpuExecutionProvider";
const PLUGIN: &str = "onnxruntime_providers_webgpu.dll";
const PIN: [u8; 32] = super::edge::sha256("6bf102c322d6bad5b1b5a04b0b0c3d43191f70f428ad1d6b4c43719674fc57d9");

pub(super) fn encoder(role: &str, revision: &str) -> bool {
    matches!((role, revision),
        ("edgetam-vision", "edgetam-fp32v-int8d-1024-v2") |
        ("sam3-vision", "sam3-kitsumate-q4-1008-v1"))
}

fn digest(path: &Path) -> Option<[u8; 32]> {
    let mut file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() { return None; }
    let mut hash = Sha256::new();
    let mut chunk = [0; 32768];
    loop {
        let read = std::io::Read::read(&mut file, &mut chunk).ok()?;
        if read == 0 { break; }
        hash.update(&chunk[..read]);
    }
    Some(hash.finalize().into())
}

fn verified_plugin(root: &Path) -> Option<PathBuf> {
    if !cfg!(all(target_os = "windows", target_arch = "x86_64")) { return None; }
    let dir = crate::app::models_root(root).join("runtime/onnxruntime-ep-webgpu-0.6.0");
    let plugin = dir.join(PLUGIN);
    if digest(&plugin)? != PIN { return None; }
    // Dawn loads the Vulkan loader relative to the EP, not the process cwd.
    let system = PathBuf::from(std::env::var_os("SystemRoot")?).join("System32/vulkan-1.dll");
    if digest(&dir.join("vulkan-1.dll"))? != digest(&system)? { return None; }
    Some(plugin)
}

pub(super) fn available(root: &Path) -> bool {
    verified_plugin(root).is_some() && std::env::var_os("ORT_DYLIB_PATH").is_some_and(|p| Path::new(&p).is_file())
}

pub(super) fn open(root: &Path, graph: &Graph, bytes: &[u8]) -> Result<Session, VisionError> {
    static REGISTERED: OnceLock<Result<PathBuf, String>> = OnceLock::new();
    let path = verified_plugin(root).ok_or_else(VisionError::unavailable)?;
    let result = std::panic::catch_unwind(|| -> Result<Session, String> {
        let env = dub_core::runtime::ort_env()?;
        let registered = REGISTERED.get_or_init(|| {
            env.register_ep_library("webgpu", &path).map_err(|e| e.to_string())?;
            Ok(path.clone())
        }).as_ref().map_err(Clone::clone)?;
        if registered != &path { return Err("WebGPU provider path changed".into()); }
        let device = env.devices().find(|d| d.ep().ok() == Some(PROVIDER))
            .ok_or_else(|| "WebGPU device unavailable".to_owned())?;
        // ort strips the device group prefix. Without it the backend option
        // is silently dropped and Dawn would choose D3D12 on Windows.
        let options = [(format!("{PROVIDER}.dawnBackendType"), "Vulkan".to_owned())];
        let mut builder = Session::builder(&env).map_err(|e| e.to_string())?
            .with_no_environment_execution_providers().map_err(|e| e.to_string())?
            .with_devices([device], Some(&options)).map_err(|e| e.to_string())?
            .with_disable_cpu_fallback().map_err(|e| e.to_string())?;
        if graph.data.is_empty() { builder.commit_from_memory(bytes) }
        else { builder.commit_from_file(&graph.path) }.map_err(|e| e.to_string())
    });
    result.unwrap_or_else(|_| Err("WebGPU initialization panic".to_owned())).map_err(|reason| {
        tracing::error!(role = graph.role, %reason, "Vulkan session failed");
        VisionError::failed("ONNX Vulkan provider")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_verified_encoders_are_routed_to_vulkan() {
        assert!(encoder("edgetam-vision", "edgetam-fp32v-int8d-1024-v2"));
        assert!(encoder("sam3-vision", "sam3-kitsumate-q4-1008-v1"));
        assert!(!encoder("edgetam-vision", "tiny"));
        assert!(!encoder("sam3-text", "sam3-kitsumate-q4-1008-v1"));
        assert!(verified_plugin(tempfile::tempdir().unwrap().path()).is_none());
    }
}
