use crate::error::{EngineError, Geometry};
use crate::manifest::{Family, MaskSupport, ParamKind, ParamSpec};
use crate::request::{Operation, Request};
use serde_json::Value;

/// The floor every engine stands on: a request that asks for what the family cannot do is refused with the
/// reason, never run with the field ignored.
pub fn validate(family: &Family, request: &Request) -> Result<(), EngineError> {
    let Request {
        family: asked,
        operation,
        prompt: _,
        negative,
        width,
        height,
        steps,
        seed: _,
        guidance: _,
        sampler: _,
        scheduler: _,
        source,
        mask,
        references,
        control,
        loras,
        upscale,
        preview_every,
        raw,
    } = request;
    let caps = &family.caps;
    let unsupported = |feature: &str| EngineError::Unsupported { family: family.id.clone(), feature: feature.to_string() };
    let bad = |field: &str, detail: &str| EngineError::BadRequest { field: field.to_string(), detail: detail.to_string() };
    if *asked != family.id {
        return Err(EngineError::UnknownFamily { family: asked.clone() });
    }
    match operation {
        Operation::Create if !caps.create => return Err(unsupported("create")),
        Operation::Refine if !caps.refine => return Err(unsupported("refine")),
        Operation::Fill if caps.mask == MaskSupport::None => return Err(unsupported("mask")),
        Operation::Edit if !caps.edit_by_words => return Err(unsupported("edit_by_words")),
        Operation::Upscale if !caps.upscale => return Err(unsupported("upscale")),
        _ => {}
    }
    match operation {
        Operation::Create => {
            if source.is_some() {
                return Err(bad("source", "create takes no source picture"));
            }
        }
        Operation::Refine | Operation::Fill | Operation::Edit | Operation::Upscale => {
            if source.is_none() {
                return Err(bad("source", "the operation needs a source picture"));
            }
        }
    }
    if let Some(source) = source {
        let max = caps.max_refine_strength.filter(|_| *operation == Operation::Refine).unwrap_or(1.0);
        if !(0.0..=max).contains(&source.strength) {
            // shown as a person typed it: 0.95, not the 0.949999988 an f32 widens to
            let max = (f64::from(max) * 1e4).round() / 1e4;
            return Err(EngineError::OutOfRange { field: "source.strength".into(), min: Some(0.0), max: Some(max) });
        }
    }
    for (key, value) in raw {
        let param = family.params.iter().find(|param| &param.key == key).ok_or_else(|| bad(key, "not a setting of this model"))?;
        param_value(param, value)?;
    }
    match (operation, mask) {
        (Operation::Fill, None) => return Err(bad("mask", "fill needs a mask")),
        (Operation::Fill, Some(mask)) => {
            let source = source.as_ref().expect("checked above");
            if mask.image.channels != 1 || mask.image.width != source.image.width || mask.image.height != source.image.height {
                return Err(bad("mask", "one byte per pixel, the size of the source"));
            }
        }
        (_, Some(_)) => return Err(bad("mask", "only fill takes a mask")),
        (_, None) => {}
    }
    match (operation, upscale) {
        (Operation::Upscale, None) => return Err(bad("upscale", "the operation needs a factor")),
        (Operation::Upscale, Some(upscale)) if upscale.factor < 2 => return Err(bad("upscale.factor", "2 or more")),
        (Operation::Upscale, Some(_)) => {}
        (_, Some(_)) => return Err(bad("upscale", "only the upscale operation takes it")),
        (_, None) => {}
    }
    if negative.as_deref().is_some_and(|text| !text.is_empty()) && !caps.negative_prompt {
        return Err(unsupported("negative_prompt"));
    }
    if references.len() > caps.references as usize {
        return Err(unsupported("references"));
    }
    for item in control {
        if !caps.control.contains(&item.kind) {
            return Err(unsupported("control"));
        }
    }
    if !loras.is_empty() && !caps.lora {
        return Err(unsupported("lora"));
    }
    if *preview_every > 0 && !caps.preview {
        return Err(unsupported("preview"));
    }
    if *operation != Operation::Upscale {
        if *steps == 0 {
            return Err(bad("steps", "1 or more"));
        }
        if !family.size.accepts(*width, *height) {
            let (w, h) = family.size.nearest(*width, *height);
            return Err(EngineError::GeometryRefused {
                family: family.id.clone(),
                requested: Geometry { width: *width, height: *height },
                alternative: Geometry { width: w, height: h },
            });
        }
    }
    Ok(())
}

/// A value of a family's own setting against what the setting says it takes: its kind, its choices and its range.
/// A null is the setting left at its default.
fn param_value(param: &ParamSpec, value: &Value) -> Result<(), EngineError> {
    let bad = |detail: String| EngineError::BadRequest { field: param.key.clone(), detail };
    match (param.kind, value) {
        (_, Value::Null) | (ParamKind::Bool, Value::Bool(_)) | (ParamKind::Text, Value::String(_)) => Ok(()),
        (ParamKind::Choice, Value::String(choice)) if param.choices.contains(choice) => Ok(()),
        (ParamKind::Choice, _) => Err(bad(format!("one of {}", param.choices.join(", ")))),
        (ParamKind::Int | ParamKind::Float, Value::Number(number)) => {
            let number = number.as_f64().ok_or_else(|| bad("a number".into()))?;
            if param.kind == ParamKind::Int && number.fract() != 0.0 {
                return Err(bad("a whole number".into()));
            }
            if param.min.is_some_and(|min| number < min) || param.max.is_some_and(|max| number > max) {
                return Err(EngineError::OutOfRange { field: param.key.clone(), min: param.min, max: param.max });
            }
            Ok(())
        }
        (ParamKind::Int, _) => Err(bad("a whole number".into())),
        (ParamKind::Float, _) => Err(bad("a number".into())),
        (ParamKind::Bool, _) => Err(bad("true or false".into())),
        (ParamKind::Text, _) => Err(bad("a text".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{Capabilities, Defaults, ParamKind, ParamSpec, SizeRule};
    use crate::pixels::Pixels;
    use crate::request::{Lora, Mask, Source};

    fn family(caps: Capabilities) -> Family {
        Family {
            id: "f".into(),
            name: "F".into(),
            caps,
            defaults: Defaults::default(),
            size: SizeRule { min_side: 64, max_side: 2048, multiple: 16, max_pixels: 0 },
            params: Vec::new(),
        }
    }

    fn create() -> Request {
        Request::new("f", Operation::Create, "a cat", 512, 512, 4, 1)
    }

    #[test]
    fn a_family_that_names_nothing_refuses_everything() {
        let nothing = family(Capabilities::default());
        assert_eq!(validate(&nothing, &create()).unwrap_err().code(), "unsupported");
    }

    #[test]
    fn a_field_the_family_cannot_honour_is_refused_not_ignored() {
        let plain = family(Capabilities { create: true, ..Default::default() });
        assert!(validate(&plain, &create()).is_ok());

        let mut with_lora = create();
        with_lora.loras.push(Lora { path: "a.safetensors".into(), weight: 1.0 });
        assert!(matches!(validate(&plain, &with_lora), Err(EngineError::Unsupported { feature, .. }) if feature == "lora"));

        let mut with_negative = create();
        with_negative.negative = Some("blurry".into());
        assert!(matches!(validate(&plain, &with_negative), Err(EngineError::Unsupported { feature, .. }) if feature == "negative_prompt"));

        let mut with_preview = create();
        with_preview.preview_every = 1;
        assert!(matches!(validate(&plain, &with_preview), Err(EngineError::Unsupported { feature, .. }) if feature == "preview"));

        let mut other = create();
        other.family = "g".into();
        assert_eq!(validate(&plain, &other).unwrap_err().code(), "unknown_family");
    }

    #[test]
    fn a_size_the_family_does_not_accept_comes_back_with_one_it_does() {
        let plain = family(Capabilities { create: true, ..Default::default() });
        let mut odd = create();
        odd.width = 1001;
        match validate(&plain, &odd) {
            Err(EngineError::GeometryRefused { alternative, .. }) => assert!(plain.size.accepts(alternative.width, alternative.height)),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn fill_needs_a_mask_of_the_source_size() {
        let masked = family(Capabilities { create: true, mask: MaskSupport::Native, ..Default::default() });
        let mut fill = Request::new("f", Operation::Fill, "", 512, 512, 4, 1);
        fill.source = Some(Source { image: Pixels::filled(512, 512, 3, 0), strength: 1.0 });
        assert!(matches!(validate(&masked, &fill), Err(EngineError::BadRequest { field, .. }) if field == "mask"));
        fill.mask = Some(Mask { image: Pixels::filled(256, 512, 1, 255) });
        assert!(matches!(validate(&masked, &fill), Err(EngineError::BadRequest { field, .. }) if field == "mask"));
        fill.mask = Some(Mask { image: Pixels::filled(512, 512, 1, 255) });
        assert!(validate(&masked, &fill).is_ok());
    }

    #[test]
    fn a_refine_above_the_family_s_strongest_is_refused_and_a_fill_keeps_its_whole_strength() {
        let held = family(Capabilities { create: true, refine: true, mask: MaskSupport::Native, max_refine_strength: Some(0.95), ..Default::default() });
        let refine = |strength: f32| {
            let mut refine = Request::new("f", Operation::Refine, "a cat", 512, 512, 4, 1);
            refine.source = Some(Source { image: Pixels::filled(512, 512, 3, 0), strength });
            refine
        };
        assert!(validate(&held, &refine(0.95)).is_ok(), "the strongest itself is taken");
        assert!(validate(&held, &refine(0.0)).is_ok());
        for strength in [0.951, 1.0, 1.5, -0.1] {
            match validate(&held, &refine(strength)) {
                Err(EngineError::OutOfRange { field, min, max }) => assert_eq!((field.as_str(), min, max), ("source.strength", Some(0.0), Some(0.95)), "{strength}"),
                other => panic!("{strength}: {other:?}"),
            }
        }
        let mut fill = Request::new("f", Operation::Fill, "", 512, 512, 4, 1);
        fill.source = Some(Source { image: Pixels::filled(512, 512, 3, 0), strength: 1.0 });
        fill.mask = Some(Mask { image: Pixels::filled(512, 512, 1, 255) });
        assert!(validate(&held, &fill).is_ok(), "the limit is a refine's");
        let free = family(Capabilities { create: true, refine: true, ..Default::default() });
        assert!(validate(&free, &refine(1.0)).is_ok(), "no limit named: up to 1");
        assert_eq!(validate(&free, &refine(1.01)).unwrap_err().code(), "bad_request");
    }

    #[test]
    fn a_setting_of_the_family_s_own_is_held_to_its_kind_choices_and_range() {
        let mut tuned = family(Capabilities { create: true, ..Default::default() });
        let spec = |key: &str, kind, min, max, choices: &[&str]| ParamSpec {
            key: key.into(),
            kind,
            min,
            max,
            step: None,
            default: Value::Null,
            choices: choices.iter().map(|choice| choice.to_string()).collect(),
        };
        tuned.params = vec![
            spec("scale", ParamKind::Float, Some(1.0), Some(2.0), &[]),
            spec("steps", ParamKind::Int, Some(0.0), Some(60.0), &[]),
            spec("mode", ParamKind::Choice, None, None, &["off", "on"]),
            spec("sharp", ParamKind::Bool, None, None, &[]),
        ];
        let with = |key: &str, value: Value| {
            let mut request = create();
            request.raw.insert(key.into(), value);
            validate(&tuned, &request)
        };
        for (key, value) in [("scale", serde_json::json!(1.0)), ("scale", serde_json::json!(2)), ("steps", serde_json::json!(60)), ("mode", serde_json::json!("on")), ("sharp", serde_json::json!(true)), ("scale", Value::Null)] {
            assert!(with(key, value.clone()).is_ok(), "{key}: {value}");
        }
        for (key, value, min, max) in [("scale", 2.01, 1.0, 2.0), ("scale", 0.5, 1.0, 2.0), ("steps", 61.0, 0.0, 60.0), ("steps", -1.0, 0.0, 60.0)] {
            match with(key, serde_json::json!(value)) {
                Err(EngineError::OutOfRange { field, min: low, max: high }) => assert_eq!((field.as_str(), low, high), (key, Some(min), Some(max))),
                other => panic!("{key} {value}: {other:?}"),
            }
        }
        for (key, value) in [("steps", serde_json::json!(4.5)), ("steps", serde_json::json!("4")), ("mode", serde_json::json!("auto")), ("sharp", serde_json::json!(1)), ("other", serde_json::json!(1))] {
            assert!(matches!(with(key, value.clone()), Err(EngineError::BadRequest { field, .. }) if field == key), "{key}: {value}");
        }
    }
}
