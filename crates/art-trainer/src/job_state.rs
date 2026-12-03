use serde::{Deserialize, Serialize};

use crate::{RunSchedule, TrainerError};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobPhase {
    Queued,
    Running,
    Stopping,
    Canceled,
    Complete,
    Failed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum JobEvent {
    Started,
    StepCompleted(u64),
    CheckpointConfirmed(u64),
    StopRequested,
    StopAcknowledged,
    Completed,
    Failed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct JobSnapshot {
    pub schedule_version: u32,
    pub generation: u64,
    pub sequence: u64,
    pub phase: JobPhase,
    pub step: u64,
    pub total_steps: u64,
    pub last_checkpoint: Option<u64>,
}

#[derive(Debug, thiserror::Error)]
pub enum JobStateError {
    #[error("job event belongs to a different run generation")]
    StaleGeneration,
    #[error("job event sequence must increase")]
    InvalidSequence,
    #[error("event is not valid in the current job phase")]
    InvalidTransition,
    #[error("progress must advance by one step within the schedule")]
    InvalidStep,
    #[error("checkpoint must be a new scheduled save at the current step")]
    InvalidCheckpoint,
    #[error("run generation cannot be incremented")]
    GenerationOverflow,
    #[error(transparent)]
    InvalidSchedule(#[from] TrainerError),
}

#[derive(Debug)]
pub struct JobState<'a> {
    schedule: RunSchedule<'a>,
    snapshot: JobSnapshot,
}

impl<'a> JobState<'a> {
    pub fn new(schedule: RunSchedule<'a>) -> Self {
        let snapshot = JobSnapshot {
            schedule_version: schedule.version(),
            generation: 1,
            sequence: 0,
            phase: JobPhase::Queued,
            step: 0,
            total_steps: *schedule.steps().end(),
            last_checkpoint: None,
        };
        Self { schedule, snapshot }
    }

    pub(crate) fn schedule(&self) -> &RunSchedule<'a> {
        &self.schedule
    }

    pub(crate) fn resume_interrupted(
        schedule: RunSchedule<'a>,
        snapshot: JobSnapshot,
    ) -> Result<Self, JobStateError> {
        let mut state = Self {
            schedule,
            snapshot: JobSnapshot {
                phase: JobPhase::Canceled,
                ..snapshot
            },
        };
        state.resume(snapshot.generation)?;
        Ok(state)
    }

    pub fn snapshot(&self) -> JobSnapshot {
        self.snapshot
    }

    /// Checkpoint events must come from a caller that has confirmed the saved artifact.
    pub fn apply(
        &mut self,
        generation: u64,
        sequence: u64,
        event: JobEvent,
    ) -> Result<JobSnapshot, JobStateError> {
        let next = self.preview_event(generation, sequence, event)?;
        self.snapshot = next;
        Ok(next)
    }

    pub(crate) fn preview_event(
        &self,
        generation: u64,
        sequence: u64,
        event: JobEvent,
    ) -> Result<JobSnapshot, JobStateError> {
        if generation != self.snapshot.generation {
            return Err(JobStateError::StaleGeneration);
        }
        if sequence <= self.snapshot.sequence {
            return Err(JobStateError::InvalidSequence);
        }

        let mut next = self.snapshot;
        use JobEvent as Event;
        use JobPhase as Phase;
        match (next.phase, event) {
            (Phase::Queued, Event::Started) => next.phase = Phase::Running,
            (Phase::Queued, Event::StopRequested) => next.phase = Phase::Canceled,
            (Phase::Running, Event::StopRequested) => next.phase = Phase::Stopping,
            (Phase::Stopping, Event::StopAcknowledged) => next.phase = Phase::Canceled,
            (Phase::Running, Event::StepCompleted(step)) => {
                if next.step.checked_add(1) != Some(step) || step > next.total_steps {
                    return Err(JobStateError::InvalidStep);
                }
                if self.is_checkpoint(next.step) && next.last_checkpoint != Some(next.step) {
                    return Err(JobStateError::InvalidCheckpoint);
                }
                next.step = step;
            }
            (Phase::Running, Event::CheckpointConfirmed(step)) => {
                if step != next.step
                    || !self.is_checkpoint(step)
                    || next.last_checkpoint.is_some_and(|saved| step <= saved)
                {
                    return Err(JobStateError::InvalidCheckpoint);
                }
                next.last_checkpoint = Some(step);
            }
            (Phase::Running, Event::Completed)
                if next.step == next.total_steps && next.last_checkpoint == Some(next.step) =>
            {
                next.phase = Phase::Complete;
            }
            (Phase::Queued | Phase::Running | Phase::Stopping, Event::Failed) => {
                next.phase = Phase::Failed;
            }
            _ => return Err(JobStateError::InvalidTransition),
        }
        next.sequence = sequence;
        Ok(next)
    }

    pub fn resume(&mut self, generation: u64) -> Result<JobSnapshot, JobStateError> {
        if generation != self.snapshot.generation {
            return Err(JobStateError::StaleGeneration);
        }
        if self.snapshot.phase != JobPhase::Canceled {
            return Err(JobStateError::InvalidTransition);
        }

        let remaining = self.schedule.resume_steps(
            self.snapshot.schedule_version,
            self.snapshot.last_checkpoint,
        )?;
        let new_generation = generation
            .checked_add(1)
            .ok_or(JobStateError::GenerationOverflow)?;
        self.snapshot = JobSnapshot {
            generation: new_generation,
            sequence: 0,
            phase: JobPhase::Queued,
            step: remaining.start() - 1,
            ..self.snapshot
        };
        Ok(self.snapshot)
    }

    fn is_checkpoint(&self, step: u64) -> bool {
        self.schedule
            .checkpoint_steps()
            .binary_search(&step)
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_plan, Dataset, Family, Sample, TrainingPlan, TrainingProfile};
    use JobEvent::*;

    fn plan() -> TrainingPlan {
        build_plan(
            &Dataset {
                samples: vec![Sample {
                    image: "fixture.png".into(),
                    width: 1,
                    height: 1,
                    caption: Some("caption".into()),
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

    #[test]
    fn stops_and_resumes_from_the_last_confirmed_checkpoint() {
        let plan = plan();
        let mut state = JobState::new(RunSchedule::from_plan(&plan).unwrap());
        for (index, event) in [
            Started,
            StepCompleted(1),
            StepCompleted(2),
            CheckpointConfirmed(2),
            StepCompleted(3),
            StopRequested,
            StopAcknowledged,
        ]
        .into_iter()
        .enumerate()
        {
            state.apply(1, index as u64 + 1, event).unwrap();
        }
        assert_eq!(state.snapshot().phase, JobPhase::Canceled);
        let resumed = state.resume(1).unwrap();
        assert_eq!(
            (resumed.generation, resumed.step, resumed.sequence),
            (2, 2, 0)
        );
        assert!(matches!(
            state.apply(1, 8, StepCompleted(4)),
            Err(JobStateError::StaleGeneration)
        ));
        assert!(matches!(
            state.resume(1),
            Err(JobStateError::StaleGeneration)
        ));
        state.apply(2, 1, Started).unwrap();
        assert!(matches!(
            state.apply(2, 2, CheckpointConfirmed(2)),
            Err(JobStateError::InvalidCheckpoint)
        ));
        state.apply(2, 2, StepCompleted(3)).unwrap();
        state.apply(2, 3, StepCompleted(4)).unwrap();
        state.apply(2, 4, CheckpointConfirmed(4)).unwrap();
        assert_eq!(
            state.apply(2, 5, Completed).unwrap().phase,
            JobPhase::Complete
        );
    }

    #[test]
    fn refuses_unordered_invalid_or_duplicate_events_without_advancing_state() {
        let plan = plan();
        let mut state = JobState::new(RunSchedule::from_plan(&plan).unwrap());
        assert!(matches!(
            state.apply(1, 1, Completed),
            Err(JobStateError::InvalidTransition)
        ));
        let started = state.apply(1, 1, Started).unwrap();
        assert!(matches!(
            state.apply(1, 1, StepCompleted(1)),
            Err(JobStateError::InvalidSequence)
        ));
        assert!(matches!(
            state.apply(1, 2, StepCompleted(2)),
            Err(JobStateError::InvalidStep)
        ));
        assert_eq!(state.snapshot(), started);

        state.apply(1, 2, StepCompleted(1)).unwrap();
        assert!(matches!(
            state.apply(1, 3, CheckpointConfirmed(1)),
            Err(JobStateError::InvalidCheckpoint)
        ));
        state.apply(1, 3, StepCompleted(2)).unwrap();
        assert!(matches!(
            state.apply(1, 4, StepCompleted(3)),
            Err(JobStateError::InvalidCheckpoint)
        ));
        state.apply(1, 4, CheckpointConfirmed(2)).unwrap();
        assert!(matches!(
            state.apply(1, 5, CheckpointConfirmed(2)),
            Err(JobStateError::InvalidCheckpoint)
        ));
        assert!(matches!(
            state.apply(1, 5, Completed),
            Err(JobStateError::InvalidTransition)
        ));

        state.apply(1, 5, StopRequested).unwrap();
        assert!(matches!(
            state.apply(1, 6, StepCompleted(3)),
            Err(JobStateError::InvalidTransition)
        ));
        assert_eq!(state.apply(1, 6, Failed).unwrap().phase, JobPhase::Failed);
        assert!(matches!(
            state.resume(1),
            Err(JobStateError::InvalidTransition)
        ));
    }

    #[test]
    fn cancellation_before_any_checkpoint_cannot_restart_the_job() {
        let plan = plan();
        let mut state = JobState::new(RunSchedule::from_plan(&plan).unwrap());
        let canceled = state.apply(1, 1, StopRequested).unwrap();
        assert_eq!(canceled.phase, JobPhase::Canceled);
        assert!(matches!(
            state.resume(1),
            Err(JobStateError::InvalidSchedule(_))
        ));
        assert_eq!(state.snapshot(), canceled);
    }
}
