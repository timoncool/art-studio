use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};

const FILE_NAME: &str = "cloud-stage-policy.json";
pub(super) const JSON_LIMIT: usize = 4096;
static WRITES: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Mode {
    Local,
    Cloud,
    Mixed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Route {
    Local,
    Cloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Stage {
    Create,
    Edit,
    Upscale,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StageRoutes {
    create: Route,
    edit: Route,
    upscale: Route,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CloudStagePolicy {
    mode: Mode,
    stages: StageRoutes,
}

impl Default for CloudStagePolicy {
    fn default() -> Self {
        Self {
            mode: Mode::Local,
            stages: StageRoutes { create: Route::Local, edit: Route::Local, upscale: Route::Local },
        }
    }
}

impl CloudStagePolicy {
    pub(super) fn mode(&self) -> Mode {
        self.mode
    }

    pub(crate) fn route(&self, stage: Stage) -> Route {
        match stage {
            Stage::Create => self.stages.create,
            Stage::Edit => self.stages.edit,
            Stage::Upscale => self.stages.upscale,
        }
    }

    fn valid(&self) -> bool {
        let uniform = match self.mode {
            Mode::Local => Route::Local,
            Mode::Cloud => Route::Cloud,
            Mode::Mixed => return true,
        };
        [Stage::Create, Stage::Edit, Stage::Upscale]
            .into_iter()
            .all(|stage| self.route(stage) == uniform)
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum PolicyError {
    Invalid,
    Storage,
}

fn file(root: &Path) -> PathBuf {
    root.join("data").join(FILE_NAME)
}

fn first_run_policy(root: &Path) -> Result<CloudStagePolicy, PolicyError> {
    let saved = crate::first_run::saved(root).map_err(|_| PolicyError::Storage)?;
    Ok(match (saved.passed, saved.how.as_deref()) {
        (true, Some("cloud")) => CloudStagePolicy {
            mode: Mode::Cloud,
            stages: StageRoutes { create: Route::Cloud, edit: Route::Cloud, upscale: Route::Cloud },
        },
        (true, Some("mixed")) => CloudStagePolicy { mode: Mode::Mixed, ..CloudStagePolicy::default() },
        _ => CloudStagePolicy::default(),
    })
}

fn read_policy(root: &Path) -> Result<Option<CloudStagePolicy>, PolicyError> {
    let path = file(root);
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(metadata) if metadata.is_file() => {}
        _ => return Err(PolicyError::Storage),
    }
    let mut body = Vec::new();
    File::open(&path)
        .and_then(|file| file.take((JSON_LIMIT + 1) as u64).read_to_end(&mut body))
        .map_err(|_| PolicyError::Storage)?;
    if body.len() > JSON_LIMIT {
        return Err(PolicyError::Storage);
    }
    let policy: CloudStagePolicy = serde_json::from_slice(&body).map_err(|_| PolicyError::Storage)?;
    if !policy.valid() {
        return Err(PolicyError::Storage);
    }
    Ok(Some(policy))
}

pub(crate) fn load(root: &Path) -> Result<CloudStagePolicy, PolicyError> {
    match read_policy(root)? {
        Some(policy) => Ok(policy),
        None => first_run_policy(root),
    }
}

pub(super) fn replace(root: &Path, policy: CloudStagePolicy) -> Result<CloudStagePolicy, PolicyError> {
    if !policy.valid() {
        return Err(PolicyError::Invalid);
    }
    let _write = WRITES.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    read_policy(root)?;
    let path = file(root);
    let data = path.parent().expect("a policy belongs to the profile's data directory");
    fs::create_dir_all(data).map_err(|_| PolicyError::Storage)?;
    let body = serde_json::to_vec_pretty(&policy).map_err(|_| PolicyError::Storage)?;
    crate::platform::fs::write_atomic(&path, &body).map_err(|_| PolicyError::Storage)?;
    Ok(policy)
}
