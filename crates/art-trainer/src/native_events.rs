use std::num::NonZeroU64;

use serde::Deserialize;

use crate::{JobEvent, JobSnapshot, JobState, JobStateError};

pub const NATIVE_EVENT_VERSION: u32 = 1;
pub const MAX_NATIVE_EVENT_BYTES: usize = 4096;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct NativeCheckpointClaim {
    pub generation: u64,
    pub sequence: u64,
    pub step: u64,
}

#[derive(Debug)]
pub struct NativeCheckpointConfirmation(NativeCheckpointClaim);

impl NativeCheckpointConfirmation {
    /// Create this only after verifying the artifact for this run position.
    pub(crate) fn for_verified_artifact(generation: u64, sequence: u64, step: u64) -> Self {
        Self(NativeCheckpointClaim {
            generation,
            sequence,
            step,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct EventEnvelope {
    version: u32,
    generation: NonZeroU64,
    sequence: NonZeroU64,
    event: EventPayload,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum EventPayload {
    Started {},
    StepCompleted { step: NonZeroU64 },
    CheckpointSaved { step: NonZeroU64 },
    StopAcknowledged {},
    Completed {},
    Failed {},
}

#[derive(Debug)]
pub struct NativeEvent(EventEnvelope);

#[derive(Debug, thiserror::Error)]
pub enum NativeEventError {
    #[error("native event exceeds the byte limit")]
    TooLarge,
    #[error("native event must be one complete JSON line")]
    InvalidJson,
    #[error("native event protocol version is unsupported")]
    UnsupportedVersion,
    #[error("checkpoint requires independently verified generation, sequence and step")]
    UnconfirmedCheckpoint,
    #[error("checkpoint confirmation was supplied for another event")]
    UnexpectedConfirmation,
    #[error(transparent)]
    JobState(#[from] JobStateError),
}

impl NativeEvent {
    pub fn parse(line: &[u8]) -> Result<Self, NativeEventError> {
        if line.len() > MAX_NATIVE_EVENT_BYTES {
            return Err(NativeEventError::TooLarge);
        }
        // The caller may pass a complete line with its LF or CRLF terminator.
        let line = line
            .strip_suffix(b"\r\n")
            .or_else(|| line.strip_suffix(b"\n"))
            .unwrap_or(line);
        if line.contains(&b'\n') || line.contains(&b'\r') {
            return Err(NativeEventError::InvalidJson);
        }
        let envelope: EventEnvelope =
            serde_json::from_slice(line).map_err(|_| NativeEventError::InvalidJson)?;
        if envelope.version != NATIVE_EVENT_VERSION {
            return Err(NativeEventError::UnsupportedVersion);
        }
        Ok(Self(envelope))
    }

    pub fn checkpoint_claim(&self) -> Option<NativeCheckpointClaim> {
        let EventPayload::CheckpointSaved { step } = self.0.event else {
            return None;
        };
        Some(NativeCheckpointClaim {
            generation: self.0.generation.get(),
            sequence: self.0.sequence.get(),
            step: step.get(),
        })
    }

    /// The caller supplies a confirmation only after independently verifying the artifact
    /// in its trusted checkpoint location. A claim parsed from JSON is not evidence of a save.
    pub fn apply(
        &self,
        state: &mut JobState<'_>,
        confirmed: Option<NativeCheckpointConfirmation>,
    ) -> Result<JobSnapshot, NativeEventError> {
        let event = match &self.0.event {
            EventPayload::Started {} => JobEvent::Started,
            EventPayload::StepCompleted { step } => JobEvent::StepCompleted(step.get()),
            EventPayload::CheckpointSaved { step } => {
                if confirmed.as_ref().map(|proof| proof.0) != self.checkpoint_claim() {
                    return Err(NativeEventError::UnconfirmedCheckpoint);
                }
                JobEvent::CheckpointConfirmed(step.get())
            }
            EventPayload::StopAcknowledged {} => JobEvent::StopAcknowledged,
            EventPayload::Completed {} => JobEvent::Completed,
            EventPayload::Failed {} => JobEvent::Failed,
        };
        if confirmed.is_some() && !matches!(event, JobEvent::CheckpointConfirmed(_)) {
            return Err(NativeEventError::UnexpectedConfirmation);
        }
        Ok(state.apply(self.0.generation.get(), self.0.sequence.get(), event)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_plan, Dataset, Family, JobPhase, RunSchedule, Sample, TrainingProfile};

    #[test]
    fn validates_a_four_step_run_through_stop_resume_and_final_checkpoint() {
        let plan = build_plan(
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
        .unwrap();
        let mut state = JobState::new(RunSchedule::from_plan(&plan).unwrap());
        for line in [
            br#"{"version":1,"generation":1,"sequence":1,"event":{"type":"started"}}"#.as_slice(),
            br#"{"version":1,"generation":1,"sequence":2,"event":{"type":"step_completed","step":1}}"#,
            br#"{"version":1,"generation":1,"sequence":3,"event":{"type":"step_completed","step":2}}"#,
        ] {
            NativeEvent::parse(line).unwrap().apply(&mut state, None).unwrap();
        }

        let saved = NativeEvent::parse(
            br#"{"version":1,"generation":1,"sequence":4,"event":{"type":"checkpoint_saved","step":2}}"#,
        ).unwrap();
        let before = state.snapshot();
        let wrong_confirmation = NativeCheckpointConfirmation::for_verified_artifact(1, 3, 2);
        for confirmation in [None, Some(wrong_confirmation)] {
            assert!(matches!(
                saved.apply(&mut state, confirmation),
                Err(NativeEventError::UnconfirmedCheckpoint)
            ));
            assert_eq!(state.snapshot(), before);
        }
        let confirmed = NativeCheckpointClaim {
            generation: 1,
            sequence: 4,
            step: 2,
        };
        assert_eq!(saved.checkpoint_claim(), Some(confirmed));
        saved
            .apply(
                &mut state,
                Some(NativeCheckpointConfirmation::for_verified_artifact(1, 4, 2)),
            )
            .unwrap();

        state.apply(1, 5, JobEvent::StopRequested).unwrap();
        NativeEvent::parse(
            br#"{"version":1,"generation":1,"sequence":6,"event":{"type":"stop_acknowledged"}}"#,
        )
        .unwrap()
        .apply(&mut state, None)
        .unwrap();
        let resumed = state.resume(1).unwrap();
        assert!(matches!(
            saved.apply(
                &mut state,
                Some(NativeCheckpointConfirmation::for_verified_artifact(1, 4, 2)),
            ),
            Err(NativeEventError::JobState(JobStateError::StaleGeneration))
        ));
        assert_eq!(state.snapshot(), resumed);

        for line in [
            br#"{"version":1,"generation":2,"sequence":1,"event":{"type":"started"}}"#.as_slice(),
            br#"{"version":1,"generation":2,"sequence":2,"event":{"type":"step_completed","step":3}}"#,
            br#"{"version":1,"generation":2,"sequence":3,"event":{"type":"step_completed","step":4}}"#,
        ] {
            NativeEvent::parse(line).unwrap().apply(&mut state, None).unwrap();
        }
        let before = state.snapshot();
        let out_of_range = NativeEvent::parse(
            br#"{"version":1,"generation":2,"sequence":4,"event":{"type":"step_completed","step":5}}"#,
        ).unwrap();
        assert!(matches!(
            out_of_range.apply(&mut state, None),
            Err(NativeEventError::JobState(JobStateError::InvalidStep))
        ));
        assert_eq!(state.snapshot(), before);

        NativeEvent::parse(
            br#"{"version":1,"generation":2,"sequence":4,"event":{"type":"checkpoint_saved","step":4}}"#,
        ).unwrap().apply(&mut state, Some(NativeCheckpointConfirmation::for_verified_artifact(2, 4, 4))).unwrap();
        let complete = NativeEvent::parse(
            br#"{"version":1,"generation":2,"sequence":5,"event":{"type":"completed"}}"#,
        )
        .unwrap()
        .apply(&mut state, None)
        .unwrap();
        assert_eq!(complete.phase, JobPhase::Complete);
    }

    #[test]
    fn rejects_malformed_oversized_unknown_and_privileged_events() {
        let good = br#"{"version":1,"generation":1,"sequence":1,"event":{"type":"started"}}"#;
        let mut terminated = good.to_vec();
        terminated.extend_from_slice(b"\r\n");
        assert!(NativeEvent::parse(&terminated).is_ok());
        terminated.extend(good);
        assert!(matches!(
            NativeEvent::parse(&terminated),
            Err(NativeEventError::InvalidJson)
        ));
        for line in [
            &good[..good.len() - 1],
            br#"{"version":1,"generation":1,"sequence":1,"event":{"type":"stop_requested"}}"#,
            br#"{"version":1,"generation":1,"sequence":1,"event":{"type":"checkpoint_saved","step":2,"path":"../model.safetensors"}}"#,
            br#"{"version":1,"generation":1,"sequence":0,"event":{"type":"started"}}"#,
            br#"{"version":1,"generation":1,"sequence":1,"event":{"type":"step_completed","step":0}}"#,
            br#"{"version":1,"generation":1,"sequence":1,"event":{"type":"started"},"extra":0}"#,
        ] {
            assert!(matches!(NativeEvent::parse(line), Err(NativeEventError::InvalidJson)));
        }
        let oversized = vec![b' '; MAX_NATIVE_EVENT_BYTES + 1];
        assert!(matches!(
            NativeEvent::parse(&oversized),
            Err(NativeEventError::TooLarge)
        ));
        let foreign = br#"{"version":2,"generation":1,"sequence":1,"event":{"type":"started"}}"#;
        assert!(matches!(
            NativeEvent::parse(foreign),
            Err(NativeEventError::UnsupportedVersion)
        ));
    }
}
