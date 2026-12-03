#[cfg(test)]
use super::UpscaleError;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Layout {
    V5,
    V8,
    EndToEnd,
}

fn axes(shape: &[i64]) -> Option<(usize, usize)> {
    let [1, rows, columns] = *shape else {
        return None;
    };
    Some((usize::try_from(rows).ok()?, usize::try_from(columns).ok()?))
}

#[cfg(test)]
pub(crate) fn layout(shape: &[i64], classes: Option<usize>) -> Result<Layout, UpscaleError> {
    if let Some((rows, columns)) = axes(shape) {
        if let Some(classes) = classes {
            match (columns >= 6 && columns - 5 == classes, rows >= 5 && rows - 4 == classes) {
                (true, false) => return Ok(Layout::V5),
                (false, true) => return Ok(Layout::V8),
                (false, false) if columns == 6 => return Ok(Layout::EndToEnd),
                _ => {}
            }
        } else {
            // Without class metadata, six trailing fields indicate end-to-end and the smaller viable axis is the feature axis otherwise.
            match (columns >= 6, rows >= 5) {
                _ if columns == 6 => return Ok(Layout::EndToEnd),
                (true, false) => return Ok(Layout::V5),
                (false, true) => return Ok(Layout::V8),
                (true, true) if columns < rows => return Ok(Layout::V5),
                (true, true) if rows < columns => return Ok(Layout::V8),
                _ => {}
            }
        }
    }
    Err(UpscaleError::new(
        "yolo_unknown_layout",
        format!("Cannot identify YOLO output {shape:?} with class count {classes:?}; accepted layouts: V5 [1, N, 5 + C], V8/V11 [1, 4 + C, N], end-to-end [1, N, 6]"),
    ))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Letterbox {
    pub(crate) scale: f32,
    pub(crate) pad_x: f32,
    pub(crate) pad_y: f32,
}

pub(crate) fn letterbox(source: (u32, u32), input: (u32, u32)) -> Letterbox {
    assert!(source.0 > 0 && source.1 > 0 && input.0 > 0 && input.1 > 0, "Letterbox dimensions must be positive");
    let (width, height) = (f64::from(source.0), f64::from(source.1));
    let (input_width, input_height) = (f64::from(input.0), f64::from(input.1));
    let scale = (input_width / width).min(input_height / height);
    // Ultralytics rounds the resize to even and gives any extra padding pixel to the right or bottom.
    let pad_x = ((input_width - (width * scale).round_ties_even()) / 2.0).floor();
    let pad_y = ((input_height - (height * scale).round_ties_even()) / 2.0).floor();
    Letterbox { scale: scale as f32, pad_x: pad_x as f32, pad_y: pad_y as f32 }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Detection {
    pub(crate) class: usize,
    pub(crate) score: f32,
    pub(crate) x1: f32,
    pub(crate) y1: f32,
    pub(crate) x2: f32,
    pub(crate) y2: f32,
}

pub(crate) fn decode(
    output: &[f32],
    shape: &[i64],
    layout: Layout,
    letterbox: &Letterbox,
    source: (u32, u32),
    min_score: f32,
    iou: f32,
) -> Vec<Detection> {
    let (rows, columns) = axes(shape).expect("YOLO output must have shape [1, rows, columns]");
    assert_eq!(rows.checked_mul(columns), Some(output.len()), "YOLO output data does not match its shape");
    assert!(source.0 > 0 && source.1 > 0, "Source dimensions must be positive");
    assert!(min_score.is_finite() && iou.is_finite(), "YOLO thresholds must be finite");
    assert!(
        letterbox.scale.is_finite() && letterbox.scale > 0.0 && letterbox.pad_x.is_finite() && letterbox.pad_y.is_finite(),
        "Invalid letterbox transform"
    );
    let (candidates, fields) = match layout {
        Layout::V5 if columns >= 6 => (rows, columns),
        Layout::V8 if rows >= 5 => (columns, rows),
        Layout::EndToEnd if columns == 6 => (rows, columns),
        _ => panic!("YOLO output shape {shape:?} does not match {layout:?}"),
    };
    let map_x = |x: f32| ((x - letterbox.pad_x) / letterbox.scale).clamp(0.0, source.0 as f32);
    let map_y = |y: f32| ((y - letterbox.pad_y) / letterbox.scale).clamp(0.0, source.1 as f32);
    let mut detections = Vec::new();
    for candidate in 0..candidates {
        let field = |index| match layout {
            Layout::V5 | Layout::EndToEnd => output[candidate * fields + index],
            Layout::V8 => output[index * candidates + candidate],
        };
        let [x, y, w, h] = [field(0), field(1), field(2), field(3)];
        let (class, score, bounds) = if layout == Layout::EndToEnd {
            let class = field(5);
            if !class.is_finite() || class < 0.0 || class.fract() != 0.0 || class >= usize::MAX as f32 {
                continue;
            }
            (class as usize, field(4), [x, y, w, h])
        } else {
            let class_offset = if layout == Layout::V5 { 5 } else { 4 };
            let mut class = 0;
            let mut score = f32::NEG_INFINITY;
            for index in class_offset..fields {
                let value = field(index);
                if value.is_finite() && value > score {
                    class = index - class_offset;
                    score = value;
                }
            }
            if layout == Layout::V5 {
                score *= field(4);
            }
            (class, score, [x - w * 0.5, y - h * 0.5, x + w * 0.5, y + h * 0.5])
        };
        if !score.is_finite() || score < min_score || !bounds.iter().all(|side| side.is_finite()) {
            continue;
        }
        let [x1, y1, x2, y2] = bounds;
        let detection = Detection { class, score, x1: map_x(x1), y1: map_y(y1), x2: map_x(x2), y2: map_y(y2) };
        if detection.x1 < detection.x2 && detection.y1 < detection.y2 {
            detections.push(detection);
        }
    }
    detections.sort_by(|a, b| b.score.total_cmp(&a.score));
    if layout == Layout::EndToEnd {
        return detections;
    }
    let mut kept: Vec<Detection> = Vec::new();
    for detection in detections {
        if !kept.iter().any(|prior| prior.class == detection.class && intersection_over_union(prior, &detection) > iou) {
            kept.push(detection);
        }
    }
    kept
}

fn intersection_over_union(a: &Detection, b: &Detection) -> f32 {
    let width = (a.x2.min(b.x2) - a.x1.max(b.x1)).max(0.0);
    let height = (a.y2.min(b.y2) - a.y1.max(b.y1)).max(0.0);
    let intersection = width * height;
    let area = |d: &Detection| (d.x2 - d.x1) * (d.y2 - d.y1);
    intersection / (area(a) + area(b) - intersection)
}
