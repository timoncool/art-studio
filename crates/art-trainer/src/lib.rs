mod checkpoint;
mod checkpoint_events;
mod dataset;
mod job_snapshot;
mod job_state;
mod native_events;
mod profile;
mod run_inputs;
mod run_plan;

pub use checkpoint::{read_checkpoint_metadata, CheckpointMetadata};
pub use checkpoint_events::{apply_checkpoint_event, CheckpointEventError, OpenedCheckpoint};
pub use dataset::{scan_dataset, validate_caption, write_caption, Dataset, Sample};
pub use job_snapshot::{
    encode_job_snapshot, resume_job_snapshot, JobSnapshotError, ResumeCheckpoint,
    JOB_SNAPSHOT_VERSION, MAX_JOB_SNAPSHOT_BYTES,
};
pub use job_state::{JobEvent, JobPhase, JobSnapshot, JobState, JobStateError};
pub use native_events::{
    NativeCheckpointClaim, NativeCheckpointConfirmation, NativeEvent, NativeEventError,
    MAX_NATIVE_EVENT_BYTES, NATIVE_EVENT_VERSION,
};
pub use profile::{build_plan, Family, TrainingPlan, TrainingProfile};
pub use run_inputs::{CaptionCandidate, RunInput, RunInputs, RunInputsError};
pub use run_plan::{RunSchedule, RUN_SCHEDULE_VERSION};

use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum TrainerError {
    #[error("could not {operation} at {path}: {source}")]
    Io {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("invalid dataset entry at {path}: {reason}")]
    InvalidDataset { path: PathBuf, reason: String },
    #[error("invalid caption ({location}): {reason}")]
    InvalidCaption { location: String, reason: String },
    #[error("invalid training profile: {0}")]
    InvalidProfile(&'static str),
    #[error("invalid training plan: {0}")]
    InvalidPlan(String),
    #[error("invalid checkpoint at {path}: {reason}")]
    InvalidCheckpoint { path: PathBuf, reason: String },
}

impl TrainerError {
    fn io(operation: &'static str, path: &Path, source: io::Error) -> Self {
        Self::Io {
            operation,
            path: path.to_owned(),
            source,
        }
    }
}
