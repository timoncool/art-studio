use image::{codecs::png::PngEncoder, ExtendedColorType, ImageEncoder, Rgb, RgbImage};

use super::{validate, Joint, Point, PoseError, PoseScene};

#[derive(Clone, Copy)]
enum Part {
    Body,
    Left,
    Right,
}

const BODY: [(Joint, Joint, Part); 20] = {
    use Joint::*;
    use Part::*;
    [
        (Nose, Neck, Body),
        (Nose, LeftEye, Left),
        (LeftEye, LeftEar, Left),
        (Nose, RightEye, Right),
        (RightEye, RightEar, Right),
        (Neck, LeftShoulder, Left),
        (LeftShoulder, LeftElbow, Left),
        (LeftElbow, LeftWrist, Left),
        (Neck, RightShoulder, Right),
        (RightShoulder, RightElbow, Right),
        (RightElbow, RightWrist, Right),
        (Neck, Pelvis, Body),
        (Neck, LeftHip, Left),
        (Neck, RightHip, Right),
        (Pelvis, LeftHip, Left),
        (Pelvis, RightHip, Right),
        (LeftHip, LeftKnee, Left),
        (LeftKnee, LeftAnkle, Left),
        (RightHip, RightKnee, Right),
        (RightKnee, RightAnkle, Right),
    ]
};

fn part(joint: Joint) -> Part {
    use Joint::*;
    match joint {
        Nose | Neck | Pelvis => Part::Body,
        LeftShoulder | LeftElbow | LeftWrist | LeftHip | LeftKnee | LeftAnkle | LeftEye | LeftEar => Part::Left,
        RightShoulder | RightElbow | RightWrist | RightHip | RightKnee | RightAnkle | RightEye | RightEar => Part::Right,
    }
}

const PALETTES: [[[u8; 3]; 3]; 4] = [
    [[255, 225, 85], [70, 235, 145], [255, 100, 75]],
    [[230, 150, 255], [95, 205, 255], [255, 115, 175]],
    [[255, 165, 65], [180, 235, 70], [220, 115, 255]],
    [[215, 235, 255], [85, 245, 225], [255, 200, 145]],
];

pub(crate) fn render_png(scene: &PoseScene) -> Result<Vec<u8>, PoseError> {
    validate(scene)?;
    let mut image = RgbImage::new(scene.width, scene.height);
    let project = |point: Point| [
        point.x * f64::from(scene.width),
        point.y * f64::from(scene.height),
    ];
    for (person, palette) in scene.people.iter().zip(PALETTES) {
        let color = |part| Rgb(palette[part as usize]);
        let point = |joint| person.joints.get(&joint).copied().filter(|point| point.visible());
        for (start, end, part) in BODY {
            if let (Some(start), Some(end)) = (point(start), point(end)) {
                segment(&mut image, project(start), project(end), color(part));
            }
        }
        for (hand, part) in [(&person.left_hand, Part::Left), (&person.right_hand, Part::Right)] {
            let Some(hand) = hand else { continue };
            let color = color(part);
            for finger in hand[1..].as_chunks::<4>().0 {
                let chain = std::iter::once(hand[0]).chain(finger.iter().copied());
                let mut previous = None;
                for current in chain.map(|point| point.filter(|point| point.visible())) {
                    if let (Some(start), Some(end)) = (previous, current) {
                        segment(&mut image, project(start), project(end), color);
                    }
                    previous = current;
                }
            }
            for &point in hand.iter().flatten().filter(|point| point.visible()) {
                dot(&mut image, project(point), color);
            }
        }
        for (&joint, &point) in person.joints.iter().filter(|(_, point)| point.visible()) {
            dot(&mut image, project(point), color(part(joint)));
        }
    }
    let mut bytes = Vec::new();
    PngEncoder::new(&mut bytes)
        .write_image(image.as_raw(), scene.width, scene.height, ExtendedColorType::Rgb8)
        .map_err(|_| PoseError::RenderFailed)?;
    Ok(bytes)
}

fn dot(image: &mut RgbImage, [x, y]: [f64; 2], color: Rgb<u8>) {
    let width = f64::from(image.width());
    let height = f64::from(image.height());
    let (x, y) = if (0.0..=width).contains(&x) && (0.0..=height).contains(&y) {
        (x.round().min(width - 1.0), y.round().min(height - 1.0))
    } else {
        (x.round(), y.round())
    };
    let (x, y) = (x as i32, y as i32);
    for (dx, dy) in [(0, 0), (0, -1), (0, 1), (-1, 0), (1, 0)] {
        if let Some(pixel) = image.get_pixel_mut_checked((x + dx) as u32, (y + dy) as u32) {
            *pixel = color;
        }
    }
}

fn segment(image: &mut RgbImage, start: [f64; 2], end: [f64; 2], color: Rgb<u8>) {
    let delta = [end[0] - start[0], end[1] - start[1]];
    let mut enter: f64 = 0.0;
    let mut leave: f64 = 1.0;
    // The clip rectangle includes the one-pixel brush radius and rounding at the edges.
    for (axis, size) in [image.width(), image.height()].into_iter().enumerate() {
        let bounds = [-1.5, f64::from(size) + 0.5];
        if delta[axis] == 0.0 {
            if start[axis] < bounds[0] || start[axis] > bounds[1] {
                return;
            }
            continue;
        }
        let first = (bounds[0] - start[axis]) / delta[axis];
        let last = (bounds[1] - start[axis]) / delta[axis];
        enter = enter.max(first.min(last));
        leave = leave.min(first.max(last));
    }
    if enter > leave {
        return;
    }
    let span = (leave - enter) * delta[0].abs().max(delta[1].abs());
    let steps = (span.ceil() as u32).max(1);
    for step in 0..=steps {
        let t = enter + (leave - enter) * f64::from(step) / f64::from(steps);
        dot(image, [start[0] + t * delta[0], start[1] + t * delta[1]], color);
    }
}
