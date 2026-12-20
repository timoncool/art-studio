use std::{
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};

use super::VisionError;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Device {
    Auto,
    Cpu,
    Cuda,
    Vulkan,
}

impl Device {
    fn resolve(self, cuda: bool, vulkan: bool) -> Self {
        match self {
            Self::Auto | Self::Cuda if cuda => Self::Cuda,
            Self::Vulkan if vulkan => Self::Vulkan,
            _ => Self::Cpu,
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DeviceRequest {
    device: Device,
}

#[derive(Serialize)]
pub(crate) struct DeviceStatus {
    requested: Device,
    active: Device,
    cuda_assignment: Option<&'static str>,
    cuda_available: bool,
    vulkan_available: bool,
    restart_required: bool,
}

pub(crate) struct DeviceSettings {
    path: PathBuf,
    requested: Mutex<Device>,
    pub(super) plan: Arc<super::session::SessionPlan>,
    started: Device,
    cuda_available: bool,
    vulkan_available: bool,
}

impl DeviceSettings {
    pub(crate) fn load(root: &Path, cuda13_ok: bool) -> Self {
        let available = cuda13_ok && env::var_os("ORT_DYLIB_PATH")
            .is_some_and(|path| cuda_runtime(&PathBuf::from(path)));
        Self::open(root, available, super::vulkan::available(root))
    }

    fn open(root: &Path, cuda_available: bool, vulkan_available: bool) -> Self {
        let path = root.join("data/vision-device.json");
        let requested = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<DeviceRequest>(&bytes) {
                Ok(request) => request.device,
                Err(error) => {
                    tracing::error!("[vision] invalid device preference: {error}; using CPU");
                    Device::Cpu
                }
            },
            Err(error) if error.kind() == ErrorKind::NotFound => Device::Auto,
            Err(error) => {
                tracing::error!("[vision] cannot read device preference: {error}; using CPU");
                Device::Cpu
            }
        };
        if requested == Device::Cuda && !cuda_available {
            tracing::warn!("[vision] saved CUDA device unavailable at startup; using CPU");
        }
        if requested == Device::Vulkan && !vulkan_available {
            tracing::warn!("[vision] saved Vulkan device unavailable at startup; using CPU");
        }
        let plan = Arc::new(match requested.resolve(cuda_available, vulkan_available) {
            Device::Vulkan => super::session::SessionPlan::vulkan(root),
            active => super::session::SessionPlan::new(active == Device::Cuda, requested == Device::Auto),
        });
        Self { path, requested: Mutex::new(requested), started: requested, plan, cuda_available, vulkan_available }
    }

    #[cfg(test)]
    fn use_cuda(&self) -> bool {
        self.plan.uses_cuda()
    }

    fn snapshot(&self, requested: Device) -> DeviceStatus {
        let using_cuda = self.plan.uses_cuda();
        let active = if self.plan.uses_vulkan() { Device::Vulkan } else if using_cuda { Device::Cuda } else { Device::Cpu };
        // A CUDA preflight remains valid while running an explicitly selected non-CUDA plan.
        let cuda_available = self.cuda_available && (matches!(self.started, Device::Cpu | Device::Vulkan) || using_cuda);
        // Auto and explicit CUDA use the same hardware but different retry policies.
        let policy_changed = using_cuda && requested != self.started;
        DeviceStatus {
            requested,
            active,
            cuda_assignment: self.plan.cuda_assignment(),
            cuda_available,
            vulkan_available: self.vulkan_available,
            restart_required: requested.resolve(cuda_available, self.vulkan_available) != active || policy_changed,
        }
    }

    pub(crate) fn status(&self) -> Result<DeviceStatus, VisionError> {
        let requested = self.requested.lock().map_err(|_| VisionError::failed("device settings lock"))?;
        Ok(self.snapshot(*requested))
    }

    pub(crate) fn save(&self, request: DeviceRequest) -> Result<DeviceStatus, VisionError> {
        if request.device == Device::Vulkan && !self.vulkan_available {
            return Err(VisionError::invalid(t!("vision-vulkan-unavailable")));
        }
        if request.device == Device::Cuda && !self.snapshot(request.device).cuda_available {
            return Err(VisionError::invalid(t!("vision-cuda-unavailable")));
        }
        let mut requested = self.requested.lock().map_err(|_| VisionError::failed("device settings lock"))?;
        let bytes = serde_json::to_vec(&request).map_err(|_| VisionError::failed("device settings"))?;
        crate::platform::fs::write_atomic(&self.path, &bytes).map_err(|error| {
            tracing::error!("[vision] cannot save device preference: {error}");
            VisionError::failed("device settings")
        })?;
        *requested = request.device;
        Ok(self.snapshot(*requested))
    }
}

fn cuda_runtime(runtime: &Path) -> bool {
    let Some(dir) = runtime.parent() else { return false };
    let mut folders = vec![dir.to_owned()];
    if let Some(path) = env::var_os("PATH") {
        folders.extend(env::split_paths(&path).filter(|p| p.is_absolute()));
    }
    runtime.is_file() && [
        "onnxruntime_providers_cuda.dll", "onnxruntime_providers_shared.dll",
        "cudnn64_9.dll", "cublas64_13.dll", "cublasLt64_13.dll", "cudart64_13.dll", "cufft64_12.dll",
    ].iter().all(|name| folders.iter().any(|folder| folder.join(name).is_file()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_reports_cpu_after_provider_failure_without_rewriting_the_preference() {
        let root = tempfile::tempdir().unwrap();
        // Vulkan must not be selected silently on CUDA initialization failure.
        let settings = DeviceSettings::open(root.path(), true, true);
        settings.plan.acquire(|_, cuda| {
            if cuda { Err(VisionError::failed("ONNX CUDA provider")) } else { Ok(()) }
        }).unwrap();
        let status = settings.status().unwrap();
        assert_eq!(status.requested, Device::Auto);
        assert_eq!(status.active, Device::Cpu);
        assert!(!status.cuda_available);
        assert!(status.vulkan_available);
        assert!(!status.restart_required);
        assert!(!settings.path.exists());
    }

    #[test]
    fn changing_the_cuda_retry_policy_requires_a_restart() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("data")).unwrap();
        let settings = DeviceSettings::open(root.path(), true, false);
        assert!(settings.save(DeviceRequest { device: Device::Cuda }).unwrap().restart_required);
        let explicit = DeviceSettings::open(root.path(), true, false);
        assert!(!explicit.status().unwrap().restart_required);
        assert!(explicit.save(DeviceRequest { device: Device::Auto }).unwrap().restart_required);
    }

    #[test]
    fn vulkan_is_explicit_persistent_and_does_not_replace_auto_or_cuda() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("data")).unwrap();
        for cuda in [false, true] {
            let automatic = DeviceSettings::open(root.path(), cuda, true);
            let expected = if cuda { Device::Cuda } else { Device::Cpu };
            let pending = automatic.save(DeviceRequest { device: Device::Vulkan }).unwrap();
            assert_eq!(pending.active, expected);
            assert!(pending.vulkan_available && pending.restart_required);
            let explicit = DeviceSettings::open(root.path(), cuda, true);
            let status = explicit.status().unwrap();
            assert_eq!(status.requested, Device::Vulkan);
            assert_eq!(status.active, Device::Vulkan);
            assert_eq!(status.cuda_available, cuda);
            assert!(!status.restart_required);
            assert!(!explicit.use_cuda());
            if cuda {
                assert!(explicit.save(DeviceRequest { device: Device::Cuda }).unwrap().restart_required);
            }
            let back = explicit.save(DeviceRequest { device: Device::Auto }).unwrap();
            assert_eq!(back.active, Device::Vulkan);
            assert!(back.restart_required);
            assert_eq!(DeviceSettings::open(root.path(), cuda, true).status().unwrap().active, expected);
        }
    }

    #[test]
    fn missing_vulkan_preserves_the_preference_and_never_selects_cuda_instead() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("data")).unwrap();
        let available = DeviceSettings::open(root.path(), true, true);
        available.save(DeviceRequest { device: Device::Vulkan }).unwrap();
        let missing = DeviceSettings::open(root.path(), true, false);
        let status = missing.status().unwrap();
        assert_eq!(status.requested, Device::Vulkan);
        assert_eq!(status.active, Device::Cpu);
        assert!(status.cuda_available && !status.vulkan_available && !status.restart_required);
        assert!(missing.save(DeviceRequest { device: Device::Auto }).unwrap().restart_required);
        let bytes = fs::read(&missing.path).unwrap();
        assert!(missing.save(DeviceRequest { device: Device::Vulkan }).is_err());
        assert_eq!(fs::read(&missing.path).unwrap(), bytes);
        assert_eq!(missing.status().unwrap().requested, Device::Auto);
    }

    #[test]
    fn requested_device_survives_restart_without_changing_live_sessions() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("data")).unwrap();
        let settings = DeviceSettings::open(root.path(), true, false);
        assert_eq!(settings.status().unwrap().requested, Device::Auto);
        assert!(settings.use_cuda());
        let status = settings.save(DeviceRequest { device: Device::Cpu }).unwrap();
        assert_eq!(status.active, Device::Cuda);
        assert!(status.restart_required);
        let reloaded = DeviceSettings::open(root.path(), true, false);
        assert!(!reloaded.use_cuda());
        assert!(!reloaded.status().unwrap().restart_required);
        let offline = DeviceSettings::open(root.path(), false, false);
        assert!(offline.save(DeviceRequest { device: Device::Cuda }).is_err());
        assert_eq!(DeviceSettings::open(root.path(), true, false).status().unwrap().requested, Device::Cpu);
    }
}
