//! The batch dimension belongs to one inference, not the sequential batch_count option.
use super::*;

pub(super) fn unsupported(request: &Request) -> EngineError {
    EngineError::Unsupported { family: request.family.clone(), feature: "batch_size".into() }
}

fn requires_extended(family: &str) -> bool {
    matches!(family, "krea2-turbo" | "ideogram4" | "ideogram4-6" | "minimax-h3-image")
}

pub(super) fn family_limit(commit: &str, family: &str) -> u32 {
    if requires_extended(family) && !extended_image_batch(commit) { 1 } else { joint_batch_limit(commit) }
}

impl SdcppEngine {
    /// The host checks its installation record or delegates the options probe to a separate process.
    pub fn batch_probe(mut self, probe: BatchProbe) -> Self {
        self.batch_probe = Some(probe);
        self
    }

    pub(super) fn batch_available(&self, family: &str) -> u32 {
        if let Some(library) = locked(&self.library).as_ref() {
            return family_limit(&library.commit(), family);
        }
        let Some(probe) = &self.batch_probe else { return 1 };
        self.runtimes().iter().find(|r| Self::present(r)).map_or(1, |runtime| probe(runtime, requires_extended(family)))
    }

    /// Only for the disposable worker. No model, callbacks or device enumeration.
    pub fn probe_joint_batch(&self, extended: bool) -> Result<u32, EngineError> {
        let runtimes = self.runtimes();
        let Some(runtime) = runtimes.iter().find(|r| Self::present(r)) else { return Ok(1) };
        let library = Library::load(&runtime.dir, &runtime.beside, runtime.backend)?;
        let commit = library.commit();
        if (extended && !extended_image_batch(&commit)) || !joint_batch_revision(&commit) || self.protocol.is_some_and(|resolve| resolve(&commit).is_none()) {
            return Ok(1);
        }
        let options = Options::image(&library)?;
        let limit = joint_batch_limit(&commit);
        options.int("batch_size", limit as i64)?;
        options.string("batch_seeds", "7,95")?;
        Ok(limit)
    }
}

pub(super) fn eligible(request: &Request, sampler: Option<&str>) -> bool {
    (requires_extended(&request.family) || matches!(request.family.as_str(), "qwen-image-21" | "qwen-image-21-turbo" | "flux3-klein"))
        && request.operation == Operation::Create && request.source.is_none() && request.mask.is_none()
        && request.references.is_empty() && request.control.is_empty() && request.region_conditions.is_empty()
        && request.sketch_hint.is_none() && request.exact_colour.is_none() && request.upscale.is_none()
        && matches!(sampler, None | Some("euler" | "dpm++2m"))
}

pub(super) fn configure(
    request: &Request,
    seeds: &[u64],
    sampler: Option<&str>,
    mut set: impl FnMut(&str, i64) -> Result<(), EngineError>,
    mut string: impl FnMut(&str, &str) -> Result<(), EngineError>,
) -> Result<(), EngineError> {
    art_engine_api::validate_batch(request, seeds)?;
    let size = seeds.len();
    set("batch_count", 1)?;
    if size == 1 {
        return Ok(());
    }
    if !eligible(request, sampler) { return Err(unsupported(request)); }
    if seeds.iter().any(|&seed| seed > i64::MAX as u64) {
        return Err(bad("batch_seeds", "a joint SDCPP seed must fit a nonnegative signed 64-bit integer"));
    }
    // Older libraries reject the key. Never turn that into a sequential retry.
    set("batch_size", size as i64).map_err(|_| unsupported(request))?;
    let encoded = seeds.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
    string("batch_seeds", &encoded).map_err(|_| unsupported(request))
}

pub(super) fn outputs(
    request: &Request,
    seeds: &[u64],
    count: usize,
    settings: &Map<String, Value>,
    cancel: &CancelFlag,
    mut read: impl FnMut(usize) -> (Option<Pixels>, String),
) -> Result<Vec<Output>, EngineError> {
    let malformed = |detail: String| EngineError::Backend { code: "generation_failed".into(), detail };
    let size = seeds.len();
    if count == 0 || count > size {
        return Err(malformed(format!("received {count} images for batch size {size}")));
    }
    let mut outputs = Vec::with_capacity(count);
    for (index, &seed) in seeds[..count].iter().enumerate() {
        if cancel.abandoned() { return Err(EngineError::Cancelled); }
        let (image, record) = read(index);
        let image = image.filter(Pixels::valid_layout).ok_or_else(|| malformed(format!("invalid image at index {index}")))?;
        let mut settings = settings.clone();
        if size > 1 {
            if image.width != request.width || image.height != request.height {
                return Err(malformed(format!("wrong dimensions at index {index}: {}x{}", image.width, image.height)));
            }
            settings.insert("batch_size".into(), json!(size));
            settings.insert("batch_seeds".into(), json!(seeds));
            settings.insert("batch_index".into(), json!(index));
            settings.insert("seed".into(), json!(seed));
        }
        // Some C APIs repeat the whole DGL source for every entry, others repeat
        // a JSON record containing only the base seed. Never persist the source.
        if let Some(mut resolved) = resolved_settings(&record) {
            if size > 1 {
                resolved["seed"] = if resolved["seed"].is_string() { json!(seed.to_string()) } else { json!(seed) };
            }
            settings.insert("resolved".into(), resolved);
        }
        outputs.push(Output {
            image, seed, timings: Timings::default(), peak_vram_bytes: None, peak_source: None, settings,
        });
    }
    if cancel.abandoned() { return Err(EngineError::Cancelled); }
    Ok(outputs)
}

pub(super) fn previews(
    sink: &mut dyn Sink,
    size: u32,
    count: c_int,
    mut read: impl FnMut(usize) -> Option<Pixels>,
) -> u32 {
    if count <= 0 || count as u32 > size {
        tracing::warn!(count, size, "Invalid SDCPP preview array length");
        return 0;
    }
    if count as u32 != size {
        tracing::warn!(count, size, "Incomplete SDCPP preview array");
    }
    let mut accepted = 0;
    for index in 0..count as usize {
        if let Some(image) = read(index).filter(Pixels::valid_layout) {
            accepted += 1;
            if size == 1 { sink.preview_owned(image); } else { sink.preview_batch(index as u32, image); }
        } else {
            tracing::warn!(index, count, "Missing or invalid SDCPP preview slot");
        }
    }
    accepted
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Request {
        Request::new("flux3-klein", Operation::Create, "test", 2, 2, 4, 91)
    }

    #[test]
    fn joint_images_require_a_supported_family_and_runtime() {
        use art_engine_api::Engine;
        let mut request = request();
        assert!(!SdcppEngine::new(Vec::new()).supports_batch(&request));
        for family in ["qwen-image-21", "qwen-image-21-turbo", "flux3-klein"] {
            request.family = family.into();
            assert!(eligible(&request, Some("euler")));
            assert!(eligible(&request, Some("dpm++2m")));
            assert!(!eligible(&request, Some("euler_a")));
        }
        for family in ["krea2-turbo", "ideogram4", "ideogram4-6", "minimax-h3-image"] {
            request.family = family.into();
            assert!(eligible(&request, Some("euler")));
            assert_eq!(family_limit("862b312", family), 1);
            assert_eq!(family_limit("3e73864", family), 64);
            assert_eq!(family_limit("afa86a6", family), 64);
            assert_eq!(family_limit("afa86a6824994b0cab220ab0807a3165a7229ed0", family), 64);
            assert_eq!(family_limit("afa86a69", family), 1);
            assert_eq!(family_limit("e018b8b", family), 64);
            assert_eq!(family_limit("e018b8be95450e0a2a3b9a152306e369761b973d", family), 64);
            assert_eq!(family_limit("e018b8b0", family), 1);
            assert_eq!(family_limit("3e738640", family), 1);
        }
        for family in ["sd1-5", "custom-sdxl", "flux3-klein-base"] {
            request.family = family.into();
            assert!(!eligible(&request, Some("euler")));
        }
        assert!(!joint_batch_revision("a5bbabb"));
        assert!(!joint_batch_revision("4d46e4a"));
        assert_eq!(joint_batch_limit(PINS[0]), 64);
        assert_eq!(joint_batch_limit("1f496eb"), 8);
    }

    fn frame(index: usize) -> Pixels {
        Pixels::filled(2, 2, 3, index as u8)
    }

    #[test]
    fn old_library_gets_no_new_key_for_one_and_no_serial_fallback_for_four() {
        let mut calls = Vec::new();
        let mut old = |key: &str, value| {
            calls.push((key.to_string(), value));
            if key == "batch_size" { Err(bad(key, "unknown key")) } else { Ok(()) }
        };
        configure(&request(), &[91], Some("other"), &mut old, |_, _| unreachable!()).unwrap();
        assert_eq!(configure(&request(), &[91, 7, 7, 42], Some("euler"), old, |_, _| unreachable!()).unwrap_err().code(), "unsupported");
        assert_eq!(calls, [("batch_count".into(), 1), ("batch_count".into(), 1), ("batch_size".into(), 4)]);
        for seeds in [&[][..], &[91; 65], &[10, 91]] {
            assert_eq!(configure(&request(), seeds, None, |_, _| unreachable!(), |_, _| unreachable!()).unwrap_err().code(), "bad_request");
        }
        let seeds = [91, 7, 7, 101, 8, 0, 11, 42];
        configure(&request(), &seeds, Some("dpm++2m"), |_, _| Ok(()), |key, value| {
            assert_eq!((key, value), ("batch_seeds", "91,7,7,101,8,0,11,42"));
            Ok(())
        }).unwrap();
        assert_eq!(configure(&request(), &seeds, None, |_, _| Ok(()), |_, _| Err(bad("batch_seeds","missing"))).unwrap_err().code(), "unsupported");
        assert!(configure(&request(), &seeds, Some("euler_a"), |_, _| Ok(()), |_, _| unreachable!()).is_err());
        assert_eq!(configure(&request(), &[91,u64::MAX], None, |_, _| Ok(()), |_, _| unreachable!()).unwrap_err().code(), "bad_request");
        let mut edit = request();
        edit.operation = Operation::Edit;
        assert!(configure(&edit, &seeds, Some("euler"), |_, _| Ok(()), |_, _| unreachable!()).is_err());
    }

    #[test]
    fn indices_and_seeds_follow_the_native_array_not_shared_program_metadata() {
        let mut request = request();
        request.seed = i64::MAX as u64 - 1;
        let seeds = [request.seed, 43, 43, 0];
        let outputs = outputs(&request, &seeds, 4, &Map::new(), &CancelFlag::new(), |i| {
            let record = match i {
                0 | 1 => "let prompt = 'private'",
                2 => r#"{"prompt":"private","seed":"9223372036854775806"}"#,
                _ => r#"{"seed":9223372036854775806}"#,
            };
            (Some(frame(i)), record.into())
        }).unwrap();
        for (i, output) in outputs.iter().enumerate() {
            assert_eq!(output.image, frame(i));
            assert_eq!(output.settings["batch_index"], i);
            assert_eq!(output.settings["batch_size"], 4);
            assert_eq!(output.seed, seeds[i]);
            assert!(!json!(output.settings).to_string().contains("private"));
        }
        assert_eq!(outputs[2].settings["resolved"]["seed"], "43");
        assert_eq!(outputs[3].settings["resolved"]["seed"], 0);
    }

    #[test]
    fn accepts_only_a_completed_prefix_and_honours_both_kinds_of_stop() {
        let cancel = CancelFlag::new();
        let read = |i| (Some(frame(i)), String::new());
        let settings = Map::new();
        let request = request();
        assert_eq!(outputs(&request, &[91], 1, &settings, &cancel, read).unwrap()[0].settings, settings);
        for count in [0, 5, usize::MAX] {
            assert!(outputs(&request, &[91, 5, 2, 0], count, &settings, &cancel, |_| unreachable!()).is_err());
        }
        assert!(outputs(&request, &[91, 5, 2, 0], 3, &settings, &cancel, |i| ((i != 1).then(|| frame(i)), String::new())).is_err());
        cancel.request(CancelKind::AfterCurrent);
        assert_eq!(outputs(&request, &[91, 5, 2, 0], 2, &settings, &cancel, read).unwrap().len(), 2);
        let result = outputs(&request, &[91, 5, 2, 0], 4, &settings, &cancel, |i| {
            assert!(i < 2);
            if i == 1 { cancel.request(CancelKind::Abandon); }
            read(i)
        });
        assert_eq!(result.unwrap_err(), EngineError::Cancelled);
    }

    #[test]
    fn missing_preview_never_renumbers_a_neighbour() {
        struct Seen(Vec<(u32, u8)>);
        impl Sink for Seen {
            fn progress(&mut self, _: Progress) {}
            fn preview(&mut self, _: &Pixels) { panic!("unindexed frame") }
            fn preview_batch(&mut self, index: u32, image: Pixels) { self.0.push((index, image.data[0])); }
        }
        let mut seen = Seen(Vec::new());
        previews(&mut seen, 4, 4, |i| (i != 1).then(|| frame(i)));
        previews(&mut seen, 4, 5, |_| unreachable!());
        assert_eq!(seen.0, [(0, 0), (2, 2), (3, 3)]);
    }
}
