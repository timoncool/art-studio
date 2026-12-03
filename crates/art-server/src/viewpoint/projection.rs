use std::io::Cursor;

use art_engine_api::Pixels;
use image::{DynamicImage, ImageBuffer, ImageFormat};
use serde::Deserialize;

use crate::control::{pixel_count, DepthMap};

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Camera {
    pub(crate) yaw_deg: f64,
    pub(crate) pitch_deg: f64,
    pub(crate) fov_y_deg: f64,
    pub(crate) pivot_m: f64,
    pub(crate) distance_m: f64,
}

impl Camera {
    pub(crate) const YAW: [f64; 2] = [-180.0, 180.0];
    pub(crate) const PITCH: [f64; 2] = [-30.0, 60.0];
    pub(crate) const FOV_Y: [f64; 2] = [15.0, 120.0];
    pub(crate) const PIVOT_MAX: f64 = 10_000.0;
    pub(crate) const DISTANCE: [f64; 2] = [-10_000.0, 10_000.0];

    pub(crate) fn validate(self) -> Result<(), ProjectionError> {
        for (field, value, [min, max]) in [
            ("camera.yaw_deg", self.yaw_deg, Self::YAW),
            ("camera.pitch_deg", self.pitch_deg, Self::PITCH),
            ("camera.fov_y_deg", self.fov_y_deg, Self::FOV_Y),
            ("camera.distance_m", self.distance_m, Self::DISTANCE),
        ] {
            if !(min..=max).contains(&value) {
                return Err(ProjectionError::Invalid(field));
            }
        }
        if !(self.pivot_m > 0.0 && self.pivot_m <= Self::PIVOT_MAX) {
            return Err(ProjectionError::Invalid("camera.pivot_m"));
        }
        Ok(())
    }
}

#[derive(Debug)]
pub(crate) enum ProjectionError {
    Invalid(&'static str),
    Empty,
    Encode(image::ImageError),
}

pub(crate) struct EncodedProjection {
    pub(crate) rough_png: Vec<u8>,
    pub(crate) holes_png: Vec<u8>,
    pub(crate) depth_png: Vec<u8>,
    pub(crate) depth_min_m: f64,
    pub(crate) depth_max_m: f64,
    pub(crate) hole_pixels: usize,
}

pub(crate) fn project(
    source: &Pixels,
    depth: DepthMap,
    camera: Camera,
) -> Result<EncodedProjection, ProjectionError> {
    camera.validate()?;
    let (width, height) = (source.width, source.height);
    let count = pixel_count(width, height)
        .filter(|&count| source.channels == 3 && source.data.len() == count * 3)
        .ok_or(ProjectionError::Invalid("source (RGB8)"))?;
    if (depth.width, depth.height) != (width, height) {
        return Err(ProjectionError::Invalid("depth.width, depth.height"));
    }
    let depth = DepthMap::new(width, height, depth.meters).map_err(|error| match error {
        crate::control::ControlError::Invalid(field) => ProjectionError::Invalid(field),
        _ => unreachable!("DepthMap::new only returns invalid input errors"),
    })?;

    let (cx, cy) = (f64::from(width - 1) / 2.0, f64::from(height - 1) / 2.0);
    let focal = f64::from(height) / (2.0 * (camera.fov_y_deg.to_radians() / 2.0).tan());
    let yaw_deg = if camera.yaw_deg == Camera::YAW[0] {
        Camera::YAW[1]
    } else {
        camera.yaw_deg
    };
    let (sin_yaw, cos_yaw) = yaw_deg.to_radians().sin_cos();
    let (sin_pitch, cos_pitch) = camera.pitch_deg.to_radians().sin_cos();
    let cos_z = cos_yaw * cos_pitch;
    let mut rough = vec![0; count * 3];
    let mut nearest = vec![f64::INFINITY; count];
    let stride = width as usize;

    for (index, meters) in depth.meters.into_iter().enumerate() {
        let z = f64::from(meters);
        let x = (index % stride) as f64 - cx;
        let y = (index / stride) as f64 - cy;
        let px = x * z / focal;
        let py = y * z / focal;
        let relative_z = z - camera.pivot_m;
        let qx = cos_yaw * px + sin_yaw * relative_z;
        // Apply pitch after yaw so positive elevation keeps the camera above the pivot (image Y points down).
        let qy = cos_pitch * py - sin_pitch * (cos_yaw * relative_z - sin_yaw * px);
        // Expand the pivot contribution so an identity rotation preserves Z even at tiny depths.
        let qz = cos_z * z + (1.0 - cos_z) * camera.pivot_m
            + sin_pitch * py - cos_pitch * sin_yaw * px + camera.distance_m;
        if qz <= 1e-6 {
            continue;
        }
        let column = (focal * qx / qz + cx).round();
        let row = (focal * qy / qz + cy).round();
        if column < 0.0 || column >= f64::from(width) || row < 0.0 || row >= f64::from(height) {
            continue;
        }
        let target = row as usize * stride + column as usize;
        if qz < nearest[target] {
            nearest[target] = qz;
            rough[target * 3..target * 3 + 3].copy_from_slice(&source.data[index * 3..index * 3 + 3]);
        }
    }

    let mut depth_min_m = f64::INFINITY;
    let mut depth_max_m = 0.0_f64;
    let mut hole_pixels = 0;
    for &z in &nearest {
        if z.is_finite() {
            depth_min_m = depth_min_m.min(z);
            depth_max_m = depth_max_m.max(z);
        } else {
            hole_pixels += 1;
        }
    }
    if hole_pixels == count {
        return Err(ProjectionError::Empty);
    }

    let mut holes = Vec::with_capacity(count);
    let mut encoded_depth = Vec::with_capacity(count);
    let range = depth_max_m - depth_min_m;
    for z in nearest {
        let occupied = z.is_finite();
        holes.push(if occupied { 0 } else { 255 });
        encoded_depth.push(if !occupied {
            0
        } else if range == 0.0 {
            1
        } else {
            1 + (((z - depth_min_m) / range) * 65_534.0).round() as u16
        });
    }

    Ok(EncodedProjection {
        rough_png: encode(DynamicImage::ImageRgb8(ImageBuffer::from_raw(width, height, rough).expect("RGB buffer dimensions")))?,
        holes_png: encode(DynamicImage::ImageLuma8(ImageBuffer::from_raw(width, height, holes).expect("mask buffer dimensions")))?,
        depth_png: encode(DynamicImage::ImageLuma16(ImageBuffer::from_raw(width, height, encoded_depth).expect("depth buffer dimensions")))?,
        depth_min_m,
        depth_max_m,
        hole_pixels,
    })
}

fn encode(image: DynamicImage) -> Result<Vec<u8>, ProjectionError> {
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, ImageFormat::Png).map_err(ProjectionError::Encode)?;
    Ok(output.into_inner())
}
