use std::path::{Path, PathBuf};

use crate::{build_plan, scan_dataset, RunSchedule, TrainerError, TrainingPlan, TrainingProfile};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CaptionCandidate {
    pub image: PathBuf,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunInput {
    pub image: PathBuf,
    pub width: u32,
    pub height: u32,
    pub caption: String,
}

#[derive(Debug, thiserror::Error)]
pub enum RunInputsError {
    #[error("every dataset image needs a caption")]
    MissingCaptions(Vec<CaptionCandidate>),
    #[error(transparent)]
    Invalid(#[from] TrainerError),
}

/// An ordered snapshot of discovered metadata. Image names are relative to the scanned root.
/// Opened image handles and source bytes do not outlive the scan.
#[derive(Debug)]
pub struct RunInputs {
    entries: Vec<RunInput>,
    plan: TrainingPlan,
}

impl RunInputs {
    pub fn from_directory(root: &Path, profile: &TrainingProfile) -> Result<Self, RunInputsError> {
        let dataset = scan_dataset(root)?;
        let missing: Vec<_> = dataset
            .samples
            .iter()
            .filter(|sample| sample.caption.is_none())
            .map(|sample| CaptionCandidate {
                image: sample.image.clone(),
                width: sample.width,
                height: sample.height,
            })
            .collect();
        if !missing.is_empty() {
            return Err(RunInputsError::MissingCaptions(missing));
        }
        let plan = build_plan(&dataset, profile)?;
        let entries = dataset
            .samples
            .into_iter()
            .map(|sample| {
                let caption = sample.caption.ok_or_else(|| {
                    TrainerError::InvalidPlan("validated sample has no caption".into())
                })?;
                Ok(RunInput {
                    image: sample.image,
                    width: sample.width,
                    height: sample.height,
                    caption,
                })
            })
            .collect::<Result<Vec<_>, TrainerError>>()?;
        Ok(Self { entries, plan })
    }

    pub fn entries(&self) -> &[RunInput] {
        &self.entries
    }

    pub fn plan(&self) -> &TrainingPlan {
        &self.plan
    }

    pub fn schedule(&self) -> Result<RunSchedule<'_>, TrainerError> {
        RunSchedule::from_plan(&self.plan)
    }
}

#[cfg(all(test, any(windows, target_os = "linux")))]
mod tests {
    use std::fs;

    use image::RgbImage;
    use tempfile::tempdir;

    use super::*;
    use crate::{write_caption, Family};

    #[test]
    fn prepares_ordered_captioned_images_and_resolves_a_resumable_schedule() {
        let root = tempdir().unwrap();
        RgbImage::new(3, 2).save(root.path().join("b.png")).unwrap();
        RgbImage::new(2, 3).save(root.path().join("a.png")).unwrap();
        let profile = TrainingProfile {
            epochs: 2,
            checkpoint_every_steps: 2,
            ..TrainingProfile::preset(Family::Flux)
        };
        write_caption(root.path(), Path::new("b.png"), "北極狐").unwrap();

        let error = RunInputs::from_directory(root.path(), &profile).unwrap_err();
        let RunInputsError::MissingCaptions(candidates) = error else {
            panic!("expected caption candidates, got {error}");
        };
        assert_eq!(
            candidates,
            [CaptionCandidate {
                image: "a.png".into(),
                width: 2,
                height: 3,
            }]
        );

        write_caption(root.path(), Path::new("a.png"), "  Рыжий лис  ").unwrap();
        let inputs = RunInputs::from_directory(root.path(), &profile).unwrap();
        write_caption(root.path(), Path::new("a.png"), "New caption").unwrap();
        assert_eq!(
            inputs.entries(),
            [
                RunInput {
                    image: "a.png".into(),
                    width: 2,
                    height: 3,
                    caption: "Рыжий лис".into(),
                },
                RunInput {
                    image: "b.png".into(),
                    width: 3,
                    height: 2,
                    caption: "北極狐".into(),
                },
            ]
        );
        assert_eq!(inputs.plan().sample_count, 2);
        let schedule = inputs.schedule().unwrap();
        assert_eq!(schedule.checkpoint_steps(), [2, 4]);
        assert_eq!(
            schedule.resume_steps(schedule.version(), Some(2)).unwrap(),
            3..=4
        );
    }

    #[test]
    fn rejects_empty_datasets_and_invalid_existing_captions() {
        let root = tempdir().unwrap();
        let profile = TrainingProfile::preset(Family::Flux);
        assert!(matches!(
            RunInputs::from_directory(root.path(), &profile),
            Err(RunInputsError::Invalid(TrainerError::InvalidDataset { .. }))
        ));

        RgbImage::new(1, 1)
            .save(root.path().join("fox.png"))
            .unwrap();
        for caption in [b" ".as_slice(), &[0xff]] {
            fs::write(root.path().join("fox.txt"), caption).unwrap();
            assert!(matches!(
                RunInputs::from_directory(root.path(), &profile),
                Err(RunInputsError::Invalid(TrainerError::InvalidCaption { .. }))
            ));
        }
    }
}
