#![allow(dead_code, reason = "the frame renderer is not wired yet")]

use std::{borrow::Cow, fmt, ops::RangeInclusive};

use image::{ImageBuffer, Luma, Rgb, RgbImage};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CameraMode {
    TwoD,
    Depth3d,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct CameraPose {
    // At the far depth plane, one unit of lateral translation shifts the image one pixel.
    pub(crate) translation: [f64; 3],
    pub(crate) rotation_degrees: [f64; 3],
    pub(crate) angle_degrees: f64,
    pub(crate) zoom: f64,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum ColourMode {
    Unchanged,
    MatchReference,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ZoomMode {
    PerFrame,
    // Exact keys reseed the sequence; other frames after frame zero use the previous result
    // instead of crossfading the keys. The pose is a per-step transform in this mode.
    Sequential,
}

#[derive(Clone, Copy)]
pub(crate) struct ReferenceKey<'a> {
    pub(crate) frame: u32,
    pub(crate) image: &'a RgbImage,
}

#[derive(Clone, Copy)]
pub(crate) struct FrameInputs<'a> {
    pub(crate) frame: u32,
    pub(crate) frame_count: u32,
    pub(crate) current: &'a RgbImage,
    pub(crate) previous: Option<(u32, &'a RgbImage)>,
    pub(crate) references: &'a [ReferenceKey<'a>],
    // Registered to the selected source; high samples are near, as in the vision depth PNG.
    pub(crate) depth: Option<&'a ImageBuffer<Luma<u16>, Vec<u16>>>,
    pub(crate) camera: CameraMode,
    pub(crate) pose: CameraPose,
    pub(crate) colour: ColourMode,
    pub(crate) zoom: ZoomMode,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum MotionError {
    FrameOutOfRange,
    EmptyFrame,
    InvalidPose,
    ThreeDimensionalPoseInTwoD,
    MissingDepth,
    UnexpectedDepth,
    DepthGeometry,
    MissingPrevious,
    InvalidPrevious,
    InvalidReferenceKey(u32),
    ReferenceGeometry(u32),
    MissingColourReference,
}

impl fmt::Display for MotionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::InvalidReferenceKey(frame) => {
                return write!(formatter, "reference key {frame} is out of range or not strictly ordered");
            }
            Self::ReferenceGeometry(frame) => {
                return write!(formatter, "reference key {frame} does not match the frame geometry");
            }
            Self::FrameOutOfRange => "frame is outside the animation",
            Self::EmptyFrame => "frame dimensions must be positive",
            Self::InvalidPose => "camera pose must be finite with a positive zoom",
            Self::ThreeDimensionalPoseInTwoD => "2D camera cannot apply a 3D pose",
            Self::MissingDepth => "3D camera requires registered depth",
            Self::UnexpectedDepth => "2D camera does not use depth",
            Self::DepthGeometry => "depth dimensions do not match the frame",
            Self::MissingPrevious => "sequential zoom requires the previous prepared frame",
            Self::InvalidPrevious => "previous frame has the wrong index or dimensions",
            Self::MissingColourReference => "colour matching requires a reference key",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for MotionError {}

pub(crate) fn prepare_frame(inputs: FrameInputs<'_>) -> Result<RgbImage, MotionError> {
    let FrameInputs {
        frame,
        frame_count,
        current,
        previous,
        references,
        depth,
        camera,
        pose,
        colour,
        zoom,
    } = inputs;
    let size = current.dimensions();
    if frame >= frame_count {
        return Err(MotionError::FrameOutOfRange);
    }
    if size.0 == 0 || size.1 == 0 {
        return Err(MotionError::EmptyFrame);
    }
    if !pose
        .translation
        .into_iter()
        .chain(pose.rotation_degrees)
        .chain([pose.angle_degrees, pose.zoom])
        .all(f64::is_finite)
        || pose.zoom <= 0.0
    {
        return Err(MotionError::InvalidPose);
    }
    let depth = match camera {
        CameraMode::Depth3d => {
            let map = depth.ok_or(MotionError::MissingDepth)?;
            if map.dimensions() != size {
                return Err(MotionError::DepthGeometry);
            }
            Some(map)
        }
        CameraMode::TwoD => {
            if depth.is_some() {
                return Err(MotionError::UnexpectedDepth);
            }
            if pose.translation[2] != 0.0 || pose.rotation_degrees != [0.0; 3] {
                return Err(MotionError::ThreeDimensionalPoseInTwoD);
            }
            None
        }
    };
    if previous.is_some_and(|(index, image)| {
        index.checked_add(1) != Some(frame) || image.dimensions() != size
    }) {
        return Err(MotionError::InvalidPrevious);
    }
    let mut last_index = None;
    for key in references {
        if key.frame >= frame_count || last_index.is_some_and(|last| key.frame <= last) {
            return Err(MotionError::InvalidReferenceKey(key.frame));
        }
        if key.image.dimensions() != size {
            return Err(MotionError::ReferenceGeometry(key.frame));
        }
        last_index = Some(key.frame);
    }

    let after = references.partition_point(|key| key.frame <= frame);
    let left = references[..after].last();
    let right = references.get(after);
    let (mut source, already_reference) = match (left, right) {
        (Some(key), _) if key.frame == frame => (Cow::Borrowed(key.image), true),
        _ if zoom == ZoomMode::Sequential && frame != 0 => {
            let (_, image) = previous.ok_or(MotionError::MissingPrevious)?;
            (Cow::Borrowed(image), false)
        }
        (Some(left), Some(right)) => {
            let weight = f64::from(frame - left.frame) / f64::from(right.frame - left.frame);
            let image = RgbImage::from_fn(size.0, size.1, |x, y| {
                blend(*left.image.get_pixel(x, y), *right.image.get_pixel(x, y), weight)
            });
            (Cow::Owned(image), true)
        }
        _ => (Cow::Borrowed(current), false),
    };
    if matches!(colour, ColourMode::MatchReference) && !already_reference {
        let reference = left.or(right).ok_or(MotionError::MissingColourReference)?;
        match_colour(source.to_mut(), reference.image);
    }

    Ok(match depth {
        Some(map) => reproject(&source, map, pose),
        None => warp_2d(&source, pose),
    })
}

fn blend(left: Rgb<u8>, right: Rgb<u8>, weight: f64) -> Rgb<u8> {
    Rgb(std::array::from_fn(|channel| {
        let start = f64::from(left[channel]);
        let mixed = start + (f64::from(right[channel]) - start) * weight;
        mixed.round() as u8
    }))
}

fn match_colour(source: &mut RgbImage, reference: &RgbImage) {
    // The images have equal geometry, so the mean offset is the mean of pixel differences.
    let mut offsets = [0.0; 3];
    for (pixel, target) in source.pixels().zip(reference.pixels()) {
        for channel in 0..3 {
            offsets[channel] += f64::from(target[channel]) - f64::from(pixel[channel]);
        }
    }
    let count = f64::from(source.width()) * f64::from(source.height());
    let offsets = offsets.map(|sum| sum / count);
    for pixel in source.pixels_mut() {
        for channel in 0..3 {
            pixel[channel] = (f64::from(pixel[channel]) + offsets[channel]).round() as u8;
        }
    }
}

fn warp_2d(source: &RgbImage, pose: CameraPose) -> RgbImage {
    let (width, height) = source.dimensions();
    let [center_x, center_y] = [width, height].map(|size| f64::from(size - 1) * 0.5);
    let (sin, cos) = (pose.angle_degrees % 360.0).to_radians().sin_cos();
    let [tx, ty, _] = pose.translation;
    RgbImage::from_fn(width, height, |x, y| {
        let dx = f64::from(x) - center_x - tx;
        let dy = f64::from(y) - center_y - ty;
        let sx = center_x + (cos * dx + sin * dy) / pose.zoom;
        let sy = center_y + (-sin * dx + cos * dy) / pose.zoom;
        // Allow rounding at exact borders after rotation.
        let max_x = f64::from(width - 1);
        let max_y = f64::from(height - 1);
        if !(-1e-9..=max_x + 1e-9).contains(&sx) || !(-1e-9..=max_y + 1e-9).contains(&sy) {
            return Rgb([0; 3]);
        }
        let sx = sx.clamp(0.0, max_x);
        let sy = sy.clamp(0.0, max_y);
        let left = sx.floor() as u32;
        let top = sy.floor() as u32;
        let right = (left + 1).min(width - 1);
        let bottom = (top + 1).min(height - 1);
        let horizontal = sx - f64::from(left);
        let vertical = sy - f64::from(top);
        let top_left = source.get_pixel(left, top);
        let top_right = source.get_pixel(right, top);
        let bottom_left = source.get_pixel(left, bottom);
        let bottom_right = source.get_pixel(right, bottom);
        Rgb(std::array::from_fn(|channel| {
            let upper = f64::from(top_left[channel]) * (1.0 - horizontal)
                + f64::from(top_right[channel]) * horizontal;
            let lower = f64::from(bottom_left[channel]) * (1.0 - horizontal)
                + f64::from(bottom_right[channel]) * horizontal;
            (upper * (1.0 - vertical) + lower * vertical).round() as u8
        }))
    })
}

const NEAR_Z: f64 = 1e-9;

fn reproject(
    source: &RgbImage,
    depth: &ImageBuffer<Luma<u16>, Vec<u16>>,
    pose: CameraPose,
) -> RgbImage {
    let (width, height) = source.dimensions();
    let [center_x, center_y] = [width, height].map(|size| f64::from(size - 1) * 0.5);
    let focal = f64::from(width.max(height));
    let [rx, ry, rz] = pose.rotation_degrees.map(|angle| angle % 360.0);
    let (sin_x, cos_x) = rx.to_radians().sin_cos();
    let (sin_y, cos_y) = ry.to_radians().sin_cos();
    let (sin_z, cos_z) = (rz + pose.angle_degrees % 360.0).to_radians().sin_cos();
    let [tx, ty, tz] = pose.translation;
    let rotate = |[x, y, z]: [f64; 3]| {
        let (y, z) = (cos_x * y - sin_x * z, sin_x * y + cos_x * z);
        let (x, z) = (cos_y * x + sin_y * z, -sin_y * x + cos_y * z);
        [cos_z * x - sin_z * y, sin_z * x + cos_z * y, z]
    };
    let source_axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(rotate);
    let to_source = |[x, y, z]: [f64; 3]| {
        source_axes.map(|axis| axis[0] * x + axis[1] * y + axis[2] * z)
    };
    let [origin_x, origin_y, origin_z] = to_source([-tx, -ty, -tz]);
    let mut output = RgbImage::new(width, height);
    let mut z_buffer = vec![f64::INFINITY; depth.as_raw().len()];
    for (x, y, pixel) in source.enumerate_pixels() {
        // Near and far are focal/2 and focal: lateral motion at the near plane is twice as large.
        let proximity = f64::from(depth.get_pixel(x, y)[0]) / f64::from(u16::MAX);
        let distance = focal / (1.0 + proximity);
        let scale = (distance / focal) * pose.zoom;
        let x_bounds = f64::from(x) - 0.5..f64::from(x) + 0.5;
        let y_bounds = f64::from(y) - 0.5..f64::from(y) + 0.5;
        // Each depth sample represents the whole pixel at its own depth; connecting samples
        // at different depths would obscure disocclusions.
        let corners = [
            (x_bounds.start, y_bounds.start),
            (x_bounds.end, y_bounds.start),
            (x_bounds.end, y_bounds.end),
            (x_bounds.start, y_bounds.end),
        ].map(|(sx, sy)| {
            let [px, py, pz] = rotate([(sx - center_x) * scale, (sy - center_y) * scale, distance]);
            [px + tx, py + ty, pz + tz]
        });
        let Some([target_columns, target_rows]) =
            clipped_pixel_bounds(corners, [center_x, center_y], focal)
        else {
            continue;
        };

        for target_y in target_rows {
            for target_x in target_columns.clone() {
                let [ray_x, ray_y, ray_z] = to_source([
                    (f64::from(target_x) - center_x) / focal,
                    (f64::from(target_y) - center_y) / focal,
                    1.0,
                ]);
                // The target ray has camera-space Z = 1, so its intersection parameter is Z.
                let z = (distance - origin_z) / ray_z;
                let index = target_y as usize * width as usize + target_x as usize;
                if !z.is_finite() || z < NEAR_Z || z >= z_buffer[index] {
                    continue;
                }
                let sx = center_x + (origin_x + z * ray_x) / scale;
                let sy = center_y + (origin_y + z * ray_y) / scale;
                if x_bounds.contains(&sx) && y_bounds.contains(&sy) {
                    output.put_pixel(target_x, target_y, *pixel);
                    z_buffer[index] = z;
                }
            }
        }
    }
    output
}

fn clipped_pixel_bounds(
    corners: [[f64; 3]; 4],
    center: [f64; 2],
    focal: f64,
) -> Option<[RangeInclusive<u32>; 2]> {
    let [horizontal, vertical] = center.map(|coordinate| (coordinate + 0.5) / focal);
    // Clip in camera space: the frame edges run through the camera origin.
    let planes = [
        [-1.0, 0.0, horizontal, 0.0],
        [1.0, 0.0, horizontal, 0.0],
        [0.0, -1.0, vertical, 0.0],
        [0.0, 1.0, vertical, 0.0],
        [0.0, 0.0, 1.0, -NEAR_Z],
    ];
    let mut polygon = corners.as_slice();
    let mut clipped = Vec::new();
    let mut scratch = Vec::new();
    for [a, b, c, d] in planes {
        let signed_distance = |[x, y, z]: [f64; 3]| a * x + b * y + c * z + d;
        if polygon.iter().all(|&point| signed_distance(point) >= 0.0) {
            continue;
        }

        scratch.clear();
        let mut previous = polygon[polygon.len() - 1];
        let mut previous_distance = signed_distance(previous);
        for &point in polygon {
            let distance = signed_distance(point);
            let previous_inside = previous_distance >= 0.0;
            let inside = distance >= 0.0;
            if previous_inside != inside {
                let span = previous_distance - distance;
                let previous_weight = -distance / span;
                let weight = previous_distance / span;
                scratch.push(std::array::from_fn(|axis| {
                    previous[axis] * previous_weight + point[axis] * weight
                }));
            }
            if inside {
                scratch.push(point);
            }
            previous = point;
            previous_distance = distance;
        }
        if scratch.is_empty() {
            return None;
        }
        std::mem::swap(&mut clipped, &mut scratch);
        polygon = clipped.as_slice();
    }

    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for &[x, y, z] in polygon {
        // An intersection on the near plane can round slightly below it.
        let z = z.max(NEAR_Z);
        let projected = [center[0] + x / z * focal, center[1] + y / z * focal];
        if !projected.into_iter().all(f64::is_finite) {
            return None;
        }
        for axis in 0..2 {
            min[axis] = min[axis].min(projected[axis]);
            max[axis] = max[axis].max(projected[axis]);
        }
    }
    for axis in 0..2 {
        min[axis] = (min[axis] - 1e-9).ceil().max(0.0);
        max[axis] = (max[axis] + 1e-9).floor().min(2.0 * center[axis]);
        if min[axis] > max[axis] {
            return None;
        }
    }
    Some(std::array::from_fn(|axis| min[axis] as u32..=max[axis] as u32))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame_inputs(current: &RgbImage) -> FrameInputs<'_> {
        FrameInputs {
            frame: 0,
            frame_count: 6,
            current,
            previous: None,
            references: &[],
            depth: None,
            camera: CameraMode::TwoD,
            pose: CameraPose {
                translation: [0.0; 3],
                rotation_degrees: [0.0; 3],
                angle_degrees: 0.0,
                zoom: 1.0,
            },
            colour: ColourMode::Unchanged,
            zoom: ZoomMode::PerFrame,
        }
    }

    #[test]
    fn planar_camera_rotates_around_the_frame_center_then_translates() {
        let mut source = RgbImage::new(5, 5);
        let marker = Rgb([200, 0, 0]);
        source.put_pixel(3, 2, marker);
        let mut inputs = frame_inputs(&source);
        inputs.pose.angle_degrees = 90.0;
        inputs.pose.translation[0] = 1.0;
        let result = prepare_frame(inputs).unwrap();
        let mut expected = RgbImage::new(5, 5);
        expected.put_pixel(3, 3, marker);
        assert_eq!(result, expected);
    }

    #[test]
    fn reference_keys_switch_exactly_and_neighbours_crossfade_before_warp() {
        let source = RgbImage::new(3, 1);
        let first = RgbImage::from_pixel(3, 1, Rgb([60, 0, 0]));
        let second = RgbImage::from_pixel(3, 1, Rgb([0, 120, 0]));
        let third = RgbImage::from_pixel(3, 1, Rgb([0, 0, 180]));
        let references = [
            ReferenceKey { frame: 0, image: &first },
            ReferenceKey { frame: 2, image: &second },
            ReferenceKey { frame: 4, image: &third },
        ];
        let mut inputs = frame_inputs(&source);
        inputs.references = &references;
        inputs.pose.translation[0] = 1.0;
        for (frame, expected) in [
            [60, 0, 0],
            [30, 60, 0],
            [0, 120, 0],
            [0, 60, 90],
            [0, 0, 180],
            [0, 0, 0],
        ].into_iter().enumerate() {
            inputs.frame = frame as u32;
            let result = prepare_frame(inputs).unwrap();
            assert_eq!(result.as_raw().as_slice(), [[0; 3], expected, expected].as_flattened());
        }
    }

    #[test]
    fn depth_camera_reprojects_flat_and_stepped_depth_with_occlusion() {
        let mut source = RgbImage::new(9, 1);
        let far = Rgb([0, 100, 0]);
        let near = Rgb([200, 0, 0]);
        source.put_pixel(1, 0, far);
        source.put_pixel(4, 0, near);
        source.put_pixel(5, 0, far);
        let flat = ImageBuffer::new(9, 1);
        let mut stepped = flat.clone();
        stepped.put_pixel(4, 0, Luma([u16::MAX]));

        let mut inputs = frame_inputs(&source);
        inputs.camera = CameraMode::Depth3d;
        inputs.depth = Some(&flat);
        inputs.pose.translation[0] = 1.0;
        let flat_frame = prepare_frame(inputs).unwrap();
        let mut expected = RgbImage::new(9, 1);
        expected.put_pixel(2, 0, far);
        expected.put_pixel(5, 0, near);
        expected.put_pixel(6, 0, far);
        assert_eq!(flat_frame, expected);

        inputs.depth = Some(&stepped);
        let stepped_frame = prepare_frame(inputs).unwrap();
        expected.put_pixel(5, 0, Rgb([0; 3]));
        expected.put_pixel(6, 0, near);
        assert_eq!(stepped_frame, expected);
    }

    #[test]
    fn depth_camera_doubles_a_flat_plane_without_gaps_in_its_coverage() {
        let colour = Rgb([60, 120, 180]);
        let source = RgbImage::from_pixel(7, 5, colour);
        let depth = ImageBuffer::new(7, 5);
        let mut inputs = frame_inputs(&source);
        inputs.camera = CameraMode::Depth3d;
        inputs.depth = Some(&depth);
        inputs.pose.zoom = 2.0;
        assert_eq!(prepare_frame(inputs).unwrap(), source);

        inputs.pose.translation[0] = 6.0;
        let expected = RgbImage::from_fn(7, 5, |x, _| {
            if x < 2 { Rgb([0; 3]) } else { colour }
        });
        assert_eq!(prepare_frame(inputs).unwrap(), expected);
    }

    #[test]
    fn depth_camera_rejects_offscreen_camera_plane_crossings_at_4k() {
        let (width, height) = (4095, 2161);
        let center = [f64::from(width - 1) * 0.5, f64::from(height - 1) * 0.5];
        let focal = f64::from(width);
        for row in 0..height {
            let y = f64::from(row) - center[1];
            // With far depth and a 90-degree Y turn, the middle column spans Z = +/- 0.5.
            let corners = [
                [focal, y - 0.5, 0.5],
                [focal, y - 0.5, -0.5],
                [focal, y + 0.5, -0.5],
                [focal, y + 0.5, 0.5],
            ];
            assert_eq!(clipped_pixel_bounds(corners, center, focal), None, "row {row}");
        }
    }

    #[test]
    fn depth_camera_draws_the_visible_part_of_a_camera_plane_crossing() {
        let marker = Rgb([60, 120, 180]);
        let mut source = RgbImage::new(9, 3);
        source.put_pixel(4, 1, marker);
        let depth = ImageBuffer::new(9, 3);
        let mut inputs = frame_inputs(&source);
        inputs.camera = CameraMode::Depth3d;
        inputs.depth = Some(&depth);
        inputs.pose.rotation_degrees[1] = 90.0;
        inputs.pose.translation[0] = -8.875;

        let expected = RgbImage::from_fn(9, 3, |x, _| {
            if x >= 7 { marker } else { Rgb([0; 3]) }
        });
        assert_eq!(prepare_frame(inputs).unwrap(), expected);
    }

    #[test]
    fn colour_matching_shifts_rgb_means_without_recolouring_uncovered_pixels() {
        let source = RgbImage::from_fn(2, 1, |x, _| {
            if x == 0 { Rgb([40, 80, 120]) } else { Rgb([60, 100, 140]) }
        });
        let reference = RgbImage::from_pixel(2, 1, Rgb([100, 60, 150]));
        let keys = [ReferenceKey { frame: 0, image: &reference }];
        let mut inputs = frame_inputs(&source);
        inputs.frame = 1;
        inputs.references = &keys;
        inputs.pose.translation[0] = 1.0;
        let unchanged = prepare_frame(inputs).unwrap();
        assert_eq!(unchanged.as_raw().as_slice(), &[0, 0, 0, 40, 80, 120]);

        inputs.colour = ColourMode::MatchReference;
        let matched = prepare_frame(inputs).unwrap();
        assert_eq!(matched.as_raw().as_slice(), &[0, 0, 0, 90, 50, 140]);
    }

    #[test]
    fn sequential_zoom_accumulates_and_an_exact_key_reseeds_it() {
        let marker = Rgb([200, 0, 0]);
        let mut source = RgbImage::new(9, 1);
        source.put_pixel(5, 0, marker);
        let mut reference = RgbImage::new(9, 1);
        reference.put_pixel(3, 0, marker);
        let references = [ReferenceKey { frame: 3, image: &reference }];
        let mut inputs = frame_inputs(&source);
        inputs.references = &references;
        inputs.zoom = ZoomMode::Sequential;
        let start = prepare_frame(inputs).unwrap();
        inputs.frame = 1;
        inputs.pose.zoom = 2.0;
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::MissingPrevious);
        inputs.previous = Some((0, &start));
        let first = prepare_frame(inputs).unwrap();
        assert_eq!(*first.get_pixel(6, 0), marker);
        assert_eq!(*first.get_pixel(8, 0), Rgb([0; 3]));

        inputs.frame = 2;
        inputs.previous = Some((1, &first));
        let second = prepare_frame(inputs).unwrap();
        assert_eq!(*second.get_pixel(8, 0), marker);

        inputs.frame = 3;
        inputs.previous = Some((2, &second));
        let reset = prepare_frame(inputs).unwrap();
        assert_eq!(*reset.get_pixel(2, 0), marker);
        assert_eq!(*reset.get_pixel(8, 0), Rgb([0; 3]));
    }

    #[test]
    fn refuses_missing_depth_bad_geometry_and_invalid_key_indices() {
        let source = RgbImage::new(5, 3);
        let wrong_size = RgbImage::new(5, 2);
        let wrong_depth = ImageBuffer::new(5, 2);
        let mut inputs = frame_inputs(&source);
        inputs.camera = CameraMode::Depth3d;
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::MissingDepth);
        inputs.depth = Some(&wrong_depth);
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::DepthGeometry);

        inputs = frame_inputs(&source);
        let bad_geometry = [ReferenceKey { frame: 1, image: &wrong_size }];
        inputs.references = &bad_geometry;
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::ReferenceGeometry(1));
        let duplicate = [ReferenceKey { frame: 1, image: &source }; 2];
        inputs.references = &duplicate;
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::InvalidReferenceKey(1));
        let out_of_range = [ReferenceKey { frame: inputs.frame_count, image: &source }];
        inputs.references = &out_of_range;
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::InvalidReferenceKey(6));

        inputs = frame_inputs(&source);
        inputs.frame = 2;
        inputs.previous = Some((0, &source));
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::InvalidPrevious);
        inputs.previous = None;
        inputs.colour = ColourMode::MatchReference;
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::MissingColourReference);
        inputs.pose.zoom = f64::NAN;
        assert_eq!(prepare_frame(inputs).unwrap_err(), MotionError::InvalidPose);
    }
}
