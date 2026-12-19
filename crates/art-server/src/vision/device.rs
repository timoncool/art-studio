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
}

impl Device {
    fn resolve(self, available: bool) -> Self {
        if available && self != Self::Cpu { Self::Cuda } else { Self::Cpu }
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
    cuda_available: bool,
    restart_required: bool,
}

pub(crate) struct DeviceSettings {
    path: PathBuf,
    requested: Mutex<Device>,
    pub(super) plan: Arc<super::session::SessionPlan>,
    started: Device,
    cuda_available: bool,
}

impl DeviceSettings {
    pub(crate) fn load(root: &Path, cuda13_ok: bool) -> Self {
        let available = cuda13_ok && env::var_os("ORT_DYLIB_PATH")
            .is_some_and(|path| cuda_runtime(&PathBuf::from(path)));
        Self::open(root, available)
    }

    fn open(root: &Path, cuda_available: bool) -> Self {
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
        let plan = Arc::new(super::session::SessionPlan::new(
            requested.resolve(cuda_available) == Device::Cuda,
            requested == Device::Auto,
        ));
        Self { path, requested: Mutex::new(requested), started: requested, plan, cuda_available }
    }

    #[cfg(test)]
    fn use_cuda(&self) -> bool {
        self.plan.uses_cuda()
    }

    fn snapshot(&self, requested: Device) -> DeviceStatus {
        let using_cuda = self.plan.uses_cuda();
        let active = if using_cuda { Device::Cuda } else { Device::Cpu };
        let cuda_available = self.cuda_available && (self.started == Device::Cpu || using_cuda);
        // Auto and explicit CUDA use the same hardware but different retry policies.
        let policy_changed = using_cuda && requested != self.started;
        DeviceStatus {
            requested,
            active,
            cuda_available,
            restart_required: requested.resolve(cuda_available) != active || policy_changed,
        }
    }

    pub(crate) fn status(&self) -> Result<DeviceStatus, VisionError> {
        let requested = self.requested.lock().map_err(|_| VisionError::failed("device settings lock"))?;
        Ok(self.snapshot(*requested))
    }

    pub(crate) fn save(&self, request: DeviceRequest) -> Result<DeviceStatus, VisionError> {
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
        let settings = DeviceSettings::open(root.path(), true);
        settings.plan.acquire(|_, cuda| {
            if cuda { Err(VisionError::failed("ONNX CUDA provider")) } else { Ok(()) }
        }).unwrap();
        let status = settings.status().unwrap();
        assert_eq!(status.requested, Device::Auto);
        assert_eq!(status.active, Device::Cpu);
        assert!(!status.cuda_available);
        assert!(!status.restart_required);
        assert!(!settings.path.exists());
    }

    #[test]
    fn changing_the_cuda_retry_policy_requires_a_restart() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("data")).unwrap();
        let settings = DeviceSettings::open(root.path(), true);
        assert!(settings.save(DeviceRequest { device: Device::Cuda }).unwrap().restart_required);
        let explicit = DeviceSettings::open(root.path(), true);
        assert!(!explicit.status().unwrap().restart_required);
        assert!(explicit.save(DeviceRequest { device: Device::Auto }).unwrap().restart_required);
    }

    #[test]
    fn requested_device_survives_restart_without_changing_live_sessions() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("data")).unwrap();
        let settings = DeviceSettings::open(root.path(), true);
        assert_eq!(settings.status().unwrap().requested, Device::Auto);
        assert!(settings.use_cuda());
        let status = settings.save(DeviceRequest { device: Device::Cpu }).unwrap();
        assert_eq!(status.active, Device::Cuda);
        assert!(status.restart_required);
        let reloaded = DeviceSettings::open(root.path(), true);
        assert!(!reloaded.use_cuda());
        assert!(!reloaded.status().unwrap().restart_required);
        let offline = DeviceSettings::open(root.path(), false);
        assert!(offline.save(DeviceRequest { device: Device::Cuda }).is_err());
        assert_eq!(DeviceSettings::open(root.path(), true).status().unwrap().requested, Device::Cpu);
    }
}
