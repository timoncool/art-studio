use std::collections::HashSet;

use super::*;

pub(super) struct FixtureBackend;

impl VisionBackend for FixtureBackend {
    fn identity(&self) -> &str {
        "fixture:colored-components:1:cpu"
    }

    fn encode(&self, pixels: &Pixels) -> Result<Embedding, VisionError> {
        let (width, height) = (pixels.width as usize, pixels.height as usize);
        let rgb = |index: usize| &pixels.data[index * 3..index * 3 + 3];
        let mut values = vec![0.0; width * height];
        let mut pending = Vec::new();
        let mut component = 0_u32;
        for index in 0..values.len() {
            let color = rgb(index);
            if color == [0, 0, 0] || values[index] != 0.0 {
                continue;
            }
            component += 1;
            values[index] = component as f32;
            pending.push(index);
            while let Some(current) = pending.pop() {
                let (x, y) = (current % width, current / width);
                let mut visit = |neighbor: usize| {
                    if values[neighbor] == 0.0 && rgb(neighbor) == color {
                        values[neighbor] = component as f32;
                        pending.push(neighbor);
                    }
                };
                if x > 0 {
                    visit(current - 1);
                }
                if x + 1 < width {
                    visit(current + 1);
                }
                if y > 0 {
                    visit(current - width);
                }
                if y + 1 < height {
                    visit(current + width);
                }
            }
        }
        Ok(Embedding {
            source_size: (pixels.width, pixels.height),
            width: pixels.width,
            height: pixels.height,
            values: values.into_boxed_slice(),
        })
    }

    fn select(&self, embedding: &Embedding, points: &[Point], area: Option<BoxPrompt>) -> Result<Vec<MaskScores>, VisionError> {
        let label_at = |x, y| embedding.values[(y * embedding.width + x) as usize] as u32;
        let mut seen: HashSet<u32> = points.iter().filter(|point| point.label == PointLabel::Negative)
            .map(|point| label_at(point.x, point.y)).collect();
        seen.insert(0);
        let mut labels = Vec::new();
        let limit = mask_limit(embedding);
        let mut collect_label = |label| {
            if seen.insert(label) {
                if labels.len() == limit {
                    return Err(VisionError::failed("fixture mask count or size"));
                }
                labels.push(label);
            }
            Ok(())
        };
        for point in points.iter().filter(|point| point.label == PointLabel::Positive) {
            collect_label(label_at(point.x, point.y))?;
        }
        if let Some(area) = area {
            for y in area.y..area.y + area.height {
                for x in area.x..area.x + area.width {
                    collect_label(label_at(x, y))?;
                }
            }
        }
        masks(embedding, labels.into_iter())
    }

    fn text(&self, embedding: &Embedding, text: &str) -> Result<Vec<MaskScores>, VisionError> {
        if !text.split(|character: char| !character.is_alphanumeric()).any(|word| word.eq_ignore_ascii_case("cat")) {
            return Ok(Vec::new());
        }
        let count = embedding.values.iter().copied().fold(0.0, f32::max) as u32;
        masks(embedding, 1..count + 1)
    }

    fn foreground(&self, pixels: &Pixels, mode: BackgroundMode) -> Result<MaskScores, VisionError> {
        let threshold = match mode {
            BackgroundMode::Fast => 128,
            BackgroundMode::Precise => 1,
            BackgroundMode::Text => return Err(VisionError::invalid("mode")),
        };
        let (pixels_rgb, _) = pixels.data.as_chunks::<3>();
        let values = pixels_rgb.iter().map(|rgb| f32::from(u8::from(rgb.iter().any(|&value| value >= threshold)))).collect();
        Ok(MaskScores(Grid { width: pixels.width, height: pixels.height, values }))
    }

    fn depth(&self, _pixels: &Pixels) -> Result<DepthScores, VisionError> {
        Ok(DepthScores {
            grid: Grid { width: 2, height: 2, values: vec![0.0, 1.0, 1.0, 2.0] },
            near_is_high: true,
        })
    }
}

fn mask_limit(embedding: &Embedding) -> usize {
    // Score grids are dense: each instance costs a full grid even when only one pixel is selected.
    MAX_MASKS.min(2 * MAX_PIXELS / embedding.values.len())
}

fn masks(embedding: &Embedding, labels: impl ExactSizeIterator<Item = u32>) -> Result<Vec<MaskScores>, VisionError> {
    if labels.len() > mask_limit(embedding) {
        return Err(VisionError::failed("fixture mask count or size"));
    }
    Ok(labels.map(|label| {
        let values = embedding.values.iter().map(|&value| f32::from(u8::from(value == label as f32))).collect();
        MaskScores(Grid { width: embedding.width, height: embedding.height, values })
    }).collect())
}
