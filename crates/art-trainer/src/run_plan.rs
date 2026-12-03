use crate::{TrainerError, TrainingPlan};

/// The version identifies the step numbering and checkpoint rules used by this schedule.
pub const RUN_SCHEDULE_VERSION: u32 = 1;

/// A validated view of a resolved training plan.
#[derive(Clone, Debug)]
pub struct RunSchedule<'a> {
    plan: &'a TrainingPlan,
}

impl<'a> RunSchedule<'a> {
    pub fn from_plan(plan: &'a TrainingPlan) -> Result<Self, TrainerError> {
        plan.profile.validate()?;
        let total = plan.total_optimizer_steps;
        let interval = plan.profile.checkpoint_every_steps;
        if total == 0 {
            return Err(TrainerError::InvalidPlan(
                "optimizer step count must be positive".into(),
            ));
        }

        // TrainingPlan can be deserialized, so verify its materialized schedule before use.
        let expected = (1..=total / interval)
            .map(|index| index * interval)
            .chain((!total.is_multiple_of(interval)).then_some(total));
        if !plan.checkpoint_steps.iter().copied().eq(expected) {
            return Err(TrainerError::InvalidPlan(
                "checkpoint steps do not match the training plan".into(),
            ));
        }
        Ok(Self { plan })
    }

    pub(crate) fn plan(&self) -> &TrainingPlan {
        self.plan
    }

    pub fn version(&self) -> u32 {
        RUN_SCHEDULE_VERSION
    }

    pub fn steps(&self) -> std::ops::RangeInclusive<u64> {
        1..=self.plan.total_optimizer_steps
    }

    pub fn checkpoint_steps(&self) -> &[u64] {
        &self.plan.checkpoint_steps
    }

    /// The caller supplies a checkpoint step only after confirming its artifact is usable.
    pub fn resume_steps(
        &self,
        checkpoint_version: u32,
        confirmed_checkpoint: Option<u64>,
    ) -> Result<std::ops::RangeInclusive<u64>, TrainerError> {
        if checkpoint_version != self.version() {
            return Err(TrainerError::InvalidPlan(
                "checkpoint uses a different run schedule version".into(),
            ));
        }
        let saved = confirmed_checkpoint.ok_or_else(|| {
            TrainerError::InvalidPlan("resume requires a confirmed checkpoint".into())
        })?;
        let total = self.plan.total_optimizer_steps;
        if saved >= total || self.checkpoint_steps().binary_search(&saved).is_err() {
            return Err(TrainerError::InvalidPlan(
                "resume requires a scheduled checkpoint before the final step".into(),
            ));
        }
        Ok(saved + 1..=total)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_plan, Dataset, Family, Sample, TrainingProfile};

    fn plan(steps: u32, interval: u64) -> TrainingPlan {
        let data = Dataset {
            samples: vec![Sample {
                image: "fixture.png".into(),
                width: 1,
                height: 1,
                caption: Some("fixture".into()),
            }],
        };
        let profile = TrainingProfile {
            epochs: steps,
            checkpoint_every_steps: interval,
            ..TrainingProfile::preset(Family::Flux)
        };
        build_plan(&data, &profile).unwrap()
    }

    #[test]
    fn resumes_after_the_confirmed_step_and_keeps_the_final_checkpoint() {
        let plan = plan(4, 2);
        let schedule = RunSchedule::from_plan(&plan).unwrap();
        assert_eq!(schedule.steps(), 1..=4);
        assert_eq!(schedule.checkpoint_steps(), [2, 4]);
        let remaining = schedule.resume_steps(schedule.version(), Some(2)).unwrap();
        assert_eq!(remaining.clone(), 3..=4);
        assert_eq!(
            schedule
                .checkpoint_steps()
                .iter()
                .copied()
                .filter(|step| remaining.contains(step))
                .collect::<Vec<_>>(),
            [4]
        );
    }

    #[test]
    fn rejects_missing_terminal_unscheduled_and_foreign_version_checkpoints() {
        let plan = plan(5, 2);
        let schedule = RunSchedule::from_plan(&plan).unwrap();
        assert_eq!(schedule.checkpoint_steps(), [2, 4, 5]);
        for checkpoint in [None, Some(0), Some(3), Some(5), Some(6)] {
            assert!(schedule
                .resume_steps(schedule.version(), checkpoint)
                .is_err());
        }
        assert!(schedule.resume_steps(0, Some(2)).is_err());
    }

    #[test]
    fn rejects_malformed_resolved_plans() {
        let mut resolved = plan(4, 2);
        resolved.checkpoint_steps.push(4);
        assert!(RunSchedule::from_plan(&resolved).is_err());

        let mut resolved = plan(4, 2);
        resolved.total_optimizer_steps = 0;
        assert!(RunSchedule::from_plan(&resolved).is_err());

        let mut resolved = plan(4, 2);
        resolved.profile.checkpoint_every_steps = 0;
        assert!(RunSchedule::from_plan(&resolved).is_err());

        let resolved = plan(2, 10);
        assert_eq!(
            RunSchedule::from_plan(&resolved)
                .unwrap()
                .checkpoint_steps(),
            [2]
        );
    }
}
