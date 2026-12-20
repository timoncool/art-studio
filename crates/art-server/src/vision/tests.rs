use std::sync::{atomic::{AtomicUsize, Ordering::Relaxed}, Barrier};

use crate::library::{tests::new_work, Library};

use super::{edge::{assemble_embedding, build_inputs, pixels_input, select_masks, vetted}, fixture::FixtureBackend, pipeline::{depth_png, store_masks, validate_geometry}, sam3, *};

fn sample(library: &Library, variant: u8) -> String {
    let mut work = new_work("components", 0);
    let (rows, _) = work.image.data.as_chunks_mut::<{ 16 * 3 }>();
    for (x, color) in [(1, [255, 0, 0]), (4, [0, 255, 0]), (8, [0, 0, variant])] {
        for row in rows.iter_mut().skip(2).take(2) {
            let (pixels, _) = row.as_chunks_mut::<3>();
            for pixel in pixels.iter_mut().skip(x).take(2) {
                *pixel = color;
            }
        }
    }
    library.add(work).unwrap().id
}

fn point(x: u32, label: PointLabel) -> Point {
    Point { x, y: 2, label }
}

fn mask(library: &Library, input: &str) -> image::GrayImage {
    let mask = image::open(library.input(input).unwrap()).unwrap();
    assert_eq!(mask.color(), image::ColorType::L8);
    mask.into_luma8()
}

#[test]
fn registered_masks_threshold_at_half_and_check_geometry_and_scores() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let scores = |values| MaskScores(Grid { width: 2, height: 1, values });
    let selection = store_masks(&library, (3, 1), vec![scores(vec![0.0, 1.0])], false).unwrap();
    let instance = &selection.masks[0];
    assert_eq!(instance.bounds, BoxPrompt { x: 1, y: 0, width: 2, height: 1 });
    assert_eq!(mask(&library, &instance.input_id).into_raw(), vec![0, 255, 255]);
    let inverse = store_masks(&library, (3, 1), vec![scores(vec![0.0, 1.0])], true).unwrap();
    assert_eq!(inverse.masks[0].bounds, BoxPrompt { x: 0, y: 0, width: 1, height: 1 });
    assert_eq!(mask(&library, &inverse.masks[0].input_id).into_raw(), vec![255, 0, 0]);
    let invalid = [
        vec![0.5], vec![0.0, f32::NAN], vec![0.0, 1.001],
    ];
    for values in invalid {
        assert_eq!(store_masks(&library, (3, 1), vec![scores(values)], false).unwrap_err().code, "vision_failed");
    }
    assert!(validate_geometry((3, 1), &[], Some(BoxPrompt { x: 2, y: 0, width: 1, height: 1 })).is_ok());
    assert!(validate_geometry((3, 1), &[], Some(BoxPrompt { x: 2, y: 0, width: u32::MAX, height: 1 })).is_err());
    assert!(validate_geometry((3, 3), &[point(3, PointLabel::Positive)], None).is_err());
}

#[test]
fn selectors_keep_instance_order_exclude_negatives_and_do_not_invent_matches() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let source = sample(&library, 64);
    let vision = Vision::configured(None, true);
    use PointLabel::{Negative, Positive};
    let selection = vision.select(&library, &source, &[point(8, Positive), point(1, Positive), point(4, Negative)], None).unwrap();
    assert_eq!(selection.masks.iter().map(|instance| instance.bounds.x).collect::<Vec<_>>(), [8, 1]);
    let union = mask(&library, selection.union_input_id.as_ref().unwrap());
    assert_eq!([8, 1, 4].map(|x| union.get_pixel(x, 2).0[0]), [255, 255, 0]);
    assert_eq!(vision.select(&library, &source, &[point(1, Negative)], None).unwrap_err().code, "vision_invalid");
    let area = BoxPrompt { x: 3, y: 2, width: 5, height: 2 };
    let boxed = vision.select(&library, &source, &[], Some(area)).unwrap();
    assert_eq!(boxed.masks[0].bounds, BoxPrompt { x: 4, y: 2, width: 2, height: 2 });
    assert_eq!(boxed.masks.len(), 1, "the point at the box's exclusive edge is not selected");
    let excluded = vision.select(&library, &source, &[point(4, Negative)], Some(area)).unwrap();
    assert!(excluded.masks.is_empty());
    assert!(excluded.union_input_id.is_none());
    assert_eq!(vision.text(&library, &source, "cat").unwrap().masks.len(), 3);
    let empty = vision.text(&library, &source, "dog").unwrap();
    assert!(empty.masks.is_empty() && empty.union_input_id.is_none());

    let fast = vision.background(&library, &source, BackgroundMode::Fast, None).unwrap();
    let precise = vision.background(&library, &source, BackgroundMode::Precise, None).unwrap();
    let read = |selection: pipeline::Selection| mask(&library, &selection.union_input_id.unwrap());
    let fast = read(fast);
    assert_eq!([0, 1, 8].map(|x| fast.get_pixel(x, 2).0[0]), [255, 0, 255]);
    let precise = read(precise);
    assert_eq!([0, 1, 8].map(|x| precise.get_pixel(x, 2).0[0]), [255, 0, 0]);
    let text = vision.background(&library, &source, BackgroundMode::Text, Some("cat")).unwrap();
    assert_eq!(text.masks.len(), 3);
    let text_union = read(text);
    assert_eq!([0, 1, 8].map(|x| text_union.get_pixel(x, 2).0[0]), [0, 255, 255]);
    assert_eq!(vision.background(&library, &source, BackgroundMode::Fast, Some("cat")).unwrap_err().code, "vision_invalid");
    assert_eq!(vision.background(&library, &source, BackgroundMode::Text, None).unwrap_err().code, "vision_invalid");
}

#[test]
fn vision_composites_transparent_works_over_black_before_selecting() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let mut work = new_work("transparent", 0);
    work.image = Pixels::new(3, 1, 4, vec![255, 0, 0, 0, 0, 255, 0, 64, 0, 255, 0, 255]).unwrap();
    let source = library.add(work).unwrap().id;
    let vision = Vision::configured(None, true);
    let select = |x| vision.select(&library, &source, &[Point { x, y: 0, label: PointLabel::Positive }], None).unwrap();
    assert!(select(0).masks.is_empty());
    assert_eq!(select(1).masks[0].bounds, BoxPrompt { x: 1, y: 0, width: 1, height: 1 });
    for (mode, expected) in [
        (BackgroundMode::Fast, [255, 255, 0]),
        (BackgroundMode::Precise, [255, 0, 0]),
    ] {
        let background = vision.background(&library, &source, mode, None).unwrap();
        assert_eq!(mask(&library, background.union_input_id.as_deref().unwrap()).into_raw(), expected);
    }
}

#[test]
fn fixture_box_selections_respect_the_count_and_dense_grid_budgets() {
    for (width, height, limit) in [(64, 1, MAX_MASKS), (2048, 1024, 16)] {
        let mut values = vec![0.0; (width * height) as usize];
        for (index, value) in values.iter_mut().take(limit + 1).enumerate() {
            *value = (index + 1) as f32;
        }
        let embedding = Embedding { source_size: (width, height), width, height, values: values.into_boxed_slice() };
        let point = Point { x: 0, y: 0, label: PointLabel::Positive };
        let area = BoxPrompt { x: 1, y: 0, width: width - 1, height: 1 };
        assert!(matches!(FixtureBackend.select(&embedding, &[point], Some(area)), Err(error) if error.code == "vision_failed"));
    }
}

#[test]
fn rejected_vision_prompts_explain_how_to_correct_each_problem() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let source = sample(&library, 64);
    let vision = Vision::configured(None, true);
    let long = "猫".repeat(MAX_TEXT_BYTES / "猫".len() + 1);
    let limit = MAX_TEXT_BYTES.to_string();
    for (text, reason) in [
        (" \t", "more than whitespace"),
        ("cat\0", "Remove the NUL"),
        (long.as_str(), limit.as_str()),
    ] {
        for error in [
            vision.text(&library, &source, text).unwrap_err(),
            vision.background(&library, &source, BackgroundMode::Text, Some(text)).unwrap_err(),
        ] {
            assert_eq!(error.code, "vision_invalid");
            let detail = error.localize();
            assert!(detail.contains(reason), "{detail}");
            if text == long {
                assert!(detail.contains("UTF-8 bytes"), "{detail}");
            }
        }
    }
    let exact = "é".repeat(MAX_TEXT_BYTES / "é".len());
    assert!(vision.text(&library, &source, &exact).is_ok());
}

struct CountedFixture {
    encodes: Arc<AtomicUsize>,
    revision: &'static str,
}

impl VisionBackend for CountedFixture {
    fn identity(&self) -> &str {
        self.revision
    }
    fn encode(&self, pixels: &Pixels) -> Result<Embedding, VisionError> {
        self.encodes.fetch_add(1, Relaxed);
        FixtureBackend.encode(pixels)
    }
    fn select(&self, embedding: &Embedding, points: &[Point], area: Option<BoxPrompt>) -> Result<Vec<MaskScores>, VisionError> {
        FixtureBackend.select(embedding, points, area)
    }
    fn text(&self, embedding: &Embedding, text: &str) -> Result<Vec<MaskScores>, VisionError> {
        FixtureBackend.text(embedding, text)
    }
    fn foreground(&self, pixels: &Pixels, mode: BackgroundMode) -> Result<MaskScores, VisionError> {
        FixtureBackend.foreground(pixels, mode)
    }
    fn depth(&self, pixels: &Pixels) -> Result<DepthScores, VisionError> {
        FixtureBackend.depth(pixels)
    }
}

#[test]
fn requests_reuse_encodings_for_identical_pixels_and_evict_the_least_recent() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let encodes = Arc::new(AtomicUsize::new(0));
    let vision = Vision::with_backend(
        Some(Box::new(CountedFixture { encodes: encodes.clone(), revision: "fixture:one:cpu" })),
        EngineMode::Fixture, Capabilities { points: true, ..Capabilities::default() },
    );
    let inputs: Vec<_> = (1..=9).map(|variant| sample(&library, variant)).collect();
    let request = |source: &str, x| vision.select(&library, source, &[point(x, PointLabel::Positive)], None).unwrap();
    request(&inputs[0], 1);
    request(&sample(&library, 1), 4);
    assert_eq!(encodes.load(Relaxed), 1);
    for source in &inputs[1..8] {
        request(source, 4);
    }
    request(&inputs[0], 1);
    request(&inputs[8], 4);
    request(&inputs[0], 4);
    assert_eq!(encodes.load(Relaxed), 9);
    request(&inputs[1], 1);
    assert_eq!(encodes.load(Relaxed), 10);
}

#[test]
fn encoding_is_single_flight_per_key_and_bounded_by_bytes() {
    let cache = Encodings::default();
    let key = blake3::hash(b"shared");
    let other = blake3::hash(b"other");
    let entry = || Embedding { source_size: (1, 1), width: 1, height: 1, values: Box::new([1.0]) };
    let start = Barrier::new(3);
    let calls = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let fetch = || {
            start.wait();
            cache.get(key, || {
                calls.fetch_add(1, Relaxed);
                assert!(cache.get(other, || Ok(entry())).is_ok(), "unrelated keys may run during encoding");
                Ok(entry())
            }).unwrap()
        };
        let first = scope.spawn(fetch);
        let second = scope.spawn(fetch);
        start.wait();
        assert!(Arc::ptr_eq(&first.join().unwrap(), &second.join().unwrap()));
    });
    assert_eq!(calls.load(Relaxed), 1);
    let half = cache::MAX_ENCODING_BYTES / (2 * size_of::<f32>());
    let large = || Embedding {
        source_size: (1, 1), width: half as u32, height: 1, values: vec![0.0; half].into_boxed_slice(),
    };
    let failure = blake3::hash(b"failure");
    assert_eq!(cache.get(failure, || Err(VisionError::failed("injected"))).err().unwrap().code, "vision_failed");
    assert!(cache.get(failure, || Ok(entry())).is_ok());
    let first_half = blake3::hash(b"first half");
    let second_half = blake3::hash(b"second half");
    cache.get(first_half, || Ok(large())).unwrap();
    cache.get(key, || panic!("one half still leaves room for small entries")).unwrap();
    cache.get(first_half, || panic!("the first half must remain cached")).unwrap();
    cache.get(second_half, || Ok(large())).unwrap();
    cache.get(first_half, || panic!("both halves fit the byte limit exactly")).unwrap();
    cache.get(key, || {
        calls.fetch_add(1, Relaxed);
        Ok(entry())
    }).unwrap();
    assert_eq!(calls.load(Relaxed), 2, "filling the byte budget evicts all earlier entries");
}

#[test]
fn depth_is_relative_and_cached_by_project_source_and_model_revision() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let project = root.path().join("a");
    let other = root.path().join("b");
    std::fs::create_dir(&project).unwrap();
    std::fs::create_dir(&other).unwrap();
    let source = sample(&library, 1);
    let configure = |revision| Vision::with_backend(
        Some(Box::new(CountedFixture { encodes: Arc::default(), revision })), EngineMode::Fixture,
        Capabilities { depth: true, ..Capabilities::default() },
    );
    let vision = configure("fixture:one:cpu");
    let initial = vision.depth(&library, &source, &project).unwrap();
    let cache_file = std::fs::read_dir(project.join("vision")).unwrap().next().unwrap().unwrap().path();
    assert!(!initial.cached);
    let decoded = image::open(library.input(&initial.input_id).unwrap()).unwrap();
    assert_eq!(decoded.color(), image::ColorType::L16);
    let decoded = decoded.into_luma16();
    assert_eq!(decoded.get_pixel(0, 0).0, [0]);
    assert_eq!(decoded.get_pixel(15, 7).0, [65535]);
    for current in [&vision, &configure("fixture:one:cpu")] {
        let hit = current.depth(&library, &source, &project).unwrap();
        assert!(hit.cached);
        assert_eq!(hit.input_id, initial.input_id);
    }
    assert!(!vision.depth(&library, &source, &other).unwrap().cached);
    assert!(!vision.depth(&library, &sample(&library, 2), &project).unwrap().cached);
    assert!(!configure("fixture:two:cpu").depth(&library, &source, &project).unwrap().cached);
    std::fs::write(&cache_file, b"not a PNG").unwrap();
    assert_eq!(vision.depth(&library, &source, &project).unwrap_err().code, "vision_failed");
    assert_eq!(std::fs::read(cache_file).unwrap(), b"not a PNG");
    for values in [vec![0.0, 0.0], vec![f32::INFINITY, 1.0]] {
        let scores = DepthScores { grid: Grid { width: 2, height: 1, values }, near_is_high: false };
        assert_eq!(depth_png(scores, (2, 1)).unwrap_err().code, "vision_failed");
    }
}

#[test]
fn no_live_graphs_does_not_implicitly_enable_the_fixture() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let source = sample(&library, 64);
    let unavailable = Vision::configured(None, false);
    let empty_live_config = Vision::configured(Some(VettedGraphs {
        graphs: Vec::new(),
        capabilities: Capabilities { text: true, ..Capabilities::default() },
        adapter: Box::new(|_run: Box<RunGraph>| -> Box<dyn VisionBackend> { panic!("an empty graph set cannot bind an adapter") }),
    }), true);
    for vision in [&unavailable, &empty_live_config] {
        assert_eq!(vision.status().backend, EngineMode::Unavailable);
        assert!(!vision.status().capabilities.text);
        assert_eq!(vision.text(&library, &source, "cat").unwrap_err().code, "vision_unavailable");
    }
    assert_eq!(Vision::configured(None, true).status().backend, EngineMode::Fixture);

    struct DriverProbe(Box<RunGraph>);
    impl VisionBackend for DriverProbe {
        fn identity(&self) -> &str {
            "test:missing-graph:cpu"
        }
        fn encode(&self, pixels: &Pixels) -> Result<Embedding, VisionError> {
            let mut outputs = (self.0)("encoder", vec![
                TensorInput { name: "input", shape: vec![1], values: vec![0.0].into() },
            ], &["output"])?;
            assert_eq!(outputs.len(), 1);
            let (shape, values) = outputs.remove(0);
            assert_eq!(shape, [1]);
            Ok(Embedding { source_size: (pixels.width, pixels.height), width: 1, height: 1, values: values.into_boxed_slice() })
        }
        fn select(&self, _: &Embedding, _: &[Point], _: Option<BoxPrompt>) -> Result<Vec<MaskScores>, VisionError> {
            unreachable!("points are not wired")
        }
        fn text(&self, _: &Embedding, _: &str) -> Result<Vec<MaskScores>, VisionError> {
            unreachable!("the encoder graph is missing")
        }
        fn foreground(&self, _: &Pixels, _: BackgroundMode) -> Result<MaskScores, VisionError> {
            unreachable!("background is not wired")
        }
        fn depth(&self, _: &Pixels) -> Result<DepthScores, VisionError> {
            unreachable!("depth is not wired")
        }
    }
    let live = Vision::configured(Some(VettedGraphs {
        graphs: vec![Graph {
            role: "encoder",
            revision: "test",
            path: root.path().join("missing.onnx"),
            byte_len: 5,
            sha256: <sha2::Sha256 as sha2::Digest>::digest(b"graph").into(),
            data: Vec::new(),
        }],
        capabilities: Capabilities { text: true, ..Capabilities::default() },
        adapter: Box::new(|run: Box<RunGraph>| -> Box<dyn VisionBackend> { Box::new(DriverProbe(run)) }),
    }), true);
    assert_eq!(live.status().backend, EngineMode::Onnx);
    assert!(live.status().capabilities.text);
    assert_eq!(live.text(&library, &source, "cat").unwrap_err().code, "vision_unavailable");
}

#[cfg(any(unix, windows))]
fn depth_link_tempdir() -> tempfile::TempDir {
    let base = std::env::temp_dir();
    #[cfg(windows)]
    let base = {
        use std::path::{Component, Path, PathBuf, Prefix};

        // cmd.exe can discard a UNC working directory before running mklink.
        let is_local_drive = |path: &Path| {
            path.is_absolute()
                && matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
                && matches!(std::fs::canonicalize(path).unwrap().components().next(),
                    Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::VerbatimDisk(_)))
        };
        if is_local_drive(&base) {
            base
        } else {
            let local = PathBuf::from(std::env::var_os("LOCALAPPDATA").expect("junction fixture requires a local directory"));
            assert!(is_local_drive(&local), "junction fixture requires a local drive: {}", local.display());
            local
        }
    };
    tempfile::Builder::new().prefix("depth-cache %TEMP% & ").tempdir_in(base).unwrap()
}

#[cfg(any(unix, windows))]
fn link_depth_fixture(project: &std::path::Path, target: &std::path::Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, project.join("vision")).unwrap();
    #[cfg(windows)]
    {
        let output = std::process::Command::new("cmd.exe")
            .current_dir(project)
            .args(["/D", "/C", "mklink", "/J", "vision"])
            .arg(target)
            .output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    }
    assert_eq!(
        std::fs::canonicalize(project.join("vision")).unwrap(),
        std::fs::canonicalize(project.join(target)).unwrap(),
    );
}

#[cfg(any(unix, windows))]
#[test]
fn depth_cache_rejects_a_linked_project_directory_before_read() {
    use std::{fs, path::Path};
    let root = depth_link_tempdir();
    let project = root.path().join("selected");
    let other = root.path().join("independent");
    fs::create_dir(&project).unwrap();
    fs::create_dir(&other).unwrap();
    let cache = DepthCache::default();
    let key = blake3::hash(b"same image and backend");
    let size = (2, 1);
    let bytes = depth_png(DepthScores {
        grid: Grid { width: 2, height: 1, values: vec![0.0, 1.0] },
        near_is_high: true,
    }, size).unwrap();
    assert_eq!(cache.get(&other, key, size, || Ok(bytes.clone())).unwrap(), (bytes.clone(), false));
    let foreign = other.join("vision");
    link_depth_fixture(&project, &Path::new("..").join("independent").join("vision"));
    let error = cache.get(&project, key, size, || panic!("invalid cache must not render")).unwrap_err();
    assert_eq!(error.code, "vision_failed");
    assert_eq!(error.detail, "depth cache directory");
    assert_eq!(cache.get(&other, key, size, || panic!("independent cache must still hit")).unwrap(), (bytes, true));
    assert_eq!(fs::read_dir(&foreign).unwrap().count(), 1);
}

#[cfg(any(unix, windows))]
#[test]
fn depth_cache_revalidates_a_directory_that_changes_during_render() {
    use std::{fs, path::Path};
    let root = depth_link_tempdir();
    let project = root.path().join("selected");
    let other = root.path().join("independent");
    fs::create_dir(&project).unwrap();
    fs::create_dir(&other).unwrap();
    let result = DepthCache::default().get(&project, blake3::hash(b"rendered"), (2, 1), || {
        link_depth_fixture(&project, &Path::new("..").join("independent"));
        Ok(vec![1, 2, 3])
    });
    assert_eq!(result.unwrap_err().detail, "depth cache directory");
    assert_eq!(fs::read_dir(&other).unwrap().count(), 0);
}

#[cfg(windows)]
#[test]
fn depth_cache_accepts_case_equivalent_directory_and_entry_names() {
    use std::fs;
    let project = tempfile::tempdir().unwrap();
    let directory = project.path().join("Vision");
    fs::create_dir(&directory).unwrap();
    let cache = DepthCache::default();
    let key = blake3::hash(b"case-equivalent entry");
    let size = (2, 1);
    let bytes = depth_png(DepthScores {
        grid: Grid { width: 2, height: 1, values: vec![0.0, 1.0] },
        near_is_high: true,
    }, size).unwrap();
    assert_eq!(cache.get(project.path(), key, size, || Ok(bytes.clone())).unwrap(), (bytes.clone(), false));

    let filename = format!("depth-v1-{}.png", key.to_hex());
    let original = directory.join(&filename);
    assert_eq!(fs::read(&original).unwrap(), bytes);
    fs::remove_file(original).unwrap();
    let uppercase = directory.join(filename.to_ascii_uppercase());
    fs::write(uppercase, &bytes).unwrap();
    let hit = cache.get(project.path(), key, size, || panic!("case-equivalent cache must hit")).unwrap();
    assert_eq!(hit, (bytes, true));
}

#[test]
fn depth_cache_rejects_broken_entries_without_staging() {
    use std::fs;
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("vision");
    fs::create_dir(&directory).unwrap();
    let cache = DepthCache::default();
    let key = blake3::hash(b"broken entry");
    let path = directory.join(format!("depth-v1-{}.png", key.to_hex()));
    let result = cache.get(root.path(), key, (2, 1), || {
        fs::create_dir(&path).unwrap();
        Ok(vec![1, 2, 3])
    });
    assert_eq!(result.unwrap_err().detail, "depth cache entry");
    let error = cache.get(root.path(), key, (2, 1), || panic!("invalid entry must not render")).unwrap_err();
    assert_eq!(error.code, "vision_failed");
    assert_eq!(error.detail, "depth cache entry");
    let entries: Vec<_> = fs::read_dir(directory).unwrap().map(|entry| entry.unwrap().path()).collect();
    assert_eq!(entries, vec![path]);
}

#[cfg(unix)]
#[test]
fn depth_cache_never_publishes_to_a_sibling_entry_target() {
    use std::fs;
    let project = tempfile::tempdir().unwrap();
    let directory = project.path().join("vision");
    fs::create_dir(&directory).unwrap();
    let sibling = directory.join("keep.png");
    fs::write(&sibling, b"unchanged").unwrap();
    let key = blake3::hash(b"linked entry");
    let path = directory.join(format!("depth-v1-{}.png", key.to_hex()));
    let result = DepthCache::default().get(project.path(), key, (2, 1), || {
        std::os::unix::fs::symlink("keep.png", &path).unwrap();
        Ok(vec![1, 2, 3])
    });
    assert_eq!(result.unwrap_err().detail, "depth cache entry");
    assert_eq!(fs::read(&sibling).unwrap(), b"unchanged");
    assert_eq!(fs::read_link(&path).unwrap(), std::path::Path::new("keep.png"));
    assert_eq!(fs::read_dir(directory).unwrap().count(), 2);
}

#[test]
fn edgetam_vetted_requires_installed_graphs_and_exposes_points_only() {
    let empty = tempfile::tempdir().unwrap();
    let approved = vetted(&empty.path().join("models"));
    assert!(approved.is_none());
    let unavailable = Vision::configured(approved, false);
    assert_eq!(unavailable.status().backend, EngineMode::Unavailable);
    assert_eq!(
        serde_json::to_value(unavailable.status()).unwrap(),
        serde_json::json!({"backend":"unavailable","points":false,"text":false,"background":false,"depth":false}),
    );

    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("models").join("aux").join("vision").join("EdgeTAM-ONNX");
    std::fs::create_dir_all(&directory).unwrap();
    for (name, bytes) in [
        ("vision_encoder.onnx", b"vision graph".as_slice()),
        ("onnx_prompt_encoder_mask_decoder_int8.onnx", b"prompt graph".as_slice()),
        ("vision_encoder.onnx_data", b"vision data".as_slice()),
        ("prompt_encoder_mask_decoder_int8.onnx_data", b"prompt data".as_slice()),
    ] {
        std::fs::write(directory.join(name), bytes).unwrap();
    }
    let approved = vetted(&root.path().join("models")).expect("all four files present");
    assert!(approved.capabilities.points);
    assert!(!approved.capabilities.text && !approved.capabilities.background && !approved.capabilities.depth);
    let vision = Vision::configured(Some(approved), false);
    assert_eq!(vision.status().backend, EngineMode::Onnx);
    assert_eq!(
        serde_json::to_value(vision.status()).unwrap(),
        serde_json::json!({"backend":"onnx","points":true,"text":false,"background":false,"depth":false}),
    );
}

#[test]
fn edgetam_rejects_tampered_graphs_without_loading_them() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let source = sample(&library, 64);
    let directory = root.path().join("models").join("aux").join("vision").join("EdgeTAM-ONNX");
    std::fs::create_dir_all(&directory).unwrap();
    for name in [
        "vision_encoder.onnx",
        "onnx_prompt_encoder_mask_decoder_int8.onnx",
        "vision_encoder.onnx_data",
        "prompt_encoder_mask_decoder_int8.onnx_data",
    ] {
        std::fs::write(directory.join(name), b"tampered").unwrap();
    }
    let approved = vetted(&root.path().join("models")).expect("all four files present");
    let vision = Vision::configured(Some(approved), false);
    let point = Point { x: 1, y: 1, label: PointLabel::Positive };
    let error = vision.select(&library, &source, &[point], None).unwrap_err();
    assert_eq!(error.code, "vision_failed");
    assert_eq!(error.detail, "graph length");
}

#[test]
fn edgetam_preprocess_normalizes_resized_rgb_planes() {
    let plane = 1024 * 1024;
    let black = Pixels { width: 2, height: 2, channels: 3, data: vec![0; 2 * 2 * 3] };
    let values = pixels_input(&black).unwrap();
    assert_eq!(values.len(), 3 * plane);
    let expected = [(-0.485_f32) / 0.229, (-0.456_f32) / 0.224, (-0.406_f32) / 0.225];
    for (channel, expected) in expected.into_iter().enumerate() {
        for index in [0, plane / 2, plane - 1] {
            assert!((values[channel * plane + index] - expected).abs() < 1e-5, "{channel} {index}");
        }
    }
    let white = Pixels { width: 4, height: 4, channels: 3, data: vec![255; 4 * 4 * 3] };
    let values = pixels_input(&white).unwrap();
    let expected = [(1.0_f32 - 0.485) / 0.229, (1.0 - 0.456) / 0.224, (1.0 - 0.406) / 0.225];
    for (channel, expected) in expected.into_iter().enumerate() {
        assert!((values[channel * plane] - expected).abs() < 1e-5);
    }
    let invalid = Pixels { width: 2, height: 2, channels: 4, data: vec![0; 2 * 2 * 4] };
    assert_eq!(pixels_input(&invalid).unwrap_err().code, "vision_failed");
}

#[test]
fn edgetam_embedding_layout_concatenates_the_three_maps() {
    let outputs: Vec<TensorOutput> = vec![
        (vec![1, 32, 256, 256], vec![1.0_f32; 32 * 256 * 256]),
        (vec![1, 64, 128, 128], vec![2.0_f32; 64 * 128 * 128]),
        (vec![1, 256, 64, 64], vec![3.0_f32; 256 * 64 * 64]),
    ];
    let embedding = assemble_embedding(outputs, (640, 480)).unwrap();
    assert_eq!(embedding.source_size, (640, 480));
    assert_eq!((embedding.width, embedding.height), (4096, 1024));
    assert_eq!(embedding.values.len(), 4096 * 1024);
    assert_eq!(embedding.values.len(), 32 * 256 * 256 + 64 * 128 * 128 + 256 * 64 * 64);
    assert_eq!(embedding.values[0], 1.0);
    assert_eq!(embedding.values[32 * 256 * 256], 2.0);
    assert_eq!(embedding.values[32 * 256 * 256 + 64 * 128 * 128], 3.0);
    assert_eq!(*embedding.values.last().unwrap(), 3.0);
    let wrong = vec![
        (vec![0, 32, 256, 256], vec![0.0_f32; 32 * 256 * 256]),
        (vec![1, 64, 128, 128], vec![0.0_f32; 64 * 128 * 128]),
        (vec![1, 256, 64, 64], vec![0.0_f32; 256 * 64 * 64]),
    ];
    assert_eq!(assemble_embedding(wrong, (1, 1)).err().unwrap().detail, "embedding shape");
    assert_eq!(assemble_embedding(Vec::new(), (1, 1)).err().unwrap().detail, "embedding outputs");
}

#[test]
fn edgetam_prompt_tensors_scale_points_and_boxes() {
    let mut values = vec![0.0_f32; 4096 * 1024];
    values[0] = 1.0;
    values[32 * 256 * 256] = 2.0;
    values[32 * 256 * 256 + 64 * 128 * 128] = 3.0;
    let embedding = Embedding { source_size: (2048, 1024), width: 4096, height: 1024, values: values.into_boxed_slice() };
    let points = [
        Point { x: 1024, y: 512, label: PointLabel::Positive },
        Point { x: 0, y: 0, label: PointLabel::Negative },
    ];
    let inputs = build_inputs(&embedding, &points, None).unwrap();
    assert_eq!(inputs.iter().map(|input| input.name).collect::<Vec<_>>(), [
        "input_points", "input_labels", "input_boxes",
        "image_embeddings.0", "image_embeddings.1", "image_embeddings.2",
    ]);
    assert_eq!(inputs[0].shape, [1, 1, 2, 2]);
    let TensorValues::F32(coordinates) = &inputs[0].values else { panic!("points f32") };
    assert_eq!(coordinates.as_slice(), [512.0_f32, 512.0, 0.0, 0.0].as_slice());
    assert_eq!(inputs[1].shape, [1, 1, 2]);
    let TensorValues::I64(labels) = &inputs[1].values else { panic!("labels i64") };
    assert_eq!(labels.as_slice(), [1_i64, 0].as_slice());
    assert_eq!(inputs[2].shape, [1, 0, 4]);
    let TensorValues::F32(boxes) = &inputs[2].values else { panic!("boxes f32") };
    assert!(boxes.is_empty());
    assert_eq!(inputs[3].shape, [1, 32, 256, 256]);
    assert_eq!(inputs[4].shape, [1, 64, 128, 128]);
    assert_eq!(inputs[5].shape, [1, 256, 64, 64]);
    for (input, expected) in inputs[3..].iter().zip([1.0_f32, 2.0, 3.0]) {
        let TensorValues::F32(values) = &input.values else { panic!("embedding f32") };
        assert_eq!(values.len(), input.shape.iter().product::<usize>());
        assert_eq!(values[0], expected);
    }

    let area = BoxPrompt { x: 512, y: 256, width: 1024, height: 512 };
    let inputs = build_inputs(&embedding, &[], Some(area)).unwrap();
    assert_eq!(inputs[0].shape, [1, 1, 0, 2]);
    assert_eq!(inputs[1].shape, [1, 1, 0]);
    assert_eq!(inputs[2].shape, [1, 1, 4]);
    let TensorValues::F32(boxes) = &inputs[2].values else { panic!("boxes f32") };
    assert_eq!(boxes.as_slice(), [256.0_f32, 256.0, 768.0, 768.0].as_slice());
    assert_eq!(build_inputs(&embedding, &[], None).err().unwrap().code, "vision_invalid");
    let flat = BoxPrompt { x: 0, y: 0, width: 0, height: 1 };
    assert_eq!(build_inputs(&embedding, &[], Some(flat)).err().unwrap().code, "vision_invalid");
}

#[test]
fn edgetam_selection_picks_the_best_candidate_and_applies_sigmoid() {
    let iou_shape = [1, 2, 3];
    let iou_scores = [0.1_f32, 0.9, 0.5, 0.7, 0.2, 0.3];
    let mask_shape = [1, 2, 3, 256, 256];
    let mask = 256 * 256;
    let mut logits = vec![100.0_f32; 2 * 3 * mask];
    for value in &mut logits[(0 * 3 + 1) * mask..(0 * 3 + 2) * mask] {
        *value = 2.0;
    }
    for value in &mut logits[(1 * 3 + 0) * mask..(1 * 3 + 1) * mask] {
        *value = -2.0;
    }
    let masks = select_masks(&iou_shape, &iou_scores, &mask_shape, &logits).unwrap();
    assert_eq!(masks.len(), 2);
    let sigmoid = |value: f32| 1.0 / (1.0 + (-value).exp());
    for (mask, expected) in masks.iter().zip([sigmoid(2.0), sigmoid(-2.0)]) {
        assert_eq!((mask.0.width, mask.0.height), (256, 256));
        assert_eq!(mask.0.values.len(), 256 * 256);
        assert!(mask.0.values.iter().all(|&value| (value - expected).abs() < 1e-6));
    }
    let mut bad_iou = iou_scores;
    bad_iou[1] = f32::NAN;
    assert_eq!(select_masks(&iou_shape, &bad_iou, &mask_shape, &logits).err().unwrap().detail, "iou scores");
    let mut bad_logits = logits.clone();
    bad_logits[(0 * 3 + 1) * mask] = f32::INFINITY;
    assert_eq!(select_masks(&iou_shape, &iou_scores, &mask_shape, &bad_logits).err().unwrap().detail, "mask logits");
    assert_eq!(select_masks(&iou_shape, &iou_scores, &[1, 2, 3, 128, 256], &logits).err().unwrap().detail, "mask shape");
}

#[test]
#[ignore = "needs EdgeTAM graphs via ART_VISION_TEST_MODELS and ORT_DYLIB_PATH"]
fn benchmark_interactive_selection() {
    let models = std::path::PathBuf::from(std::env::var_os("ART_VISION_TEST_MODELS").expect("model directory"));
    let cuda = std::env::var_os("ART_VISION_TEST_CUDA").is_some_and(|v| v == "1");
    let mut approved = if std::env::var_os("ART_VISION_INSTALLED").is_some() {
        edge::vetted_on(&models, cuda).expect("installed selection graphs")
    } else {
        vetted(&models).expect("EdgeTAM graphs")
    };
    if let Some(path) = std::env::var_os("ART_VISION_COMPARE") {
        let path = std::path::PathBuf::from(path);
        let name = path.file_name().unwrap().to_str().unwrap();
        let mut matched = false;
        for (model, index, file, length, digest, data, size, data_hash) in [
            ("EdgeTAM-ONNX", 1, "prompt_encoder_mask_decoder.onnx", 213114, "d3668299ec3edf70fbb139ec642b54bf3d4be453fd1b688a6b5938e0856fe546", "prompt_encoder_mask_decoder.onnx_data", 20958208, "dfa2125e30d08d388732f20c18fb63ab0f0f590cd270eb307f0c2b65919d1be8"),
            ("sam2.1-hiera-tiny-ONNX", 0, "vision_encoder.onnx", 354238, "4f30aacd3aaefbca81a0b7fe4c1fc96345570ea0a6f80ced599493d1b3be2e8c", "vision_encoder.onnx_data", 134084864, "e83df9866a5afe68ea7f0f721f18f65137fc3acbf0da1c74e946d363e09c69cc"),
            ("sam2.1-hiera-tiny-ONNX", 1, "prompt_encoder_mask_decoder.onnx", 213114, "874414704c5d686db7d206a35f6e15d26563d50c8c4468fccc6739bd7e491dcf", "prompt_encoder_mask_decoder.onnx_data", 20958208, "e9874d900dd4134ed60eab1e97910327c2419e0b2954485d8fd6e7f1a1470f47"),
            ("sam2.1-hiera-large-ONNX", 0, "vision_encoder.onnx", 1350487, "ad3a8161c6bd6d8beea811300c60e20d626035feaa3c19622ace27b22e25bec8", "vision_encoder.onnx_data", 888587456, "88c501a65b6aaeac99b65a275f3f559727404283930d107d499fda8714ba7e5a"),
            ("sam2.1-hiera-large-ONNX", 1, "prompt_encoder_mask_decoder.onnx", 213114, "a21b3b09f6e5f5838d630d92a150914ca58f8f58b603b8f53fc32b03da982203", "prompt_encoder_mask_decoder.onnx_data", 20958208, "bfdcd4f7ee04298a82fe1aaf1bd7b8edf544d36901e1a886f01892fb915bd63c"),
        ] {
            if name != model { continue; }
            let graph = &mut approved.graphs[index];
            graph.path = path.join("onnx").join(file);
            graph.byte_len = length;
            graph.sha256 = edge::sha256(digest);
            graph.data = vec![DataFile { name: data, byte_len: size, sha256: edge::sha256(data_hash) }];
            matched = true;
        }
        assert!(matched, "unknown comparison graph");
    }
    let backend = approved.bind_on(cuda);
    println!("selection backend: {}", backend.identity());
    let cases = std::env::var("ART_VISION_CASES").expect("JSON list of image, x, y, left, top, right, bottom in thousandths");
    let cases: Vec<(String, u32, u32, u32, u32, u32, u32)> = serde_json::from_str(&cases).unwrap();
    let out = std::env::var_os("ART_VISION_BENCH_OUTPUT").map(std::path::PathBuf::from);
    for (index, (file, x, y, left, top, right, bottom)) in cases.iter().enumerate() {
        let rgb = image::open(file).unwrap().into_rgb8();
        let (width, height) = rgb.dimensions();
        let pixels = Pixels { width, height, channels: 3, data: rgb.into_raw() };
        let start = std::time::Instant::now();
        let embedding = backend.encode(&pixels).unwrap();
        let encoded = start.elapsed();
        let area = BoxPrompt { x: left * width / 1000, y: top * height / 1000,
            width: (right - left) * width / 1000, height: (bottom - top) * height / 1000 };
        let mut samples = Vec::new();
        for step in 0..=10 {
            let point = Point { x: (x + step) * width / 1000, y: y * height / 1000, label: PointLabel::Positive };
            let started = std::time::Instant::now();
            let selected = if step == 10 { backend.select(&embedding, &[], Some(area.clone())) }
                else { backend.select(&embedding, &[point], None) }.unwrap();
            samples.push(started.elapsed());
            if !matches!(step, 0 | 9 | 10) { continue; }
            let grid = &selected[0].0;
            let bounds = mask_bounds(grid, (width, height));
            println!("case={index} step={step} bounds={bounds:?}");
            if let Some(dir) = &out {
                let mask = image::GrayImage::from_fn(grid.width, grid.height, |x,y| {
                    image::Luma([if grid.values[(y * grid.width + x) as usize] >= 0.5 {255} else {0}])
                });
                mask.save(dir.join(format!("mask-{cuda}-{index}-{step}.png"))).unwrap();
            }
        }
        samples[1..10].sort();
        println!("cuda={cuda} case={index} encode={encoded:?} first_point={:?} point_median={:?} box={:?}", samples[0], samples[5], samples[10]);
    }
}

#[test]
#[ignore = "needs EdgeTAM graphs via ART_VISION_TEST_MODELS and ORT_DYLIB_PATH"]
fn the_live_edgetam_backend_selects_an_object() {
    use std::path::PathBuf;

    let models = std::env::var_os("ART_VISION_TEST_MODELS").map(PathBuf::from).expect("ART_VISION_TEST_MODELS");
    let approved = vetted(&models).expect("EdgeTAM graphs");
    let backend = if std::env::var_os("ART_VISION_TEST_VULKAN").is_some() {
        let root = models.parent().unwrap();
        assert!(super::vulkan::available(root));
        approved.bind_plan(std::sync::Arc::new(super::session::SessionPlan::vulkan(root)))
    } else {
        approved.bind()
    };
    assert_eq!(backend.identity(), "edgetam-fp32v-int8d-1024");

    let mut data = vec![240_u8; 256 * 256 * 3];
    for y in 72..184 {
        for x in 80..176 {
            let offset = (y * 256 + x) * 3;
            data[offset..offset + 3].copy_from_slice(&[32, 48, 192]);
        }
    }
    let pixels = Pixels { width: 256, height: 256, channels: 3, data };
    let embedding = backend.encode(&pixels).unwrap();
    assert_eq!(embedding.source_size, (256, 256));
    assert_eq!((embedding.width, embedding.height), (4096, 1024));
    assert_eq!(embedding.values.len(), 4096 * 1024);

    let point = Point { x: 128, y: 128, label: PointLabel::Positive };
    let masks = backend.select(&embedding, &[point], None).unwrap();
    assert_eq!(masks.len(), 1);
    let grid = &masks[0].0;
    assert_eq!((grid.width, grid.height), (256, 256));
    assert!(grid.values.iter().all(|value| value.is_finite() && (0.0..=1.0).contains(value)));
    let covered = grid.values.iter().filter(|&&value| value >= 0.5).count();
    println!("[OK] live EdgeTAM point mask: grid {}x{}, covered {covered} cells, bounds {:?}", grid.width, grid.height, mask_bounds(grid, (256, 256)));
    assert_eq!(mask_bounds(grid, (256, 256)), Some(BoxPrompt { x: 80, y: 72, width: 96, height: 112 }), "the clicked rectangle must be selected, covered {covered}");
    assert!(covered > 9000, "the clicked rectangle must be selected, covered {covered}");

    let boxed = backend.select(&embedding, &[], Some(BoxPrompt { x: 64, y: 64, width: 128, height: 128 })).unwrap();
    assert_eq!(boxed.len(), 1);
    let covered = boxed[0].0.values.iter().filter(|&&value| value >= 0.5).count();
    println!("[OK] live EdgeTAM box mask: grid 256x256, covered {covered} cells, bounds {:?}", mask_bounds(&boxed[0].0, (256, 256)));
    let selected = mask_bounds(&boxed[0].0, (256, 256)).expect("boxed rectangle bounds");
    let near = |value: u32, expected: u32| (i64::from(value) - i64::from(expected)).abs() <= 8;
    assert!(covered > 9000 && selected.y == 72 && selected.height == 112 && near(selected.x, 80) && near(selected.width, 96),
        "the boxed rectangle must be selected, covered {covered}, bounds {selected:?}");

    assert_eq!(backend.text(&embedding, "cat").err().unwrap().code, "vision_unavailable");
    assert_eq!(backend.foreground(&pixels, BackgroundMode::Fast).err().unwrap().code, "vision_unavailable");
    assert_eq!(backend.depth(&pixels).err().unwrap().code, "vision_unavailable");

    if let Some(path) = std::env::var_os("ART_VISION_TEST_IMAGE") {
        let path = PathBuf::from(path);
        let image = if matches!(path.extension().and_then(|value| value.to_str()), Some("jph" | "jxl")) {
            crate::library::open_picture(&path).expect("picture decode")
        } else {
            image::open(&path).expect("image open")
        };
        let rgb = image.to_rgb8();
        let (width, height) = (rgb.width(), rgb.height());
        let pixels = Pixels { width, height, channels: 3, data: rgb.into_raw() };
        let embedding = backend.encode(&pixels).unwrap();
        let center = Point { x: width / 2, y: height / 2, label: PointLabel::Positive };
        let masks = backend.select(&embedding, &[center], None).unwrap();
        let grid = &masks[0].0;
        let covered = grid.values.iter().filter(|&&value| value >= 0.5).count();
        println!("[OK] live EdgeTAM image {width}x{height} point ({}, {}): covered {covered} cells, bounds {:?}", center.x, center.y, mask_bounds(grid, (width, height)));
    }
}


#[test]
fn sam3_vetted_requires_installed_graphs_and_exposes_text_only() {
    let empty = tempfile::tempdir().unwrap();
    assert!(sam3::vetted(&empty.path().join("models")).is_none());
    let root = tempfile::tempdir().unwrap();
    let models = root.path().join("models");
    let directory = models.join("aux").join("vision").join("KitsuMate-sam3-onnx");
    std::fs::create_dir_all(&directory).unwrap();
    for name in ["onnx_vision_encoder_q4.onnx", "onnx_text_encoder_q4.onnx", "onnx_decoder_q4.onnx", "tokenizer.json"] {
        std::fs::write(directory.join(name), b"graph").unwrap();
    }
    let approved = sam3::vetted(&models).expect("all four files present");
    assert!(approved.capabilities.text);
    assert!(!approved.capabilities.points && !approved.capabilities.background && !approved.capabilities.depth);
    let vision = Vision::configured(Some(approved), false);
    assert_eq!(vision.status().backend, EngineMode::Onnx);
    assert_eq!(
        serde_json::to_value(vision.status()).unwrap(),
        serde_json::json!({"backend":"onnx","points":false,"text":true,"background":false,"depth":false}),
    );

    let edge = models.join("aux").join("vision").join("EdgeTAM-ONNX");
    std::fs::create_dir_all(&edge).unwrap();
    for (name, bytes) in [
        ("vision_encoder.onnx", b"vision graph".as_slice()),
        ("onnx_prompt_encoder_mask_decoder_int8.onnx", b"prompt graph".as_slice()),
        ("vision_encoder.onnx_data", b"vision data".as_slice()),
        ("prompt_encoder_mask_decoder_int8.onnx_data", b"prompt data".as_slice()),
    ] {
        std::fs::write(edge.join(name), bytes).unwrap();
    }
    let incomplete = Vision::load_on(&models, false);
    assert!(incomplete.selection_models().is_empty());
    // Sparse test files model a complete installation without bypassing SHA checks at inference.
    for graph in vetted(&models).unwrap().graphs.into_iter().chain(sam3::vetted(&models).unwrap().graphs) {
        std::fs::File::create(&graph.path).unwrap().set_len(graph.byte_len).unwrap();
        for data in graph.data {
            std::fs::File::create(graph.path.parent().unwrap().join(data.name)).unwrap().set_len(data.byte_len).unwrap();
        }
    }
    assert_eq!(Vision::load_on(&models, false).selection_models(), ["EdgeTAM"]);
    std::fs::File::create(directory.join("tokenizer.json")).unwrap().set_len(3_642_073).unwrap();
    let combined = Vision::load_on(&models, false);
    assert_eq!(combined.selection_models(), ["EdgeTAM", "SAM 3"]);
    assert_eq!(combined.status().backend, EngineMode::Onnx);
    assert_eq!(
        serde_json::to_value(combined.status()).unwrap(),
        serde_json::json!({"backend":"onnx","points":true,"text":true,"background":false,"depth":false}),
    );
}

#[test]
fn sam3_rejects_tampered_graphs_without_loading_them() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let source = sample(&library, 64);
    let models = root.path().join("models");
    let directory = models.join("aux").join("vision").join("KitsuMate-sam3-onnx");
    std::fs::create_dir_all(&directory).unwrap();
    for name in ["onnx_vision_encoder_q4.onnx", "onnx_text_encoder_q4.onnx", "onnx_decoder_q4.onnx", "tokenizer.json"] {
        std::fs::write(directory.join(name), b"tampered").unwrap();
    }
    let approved = sam3::vetted(&models).expect("all four files present");
    let vision = Vision::configured(Some(approved), false);
    let error = vision.text(&library, &source, "cat").unwrap_err();
    assert_eq!(error.code, "vision_failed");
    assert_eq!(error.detail, "graph length");
}

#[test]
fn sam3_preprocess_normalizes_resized_rgb_planes() {
    let plane = sam3::IMAGE_SIZE as usize * sam3::IMAGE_SIZE as usize;
    let black = Pixels { width: 2, height: 2, channels: 3, data: vec![0; 2 * 2 * 3] };
    let values = sam3::pixels_input(&black).unwrap();
    assert_eq!(values.len(), 3 * plane);
    for channel in 0..3 {
        for index in [0, plane / 2, plane - 1] {
            assert!((values[channel * plane + index] + 1.0).abs() < 1e-6, "{channel} {index}");
        }
    }
    let white = Pixels { width: 4, height: 4, channels: 3, data: vec![255; 4 * 4 * 3] };
    let values = sam3::pixels_input(&white).unwrap();
    for channel in 0..3 {
        assert!((values[channel * plane] - 1.0).abs() < 1e-6);
    }
    let invalid = Pixels { width: 2, height: 2, channels: 4, data: vec![0; 2 * 2 * 4] };
    assert_eq!(sam3::pixels_input(&invalid).unwrap_err().code, "vision_failed");
}

#[test]
fn sam3_embedding_layout_concatenates_the_four_maps() {
    let fpn0 = 256 * 288 * 288;
    let fpn1 = 256 * 144 * 144;
    let fpn2 = 256 * 72 * 72;
    let outputs: Vec<TensorOutput> = vec![
        (vec![1, 256, 288, 288], vec![1.0_f32; fpn0]),
        (vec![1, 256, 144, 144], vec![2.0_f32; fpn1]),
        (vec![1, 256, 72, 72], vec![3.0_f32; fpn2]),
        (vec![1, 256, 72, 72], vec![4.0_f32; fpn2]),
    ];
    let embedding = sam3::assemble_embedding(outputs, (640, 480)).unwrap();
    assert_eq!(embedding.source_size, (640, 480));
    assert_eq!((embedding.width, embedding.height), (sam3::EMBEDDING_WIDTH, sam3::EMBEDDING_HEIGHT));
    assert_eq!(embedding.values.len(), sam3::EMBEDDING_LEN);
    assert_eq!(embedding.values[0], 1.0);
    assert_eq!(embedding.values[fpn0], 2.0);
    assert_eq!(embedding.values[fpn0 + fpn1], 3.0);
    assert_eq!(embedding.values[fpn0 + fpn1 + fpn2], 4.0);
    assert_eq!(*embedding.values.last().unwrap(), 4.0);
    let wrong = vec![
        (vec![0, 256, 288, 288], vec![0.0_f32; fpn0]),
        (vec![1, 256, 144, 144], vec![0.0_f32; fpn1]),
        (vec![1, 256, 72, 72], vec![0.0_f32; fpn2]),
        (vec![1, 256, 72, 72], vec![0.0_f32; fpn2]),
    ];
    assert_eq!(sam3::assemble_embedding(wrong, (1, 1)).err().unwrap().detail, "embedding shape");
    assert_eq!(sam3::assemble_embedding(Vec::new(), (1, 1)).err().unwrap().detail, "embedding outputs");
}

#[test]
fn sam3_decoder_filters_queries_by_score_and_applies_sigmoid() {
    let queries = 200;
    let side = sam3::MASK_SIDE;
    let pixels = side * side;
    let mut scores = vec![0.4_f32; queries];
    scores[0] = 0.9;
    scores[5] = 0.75;
    let mut logits = vec![-100.0_f32; queries * pixels];
    logits[0] = 2.0;
    logits[5 * pixels] = -2.0;
    let outputs = vec![(vec![1, queries], scores.clone()), (vec![1, queries, side, side], logits.clone())];
    let masks = sam3::decoder_masks(outputs).unwrap();
    assert_eq!(masks.len(), 2);
    for (mask, expected) in masks.iter().zip([2.0_f32, -2.0]) {
        let sigmoid = 1.0 / (1.0 + (-expected).exp());
        assert_eq!((mask.0.width as usize, mask.0.height as usize), (side, side));
        assert_eq!(mask.0.values.len(), pixels);
        assert!((mask.0.values[0] - sigmoid).abs() < 1e-6);
    }
    let mut bad_scores = scores.clone();
    bad_scores[1] = f32::NAN;
    assert_eq!(
        sam3::decoder_masks(vec![(vec![1, queries], bad_scores), (vec![1, queries, side, side], logits.clone())]).err().unwrap().detail,
        "text scores",
    );
    let mut bad_logits = logits;
    bad_logits[0] = f32::INFINITY;
    assert_eq!(
        sam3::decoder_masks(vec![(vec![1, queries], scores), (vec![1, queries, side, side], bad_logits)]).err().unwrap().detail,
        "mask logits",
    );
    assert_eq!(
        sam3::decoder_masks(vec![(vec![1, queries], vec![0.0; queries]), (vec![1, queries, 128, side], vec![0.0; queries * 128 * side])])
            .err().unwrap().detail,
        "mask shape",
    );
}

#[test]
fn sam3_tokenizer_matches_clip_bpe_behavior() {
    let raw = r#"{"added_tokens":[{"id":49406,"content":"<|startoftext|>","special":true},{"id":49407,"content":"<|endoftext|>","special":true}],"model":{"type":"BPE","unk_token":"<|endoftext|>","end_of_word_suffix":"</w>","fuse_unk":false,"vocab":{"<|startoftext|>":49406,"<|endoftext|>":49407,"c":0,"a":1,"t":2,"ca":3,"t</w>":4,"cat</w>":5,"!</w>":7},"merges":[["c","a"],["ca","t</w>"]]}}"#;
    let tokenizer = sam3::Tokenizer::parse(raw).unwrap();
    let (ids, mask) = tokenizer.encode("CAT");
    assert_eq!(&ids[..4], &[49406, 5, 49407, 49407]);
    assert_eq!(&mask[..4], &[1, 1, 1, 0]);
    assert_eq!(ids.len(), sam3::TEXT_LEN);
    assert_eq!(mask.len(), sam3::TEXT_LEN);
    let (ids, mask) = tokenizer.encode("cat!");
    assert_eq!(&ids[..4], &[49406, 5, 7, 49407]);
    assert_eq!(&mask[..5], &[1, 1, 1, 1, 0]);
    let many = vec!["cat"; 40].join(" ");
    let (ids, mask) = tokenizer.encode(&many);
    assert_eq!(ids.len(), sam3::TEXT_LEN);
    assert!(ids[1..31].iter().all(|&id| id == 5));
    assert_eq!((ids[0], ids[31]), (49406, 49407));
    assert!(mask.iter().all(|&flag| flag == 1));
    let (ids, _) = tokenizer.encode("<|endoftext|>");
    assert_eq!(&ids[..3], &[49406, 49407, 49407]);
    assert_eq!(sam3::byte_to_unicode(32), 'Ġ');
    assert_eq!(sam3::byte_to_unicode(10), 'Ċ');
    assert_eq!(sam3::byte_to_unicode(173), 'Ń');
    assert_eq!(sam3::byte_to_unicode(b'a'), 'a');
    assert!(sam3::Tokenizer::parse("{}").is_err());
}

#[test]
fn select_and_text_accept_input_pictures_without_a_work() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let mut picture = image::RgbImage::from_pixel(4, 2, image::Rgb([0, 0, 0]));
    picture.put_pixel(1, 0, image::Rgb([255, 0, 0]));
    picture.put_pixel(3, 0, image::Rgb([0, 255, 0]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(picture).write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    let input = library.add_input(bytes.get_ref()).unwrap();
    let vision = Vision::configured(None, true);
    let selected = vision.select_input(&library, &input.id, &[Point { x: 1, y: 0, label: PointLabel::Positive }], None).unwrap();
    assert_eq!((selected.width, selected.height), (4, 2));
    assert_eq!(selected.masks.len(), 1);
    assert_eq!(selected.masks[0].bounds, BoxPrompt { x: 1, y: 0, width: 1, height: 1 });
    let text = vision.text_input(&library, &input.id, "cat").unwrap();
    assert_eq!((text.width, text.height), (4, 2));
    assert_eq!(text.masks.len(), 2);
    let union = mask(&library, text.union_input_id.as_ref().unwrap());
    assert_eq!([0, 1, 2, 3].map(|x| union.get_pixel(x, 0).0[0]), [0, 255, 0, 255]);
    let missing = vision.select_input(&library, "missing", &[Point { x: 0, y: 0, label: PointLabel::Positive }], None).unwrap_err();
    assert_eq!(missing.code, "work_not_found");
    let work = sample(&library, 64);
    assert_eq!(vision.text(&library, &work, "cat").unwrap().masks.len(), 3);
}

#[test]
#[ignore = "needs SAM 3 graphs via ART_VISION_TEST_MODELS and ORT_DYLIB_PATH"]
fn the_live_sam3_backend_selects_an_object_by_text() {
    use std::path::PathBuf;

    let models = std::env::var_os("ART_VISION_TEST_MODELS").map(PathBuf::from).expect("ART_VISION_TEST_MODELS");
    let approved = sam3::vetted(&models).expect("SAM 3 graphs");
    let backend = if std::env::var_os("ART_VISION_TEST_VULKAN").is_some() {
        let root = models.parent().unwrap();
        assert!(super::vulkan::available(root));
        approved.bind_plan(std::sync::Arc::new(super::session::SessionPlan::vulkan(root)))
    } else {
        approved.bind()
    };
    assert_eq!(backend.identity(), "sam3-kitsumate-q4-1008");

    let (pixels, image_given) = if let Some(path) = std::env::var_os("ART_VISION_TEST_IMAGE") {
        let path = PathBuf::from(path);
        let image = if matches!(path.extension().and_then(|value| value.to_str()), Some("jph" | "jxl")) {
            crate::library::open_picture(&path).expect("picture decode")
        } else {
            image::open(&path).expect("image open")
        };
        let image = image.to_rgb8();
        let (width, height) = (image.width(), image.height());
        (Pixels { width, height, channels: 3, data: image.into_raw() }, true)
    } else {
        let mut data = vec![240_u8; 256 * 256 * 3];
        for y in 72..184 {
            for x in 80..176 {
                let offset = (y * 256 + x) * 3;
                data[offset..offset + 3].copy_from_slice(&[32, 48, 192]);
            }
        }
        (Pixels { width: 256, height: 256, channels: 3, data }, false)
    };
    let embedding = backend.encode(&pixels).unwrap();
    assert_eq!(embedding.source_size, (pixels.width, pixels.height));
    assert_eq!((embedding.width, embedding.height), (sam3::EMBEDDING_WIDTH, sam3::EMBEDDING_HEIGHT));
    assert_eq!(embedding.values.len(), sam3::EMBEDDING_LEN);

    let text = std::env::var("ART_VISION_TEST_TEXT").unwrap_or_else(|_| "cat".into());
    let masks = backend.text(&embedding, &text).unwrap();
    println!("[OK] live SAM 3 text {text:?}: {} masks", masks.len());
    for (index, mask) in masks.iter().enumerate() {
        let grid = &mask.0;
        assert_eq!((grid.width as usize, grid.height as usize), (sam3::MASK_SIDE, sam3::MASK_SIDE));
        assert!(grid.values.iter().all(|value| value.is_finite() && (0.0..=1.0).contains(value)));
        let covered = grid.values.iter().filter(|&&value| value >= 0.5).count();
        println!(
            "[OK] live SAM 3 mask {index}: covered {covered} cells, bounds {:?}",
            mask_bounds(grid, (pixels.width, pixels.height)),
        );
    }
    if image_given {
        assert!(!masks.is_empty(), "the named object must be found in the test image");
    }
    let cuda = std::env::var_os("ART_VISION_TEST_CUDA").is_some_and(|value| value == "1");
    let vision = Vision::load_on(&models, cuda);
    assert_eq!(vision.status().backend, EngineMode::Onnx);
    assert!(vision.status().capabilities.text);
    let edge_installed = edge::vetted(&models).is_some();
    assert_eq!(vision.status().capabilities.points, edge_installed);
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let mut work = new_work("live sam3", 0);
    work.image = pixels.clone();
    let work_id = library.add(work).unwrap().id;
    let started = std::time::Instant::now();
    let selection = vision.text(&library, &work_id, &text).unwrap();
    let first = started.elapsed();
    assert_eq!((selection.width, selection.height), (pixels.width, pixels.height));
    assert_eq!(selection.masks.len(), masks.len());
    for instance in &selection.masks {
        assert!(instance.bounds.width > 0 && instance.bounds.height > 0);
        let stored = image::open(library.input(&instance.input_id).unwrap()).unwrap().into_luma8();
        assert_eq!((stored.width(), stored.height()), (pixels.width, pixels.height));
    }
    if edge_installed {
        let center = Point { x: pixels.width / 2, y: pixels.height / 2, label: PointLabel::Positive };
        let points = vision.select(&library, &work_id, &[center], None).unwrap();
        assert_eq!((points.width, points.height), (pixels.width, pixels.height));
        println!("[OK] live combined vision points: {} masks", points.masks.len());
    }
    let started = std::time::Instant::now();
    let repeated = vision.text(&library, &work_id, &text).unwrap();
    let repeat = started.elapsed();
    assert_eq!(repeated.union_input_id, selection.union_input_id);
    println!("[OK] live SAM 3 cuda={cuda} selection including mask storage: first {first:?}, repeat {repeat:?}");
    let point = Point { x: 0, y: 0, label: PointLabel::Positive };
    assert_eq!(backend.select(&embedding, &[point], None).err().unwrap().code, "vision_unavailable");
    assert_eq!(backend.foreground(&pixels, BackgroundMode::Fast).err().unwrap().code, "vision_unavailable");
    assert_eq!(backend.depth(&pixels).err().unwrap().code, "vision_unavailable");
}

fn mask_bounds(grid: &Grid, source: (u32, u32)) -> Option<BoxPrompt> {
    let mut left = grid.width;
    let mut top = grid.height;
    let mut right = 0;
    let mut bottom = 0;
    for (index, &value) in grid.values.iter().enumerate() {
        if value < 0.5 {
            continue;
        }
        let x = index as u32 % grid.width;
        let y = index as u32 / grid.width;
        left = left.min(x);
        top = top.min(y);
        right = right.max(x + 1);
        bottom = bottom.max(y + 1);
    }
    (right > 0).then(|| {
        let scale_x = |value: u32| value * source.0 / grid.width;
        let scale_y = |value: u32| value * source.1 / grid.height;
        BoxPrompt {
            x: scale_x(left),
            y: scale_y(top),
            width: scale_x(right).saturating_sub(scale_x(left)),
            height: scale_y(bottom).saturating_sub(scale_y(top)),
        }
    })
}

#[test]
fn tiny_requires_cuda_and_a_complete_pair_of_graphs() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("aux/vision/sam2.1-hiera-tiny-ONNX");
    std::fs::create_dir_all(&dir).unwrap();
    for name in ["vision_encoder.onnx", "vision_encoder.onnx_data", "prompt_encoder_mask_decoder.onnx"] {
        std::fs::write(dir.join(name), []).unwrap();
    }
    assert!(edge::vetted_on(root.path(), true).is_none());
    std::fs::write(dir.join("prompt_encoder_mask_decoder.onnx_data"), []).unwrap();
    assert!(edge::vetted_on(root.path(), false).is_none());
    assert!(edge::vetted_on(root.path(), true).is_none(), "empty graph files are not installed models");
    for (file, len) in [
        ("vision_encoder.onnx", 354238), ("vision_encoder.onnx_data", 134084864),
        ("prompt_encoder_mask_decoder.onnx", 213114), ("prompt_encoder_mask_decoder.onnx_data", 20958208),
    ] {
        std::fs::File::create(dir.join(file)).unwrap().set_len(len).unwrap();
    }
    assert_eq!(Vision::load_on(root.path(), true).selection_models(), ["SAM 2.1 Tiny"]);
    let chosen = edge::vetted_on(root.path(), true).unwrap();
    assert_eq!(chosen.graphs.len(), 2);
    assert!(chosen.graphs.iter().all(|g| g.path.starts_with(&dir) && g.data.len() == 1));
}
