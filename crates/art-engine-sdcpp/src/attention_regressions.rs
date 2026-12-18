use super::*;
use std::cell::Cell;

fn request() -> Request {
    Request::new("krea2-turbo", Operation::Create, "test", 1024, 1024, 8, 42)
}

#[test]
fn old_recipes_and_libraries_only_receive_the_legacy_auto_option() {
    let mut r = request();
    for value in [None, Some(json!("auto")), Some(Value::Null)] {
        if let Some(v) = value {
            r.raw.insert(KEY.into(), v);
        }
        let mode = Attention::requested(&r, BackendId::Cuda12).unwrap();
        assert_eq!(mode, Attention::Auto);
        let mut writes = 0;
        mode.configure(|key, value| {
            writes += 1;
            assert_eq!((key, value), ("flash_attn_mode", "auto"));
            Ok(())
        }).unwrap();
        assert_eq!(writes, 1);
    }
}

#[test]
fn explicit_modes_round_trip_and_rejected_context_keys_never_retry_auto() {
    for (asked, native) in [("flash", "flash"), ("disabled", "off"), ("sage", "auto,diffusion=sage"), ("int8", "auto,diffusion=int8")] {
        let mut r = request();
        r.raw.insert(KEY.into(), json!(asked));
        let replay: Request = serde_json::from_value(serde_json::to_value(&r).unwrap()).unwrap();
        let mode = Attention::requested(&replay, BackendId::Cuda13).unwrap();
        assert_eq!(mode.name(), asked);
        let mut writes = 0;
        let err = mode.configure(|key, value| {
            writes += 1;
            assert_eq!((key, value), ("attn_type", native));
            Err(bad(key, "old backend"))
        }).unwrap_err();
        assert!(matches!(err, EngineError::BadRequest { field, .. } if field == KEY));
        assert_eq!(writes, 1);
    }
}

#[test]
fn cuda_manifest_is_bounded_and_device_names_do_not_match_descriptions() {
    for backend in [BackendId::Cuda12, BackendId::Cuda13, BackendId::Cpu, BackendId::Vulkan, BackendId::Metal] {
        let engine = SdcppEngine::new(vec![Runtime { backend, dir: "no-such-runtime".into(), beside: vec![] }]);
        let manifest = engine.describe();
        let family = manifest.family("krea2-turbo").unwrap();
        let param = family.params.iter().find(|spec| spec.key == KEY);
        assert_eq!(param.is_some(), cuda(backend));
        if let Some(param) = param {
            assert_eq!(param.default, json!("auto"));
            assert_eq!(param.choices, ["auto", "flash", "sage", "int8", "disabled"]);
        }
        let mut r = request();
        r.raw.insert(KEY.into(), json!("sage"));
        assert_eq!(Attention::requested(&r, backend).is_ok(), cuda(backend));
        assert_eq!(validate(family, &r).is_ok(), cuda(backend));
        r.operation = Operation::Upscale;
        assert!(Attention::requested(&r, backend).is_err());
        for invalid in [json!("sol"), json!("te=sage"), json!("auto,diffusion=sage"), json!(false)] {
            r.raw.insert(KEY.into(), invalid);
            assert!(Attention::requested(&r, backend).is_err());
        }
    }
    assert!(!cuda_device(&["CPU\tCUDA0".into(), "Vulkan0\tNVIDIA".into(), "CUDAx".into()]));
    assert!(cuda_device(&["CPU".into(), "CUDA10\tGPU".into()]));
}

#[test]
fn a_failed_switch_releases_the_old_context_before_creation_and_can_recover() {
    struct Live<'a>(&'a Cell<u32>);
    impl Drop for Live<'_> {
        fn drop(&mut self) {
            self.0.set(self.0.get() - 1);
        }
    }
    let live = Cell::new(0);
    let create = || {
        assert_eq!(live.get(), 0);
        live.set(1);
        Ok(Live(&live))
    };
    let mut active = None;
    for mode in [Attention::Auto, Attention::Sage, Attention::Int8, Attention::Flash, Attention::Auto] {
        ensure(&mut active, mode, create).unwrap();
        ensure(&mut active, mode, || panic!("unchanged policy reloaded")).unwrap();
        assert_eq!(live.get(), 1);
    }
    let error = ensure(&mut active, Attention::Sage, || {
        assert_eq!(live.get(), 0);
        Err(bad(KEY, "unsupported"))
    });
    assert!(error.is_err() && active.is_none());
    ensure(&mut active, Attention::Auto, create).unwrap();
    assert_eq!(live.get(), 1);
    drop(active);
    assert_eq!(live.get(), 0);
}

#[test]
fn policy_and_backend_probe_are_not_diffusion_confirmations() {
    assert_eq!(reported("Using SageAttention in the diffusion model; CUDA selects the supported kernel"), Some("sage"));
    assert_eq!(reported("Using INT8 attention in the diffusion model; unsupported layers use flash attention"), Some("int8"));
    for line in ["flash attention auto: CUDA0 -> on (CUDA MMA)", "auto,diffusion=sage", "attention context policy: flash",
                 "SageAttention is unavailable on CUDA0", "prompt: Using SageAttention in the diffusion model;"] {
        assert_eq!(reported(line), None);
    }
}
