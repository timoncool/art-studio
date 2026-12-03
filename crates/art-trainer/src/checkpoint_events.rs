use std::fs::File;
use std::path::Path;

use crate::checkpoint::verify_open_checkpoint;
use crate::{
    JobEvent, JobSnapshot, JobState, NativeCheckpointClaim, NativeCheckpointConfirmation,
    NativeEvent, NativeEventError, TrainerError,
};

pub struct OpenedCheckpoint<'a> {
    /// Position assigned by the caller when resolving the artifact for this attempt.
    pub position: NativeCheckpointClaim,
    /// Used for diagnostics. Verification reads the supplied handle.
    pub path: &'a Path,
    /// Open handle to the published artifact, whose contents must remain stable.
    pub file: &'a mut File,
}

#[derive(Debug, thiserror::Error)]
pub enum CheckpointEventError {
    #[error(transparent)]
    Event(#[from] NativeEventError),
    #[error(transparent)]
    Artifact(#[from] TrainerError),
}

/// Verify a checkpoint from the caller's trusted attempt location before applying its event.
pub fn apply_checkpoint_event(
    state: &mut JobState<'_>,
    event: &NativeEvent,
    checkpoint: Option<OpenedCheckpoint<'_>>,
) -> Result<JobSnapshot, CheckpointEventError> {
    let claim = event
        .checkpoint_claim()
        .ok_or(NativeEventError::UnexpectedConfirmation)?;
    state
        .preview_event(
            claim.generation,
            claim.sequence,
            JobEvent::CheckpointConfirmed(claim.step),
        )
        .map_err(NativeEventError::from)?;
    let checkpoint = checkpoint
        .filter(|checkpoint| checkpoint.position == claim)
        .ok_or(NativeEventError::UnconfirmedCheckpoint)?;
    verify_open_checkpoint(checkpoint.file, checkpoint.path)?;
    let proof = NativeCheckpointConfirmation::for_verified_artifact(
        claim.generation,
        claim.sequence,
        claim.step,
    );
    Ok(event.apply(state, Some(proof))?)
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use tempfile::NamedTempFile;

    use super::*;
    use crate::{
        build_plan, Dataset, Family, JobStateError, RunSchedule, Sample, TrainingPlan,
        TrainingProfile,
    };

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

    fn checkpoint_header() -> NamedTempFile {
        let header = br#"{"weight":{"dtype":"U8","shape":[4],"data_offsets":[0,4]}}"#;
        let mut file = NamedTempFile::new().unwrap();
        file.write_all(&(header.len() as u64).to_le_bytes())
            .unwrap();
        file.write_all(header).unwrap();
        file
    }

    fn apply(
        state: &mut JobState<'_>,
        event: &NativeEvent,
        file: &mut NamedTempFile,
        position: NativeCheckpointClaim,
    ) -> Result<JobSnapshot, CheckpointEventError> {
        let path = file.path().to_owned();
        apply_checkpoint_event(
            state,
            event,
            Some(OpenedCheckpoint {
                position,
                path: &path,
                file: file.as_file_mut(),
            }),
        )
    }

    #[test]
    fn verifies_the_open_file_even_if_its_name_is_replaced() {
        let plan = plan();
        let mut state = JobState::new(RunSchedule::from_plan(&plan).unwrap());
        state.apply(1, 1, JobEvent::Started).unwrap();
        state.apply(1, 2, JobEvent::StepCompleted(1)).unwrap();
        let before = state.apply(1, 3, JobEvent::StepCompleted(2)).unwrap();
        let event = NativeEvent::parse(
            br#"{"version":1,"generation":1,"sequence":4,"event":{"type":"checkpoint_saved","step":2}}"#,
        ).unwrap();
        let position = NativeCheckpointClaim {
            generation: 1,
            sequence: 4,
            step: 2,
        };
        let fixture = checkpoint_header();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checkpoint.safetensors");
        let retired = dir.path().join("retired.safetensors");
        let ready = dir.path().join("ready.safetensors");
        std::fs::copy(fixture.path(), &path).unwrap();
        std::fs::copy(fixture.path(), &ready).unwrap();
        std::fs::OpenOptions::new()
            .append(true)
            .open(&ready)
            .unwrap()
            .write_all(&[0; 4])
            .unwrap();

        let mut truncated = File::open(&path).unwrap();
        std::fs::rename(&path, &retired).unwrap();
        std::fs::rename(&ready, &path).unwrap();
        assert!(matches!(
            apply_checkpoint_event(
                &mut state,
                &event,
                Some(OpenedCheckpoint {
                    position,
                    path: &path,
                    file: &mut truncated,
                }),
            ),
            Err(CheckpointEventError::Artifact(
                TrainerError::InvalidCheckpoint { .. }
            ))
        ));
        assert_eq!(state.snapshot(), before);

        let mut complete = File::open(&path).unwrap();
        std::fs::rename(&path, &ready).unwrap();
        std::fs::rename(&retired, &path).unwrap();
        let saved = apply_checkpoint_event(
            &mut state,
            &event,
            Some(OpenedCheckpoint {
                position,
                path: &path,
                file: &mut complete,
            }),
        )
        .unwrap();
        assert_eq!((saved.sequence, saved.last_checkpoint), (4, Some(2)));
    }

    #[test]
    fn failed_verification_leaves_sequence_available_for_retry() {
        let plan = plan();
        let mut state = JobState::new(RunSchedule::from_plan(&plan).unwrap());
        state.apply(1, 1, JobEvent::Started).unwrap();
        state.apply(1, 2, JobEvent::StepCompleted(1)).unwrap();
        let before = state.apply(1, 3, JobEvent::StepCompleted(2)).unwrap();
        let event = NativeEvent::parse(
            br#"{"version":1,"generation":1,"sequence":4,"event":{"type":"checkpoint_saved","step":2}}"#,
        ).unwrap();
        let position = NativeCheckpointClaim {
            generation: 1,
            sequence: 4,
            step: 2,
        };
        let mut file = checkpoint_header();
        assert!(matches!(
            apply_checkpoint_event(&mut state, &event, None),
            Err(CheckpointEventError::Event(
                NativeEventError::UnconfirmedCheckpoint
            ))
        ));
        assert!(matches!(
            apply(&mut state, &event, &mut file, position),
            Err(CheckpointEventError::Artifact(
                TrainerError::InvalidCheckpoint { .. }
            ))
        ));
        assert_eq!(state.snapshot(), before);

        file.write_all(&[0; 4]).unwrap();
        let saved = apply(&mut state, &event, &mut file, position).unwrap();
        assert_eq!((saved.sequence, saved.last_checkpoint), (4, Some(2)));
    }

    #[test]
    fn resumes_and_retries_only_the_current_checkpoint_position() {
        let plan = plan();
        let mut state = JobState::new(RunSchedule::from_plan(&plan).unwrap());
        state.apply(1, 1, JobEvent::Started).unwrap();
        state.apply(1, 2, JobEvent::StepCompleted(1)).unwrap();
        state.apply(1, 3, JobEvent::StepCompleted(2)).unwrap();
        let initial = NativeEvent::parse(
            br#"{"version":1,"generation":1,"sequence":4,"event":{"type":"checkpoint_saved","step":2}}"#,
        ).unwrap();
        let mut file = checkpoint_header();
        file.write_all(&[0; 4]).unwrap();
        let initial_position = NativeCheckpointClaim {
            generation: 1,
            sequence: 4,
            step: 2,
        };
        apply(&mut state, &initial, &mut file, initial_position).unwrap();
        state.apply(1, 5, JobEvent::StopRequested).unwrap();
        state.apply(1, 6, JobEvent::StopAcknowledged).unwrap();
        state.resume(1).unwrap();
        state.apply(2, 1, JobEvent::Started).unwrap();
        state.apply(2, 2, JobEvent::StepCompleted(3)).unwrap();
        let before = state.apply(2, 3, JobEvent::StepCompleted(4)).unwrap();
        let event = NativeEvent::parse(
            br#"{"version":1,"generation":2,"sequence":4,"event":{"type":"checkpoint_saved","step":4}}"#,
        ).unwrap();
        let position = NativeCheckpointClaim {
            generation: 2,
            sequence: 4,
            step: 4,
        };
        for mismatched in [
            NativeCheckpointClaim {
                generation: 1,
                ..position
            },
            NativeCheckpointClaim {
                sequence: 5,
                ..position
            },
            NativeCheckpointClaim {
                step: 2,
                ..position
            },
        ] {
            assert!(matches!(
                apply(&mut state, &event, &mut file, mismatched),
                Err(CheckpointEventError::Event(
                    NativeEventError::UnconfirmedCheckpoint
                ))
            ));
            assert_eq!(state.snapshot(), before);
        }
        let mut pending = checkpoint_header();
        assert!(matches!(
            apply(&mut state, &initial, &mut pending, initial_position),
            Err(CheckpointEventError::Event(NativeEventError::JobState(
                JobStateError::StaleGeneration
            )))
        ));
        assert_eq!(state.snapshot(), before);

        let previous_step = NativeEvent::parse(
            br#"{"version":1,"generation":2,"sequence":4,"event":{"type":"checkpoint_saved","step":2}}"#,
        ).unwrap();
        let previous_position = NativeCheckpointClaim {
            step: 2,
            ..position
        };
        assert!(matches!(
            apply(&mut state, &previous_step, &mut pending, previous_position),
            Err(CheckpointEventError::Event(NativeEventError::JobState(
                JobStateError::InvalidCheckpoint
            )))
        ));
        assert_eq!(state.snapshot(), before);

        assert!(matches!(
            apply(&mut state, &event, &mut pending, position),
            Err(CheckpointEventError::Artifact(
                TrainerError::InvalidCheckpoint { .. }
            ))
        ));
        assert_eq!(state.snapshot(), before);

        let mut published = checkpoint_header();
        published.write_all(&[0; 4]).unwrap();
        let saved = apply(&mut state, &event, &mut published, position).unwrap();
        assert_eq!(
            (saved.generation, saved.sequence, saved.last_checkpoint),
            (2, 4, Some(4))
        );
    }
}
