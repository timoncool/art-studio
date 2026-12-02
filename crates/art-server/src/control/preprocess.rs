use art_engine_api::Pixels;
use serde::{Deserialize, Serialize};

const MAX_PIXELS: u64 = 4_194_304;
const MAX_EDGE_POINTS: usize = 16_384;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Pose,
    Face,
    Depth,
    SoftEdges,
    Canny,
    Lines,
    Color,
}

impl Kind {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Pose => "pose",
            Self::Face => "face",
            Self::Depth => "depth",
            Self::SoftEdges => "soft edges",
            Self::Canny => "Canny edges",
            Self::Lines => "lines",
            Self::Color => "color",
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum ControlError {
    Invalid(&'static str),
    Unavailable(Kind),
    Unsupported(&'static str),
    Failed(&'static str),
}

impl ControlError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "control_invalid",
            Self::Unavailable(_) => "control_unavailable",
            Self::Unsupported(_) => "control_unsupported",
            Self::Failed(_) => "control_failed",
        }
    }
}

pub(crate) trait Preprocessor: Send + Sync {
    // Pose and face use DWPose, depth uses Depth Anything V2 Small, soft edges use PiDiNet,
    // and Canny uses an engine hook. The host owns access to all of those bindings.
    fn map(&self, kind: Kind, source: &Pixels) -> Result<Map, ControlError>;
}

#[cfg_attr(not(test), expect(dead_code, reason = "production preprocessor bindings are not registered yet"))]
#[derive(Debug)]
pub(crate) enum Map {
    Image(Pixels),
    Depth(DepthMap),
}

#[derive(Debug)]
pub(crate) struct DepthMap {
    pub(crate) width: u32,
    pub(crate) height: u32,
    // Positive camera-space Z in meters, in row-major order. Bindings convert relative or inverse model depth.
    pub(crate) meters: Vec<f32>,
}

impl DepthMap {
    pub(crate) fn new(width: u32, height: u32, meters: Vec<f32>) -> Result<Self, ControlError> {
        if pixel_count(width, height) != Some(meters.len()) {
            return Err(ControlError::Invalid("depth.width, depth.height, depth.meters"));
        }
        if meters.iter().any(|&z| !z.is_finite() || z <= 0.0) {
            return Err(ControlError::Invalid("depth.meters"));
        }
        Ok(Self { width, height, meters })
    }
}

pub(crate) fn pixel_count(width: u32, height: u32) -> Option<usize> {
    let count = u64::from(width) * u64::from(height);
    (1..=MAX_PIXELS).contains(&count).then_some(count as usize)
}

pub(crate) fn prepare_map(preprocessor: &dyn Preprocessor, kind: Kind, source: &Pixels) -> Result<Pixels, ControlError> {
    let (width, height) = (source.width, source.height);
    let count = pixel_count(width, height).ok_or(ControlError::Invalid("source.width, source.height"))?;
    if source.channels != 3 || source.data.len() != count * 3 {
        return Err(ControlError::Invalid("source (RGB8)"));
    }
    if kind == Kind::Color {
        let data = source.data.iter().map(|byte| byte & 0b1110_0000).collect();
        return Ok(Pixels { width, height, channels: 3, data });
    }

    let binding_kind = if kind == Kind::Lines { Kind::Canny } else { kind };
    let output = preprocessor.map(binding_kind, source)?;
    match output {
        Map::Image(image)
            if binding_kind != Kind::Depth
                && (image.width, image.height) == (width, height)
                && (image.channels == 1 || binding_kind != Kind::Canny && image.channels == 3)
                && image.data.len() == count * usize::from(image.channels) =>
        {
            if kind == Kind::Lines {
                Ok(hough_lines(&image))
            } else {
                Ok(image)
            }
        }
        Map::Depth(depth) if kind == Kind::Depth && (depth.width, depth.height) == (width, height) => {
            let depth = DepthMap::new(depth.width, depth.height, depth.meters)?;
            Ok(depth_preview(depth))
        }
        _ => Err(ControlError::Failed(kind.name())),
    }
}

fn depth_preview(depth: DepthMap) -> Pixels {
    let (near, far) = depth.meters.iter().fold((f32::INFINITY, 0.0_f32), |(near, far), &z| (near.min(z), far.max(z)));
    let data = if near == far {
        vec![255; depth.meters.len()]
    } else {
        depth.meters.iter().map(|z| (255.0 * ((far - z) / (far - near))).round() as u8).collect()
    };
    Pixels { width: depth.width, height: depth.height, channels: 1, data }
}

fn hough_lines(edges: &Pixels) -> Pixels {
    let (width, height) = (edges.width, edges.height);
    let minimum = (width.min(height) / 8).max(4) as usize;
    let mut lines = Pixels::filled(width, height, 1, 0);
    let nonzero = edges.data.iter().filter(|&&byte| byte != 0).count();
    let samples = nonzero.min(MAX_EDGE_POINTS);
    if samples < minimum {
        return lines;
    }

    let mut points = Vec::with_capacity(samples);
    let nonzero_points = edges.data.iter().enumerate().filter(|&(_, &byte)| byte != 0);
    for (rank, (index, _)) in nonzero_points.enumerate() {
        let target = points.len() as u64 * (nonzero - 1) as u64 / (samples - 1) as u64;
        if rank as u64 == target {
            points.push(((index % width as usize) as f64, (index / width as usize) as f64));
        }
    }

    let angles: [(f64, f64); 180] = std::array::from_fn(|theta| (theta as f64).to_radians().sin_cos());
    let mut votes = Vec::with_capacity(samples);
    let mut peaks = Vec::new();
    for (theta, &(sin, cos)) in angles.iter().enumerate() {
        votes.clear();
        votes.extend(points.iter().map(|&(x, y)| (x * cos + y * sin).round() as i32));
        votes.sort_unstable();
        for bin in votes.chunk_by(|a, b| a == b).filter(|bin| bin.len() >= minimum) {
            peaks.push((std::cmp::Reverse(bin.len()), theta, bin[0]));
        }
    }
    peaks.sort_unstable();

    let mut selected: Vec<(usize, i32)> = Vec::new();
    for (_, theta, rho) in peaks {
        if selected.iter().any(|&(chosen_theta, chosen_rho)| {
            let delta = theta.abs_diff(chosen_theta);
            // The two ends of theta's half-turn meet with the sign of rho reversed.
            (delta <= 2 && (rho - chosen_rho).abs() <= 2) || (delta >= 178 && (rho + chosen_rho).abs() <= 2)
        }) {
            continue;
        }
        let (sin, cos) = angles[theta];
        if cos.abs() >= sin.abs() {
            for y in 0..height {
                let x = ((f64::from(rho) - f64::from(y) * sin) / cos).round() as i32;
                if (0..width as i32).contains(&x) {
                    lines.data[y as usize * width as usize + x as usize] = 255;
                }
            }
        } else {
            for x in 0..width {
                let y = ((f64::from(rho) - f64::from(x) * cos) / sin).round() as i32;
                if (0..height as i32).contains(&y) {
                    lines.data[y as usize * width as usize + x as usize] = 255;
                }
            }
        }
        selected.push((theta, rho));
        if selected.len() == 8 {
            break;
        }
    }
    lines
}
