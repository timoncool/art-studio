use std::sync::{atomic::{AtomicUsize, Ordering::Relaxed}, Barrier};

use crate::library::{tests::new_work, Library};

use super::{fixture::FixtureBackend, pipeline::{depth_png, store_masks, validate_geometry}, *};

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
    let large = || Embedding {
        source_size: (MAX_SIDE, MAX_SIDE), width: MAX_SIDE, height: MAX_SIDE, values: vec![0.0; MAX_PIXELS].into_boxed_slice(),
    };
    let failure = blake3::hash(b"failure");
    assert_eq!(cache.get(failure, || Err(VisionError::failed("injected"))).err().unwrap().code, "vision_failed");
    assert!(cache.get(failure, || Ok(entry())).is_ok());
    cache.get(blake3::hash(b"full"), || Ok(large())).unwrap();
    cache.get(key, || {
        calls.fetch_add(1, Relaxed);
        Ok(entry())
    }).unwrap();
    assert_eq!(calls.load(Relaxed), 2, "64 MiB evicts all earlier entries");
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
        adapter: |_| panic!("an empty graph set cannot bind an adapter"),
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
            let (shape, values) = (self.0)("encoder", vec![
                TensorInput { name: "input", shape: vec![1], values: vec![0.0] },
            ], "output")?;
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
        }],
        capabilities: Capabilities { text: true, ..Capabilities::default() },
        adapter: |run| Box::new(DriverProbe(run)),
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
