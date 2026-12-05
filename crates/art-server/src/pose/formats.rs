use std::collections::{btree_map::Entry, BTreeMap};

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::{
    validate, validate_dimensions, Format, Hand, Joint, Point, PoseError, PoseScene, Skeleton,
    COCO, COORDINATE_LIMIT, MAX_PEOPLE,
};

pub(crate) fn import(
    format: Format,
    document: Value,
    width: u32,
    height: u32,
    keypoint_scale: Option<u8>,
) -> Result<PoseScene, PoseError> {
    validate_dimensions(width, height)?;
    let people = match (format, keypoint_scale) {
        (Format::Openpose, scale) => {
            let scale = match scale {
                None | Some(0..=2) => OpenposeScale::Pixels(f64::from(width), f64::from(height)),
                Some(3) => OpenposeScale::ZeroToOne,
                Some(4) => OpenposeScale::MinusOneToOne,
                Some(_) => return Err(PoseError::UnsupportedKeypointScale),
            };
            import_openpose(&document, scale)?
        }
        (Format::Vrm, None) => vec![import_vrm(&document, VrmProjection::new(width, height))?],
        (Format::Vrm, Some(_)) => return Err(PoseError::UnsupportedKeypointScale),
    };
    let scene = PoseScene { width, height, people };
    validate(&scene)?;
    Ok(scene)
}

pub(crate) fn export(format: Format, scene: &PoseScene) -> Result<Value, PoseError> {
    validate(scene)?;
    match format {
        Format::Openpose => {
            if scene.people.iter().any(|person| {
                !COCO.iter().any(|joint| person.joints.get(joint).is_some_and(|point| point.visible()))
            }) {
                return Err(PoseError::Unsupported);
            }
            Ok(export_openpose(scene))
        }
        Format::Vrm => {
            let [person] = scene.people.as_slice() else {
                return Err(PoseError::Unsupported);
            };
            export_vrm(person, VrmProjection::new(scene.width, scene.height))
        }
    }
}

#[derive(Clone, Copy)]
enum OpenposeScale {
    Pixels(f64, f64),
    ZeroToOne,
    MinusOneToOne,
}

impl OpenposeScale {
    fn to_canvas(self, coordinates: [f64; 2]) -> Result<[f64; 2], PoseError> {
        let [x, y] = coordinates;
        match self {
            Self::Pixels(width, height) => Ok([x / width, y / height]),
            Self::ZeroToOne if coordinates.iter().all(|value| (0.0..=1.0).contains(value)) => {
                Ok(coordinates)
            }
            Self::MinusOneToOne if coordinates.iter().all(|value| (-1.0..=1.0).contains(value)) => {
                Ok(coordinates.map(|value| (value + 1.0) / 2.0))
            }
            _ => Err(PoseError::Invalid),
        }
    }
}

fn import_openpose(document: &Value, scale: OpenposeScale) -> Result<Vec<Skeleton>, PoseError> {
    let version = document["version"].as_f64().ok_or(PoseError::Invalid)?;
    if version != 1.3 {
        return Err(PoseError::Unsupported);
    }
    refuse_features(document, &["part_candidates"])?;
    let people = document["people"].as_array().ok_or(PoseError::Invalid)?;
    if !(1..=MAX_PEOPLE).contains(&people.len()) {
        return Err(PoseError::Invalid);
    }
    let hand = |person: &Value, key| match person.get(key) {
        None => Ok(None),
        Some(value) if value.as_array().is_some_and(Vec::is_empty) => Ok(None),
        Some(value) => keypoints(value, scale).map(Some),
    };
    people
        .iter()
        .map(|person| {
            refuse_features(
                person,
                &[
                    "face_keypoints_2d", "pose_keypoints_3d", "face_keypoints_3d",
                    "hand_left_keypoints_3d", "hand_right_keypoints_3d",
                ],
            )?;
            let body = &person["pose_keypoints_2d"];
            if body.as_array().is_some_and(|points| points.len() == 75) {
                return Err(PoseError::Unsupported);
            }
            let points = keypoints::<18>(body, scale)?;
            let mut joints: BTreeMap<_, _> = COCO
                .into_iter()
                .zip(points)
                .filter_map(|(joint, point)| point.map(|point| (joint, point)))
                .collect();
            if let (Some(left), Some(right)) = (joints.get(&Joint::LeftHip), joints.get(&Joint::RightHip)) {
                joints.insert(Joint::Pelvis, left.midpoint(*right));
            }
            Ok(Skeleton {
                joints,
                left_hand: hand(person, "hand_left_keypoints_2d")?,
                right_hand: hand(person, "hand_right_keypoints_2d")?,
            })
        })
        .collect()
}

fn refuse_features(value: &Value, keys: &[&str]) -> Result<(), PoseError> {
    for key in keys {
        if let Some(feature) = value.get(key) {
            if !feature.as_array().ok_or(PoseError::Invalid)?.is_empty() {
                return Err(PoseError::Unsupported);
            }
        }
    }
    Ok(())
}

fn keypoints<const N: usize>(
    value: &Value,
    scale: OpenposeScale,
) -> Result<[Option<Point>; N], PoseError> {
    let values = value.as_array().ok_or(PoseError::Invalid)?;
    if values.len() != N * 3 {
        return Err(PoseError::Invalid);
    }
    let mut points = [None; N];
    for (point, values) in points.iter_mut().zip(values.as_chunks::<3>().0) {
        let x = values[0].as_f64().ok_or(PoseError::Invalid)?;
        let y = values[1].as_f64().ok_or(PoseError::Invalid)?;
        let confidence = values[2].as_f64().ok_or(PoseError::Invalid)?;
        if confidence != 0.0 {
            let [x, y] = scale.to_canvas([x, y])?;
            *point = Some(Point { x, y, z: 0.0, confidence });
        }
    }
    Ok(points)
}

fn export_openpose(scene: &PoseScene) -> Value {
    let pixel = |coordinate: f64, size: u32| {
        if coordinate == 1.0 {
            f64::from(size - 1)
        } else {
            coordinate * f64::from(size)
        }
    };
    let pixels = |point: Option<Point>| match point.filter(|point| point.visible()) {
        Some(point) => [
            pixel(point.x, scene.width),
            pixel(point.y, scene.height),
            point.confidence,
        ],
        None => [0.0; 3],
    };
    let hand = |hand: &Option<Hand>| {
        hand.iter().flatten().copied().flat_map(pixels).collect::<Vec<_>>()
    };
    let people: Vec<_> = scene
        .people
        .iter()
        .map(|person| {
            let body: Vec<_> = COCO
                .iter()
                .flat_map(|joint| pixels(person.joints.get(joint).copied()))
                .collect();
            json!({
                "pose_keypoints_2d": body,
                "hand_left_keypoints_2d": hand(&person.left_hand),
                "hand_right_keypoints_2d": hand(&person.right_hand),
            })
        })
        .collect();
    json!({ "version": 1.3, "people": people })
}

const VRM_BODY: [(Joint, &str, Option<Joint>); 16] = {
    use Joint::*;
    [
        (Neck, "neck", None),
        (Nose, "head", Some(Neck)),
        (RightShoulder, "rightUpperArm", None),
        (RightElbow, "rightLowerArm", Some(RightShoulder)),
        (RightWrist, "rightHand", Some(RightElbow)),
        (LeftShoulder, "leftUpperArm", None),
        (LeftElbow, "leftLowerArm", Some(LeftShoulder)),
        (LeftWrist, "leftHand", Some(LeftElbow)),
        (RightHip, "rightUpperLeg", Some(Pelvis)),
        (RightKnee, "rightLowerLeg", Some(RightHip)),
        (RightAnkle, "rightFoot", Some(RightKnee)),
        (LeftHip, "leftUpperLeg", Some(Pelvis)),
        (LeftKnee, "leftLowerLeg", Some(LeftHip)),
        (LeftAnkle, "leftFoot", Some(LeftKnee)),
        (RightEye, "rightEye", Some(Nose)),
        (LeftEye, "leftEye", Some(Nose)),
    ]
};

const FINGERS: [[&str; 3]; 5] = [
    ["ThumbMetacarpal", "ThumbProximal", "ThumbDistal"],
    ["IndexProximal", "IndexIntermediate", "IndexDistal"],
    ["MiddleProximal", "MiddleIntermediate", "MiddleDistal"],
    ["RingProximal", "RingIntermediate", "RingDistal"],
    ["LittleProximal", "LittleIntermediate", "LittleDistal"],
];

#[derive(Clone, Copy)]
struct Transform {
    translation: [f64; 3],
    rotation: [f64; 4],
    scale: f64,
}

impl Transform {
    fn local(node: &Value) -> Result<Self, PoseError> {
        if node.get("matrix").is_some() {
            return Err(PoseError::Unsupported);
        }
        let translation = trs(node, "translation", [0.0; 3])?;
        let rotation = trs(node, "rotation", [0.0, 0.0, 0.0, 1.0])?;
        let scale = trs(node, "scale", [1.0; 3])?;
        let norm_squared = rotation.iter().map(|component| component * component).sum::<f64>();
        if (norm_squared - 1.0).abs() > 1e-5 || scale.iter().any(|&component| component <= 0.0) {
            return Err(PoseError::Invalid);
        }
        if scale != [scale[0]; 3] {
            return Err(PoseError::Unsupported);
        }
        Ok(Self {
            translation,
            rotation: rotation.map(|component| component / norm_squared.sqrt()),
            scale: scale[0],
        })
    }

    fn compose(self, child: Self) -> Result<Self, PoseError> {
        let offset = child.translation.map(|component| component * self.scale);
        let [x, y, z, w] = self.rotation;
        let inverse = [-x, -y, -z, w];
        let rotated = quaternion_product(
            quaternion_product(self.rotation, [offset[0], offset[1], offset[2], 0.0]),
            inverse,
        );
        let translation = std::array::from_fn(|axis| self.translation[axis] + rotated[axis]);
        let scale = self.scale * child.scale;
        if !translation.iter().all(|value| value.is_finite()) || !scale.is_finite() || scale <= 0.0 {
            return Err(PoseError::Invalid);
        }
        Ok(Self {
            translation,
            rotation: quaternion_product(self.rotation, child.rotation),
            scale,
        })
    }
}

fn trs<const N: usize>(node: &Value, key: &str, default: [f64; N]) -> Result<[f64; N], PoseError> {
    let Some(value) = node.get(key) else {
        return Ok(default);
    };
    let values = value.as_array().ok_or(PoseError::Invalid)?;
    if values.len() != N {
        return Err(PoseError::Invalid);
    }
    let mut components = [0.0; N];
    for (component, value) in components.iter_mut().zip(values) {
        *component = value.as_f64().filter(|value| value.is_finite()).ok_or(PoseError::Invalid)?;
    }
    Ok(components)
}

fn quaternion_product([x, y, z, w]: [f64; 4], [a, b, c, d]: [f64; 4]) -> [f64; 4] {
    [
        w * a + x * d + y * c - z * b,
        w * b - x * c + y * d + z * a,
        w * c + x * b - y * a + z * d,
        w * d - x * a - y * b - z * c,
    ]
}

fn node_index(value: &Value, count: usize) -> Result<usize, PoseError> {
    value.as_u64()
        .and_then(|value| usize::try_from(value).ok())
        .filter(|&index| index < count)
        .ok_or(PoseError::Invalid)
}

fn mapped_positions<'a>(
    document: &Value,
    bones: &'a Map<String, Value>,
) -> Result<BTreeMap<&'a str, [f64; 3]>, PoseError> {
    let nodes = document["nodes"].as_array().ok_or(PoseError::Invalid)?;
    let count = nodes.len();
    let mut children = vec![Vec::new(); count];
    let mut parents = vec![None; count];
    for (index, node) in nodes.iter().enumerate() {
        if !node.is_object() {
            return Err(PoseError::Invalid);
        }
        if let Some(list) = node.get("children") {
            for child in list.as_array().ok_or(PoseError::Invalid)? {
                let child = node_index(child, count)?;
                if parents[child].replace(index).is_some() {
                    return Err(PoseError::Invalid);
                }
                children[index].push(child);
            }
        }
    }
    let mut mapped = Vec::with_capacity(bones.len());
    let mut effective = vec![false; count];
    for (name, bone) in bones {
        let index = node_index(&bone["node"], count)?;
        if std::mem::replace(&mut effective[index], true) {
            return Err(PoseError::Invalid);
        }
        mapped.push((name, index));
    }
    let mut order: Vec<_> = (0..count).filter(|&index| parents[index].is_none()).collect();
    let mut cursor = 0;
    while let Some(&index) = order.get(cursor) {
        order.extend_from_slice(&children[index]);
        cursor += 1;
    }
    if order.len() != count {
        return Err(PoseError::Invalid);
    }
    for &index in order.iter().rev() {
        if let Some(parent) = parents[index] {
            effective[parent] |= effective[index];
        }
    }
    let mut world = vec![None::<Transform>; count];
    for index in order.into_iter().filter(|&index| effective[index]) {
        let local = Transform::local(&nodes[index])?;
        world[index] = Some(match parents[index] {
            Some(parent) => world[parent].expect("effective parent precedes child").compose(local)?,
            None => local,
        });
    }
    Ok(mapped
        .into_iter()
        .map(|(name, index)| (name.as_str(), world[index].expect("mapped node is effective").translation))
        .collect())
}

struct VrmProjection {
    x_per_metre: f64,
    y_per_metre: f64,
}

impl VrmProjection {
    fn new(width: u32, height: u32) -> Self {
        let pixels_per_metre = f64::from(width.min(height)) / 2.0;
        Self {
            x_per_metre: pixels_per_metre / f64::from(width),
            y_per_metre: pixels_per_metre / f64::from(height),
        }
    }

    fn to_canvas(&self, [x, y, z]: [f64; 3]) -> Point {
        // Relative bone translations and projection can accumulate a few ulps at the limit.
        const ROUNDING_TOLERANCE: f64 = 8.0 * COORDINATE_LIMIT * f64::EPSILON;
        let [x, y, z] = [0.5 + x * self.x_per_metre, 0.95 - y * self.y_per_metre, z].map(|value| {
            if value.abs() <= COORDINATE_LIMIT + ROUNDING_TOLERANCE {
                value.clamp(-COORDINATE_LIMIT, COORDINATE_LIMIT)
            } else {
                value
            }
        });
        Point { x, y, z, confidence: 1.0 }
    }

    fn to_world(&self, point: Point) -> [f64; 3] {
        [
            (point.x - 0.5) / self.x_per_metre,
            (0.95 - point.y) / self.y_per_metre,
            point.z,
        ]
    }
}

fn import_vrm(document: &Value, projection: VrmProjection) -> Result<Skeleton, PoseError> {
    let extensions = &document["extensions"];
    if extensions.get("VRMC_vrm").is_none() && extensions["VRM"].is_object() {
        return Err(PoseError::Unsupported);
    }
    let extension = &extensions["VRMC_vrm"];
    let gltf = document["asset"]["version"].as_str().ok_or(PoseError::Invalid)?;
    let vrm = extension["specVersion"].as_str().ok_or(PoseError::Invalid)?;
    if gltf != "2.0" || vrm != "1.0" {
        return Err(PoseError::Unsupported);
    }
    let bones = extension["humanoid"]["humanBones"].as_object().ok_or(PoseError::Invalid)?;
    let positions = mapped_positions(document, bones)?;
    let point = |name: &str| positions.get(name).map(|&position| projection.to_canvas(position));
    let mut joints: BTreeMap<_, _> = VRM_BODY
        .into_iter()
        .filter_map(|(joint, name, _)| point(name).map(|point| (joint, point)))
        .collect();
    let torso = ["upperChest", "chest", "spine"].into_iter().find_map(point);
    if let (Entry::Vacant(neck), Some(torso)) = (joints.entry(Joint::Neck), torso) {
        neck.insert(torso);
    }
    if let Some(hips) = point("hips") {
        joints.insert(Joint::Pelvis, hips);
    }
    let hand = |side, wrist| {
        let mut hand = [None; 21];
        for (finger, chain) in FINGERS.iter().enumerate() {
            for (segment, bone) in chain.iter().enumerate() {
                hand[finger * 4 + segment + 1] = point(&format!("{side}{bone}"));
            }
        }
        hand[0] = joints.get(&wrist).copied();
        hand.iter().any(Option::is_some).then_some(hand)
    };
    let left_hand = hand("left", Joint::LeftWrist);
    let right_hand = hand("right", Joint::RightWrist);
    Ok(Skeleton { joints, left_hand, right_hand })
}

#[derive(Clone, Copy)]
struct Anchor {
    node: usize,
    position: [f64; 3],
}

#[derive(Serialize)]
struct RigNode {
    translation: [f64; 3],
    #[serde(skip_serializing_if = "Vec::is_empty")]
    children: Vec<usize>,
}

struct Rig {
    projection: VrmProjection,
    nodes: Vec<RigNode>,
    bones: Map<String, Value>,
}

impl Rig {
    fn add(&mut self, name: &str, point: Point, parent: Option<Anchor>) -> Anchor {
        let position = self.projection.to_world(point);
        let node = self.nodes.len();
        let translation = match parent {
            Some(parent) => {
                self.nodes[parent.node].children.push(node);
                std::array::from_fn(|axis| position[axis] - parent.position[axis])
            }
            None => position,
        };
        self.nodes.push(RigNode { translation, children: Vec::new() });
        self.bones.insert(name.into(), json!({ "node": node }));
        Anchor { node, position }
    }
}

fn export_vrm(person: &Skeleton, projection: VrmProjection) -> Result<Value, PoseError> {
    let point = |joint| person.joints.get(&joint).copied().filter(|point| point.visible());
    let pelvis = point(Joint::Pelvis).ok_or(PoseError::Unsupported)?;
    let mut rig = Rig { projection, nodes: Vec::new(), bones: Map::new() };
    let hips = rig.add("hips", pelvis, None);
    let shoulder_midpoint = point(Joint::LeftShoulder)
        .zip(point(Joint::RightShoulder))
        .map(|(left, right)| left.midpoint(right))
        .ok_or(PoseError::Unsupported)?;
    let spine = rig.add("spine", pelvis.midpoint(shoulder_midpoint), Some(hips));
    // The head attaches to the spine until a neck joint is present.
    let mut anchors = BTreeMap::from([(Joint::Pelvis, hips), (Joint::Neck, spine)]);
    for (joint, name, parent) in VRM_BODY {
        let position = match joint {
            Joint::Neck | Joint::LeftEye | Joint::RightEye => {
                let Some(position) = point(joint) else { continue };
                position
            }
            _ => point(joint).ok_or(PoseError::Unsupported)?,
        };
        let parent = parent.map_or(spine, |joint| anchors[&joint]);
        anchors.insert(joint, rig.add(name, position, Some(parent)));
    }
    for (side, wrist, hand) in [
        ("left", Joint::LeftWrist, &person.left_hand),
        ("right", Joint::RightWrist, &person.right_hand),
    ] {
        let Some(hand) = hand else { continue };
        for (finger, chain) in FINGERS.iter().enumerate() {
            let mut parent = Some(anchors[&wrist]);
            for (segment, bone) in chain.iter().enumerate() {
                parent = match hand[finger * 4 + segment + 1].filter(|point| point.visible()) {
                    Some(position) => {
                        let predecessor = parent.ok_or(PoseError::UnsupportedFingerChain)?;
                        Some(rig.add(&format!("{side}{bone}"), position, Some(predecessor)))
                    }
                    None => None,
                };
            }
        }
    }
    Ok(json!({
        "asset": { "version": "2.0" },
        "extensionsUsed": ["VRMC_vrm"],
        "extensions": { "VRMC_vrm": {
            "specVersion": "1.0",
            "meta": {
                "name": "Art Studio pose",
                "authors": ["Art Studio"],
                "licenseUrl": "https://vrm.dev/licenses/1.0/",
            },
            "humanoid": { "humanBones": rig.bones },
        } },
        "scene": 0,
        "scenes": [{ "nodes": [hips.node] }],
        "nodes": rig.nodes,
    }))
}
