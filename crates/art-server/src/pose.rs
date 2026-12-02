mod formats;
mod render;
#[cfg(test)]
mod tests;

use std::{collections::BTreeMap, fmt};

use serde::{
    de::{Error, MapAccess, Visitor},
    Deserialize, Deserializer, Serialize,
};

pub(crate) use formats::{export, import};
pub(crate) use render::render_png;

pub(crate) const MAX_DIMENSION: u32 = 2048;
pub(crate) const MAX_PEOPLE: usize = 4;
const COORDINATE_LIMIT: f64 = 8.0;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PoseScene {
    pub width: u32,
    pub height: u32,
    pub people: Vec<Skeleton>,
}

type Hand = [Option<Point>; 21];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Skeleton {
    #[serde(deserialize_with = "unique_joints")]
    pub joints: BTreeMap<Joint, Point>,
    pub left_hand: Option<Hand>,
    pub right_hand: Option<Hand>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Point {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub confidence: f64,
}

impl Point {
    fn valid(self) -> bool {
        [self.x, self.y, self.z]
            .into_iter()
            .all(|value| (-COORDINATE_LIMIT..=COORDINATE_LIMIT).contains(&value))
            && (0.0..=1.0).contains(&self.confidence)
    }

    fn visible(self) -> bool {
        self.confidence > 0.0
    }

    fn midpoint(self, other: Self) -> Self {
        Self {
            x: (self.x + other.x) / 2.0,
            y: (self.y + other.y) / 2.0,
            z: (self.z + other.z) / 2.0,
            confidence: self.confidence.min(other.confidence),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Joint {
    Nose,
    Neck,
    RightShoulder,
    RightElbow,
    RightWrist,
    LeftShoulder,
    LeftElbow,
    LeftWrist,
    RightHip,
    RightKnee,
    RightAnkle,
    LeftHip,
    LeftKnee,
    LeftAnkle,
    RightEye,
    LeftEye,
    RightEar,
    LeftEar,
    Pelvis,
}

const COCO: [Joint; 18] = {
    use Joint::*;
    [
        Nose, Neck, RightShoulder, RightElbow, RightWrist, LeftShoulder, LeftElbow,
        LeftWrist, RightHip, RightKnee, RightAnkle, LeftHip, LeftKnee, LeftAnkle,
        RightEye, LeftEye, RightEar, LeftEar,
    ]
};

fn unique_joints<'de, D: Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<Joint, Point>, D::Error> {
    struct Joints;

    impl<'de> Visitor<'de> for Joints {
        type Value = BTreeMap<Joint, Point>;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("an object with unique body joints")
        }

        fn visit_map<M: MapAccess<'de>>(self, mut entries: M) -> Result<Self::Value, M::Error> {
            let mut joints = BTreeMap::new();
            while let Some((joint, point)) = entries.next_entry()? {
                if joints.insert(joint, point).is_some() {
                    return Err(M::Error::custom("duplicate body joint"));
                }
            }
            Ok(joints)
        }
    }

    deserializer.deserialize_map(Joints)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Format {
    Openpose,
    Vrm,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PoseError {
    Invalid,
    Unsupported,
    UnsupportedKeypointScale,
    UnsupportedFingerChain,
    Missing,
    RenderFailed,
}

fn validate_dimensions(width: u32, height: u32) -> Result<(), PoseError> {
    if (1..=MAX_DIMENSION).contains(&width) && (1..=MAX_DIMENSION).contains(&height) {
        Ok(())
    } else {
        Err(PoseError::Invalid)
    }
}

pub(crate) fn validate(scene: &PoseScene) -> Result<(), PoseError> {
    validate_dimensions(scene.width, scene.height)?;
    if !(1..=MAX_PEOPLE).contains(&scene.people.len()) {
        return Err(PoseError::Invalid);
    }
    for person in &scene.people {
        if !person.joints.values().any(|point| point.visible())
            || !person.joints.values().chain(
                [&person.left_hand, &person.right_hand]
                    .into_iter()
                    .flatten()
                    .flatten()
                    .flatten(),
            ).all(|point| point.valid())
        {
            return Err(PoseError::Invalid);
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(crate) enum Preset {
    Standing,
    TPose,
    Walking,
    Seated,
}

impl Preset {
    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::Standing => "standing",
            Self::TPose => "t_pose",
            Self::Walking => "walking",
            Self::Seated => "seated",
        }
    }
}

pub(crate) fn presets() -> [Preset; 4] {
    [Preset::Standing, Preset::TPose, Preset::Walking, Preset::Seated]
}

pub(crate) fn preset(id: &str) -> Result<PoseScene, PoseError> {
    let preset = presets().into_iter().find(|preset| preset.id() == id).ok_or(PoseError::Missing)?;
    let limbs = match preset {
        Preset::Standing => [
            (0.39, 0.31, 0.0), (0.36, 0.44, 0.0), (0.34, 0.57, 0.0),
            (0.61, 0.31, 0.0), (0.64, 0.44, 0.0), (0.66, 0.57, 0.0),
            (0.44, 0.54, 0.0), (0.43, 0.71, 0.0), (0.42, 0.89, 0.0),
            (0.56, 0.54, 0.0), (0.57, 0.71, 0.0), (0.58, 0.89, 0.0),
        ],
        Preset::TPose => [
            (0.39, 0.31, 0.0), (0.26, 0.31, 0.0), (0.13, 0.31, 0.0),
            (0.61, 0.31, 0.0), (0.74, 0.31, 0.0), (0.87, 0.31, 0.0),
            (0.44, 0.54, 0.0), (0.43, 0.71, 0.0), (0.42, 0.89, 0.0),
            (0.56, 0.54, 0.0), (0.57, 0.71, 0.0), (0.58, 0.89, 0.0),
        ],
        Preset::Walking => [
            (0.40, 0.31, 0.04), (0.43, 0.42, 0.16), (0.51, 0.40, 0.28),
            (0.60, 0.31, -0.04), (0.65, 0.44, -0.14), (0.60, 0.55, -0.16),
            (0.44, 0.54, -0.04), (0.38, 0.70, -0.15), (0.31, 0.83, -0.26),
            (0.56, 0.54, 0.04), (0.66, 0.68, 0.22), (0.73, 0.84, 0.30),
        ],
        Preset::Seated => [
            (0.39, 0.31, 0.0), (0.34, 0.44, 0.0), (0.37, 0.52, 0.21),
            (0.61, 0.31, 0.0), (0.66, 0.44, 0.0), (0.63, 0.52, 0.21),
            (0.44, 0.54, 0.0), (0.37, 0.58, 0.31), (0.36, 0.76, 0.32),
            (0.56, 0.54, 0.0), (0.63, 0.58, 0.31), (0.64, 0.76, 0.32),
        ],
    };
    use Joint::*;
    let head = [
        (Nose, (0.50, 0.20, 0.06)),
        (Neck, (0.50, 0.29, 0.0)),
        (RightEye, (0.48, 0.18, 0.05)),
        (LeftEye, (0.52, 0.18, 0.05)),
        (RightEar, (0.45, 0.20, 0.0)),
        (LeftEar, (0.55, 0.20, 0.0)),
    ];
    let mut joints: BTreeMap<_, _> = head
        .into_iter()
        .chain(COCO[2..14].iter().copied().zip(limbs))
        .map(|(joint, (x, y, z))| (joint, Point { x, y, z, confidence: 1.0 }))
        .collect();
    joints.insert(Pelvis, joints[&LeftHip].midpoint(joints[&RightHip]));
    Ok(PoseScene {
        width: 512,
        height: 512,
        people: vec![Skeleton { joints, left_hand: None, right_hand: None }],
    })
}
