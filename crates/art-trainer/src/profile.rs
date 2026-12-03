use serde::{Deserialize, Serialize};

use crate::dataset::validate_caption_at;
use crate::{Dataset, TrainerError};

const MAX_CHECKPOINTS: u64 = 10_000;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Family {
    Flux,
    Sdxl,
    ZImage,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct TrainingProfile {
    pub family: Family,
    pub rank: u16,
    pub alpha: u16,
    pub learning_rate: f64,
    pub resolution: u32,
    pub batch_size: u32,
    pub epochs: u32,
    pub gradient_accumulation: u32,
    pub checkpoint_every_steps: u64,
    pub seed: u64,
}

impl TrainingProfile {
    pub fn preset(family: Family) -> Self {
        let (rank, alpha, learning_rate) = match family {
            Family::Flux => (16, 16, 0.0001),
            Family::Sdxl => (32, 16, 0.0001),
            Family::ZImage => (16, 8, 0.00005),
        };
        Self {
            family,
            rank,
            alpha,
            learning_rate,
            resolution: 1024,
            batch_size: 1,
            epochs: 3,
            gradient_accumulation: 1,
            checkpoint_every_steps: 100,
            seed: 0,
        }
    }

    pub fn validate(&self) -> Result<(), TrainerError> {
        use TrainerError::InvalidProfile;

        if !(1..=256).contains(&self.rank) {
            return Err(InvalidProfile("rank must be between 1 and 256"));
        }
        if !(1..=self.rank).contains(&self.alpha) {
            return Err(InvalidProfile("alpha must be between 1 and rank"));
        }
        if !(self.learning_rate > 0.0 && self.learning_rate <= 0.1) {
            return Err(InvalidProfile("learning_rate must be in (0, 0.1]"));
        }
        if !(256..=2048).contains(&self.resolution) || !self.resolution.is_multiple_of(64) {
            return Err(InvalidProfile(
                "resolution must be a multiple of 64 between 256 and 2048",
            ));
        }
        for (value, message) in [
            (u64::from(self.batch_size), "batch_size must be positive"),
            (u64::from(self.epochs), "epochs must be positive"),
            (
                u64::from(self.gradient_accumulation),
                "gradient_accumulation must be positive",
            ),
            (
                self.checkpoint_every_steps,
                "checkpoint_every_steps must be positive",
            ),
        ] {
            if value == 0 {
                return Err(InvalidProfile(message));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct TrainingPlan {
    pub family: Family,
    pub sample_count: u64,
    pub per_epoch_batches: u64,
    pub total_optimizer_steps: u64,
    pub checkpoint_steps: Vec<u64>,
    pub profile: TrainingProfile,
}

pub fn build_plan(dataset: &Dataset, profile: &TrainingProfile) -> Result<TrainingPlan, TrainerError> {
    profile.validate()?;
    if dataset.samples.is_empty() {
        return Err(TrainerError::InvalidPlan("dataset is empty".into()));
    }
    for sample in &dataset.samples {
        let caption = sample.caption.as_deref().ok_or_else(|| {
            TrainerError::InvalidPlan(format!("image {} has no caption", sample.image.display()))
        })?;
        validate_caption_at(caption, Some(&sample.image))?;
    }

    let sample_count = u64::try_from(dataset.samples.len())
        .map_err(|_| TrainerError::InvalidPlan("sample count exceeds u64".into()))?;
    let per_epoch_batches = sample_count.div_ceil(u64::from(profile.batch_size));
    let steps_per_epoch = per_epoch_batches.div_ceil(u64::from(profile.gradient_accumulation));
    let total_optimizer_steps = steps_per_epoch
        .checked_mul(u64::from(profile.epochs))
        .ok_or_else(|| TrainerError::InvalidPlan("optimizer step count exceeds u64".into()))?;

    let cadence = profile.checkpoint_every_steps;
    let checkpoint_count = total_optimizer_steps.div_ceil(cadence);
    if checkpoint_count > MAX_CHECKPOINTS {
        return Err(TrainerError::InvalidPlan(format!(
            "checkpoint schedule has {checkpoint_count} entries; limit is {MAX_CHECKPOINTS}"
        )));
    }
    let mut checkpoint_steps = Vec::with_capacity(checkpoint_count as usize);
    checkpoint_steps.extend((1..=total_optimizer_steps / cadence).map(|index| index * cadence));
    if !total_optimizer_steps.is_multiple_of(cadence) {
        checkpoint_steps.push(total_optimizer_steps);
    }

    Ok(TrainingPlan {
        family: profile.family,
        sample_count,
        per_epoch_batches,
        total_optimizer_steps,
        checkpoint_steps,
        profile: profile.clone(),
    })
}

#[cfg(test)]
mod tests {
    use crate::Sample;

    use super::*;

    fn dataset(count: usize) -> Dataset {
        Dataset {
            samples: (0..count)
                .map(|index| Sample {
                    image: format!("{index}.png").into(),
                    width: 3,
                    height: 2,
                    caption: Some("A sample caption".into()),
                })
                .collect(),
        }
    }

    #[test]
    fn presets_use_distinct_family_ids_and_expected_defaults() {
        for (family, id, rank, alpha, learning_rate) in [
            (Family::Flux, "flux", 16, 16, 0.0001),
            (Family::Sdxl, "sdxl", 32, 16, 0.0001),
            (Family::ZImage, "z_image", 16, 8, 0.00005),
        ] {
            let preset = TrainingProfile::preset(family);
            let json = serde_json::to_value(&preset).unwrap();
            assert_eq!(json["family"], id);
            assert_eq!(
                serde_json::from_value::<TrainingProfile>(json).unwrap(),
                preset
            );
            assert_eq!(
                preset,
                TrainingProfile {
                    family,
                    rank,
                    alpha,
                    learning_rate,
                    resolution: 1024,
                    batch_size: 1,
                    epochs: 3,
                    gradient_accumulation: 1,
                    checkpoint_every_steps: 100,
                    seed: 0,
                }
            );
            preset.validate().unwrap();
        }
    }

    #[test]
    fn validates_profile_bounds_before_planning() {
        let preset = TrainingProfile::preset(Family::Flux);
        for update in [
            (|profile: &mut TrainingProfile| profile.rank = 0) as fn(&mut TrainingProfile),
            |profile| profile.rank = 257,
            |profile| profile.alpha = 0,
            |profile| profile.alpha = profile.rank + 1,
            |profile| profile.learning_rate = 0.0,
            |profile| profile.learning_rate = -0.001,
            |profile| profile.learning_rate = 0.1001,
            |profile| profile.learning_rate = f64::INFINITY,
            |profile| profile.learning_rate = f64::NAN,
            |profile| profile.resolution = 192,
            |profile| profile.resolution = 257,
            |profile| profile.resolution = 2112,
            |profile| profile.batch_size = 0,
            |profile| profile.epochs = 0,
            |profile| profile.gradient_accumulation = 0,
            |profile| profile.checkpoint_every_steps = 0,
        ] {
            let mut profile = preset.clone();
            update(&mut profile);
            assert!(matches!(
                build_plan(&dataset(1), &profile),
                Err(TrainerError::InvalidProfile(_))
            ));
        }
        let mut edge = preset;
        edge.rank = 256;
        edge.alpha = 256;
        edge.resolution = 2048;
        edge.learning_rate = 0.1;
        edge.validate().unwrap();
    }

    #[test]
    fn rejects_empty_data_and_unchecked_missing_captions() {
        let profile = TrainingProfile::preset(Family::Flux);
        assert!(matches!(
            build_plan(&dataset(0), &profile),
            Err(TrainerError::InvalidPlan(_))
        ));
        let mut data = dataset(2);
        data.samples[1].caption = None;
        assert!(build_plan(&data, &profile)
            .unwrap_err()
            .to_string()
            .contains("1.png"));
    }

    #[test]
    fn validates_captions_in_caller_built_datasets() {
        let profile = TrainingProfile::preset(Family::Flux);
        let mut data = dataset(1);
        for caption in [String::new(), " \r\n\t".into(), "a\0b".into(), "x".repeat(4097)] {
            data.samples[0].caption = Some(caption);
            assert!(matches!(
                build_plan(&data, &profile),
                Err(TrainerError::InvalidCaption { location, .. }) if location == "0.png"
            ));
        }
        data.samples[0].caption = Some("first line\r\nsecond line".into());
        assert!(build_plan(&data, &profile).is_ok());
    }

    #[test]
    fn rounds_batches_and_flushes_accumulation_each_epoch() {
        let data = dataset(9);
        let mut profile = TrainingProfile::preset(Family::Sdxl);
        profile.batch_size = 2;
        profile.gradient_accumulation = 2;
        profile.checkpoint_every_steps = 4;
        let plan = build_plan(&data, &profile).unwrap();
        assert_eq!(plan, build_plan(&data, &profile).unwrap());
        assert_eq!(plan.family, Family::Sdxl);
        assert_eq!(plan.sample_count, 9);
        assert_eq!(plan.per_epoch_batches, 5);
        assert_eq!(plan.total_optimizer_steps, 9);
        assert_eq!(plan.checkpoint_steps, [4, 8, 9]);
        assert_eq!(plan.profile, profile);

        profile.checkpoint_every_steps = 3;
        assert_eq!(
            build_plan(&data, &profile).unwrap().checkpoint_steps,
            [3, 6, 9]
        );
    }

    #[test]
    fn supports_large_step_counts_and_caps_schedule_length() {
        let data = dataset(5);
        let mut profile = TrainingProfile::preset(Family::Flux);
        profile.epochs = u32::MAX;
        profile.checkpoint_every_steps = u64::MAX;
        let plan = build_plan(&data, &profile).unwrap();
        assert_eq!(plan.total_optimizer_steps, u64::from(u32::MAX) * 5);
        assert_eq!(plan.checkpoint_steps, [plan.total_optimizer_steps]);

        profile.checkpoint_every_steps = 1;
        assert!(matches!(
            build_plan(&data, &profile),
            Err(TrainerError::InvalidPlan(_))
        ));
        profile.epochs = 2_000;
        let plan = build_plan(&data, &profile).unwrap();
        assert_eq!(plan.checkpoint_steps.len(), MAX_CHECKPOINTS as usize);
        assert_eq!(plan.checkpoint_steps.last(), Some(&MAX_CHECKPOINTS));
    }
}
