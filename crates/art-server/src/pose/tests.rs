use image::Rgb;
use serde_json::{json, Value};

use super::*;

fn point(x: f64, y: f64, z: f64, confidence: f64) -> Point {
    Point { x, y, z, confidence }
}

#[test]
fn presets_are_stable_distinct_and_complete() {
    assert_eq!(presets().map(Preset::id), ["standing", "t_pose", "walking", "seated"]);
    let mut previous = Vec::new();
    for id in presets().map(Preset::id) {
        let scene = preset(id).unwrap();
        assert_eq!(scene, preset(id).unwrap());
        assert_eq!((scene.width, scene.height, scene.people.len()), (512, 512, 1));
        assert_eq!(scene.people[0].joints.len(), 19);
        validate(&scene).unwrap();
        let joints: Vec<_> = scene.people[0].joints.values().map(|point| (point.x, point.y)).collect();
        assert!(!previous.contains(&joints));
        previous.push(joints);
    }
    assert_eq!(preset("other"), Err(PoseError::Missing));
}

#[test]
fn scene_validation_rejects_nonfinite_or_invisible_data_and_duplicate_or_unknown_joints() {
    let mut scene = preset("standing").unwrap();
    scene.people[0].joints.clear();
    for bad_point in [
        point(0.5, 0.5, 0.0, 0.0),
        point(f64::NAN, 0.5, 0.0, 1.0),
        point(0.5, 0.5, f64::INFINITY, 1.0),
        point(0.5, 0.5, 0.0, 1.01),
    ] {
        scene.people[0].joints.insert(Joint::Nose, bad_point);
        assert_eq!(validate(&scene), Err(PoseError::Invalid));
    }
    let joint = r#"{"x":0.5,"y":0.5,"z":0,"confidence":1}"#;
    for entries in [format!(r#""nose":{joint},"nose":{joint}"#), format!(r#""tail":{joint}"#)] {
        let skeleton = format!(r#"{{"joints":{{{entries}}}}}"#);
        assert!(serde_json::from_str::<Skeleton>(&skeleton).is_err());
    }
}

#[test]
fn openpose_roundtrips_two_people_and_sparse_hands_without_depth() {
    let mut scene = preset("standing").unwrap();
    let mut walking = preset("walking").unwrap().people.remove(0);
    walking.joints.remove(&Joint::RightKnee);
    walking.joints.remove(&Joint::RightHip);
    let mut hand = [None; 21];
    hand[0] = Some(point(0.60, 0.55, 0.08, 1.0));
    hand[5] = Some(point(0.60, 0.60, 0.12, 0.5));
    walking.left_hand = Some(hand);
    scene.people.push(walking);

    let document = export(Format::Openpose, &scene).unwrap();
    assert_eq!(document["people"][1]["pose_keypoints_2d"][27], 0.0);
    assert_eq!(document["people"][1]["hand_left_keypoints_2d"][17], 0.5);
    let restored = import(Format::Openpose, document.clone(), scene.width, scene.height, None).unwrap();
    assert_eq!(restored.people.len(), 2);
    assert!(restored.people[0].joints.contains_key(&Joint::Pelvis));
    assert!(!restored.people[1].joints.contains_key(&Joint::Pelvis));
    assert!(!restored.people[1].joints.contains_key(&Joint::RightKnee));
    assert_eq!(restored.people[1].joints[&Joint::LeftWrist].z, 0.0);
    let hand = restored.people[1].left_hand.unwrap();
    assert!(hand[1].is_none());
    assert_eq!(hand[5], Some(point(0.60, 0.60, 0.0, 0.5)));
    assert_eq!(export(Format::Openpose, &restored).unwrap(), document);
}

#[test]
fn openpose_refuses_a_person_with_only_a_visible_pelvis_and_hand() {
    let mut scene = preset("standing").unwrap();
    let mut second = scene.people[0].clone();
    second.joints.retain(|&joint, _| matches!(joint, Joint::Pelvis | Joint::Nose));
    second.joints.get_mut(&Joint::Nose).unwrap().confidence = 0.0;
    let mut hand = [None; 21];
    hand[0] = Some(point(0.5, 0.5, 0.0, 1.0));
    second.left_hand = Some(hand);
    scene.people.push(second);

    validate(&scene).unwrap();
    assert_eq!(export(Format::Openpose, &scene), Err(PoseError::Unsupported));
}

#[test]
fn openpose_import_uses_declared_scale_for_body_and_hands() {
    for (scale, coordinates) in [
        (0, [128.0, 96.0]),
        (1, [128.0, 96.0]),
        (2, [128.0, 96.0]),
        (3, [0.25, 0.75]),
        (4, [-0.5, 0.5]),
    ] {
        let [x, y] = coordinates;
        let mut body = vec![0.0; 54];
        body[..3].copy_from_slice(&[x, y, 0.75]);
        let mut hand = vec![0.0; 63];
        hand[3..6].copy_from_slice(&[x, y, 0.5]);
        let document = json!({
            "version": 1.3,
            "people": [{
                "pose_keypoints_2d": body,
                "hand_left_keypoints_2d": hand,
                "hand_right_keypoints_2d": hand,
            }],
        });
        let scene = import(Format::Openpose, document, 512, 128, Some(scale)).unwrap();
        let person = &scene.people[0];
        assert_eq!(person.joints.len(), 1);
        assert_eq!(person.joints[&Joint::Nose], point(0.25, 0.75, 0.0, 0.75));
        for hand in [person.left_hand.unwrap(), person.right_hand.unwrap()] {
            assert_eq!(hand[1], Some(point(0.25, 0.75, 0.0, 0.5)));
            assert!(hand[0].is_none());
        }
    }

    let scene = preset("standing").unwrap();
    let pixels = export(Format::Openpose, &scene).unwrap();
    assert_eq!(import(Format::Openpose, pixels.clone(), 512, 512, Some(3)), Err(PoseError::Invalid));
    assert_eq!(
        import(Format::Openpose, pixels, 512, 512, Some(5)),
        Err(PoseError::UnsupportedKeypointScale)
    );
    let rig = export(Format::Vrm, &scene).unwrap();
    assert_eq!(
        import(Format::Vrm, rig, 512, 512, Some(0)),
        Err(PoseError::UnsupportedKeypointScale)
    );
}

#[test]
fn openpose_checks_counts_dimensions_and_unsupported_features() {
    let scene = preset("standing").unwrap();
    let document = export(Format::Openpose, &scene).unwrap();
    let read = |document| import(Format::Openpose, document, 512, 512, None);
    for people in [json!([]), json!(vec![document["people"][0].clone(); MAX_PEOPLE + 1])] {
        let mut malformed = document.clone();
        malformed["people"] = people;
        assert_eq!(read(malformed), Err(PoseError::Invalid));
    }
    for (key, length, error) in [
        ("pose_keypoints_2d", 51, PoseError::Invalid),
        ("pose_keypoints_2d", 75, PoseError::Unsupported),
        ("hand_right_keypoints_2d", 60, PoseError::Invalid),
        ("face_keypoints_2d", 3, PoseError::Unsupported),
        ("pose_keypoints_3d", 4, PoseError::Unsupported),
    ] {
        let mut malformed = document.clone();
        malformed["people"][0][key] = json!(vec![0; length]);
        assert_eq!(read(malformed), Err(error));
    }
    assert_eq!(import(Format::Openpose, document, MAX_DIMENSION + 1, 512, None), Err(PoseError::Invalid));
}

fn vrm(nodes: Value, bones: Value) -> Value {
    json!({
        "asset": { "version": "2.0" },
        "extensions": { "VRMC_vrm": { "specVersion": "1.0", "humanoid": { "humanBones": bones } } },
        "nodes": nodes,
    })
}

#[test]
fn vrm_applies_ancestor_translation_rotation_and_scale_in_gltf_order() {
    let quarter_turn = std::f64::consts::FRAC_1_SQRT_2;
    let document = vrm(
        json!([
            { "translation": [0.4, 0.1, 0.3], "rotation": [0.0, 0.0, quarter_turn, quarter_turn],
              "scale": [2, 2, 2], "children": [1] },
            { "translation": [0.25, 0.0, 0.0], "rotation": [quarter_turn, 0.0, 0.0, quarter_turn], "children": [2] },
            { "translation": [0.0, 0.5, 0.0] },
            { "matrix": [1] },
        ]),
        json!({ "hips": { "node": 0 }, "head": { "node": 2 } }),
    );
    let scene = import(Format::Vrm, document, 64, 64, None).unwrap();
    let nose = scene.people[0].joints[&Joint::Nose];
    close(nose, point(0.70, 0.65, 1.3, 1.0));
}

#[test]
fn vrm_refuses_bad_graphs_and_local_transforms() {
    let bones = json!({ "head": { "node": 0 } });
    for nodes in [
        json!([{ "children": [0] }]),
        json!([{}, { "children": [2] }, { "children": [1] }]),
        json!([{ "children": [2] }, { "children": [2] }, {}]),
        json!([{ "children": [1, 1] }, {}]),
        json!([{ "children": [1] }]),
        json!([{ "rotation": [0, 0, 0, 0] }]),
        json!([{ "translation": [0, 1] }]),
        json!([{ "scale": [1, 0, 1] }]),
        json!([{ "scale": [1, -1, 1] }]),
        json!([{ "scale": [-1, -1, -1] }]),
    ] {
        assert_eq!(import(Format::Vrm, vrm(nodes, bones.clone()), 512, 512, None), Err(PoseError::Invalid));
    }
    for bones in [
        json!({ "head": { "node": 1 } }),
        json!({ "head": { "node": 0 }, "spine": { "node": 0 } }),
    ] {
        assert_eq!(import(Format::Vrm, vrm(json!([{}]), bones), 512, 512, None), Err(PoseError::Invalid));
    }
    let matrix_ancestor = vrm(json!([{}, { "matrix": [], "children": [0] }]), bones);
    assert_eq!(import(Format::Vrm, matrix_ancestor, 512, 512, None), Err(PoseError::Unsupported));
}

#[test]
fn vrm_refuses_positive_non_uniform_scale_on_mapped_bones_or_ancestors() {
    let bones = json!({ "head": { "node": 0 } });
    for nodes in [
        json!([{ "scale": [1, 2, 1] }]),
        json!([{}, { "children": [0], "scale": [1, 2, 1] }]),
    ] {
        assert_eq!(
            import(Format::Vrm, vrm(nodes, bones.clone()), 512, 512, None),
            Err(PoseError::Unsupported)
        );
    }
}

fn close(actual: Point, expected: Point) {
    assert!((actual.x - expected.x).abs() < 1e-6, "{actual:?} vs {expected:?}");
    assert!((actual.y - expected.y).abs() < 1e-6, "{actual:?} vs {expected:?}");
    assert!((actual.z - expected.z).abs() < 1e-6, "{actual:?} vs {expected:?}");
    assert_eq!(actual.confidence, 1.0);
}

#[test]
fn vrm_exports_required_v1_metadata_and_humanoid_bones() {
    for preset_id in presets().map(Preset::id) {
        let scene = preset(preset_id).unwrap();
        let document = export(Format::Vrm, &scene).unwrap();
        assert_eq!(document["asset"]["version"], "2.0");
        assert_eq!(document["extensionsUsed"], json!(["VRMC_vrm"]));
        let extension = &document["extensions"]["VRMC_vrm"];
        assert_eq!(extension["specVersion"], "1.0");
        let meta = &extension["meta"];
        assert!(!meta["name"].as_str().unwrap().is_empty());
        let authors = meta["authors"].as_array().unwrap();
        assert!(!authors.is_empty());
        assert!(authors.iter().all(|author| !author.as_str().unwrap().is_empty()));
        assert_eq!(meta["licenseUrl"], "https://vrm.dev/licenses/1.0/");

        let nodes = document["nodes"].as_array().unwrap();
        let bones = &extension["humanoid"]["humanBones"];
        for required in [
            "hips", "spine", "head",
            "leftUpperLeg", "leftLowerLeg", "leftFoot",
            "rightUpperLeg", "rightLowerLeg", "rightFoot",
            "leftUpperArm", "leftLowerArm", "leftHand",
            "rightUpperArm", "rightLowerArm", "rightHand",
        ] {
            let node = bones[required]["node"].as_u64().unwrap() as usize;
            let translation = nodes[node]["translation"].as_array().unwrap();
            assert_eq!(translation.len(), 3);
            assert!(translation.iter().all(Value::is_number));
        }
    }
}

#[test]
fn vrm_preserves_scene_limits_but_refuses_materially_out_of_range_coordinates() {
    let mut scene = preset("standing").unwrap();
    scene.width = 984;
    let pelvis = point(-COORDINATE_LIMIT, COORDINATE_LIMIT, COORDINATE_LIMIT, 1.0);
    scene.people[0].joints.insert(Joint::Pelvis, pelvis);
    let document = export(Format::Vrm, &scene).unwrap();
    let restored = import(Format::Vrm, document.clone(), scene.width, scene.height, None).unwrap();
    assert_eq!(restored.people[0].joints[&Joint::Pelvis], pelvis);

    let hip_node = document["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"]["hips"]["node"]
        .as_u64().unwrap() as usize;
    for (axis, offset) in [(0, -0.000001), (1, -0.000001), (2, 0.000001)] {
        let mut invalid = document.clone();
        let component = &mut invalid["nodes"][hip_node]["translation"][axis];
        *component = json!(component.as_f64().unwrap() + offset);
        assert_eq!(
            import(Format::Vrm, invalid, scene.width, scene.height, None),
            Err(PoseError::Invalid)
        );
    }
}

#[test]
fn vrm_uses_one_pixel_scale_and_inverts_it_on_rectangular_canvases() {
    let mut square = preset("standing").unwrap();
    let joints = &mut square.people[0].joints;
    let hips = joints[&Joint::Pelvis];
    joints.insert(Joint::Nose, point(hips.x + 0.25, hips.y - 0.25, 0.125, 1.0));
    let document = export(Format::Vrm, &square).unwrap();
    let original_nodes = document["nodes"].as_array().unwrap();

    for (width, height) in [(1024, 512), (512, 1024)] {
        let rectangular = import(Format::Vrm, document.clone(), width, height, None).unwrap();
        let joints = &rectangular.people[0].joints;
        let hips = joints[&Joint::Pelvis];
        let head = joints[&Joint::Nose];
        assert!(((head.x - hips.x) * f64::from(width) - 128.0).abs() < 1e-6);
        assert!(((hips.y - head.y) * f64::from(height) - 128.0).abs() < 1e-6);
        assert_eq!(head.z, 0.125);

        let exported = export(Format::Vrm, &rectangular).unwrap();
        let nodes = exported["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), original_nodes.len());
        for (original, restored) in original_nodes.iter().zip(nodes) {
            for axis in 0..3 {
                let expected = original["translation"][axis].as_f64().unwrap();
                let actual = restored["translation"][axis].as_f64().unwrap();
                assert!((expected - actual).abs() < 1e-6);
            }
        }
    }
}

#[test]
fn vrm_uses_highest_mapped_torso_bone_only_when_neck_is_absent() {
    let nodes = json!([
        { "translation": [0, 1.0, 0], "children": [1] },
        { "translation": [0, 0.15, 0], "children": [2] },
        { "translation": [0, 0.15, 0], "children": [3] },
        { "translation": [0, 0.15, 0], "children": [4] },
        { "translation": [0, 0.15, 0], "children": [5] },
        { "translation": [0, 0.15, 0] },
    ]);
    let mut bones = json!({
        "hips": { "node": 0 },
        "spine": { "node": 1 },
        "chest": { "node": 2 },
        "upperChest": { "node": 3 },
        "neck": { "node": 4 },
        "head": { "node": 5 },
    });
    for (bone, metres) in [("neck", 1.60), ("upperChest", 1.45), ("chest", 1.30), ("spine", 1.15)] {
        let document = vrm(nodes.clone(), bones.clone());
        let scene = import(Format::Vrm, document, 100, 100, None).unwrap();
        close(scene.people[0].joints[&Joint::Neck], point(0.5, 0.95 - metres / 2.0, 0.0, 1.0));
        let png = render_png(&scene).unwrap();
        let image = image::load_from_memory(&png).unwrap().to_rgb8();
        assert_ne!(*image.get_pixel(50, 10), Rgb([0, 0, 0]));
        bones.as_object_mut().unwrap().remove(bone);
    }
}

#[test]
fn vrm_roundtrips_supported_joints_and_refuses_multiple_people() {
    let mut scene = preset("walking").unwrap();
    let person = &mut scene.people[0];
    person.joints.get_mut(&Joint::Nose).unwrap().confidence = 0.5;
    let mut left = [None; 21];
    let mut right = [None; 21];
    left[0] = Some(person.joints[&Joint::LeftWrist]);
    right[0] = Some(person.joints[&Joint::RightWrist]);
    for finger in 0..5 {
        for segment in 1..=4 {
            let offset = (finger * 4 + segment) as f64 / 100.0;
            left[finger * 4 + segment] = Some(point(0.5 + offset, 0.7, 0.2, 0.8));
            right[finger * 4 + segment] = Some(point(0.5 - offset, 0.6, 0.3, 0.7));
        }
    }
    person.left_hand = Some(left);
    person.right_hand = Some(right);
    let document = export(Format::Vrm, &scene).unwrap();
    let restored = import(Format::Vrm, document, scene.width, scene.height, None).unwrap();
    let person = &restored.people[0];
    for (&joint, &expected) in &scene.people[0].joints {
        if matches!(joint, Joint::LeftEar | Joint::RightEar) {
            assert!(!person.joints.contains_key(&joint));
        } else {
            close(person.joints[&joint], expected);
        }
    }
    for (hand, expected) in [(person.left_hand.unwrap(), left), (person.right_hand.unwrap(), right)] {
        for (index, item) in hand.into_iter().enumerate() {
            if index > 0 && index.is_multiple_of(4) {
                assert!(item.is_none());
            } else {
                close(item.unwrap(), expected[index].unwrap());
            }
        }
    }
    scene.people.push(scene.people[0].clone());
    assert_eq!(export(Format::Vrm, &scene), Err(PoseError::Unsupported));
    scene.people.pop();
    scene.people[0].joints.remove(&Joint::RightWrist);
    assert_eq!(export(Format::Vrm, &scene), Err(PoseError::Unsupported));
}

#[test]
fn vrm_export_rejects_missing_or_invisible_finger_predecessors() {
    let mut scene = preset("standing").unwrap();
    let visible = Some(point(0.7, 0.5, 0.0, 1.0));
    let invisible = Some(point(0.7, 0.5, 0.0, 0.0));
    for (gap, distal, predecessor) in [(1, 2, None), (6, 7, None), (6, 7, invisible)] {
        let mut hand = [None; 21];
        hand[5] = visible;
        hand[gap] = predecessor;
        hand[distal] = visible;
        scene.people[0].left_hand = Some(hand);
        validate(&scene).unwrap();
        assert_eq!(export(Format::Vrm, &scene), Err(PoseError::UnsupportedFingerChain));
    }

    let mut hand = [None; 21];
    hand[5] = visible;
    hand[6] = visible;
    hand[8] = visible;
    scene.people[0].left_hand = Some(hand);
    let document = export(Format::Vrm, &scene).unwrap();
    let bones = &document["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"];
    let proximal = bones["leftIndexProximal"]["node"].as_u64().unwrap() as usize;
    assert_eq!(document["nodes"][proximal]["children"], json!([bones["leftIndexIntermediate"]["node"]]));
    assert!(bones.get("leftIndexDistal").is_none());
}

#[test]
fn png_preserves_in_bounds_dots_that_round_past_the_lower_right_corner() {
    for (width, height, fraction) in [(1, 1, 0.5), (8, 4, 0.99)] {
        for (coordinate, expected_visible) in [(fraction, true), (1.0, true), (1.1, false)] {
            let scene = PoseScene {
                width,
                height,
                people: vec![Skeleton {
                    joints: BTreeMap::from([(Joint::Nose, point(coordinate, coordinate, 0.0, 1.0))]),
                    left_hand: None,
                    right_hand: None,
                }],
            };
            let png = render_png(&scene).unwrap();
            let image = image::load_from_memory(&png).unwrap().to_rgb8();
            assert_eq!(image.dimensions(), (width, height));
            assert_eq!(*image.get_pixel(width - 1, height - 1) != Rgb([0, 0, 0]), expected_visible);
        }
    }
}

#[test]
fn png_clips_visible_bones_and_does_not_connect_missing_endpoints() {
    use Joint::*;
    let head = BTreeMap::from([
        (Nose, point(-8.0, 0.25, 0.0, 1.0)),
        (Neck, point(8.0, 0.25, 0.0, 1.0)),
    ]);
    let limbs = BTreeMap::from([
        (RightShoulder, point(0.25, 0.5, 0.0, 1.0)),
        (RightWrist, point(0.75, 0.5, 0.0, 1.0)),
        (LeftHip, point(0.25, 0.75, 0.0, 1.0)),
        (LeftKnee, point(0.5, 0.75, 0.0, 0.0)),
        (LeftAnkle, point(0.75, 0.75, 0.0, 1.0)),
    ]);
    let mut hand = [None; 21];
    hand[0] = Some(point(0.125, 0.875, 0.0, 1.0));
    hand[1] = Some(point(0.375, 0.875, 0.0, 1.0));
    hand[3] = Some(point(0.875, 0.875, 0.0, 1.0));
    let scene = PoseScene {
        width: 80,
        height: 40,
        people: vec![
            Skeleton { joints: head, left_hand: None, right_hand: None },
            Skeleton { joints: limbs, left_hand: Some(hand), right_hand: None },
        ],
    };
    let png = render_png(&scene).unwrap();
    let image = image::load_from_memory(&png).unwrap().to_rgb8();
    assert_eq!(image.dimensions(), (80, 40));
    let black = Rgb([0, 0, 0]);
    for (x, y) in [(0, 10), (79, 10), (40, 9), (40, 11), (20, 20), (60, 30), (20, 35)] {
        assert_ne!(*image.get_pixel(x, y), black, "{x}, {y}");
    }
    for (x, y) in [(0, 0), (40, 12), (40, 20), (40, 30), (50, 35)] {
        assert_eq!(*image.get_pixel(x, y), black, "{x}, {y}");
    }
}
