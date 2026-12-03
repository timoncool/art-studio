use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::checkpoint::verify_open_checkpoint;
use crate::{Family, JobPhase, JobSnapshot, JobState, JobStateError, RunSchedule, TrainerError};

pub const JOB_SNAPSHOT_VERSION: u32 = 1;
pub const MAX_JOB_SNAPSHOT_BYTES: usize = 4096;

#[derive(Debug, thiserror::Error)]
pub enum JobSnapshotError {
    #[error("snapshot exceeds the byte limit")]
    TooLarge,
    #[error("could not read snapshot: {0}")]
    Read(#[from] io::Error),
    #[error("invalid snapshot JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("unsupported job snapshot version")]
    UnsupportedVersion,
    #[error("snapshot configuration differs from the current training plan")]
    IncompatiblePlan,
    #[error("snapshot does not describe resumable progress")]
    InvalidProgress,
    #[error("checkpoint belongs to a different step")]
    WrongCheckpoint,
    #[error(transparent)]
    Checkpoint(#[from] TrainerError),
    #[error(transparent)]
    State(#[from] JobStateError),
}

/// Artifact resolved by the caller for the same job as the saved snapshot.
pub struct ResumeCheckpoint<'a> {
    pub step: u64,
    /// Used for diagnostics. Verification reads the supplied handle.
    pub path: &'a Path,
    pub file: &'a mut File,
}

#[derive(Deserialize)]
struct SnapshotVersion {
    version: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StoredJobSnapshot {
    version: u32,
    config: ResumeConfig,
    state: JobSnapshot,
}

#[derive(Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct ResumeConfig {
    family: Family,
    profile_family: Family,
    sample_count: u64,
    per_epoch_batches: u64,
    rank: u16,
    alpha: u16,
    learning_rate_bits: u64,
    resolution: u32,
    batch_size: u32,
    epochs: u32,
    gradient_accumulation: u32,
    checkpoint_every_steps: u64,
    seed: u64,
}

impl ResumeConfig {
    fn from_schedule(schedule: &RunSchedule<'_>) -> Self {
        let plan = schedule.plan();
        let profile = &plan.profile;
        Self {
            family: plan.family,
            profile_family: profile.family,
            sample_count: plan.sample_count,
            per_epoch_batches: plan.per_epoch_batches,
            rank: profile.rank,
            alpha: profile.alpha,
            learning_rate_bits: profile.learning_rate.to_bits(),
            resolution: profile.resolution,
            batch_size: profile.batch_size,
            epochs: profile.epochs,
            gradient_accumulation: profile.gradient_accumulation,
            checkpoint_every_steps: profile.checkpoint_every_steps,
            seed: profile.seed,
        }
    }
}

/// Encode the state for the caller to publish atomically in its trusted job directory.
pub fn encode_job_snapshot(state: &JobState<'_>) -> Result<Vec<u8>, JobSnapshotError> {
    let bytes = serde_json::to_vec(&StoredJobSnapshot {
        version: JOB_SNAPSHOT_VERSION,
        config: ResumeConfig::from_schedule(state.schedule()),
        state: state.snapshot(),
    })?;
    if bytes.len() > MAX_JOB_SNAPSHOT_BYTES {
        return Err(JobSnapshotError::TooLarge);
    }
    Ok(bytes)
}

/// Recover an interrupted or canceled job after verifying its last confirmed checkpoint.
/// Publish the returned generation before starting a new attempt.
pub fn resume_job_snapshot<'a>(
    input: impl Read,
    schedule: RunSchedule<'a>,
    checkpoint: ResumeCheckpoint<'_>,
) -> Result<JobState<'a>, JobSnapshotError> {
    let mut bytes = Vec::new();
    input
        .take((MAX_JOB_SNAPSHOT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_JOB_SNAPSHOT_BYTES {
        return Err(JobSnapshotError::TooLarge);
    }
    let SnapshotVersion { version } = serde_json::from_slice(&bytes)?;
    if version != JOB_SNAPSHOT_VERSION {
        return Err(JobSnapshotError::UnsupportedVersion);
    }
    let stored: StoredJobSnapshot = serde_json::from_slice(&bytes)?;
    if stored.config != ResumeConfig::from_schedule(&schedule)
        || stored.state.schedule_version != schedule.version()
        || stored.state.total_steps != *schedule.steps().end()
    {
        return Err(JobSnapshotError::IncompatiblePlan);
    }

    let snapshot = stored.state;
    validate_progress(&schedule, snapshot)?;
    if snapshot.last_checkpoint != Some(checkpoint.step) {
        return Err(JobSnapshotError::WrongCheckpoint);
    }
    let state = JobState::resume_interrupted(schedule, snapshot)?;
    verify_open_checkpoint(checkpoint.file, checkpoint.path)?;
    Ok(state)
}

fn validate_progress(
    schedule: &RunSchedule<'_>,
    snapshot: JobSnapshot,
) -> Result<(), JobSnapshotError> {
    if snapshot.generation == 0
        || snapshot.step > snapshot.total_steps
        || matches!(snapshot.phase, JobPhase::Complete | JobPhase::Failed)
        || (snapshot.phase == JobPhase::Queued) != (snapshot.sequence == 0)
        || (snapshot.phase == JobPhase::Queued && snapshot.last_checkpoint != Some(snapshot.step))
        || (snapshot.phase == JobPhase::Queued && snapshot.generation == 1)
    {
        return Err(JobSnapshotError::InvalidProgress);
    }

    let earlier = schedule
        .checkpoint_steps()
        .partition_point(|&step| step < snapshot.step);
    let previous = schedule.checkpoint_steps()[..earlier].last().copied();
    let current = schedule.checkpoint_steps().get(earlier).copied();
    if snapshot.last_checkpoint != previous
        && !(snapshot.last_checkpoint == Some(snapshot.step) && current == Some(snapshot.step))
    {
        return Err(JobSnapshotError::InvalidProgress);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use tempfile::NamedTempFile;

    use super::*;
    use crate::{build_plan, Dataset, JobEvent, Sample, TrainingPlan, TrainingProfile};

    fn plan() -> TrainingPlan {
        build_plan(
            &Dataset {
                samples: vec![Sample {
                    image: "fixture.png".into(),
                    width: 1,
                    height: 1,
                    caption: Some("fixture".into()),
                }],
            },
            &TrainingProfile {
                epochs: 4,
                checkpoint_every_steps: 2,
                ..TrainingProfile::preset(Family::Flux)
            },
        )
        .unwrap()
    }

    fn running_at_checkpoint(plan: &TrainingPlan) -> JobState<'_> {
        let mut state = JobState::new(RunSchedule::from_plan(plan).unwrap());
        for (sequence, event) in [
            (1, JobEvent::Started),
            (2, JobEvent::StepCompleted(1)),
            (3, JobEvent::StepCompleted(2)),
            (4, JobEvent::CheckpointConfirmed(2)),
        ] {
            state.apply(1, sequence, event).unwrap();
        }
        state
    }

    fn checkpoint_file() -> NamedTempFile {
        let header = br#"{"weight":{"dtype":"U8","shape":[4],"data_offsets":[0,4]}}"#;
        let mut file = NamedTempFile::new().unwrap();
        file.write_all(&(header.len() as u64).to_le_bytes())
            .unwrap();
        file.write_all(header).unwrap();
        file.write_all(&[0; 4]).unwrap();
        file
    }

    fn resume<'a>(
        input: impl Read,
        plan: &'a TrainingPlan,
        checkpoint: &mut NamedTempFile,
    ) -> Result<JobState<'a>, JobSnapshotError> {
        let path = checkpoint.path().to_owned();
        resume_job_snapshot(
            input,
            RunSchedule::from_plan(plan).unwrap(),
            ResumeCheckpoint {
                step: 2,
                path: &path,
                file: checkpoint.as_file_mut(),
            },
        )
    }

    #[test]
    fn restarts_from_confirmed_step_and_fences_the_old_generation() {
        let plan = plan();
        let mut state = running_at_checkpoint(&plan);
        state.apply(1, 5, JobEvent::StepCompleted(3)).unwrap();
        let bytes = encode_job_snapshot(&state).unwrap();
        let path = tempfile::tempdir().unwrap();
        let snapshot_path = path.path().join("snapshot.json");
        std::fs::write(&snapshot_path, bytes).unwrap();
        let original = state.snapshot();
        let stored: StoredJobSnapshot =
            serde_json::from_reader(File::open(&snapshot_path).unwrap()).unwrap();
        assert_eq!(stored.state, original);

        let mut checkpoint = checkpoint_file();
        let mut restored =
            resume(File::open(&snapshot_path).unwrap(), &plan, &mut checkpoint).unwrap();
        let queued = restored.snapshot();
        assert_eq!(
            (
                queued.generation,
                queued.sequence,
                queued.phase,
                queued.step,
                queued.last_checkpoint
            ),
            (2, 0, JobPhase::Queued, 2, Some(2))
        );
        assert!(matches!(
            restored.apply(1, 6, JobEvent::StepCompleted(4)),
            Err(JobStateError::StaleGeneration)
        ));
        assert_eq!(restored.snapshot(), queued);
        restored.apply(2, 1, JobEvent::Started).unwrap();
        assert_eq!(
            restored
                .apply(2, 2, JobEvent::StepCompleted(3))
                .unwrap()
                .step,
            3
        );
    }

    #[test]
    fn rejects_corruption_bounds_incompatible_plan_and_invalid_checkpoint() {
        let plan = plan();
        let state = running_at_checkpoint(&plan);
        let bytes = encode_job_snapshot(&state).unwrap();
        let mut checkpoint = checkpoint_file();

        assert!(matches!(
            resume(&bytes[..bytes.len() - 1], &plan, &mut checkpoint),
            Err(JobSnapshotError::Json(_))
        ));
        assert!(matches!(
            resume(
                &vec![b' '; MAX_JOB_SNAPSHOT_BYTES + 1][..],
                &plan,
                &mut checkpoint
            ),
            Err(JobSnapshotError::TooLarge)
        ));
        let mut corrupt: StoredJobSnapshot = serde_json::from_slice(&bytes).unwrap();
        corrupt.state.step = 1;
        assert!(matches!(
            resume(
                &serde_json::to_vec(&corrupt).unwrap()[..],
                &plan,
                &mut checkpoint
            ),
            Err(JobSnapshotError::InvalidProgress)
        ));
        corrupt.version += 1;
        assert!(matches!(
            resume(
                &serde_json::to_vec(&corrupt).unwrap()[..],
                &plan,
                &mut checkpoint
            ),
            Err(JobSnapshotError::UnsupportedVersion)
        ));

        let mut other = plan.clone();
        other.profile.seed = 1;
        assert!(matches!(
            resume(bytes.as_slice(), &other, &mut checkpoint),
            Err(JobSnapshotError::IncompatiblePlan)
        ));

        checkpoint.as_file().set_len(1).unwrap();
        assert!(matches!(
            resume(bytes.as_slice(), &plan, &mut checkpoint),
            Err(JobSnapshotError::Checkpoint(
                TrainerError::InvalidCheckpoint { .. }
            ))
        ));
    }
}
