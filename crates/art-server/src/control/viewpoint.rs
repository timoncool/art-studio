use art_engine_api::Pixels;

use super::{pixel_count, ControlError, DepthMap};

#[derive(Clone, Copy, Debug)]
pub(crate) struct CameraCalibration {
    focal_px: [f64; 2],
    principal_px: [f64; 2],
}

impl CameraCalibration {
    // Both views share intrinsics; integer coordinates are pixel centers.
    pub(crate) fn new(focal_px: [f64; 2], principal_px: [f64; 2]) -> Result<Self, ControlError> {
        const PIXEL_LIMIT: f64 = 4_194_304.0;
        if !focal_px.iter().all(|focal| (1.0..=PIXEL_LIMIT).contains(focal))
            || !principal_px.iter().all(|center| (-PIXEL_LIMIT..=PIXEL_LIMIT).contains(center))
        {
            return Err(ControlError::Invalid("camera calibration"));
        }
        Ok(Self { focal_px, principal_px })
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct CameraPose {
    position_m: [f64; 3],
    yaw_pitch_roll_deg: [f64; 3],
}

impl CameraPose {
    // The camera moves in source axes (+X right, +Y down, +Z forward).
    // Its orientation maps target axes to source axes as Rz(roll) Ry(yaw) Rx(pitch).
    pub(crate) fn new(position_m: [f64; 3], yaw_pitch_roll_deg: [f64; 3]) -> Result<Self, ControlError> {
        if !position_m.iter().all(|position| (-100.0..=100.0).contains(position))
            || !yaw_pitch_roll_deg.iter().all(|angle| (-180.0..=180.0).contains(angle))
        {
            return Err(ControlError::Invalid("camera pose"));
        }
        Ok(Self { position_m, yaw_pitch_roll_deg })
    }
}

#[derive(Debug)]
pub(crate) struct ViewpointProjection {
    pub(crate) rough: Pixels,
    // Row-major target-camera Z in meters: positive finite values for hits, zero for holes.
    pub(crate) depth_meters: Vec<f64>,
    // L8: 255 for any uncovered pixel, 0 for a hit. RGB is black at holes.
    pub(crate) disocclusions: Pixels,
}

pub(crate) fn project_viewpoint(
    source: &Pixels,
    depth: &DepthMap,
    calibration: CameraCalibration,
    camera: CameraPose,
) -> Result<ViewpointProjection, ControlError> {
    let (width, height) = (source.width, source.height);
    let count = pixel_count(width, height).ok_or(ControlError::Invalid("source.width, source.height"))?;
    if source.channels != 3 || source.data.len() != count * 3 {
        return Err(ControlError::Invalid("source (RGB8)"));
    }
    if (depth.width, depth.height) != (width, height) || depth.meters.len() != count {
        return Err(ControlError::Invalid("depth.width, depth.height, depth.meters"));
    }
    // DepthMap fields are accessible to callers; verify the full positive finite f32 range before allocating.
    if depth.meters.iter().any(|&z| !z.is_finite() || z <= 0.0) {
        return Err(ControlError::Invalid("depth.meters"));
    }

    let mut rough = Pixels::filled(width, height, 3, 0);
    let mut depth_meters = vec![0.0; count];
    let mut disocclusions = Pixels::filled(width, height, 1, 255);
    let [fx, fy] = calibration.focal_px;
    let [cx, cy] = calibration.principal_px;
    let [tx, ty, tz] = camera.position_m;
    let [(sin_yaw, cos_yaw), (sin_pitch, cos_pitch), (sin_roll, cos_roll)] =
        camera.yaw_pitch_roll_deg.map(|angle| (-angle).to_radians().sin_cos());
    let stride = width as usize;

    for (index, &source_z) in depth.meters.iter().enumerate() {
        let u = (index % stride) as f64;
        let v = (index / stride) as f64;
        let source_z = f64::from(source_z);
        let x = (u - cx) / fx * source_z - tx;
        let y = (v - cy) / fy * source_z - ty;
        let z = source_z - tz;

        let rolled_x = cos_roll * x - sin_roll * y;
        let rolled_y = sin_roll * x + cos_roll * y;
        let target_x = cos_yaw * rolled_x + sin_yaw * z;
        let yawed_z = cos_yaw * z - sin_yaw * rolled_x;
        let target_y = cos_pitch * rolled_y - sin_pitch * yawed_z;
        let target_z = sin_pitch * rolled_y + cos_pitch * yawed_z;
        if !target_z.is_finite() || target_z <= 0.0 {
            continue;
        }

        let target_u = (fx * (target_x / target_z) + cx).round();
        let target_v = (fy * (target_y / target_z) + cy).round();
        if !(0.0..f64::from(width)).contains(&target_u)
            || !(0.0..f64::from(height)).contains(&target_v)
        {
            continue;
        }

        let target = target_v as usize * stride + target_u as usize;
        let visible_z = depth_meters[target];
        if visible_z != 0.0 && visible_z <= target_z {
            continue;
        }
        depth_meters[target] = target_z;
        disocclusions.data[target] = 0;
        rough.data[target * 3..target * 3 + 3].copy_from_slice(&source.data[index * 3..index * 3 + 3]);
    }

    Ok(ViewpointProjection { rough, depth_meters, disocclusions })
}
