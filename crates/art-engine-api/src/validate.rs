use crate::error::{EngineError, Geometry};
use crate::manifest::{Family, MaskSupport, ParamKind, ParamSpec};
use crate::request::{Operation, Request};
use serde_json::{Map, Value};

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
        region_conditions,
        sketch_hint,
        references,
        exact_colour,
        control,
        loras,
        lora_ids: _,
        embeddings,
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
    if sketch_hint.is_some() {
        if *operation != Operation::Fill {
            return Err(bad("sketch_hint", "only fill takes a sketch hint"));
        }
        if !caps.sketch_fill {
            return Err(unsupported("sketch_fill"));
        }
        if !region_conditions.is_empty() {
            return Err(bad("sketch_hint", "sketch fill cannot use separately prompted masks"));
        }
    }
    if region_conditions.len() > usize::from(caps.max_region_conditions) {
        return Err(unsupported("region_conditions"));
    }
    if !region_conditions.is_empty() && *operation != Operation::Fill {
        return Err(bad("region_conditions", "only fill takes separately prompted masks"));
    }
    if exact_colour.is_some() {
        if !caps.exact_colour {
            return Err(unsupported("exact_colour"));
        }
        if *operation != Operation::Edit {
            return Err(bad("exact_colour", "only edit takes an exact colour"));
        }
    }
    match operation {
        Operation::Create if !caps.create => return Err(unsupported("create")),
        Operation::Refine if !caps.refine => return Err(unsupported("refine")),
        Operation::Fill if caps.mask == MaskSupport::None && region_conditions.is_empty() => return Err(unsupported("mask")),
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
    let uses_generation_settings = *operation != Operation::Upscale;
    if !embeddings.is_empty() {
        if !uses_generation_settings || !caps.embeddings {
            return Err(unsupported("embeddings"));
        }
        let mut tokens = std::collections::HashSet::new();
        for (_, token) in embeddings {
            if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err(bad("embeddings", "a nonempty token without whitespace or control characters"));
            }
            if !tokens.insert(token) {
                return Err(bad("embeddings", &format!("duplicate token: {token}")));
            }
        }
    }
    if let Some(name) = caps.required_reference.as_deref().filter(|_| uses_generation_settings && references.is_empty()) {
        return Err(bad("references", name));
    }
    validate_raw(family, raw, uses_generation_settings)?;
    match (operation, mask, region_conditions.as_slice()) {
        (Operation::Fill, Some(_), [_, ..]) => {
            return Err(bad("mask", "use either a single mask or separately prompted masks"));
        }
        (Operation::Fill, None, [_, ..]) => {
            let source = &source.as_ref().expect("fill needs a source").image;
            let source_area = (source.width as usize).checked_mul(source.height as usize);
            for (index, condition) in region_conditions.iter().enumerate() {
                let image = &condition.mask.image;
                if image.channels != 1 || image.width != source.width || image.height != source.height
                    || source_area != Some(image.data.len()) || image.data.is_empty()
                {
                    return Err(bad(&format!("region_conditions[{index}].mask"), "one byte per pixel, the size of the source"));
                }
                if condition.prompt.trim().is_empty() {
                    return Err(bad(&format!("region_conditions[{index}].prompt"), "a prompt is required"));
                }
            }
        }
        (Operation::Fill, None, []) => return Err(bad("mask", caps.required_mask.as_deref().unwrap_or("fill needs a mask"))),
        (Operation::Fill, Some(mask), []) => {
            let source = source.as_ref().expect("checked above");
            if mask.image.channels != 1 || mask.image.width != source.image.width || mask.image.height != source.image.height {
                return Err(bad("mask", "one byte per pixel, the size of the source"));
            }
            if let Some(hint) = sketch_hint {
                if mask.image.width == 0 || mask.image.height == 0 {
                    return Err(bad("mask", "width and height must be positive"));
                }
                let pixel_count = (mask.image.width as usize).checked_mul(mask.image.height as usize);
                if pixel_count != Some(mask.image.data.len()) {
                    return Err(bad("mask", "one byte per pixel, the size of the source"));
                }
                let image = hint.image.as_ref().ok_or_else(|| bad("sketch_hint", "sketch fill needs an RGB sketch hint"))?;
                let expected_len = pixel_count.and_then(|pixels| pixels.checked_mul(3));
                if image.channels != 3 || image.width != mask.image.width || image.height != mask.image.height
                    || expected_len != Some(image.data.len())
                {
                    return Err(bad("sketch_hint", "RGB8 pixels, the size of the mask"));
                }
            }
        }
        (_, Some(_), _) => return Err(bad("mask", "only fill takes a mask")),
        (_, None, _) => {}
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

fn validate_raw(family: &Family, raw: &Map<String, Value>, uses_generation_settings: bool) -> Result<(), EngineError> {
    for key in raw.keys() {
        if !family.params.iter().any(|param| &param.key == key) {
            return Err(EngineError::BadRequest { field: key.clone(), detail: "not a setting of this model".into() });
        }
    }
    for param in &family.params {
        let bad = |detail: &str| EngineError::BadRequest { field: param.key.clone(), detail: detail.into() };
        let value = raw.get(&param.key);
        if !uses_generation_settings && value.is_none() {
            continue;
        }
        if !param_available(family, raw, param, &mut Vec::new())? {
            if value.is_some() {
                return Err(bad("not available with the current settings"));
            }
            continue;
        }
        let effective = value.filter(|value| !value.is_null()).unwrap_or(&param.default);
        if uses_generation_settings && param.options().is_some_and(|options| options.required)
            && (effective.is_null() || effective.as_str().is_some_and(|text| text.trim().is_empty()) || effective.as_array().is_some_and(Vec::is_empty))
        {
            return Err(bad("a value is required"));
        }
        param_value(param, effective)?;
    }
    Ok(())
}

fn param_available<'a>(family: &'a Family, raw: &Map<String, Value>, param: &'a ParamSpec, path: &mut Vec<&'a str>) -> Result<bool, EngineError> {
    let Some(options) = param.options() else { return Ok(true) };
    let bad = |detail: &str| EngineError::BadRequest { field: param.key.clone(), detail: detail.into() };
    if path.contains(&param.key.as_str()) {
        return Err(bad("cyclic setting dependency"));
    }
    path.push(&param.key);
    let mut available = true;
    for condition in [&options.visible_if, &options.enabled_if].into_iter().flatten() {
        let controller = family.params.iter().find(|other| other.key == condition.key).ok_or_else(|| bad("unknown setting dependency"))?;
        let value = raw.get(&controller.key).filter(|value| !value.is_null()).unwrap_or(&controller.default);
        available &= param_available(family, raw, controller, path)? && condition.equals.matches(value);
    }
    path.pop();
    Ok(available)
}

/// A value of a family's own setting against what the setting says it takes: its kind, its choices and its range.
/// A null is the setting left at its default.
fn param_value(param: &ParamSpec, value: &Value) -> Result<(), EngineError> {
    let bad = |detail: String| EngineError::BadRequest { field: param.key.clone(), detail };
    let kind = param.kind();
    if param.min.is_some_and(|min| !min.is_finite()) || param.max.is_some_and(|max| !max.is_finite())
        || matches!((param.min, param.max), (Some(min), Some(max)) if min > max)
        || param.step.is_some_and(|step| !step.is_finite() || step <= 0.0)
    {
        return Err(bad("invalid setting bounds".into()));
    }
    match (kind, value) {
        (_, Value::Null) | (ParamKind::Bool, Value::Bool(_)) | (ParamKind::Text, Value::String(_)) => Ok(()),
        (ParamKind::Choice, Value::String(choice)) if param.choices.contains(choice) => Ok(()),
        (ParamKind::Choice, _) => Err(bad(format!("one of {}", param.choices.join(", ")))),
        (ParamKind::Int | ParamKind::Float, Value::Number(number)) => {
            let number = number.as_f64().filter(|number| number.is_finite()).ok_or_else(|| bad("a finite number".into()))?;
            if *kind == ParamKind::Int && number.fract() != 0.0 {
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
        (ParamKind::MultiSelect, _) => {
            let invalid = || bad(format!("distinct choices from {}", param.choices.join(", ")));
            let choices = value.as_array().ok_or_else(&invalid)?;
            let mut seen = std::collections::HashSet::new();
            for choice in choices {
                let choice = choice.as_str().ok_or_else(&invalid)?;
                if !param.choices.iter().any(|allowed| allowed == choice) || !seen.insert(choice) {
                    return Err(invalid());
                }
            }
            Ok(())
        }
        (ParamKind::Color, _) if is_color(value) => Ok(()),
        (ParamKind::Color, _) => Err(bad("a #RRGGBB color".into())),
        (ParamKind::Palette, Value::Array(entries)) if entries.iter().all(|entry| {
            entry.as_object().is_some_and(|fields| {
                fields.len() == 2 && fields.get("color").is_some_and(is_color) && fields.get("weight").and_then(unit).is_some()
            })
        }) => Ok(()),
        (ParamKind::Palette, _) => Err(bad("colors with weights from 0 to 1".into())),
        (ParamKind::Rectangle, _) if is_rectangle(value) => Ok(()),
        (ParamKind::Rectangle, _) => Err(bad("a rectangle inside the frame".into())),
        (ParamKind::Area, Value::Array(rectangles)) if rectangles.iter().all(is_rectangle) => Ok(()),
        (ParamKind::Area, _) => Err(bad("rectangles inside the frame".into())),
        (ParamKind::Configured(_), _) => Err(bad("invalid setting kind".into())),
    }
}

fn is_color(value: &Value) -> bool {
    value.as_str().and_then(|text| text.strip_prefix('#')).is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|digit| digit.is_ascii_hexdigit()))
}

fn unit(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| (0.0..=1.0).contains(number))
}

fn is_rectangle(value: &Value) -> bool {
    let Some(fields) = value.as_object().filter(|fields| fields.len() == 4) else { return false };
    let [Some(x), Some(y), Some(w), Some(h)] = ["x", "y", "w", "h"].map(|key| fields.get(key).and_then(unit)) else { return false };
    w > 0.0 && h > 0.0 && x + w <= 1.0 && y + h <= 1.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{Capabilities, Defaults, ParamKind, ParamSpec, SizeRule};
    use crate::pixels::Pixels;
    use crate::request::{Lora, Mask, Reference, Source};
    use crate::ExactColour;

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
    fn exact_colour_requires_its_own_capability_and_an_edit() {
        let mut model = family(Capabilities {
            create: true,
            refine: true,
            mask: MaskSupport::Native,
            edit_by_words: true,
            references: 1,
            upscale: true,
            ..Default::default()
        });
        let mut request = Request::new("f", Operation::Edit, "recolour", 64, 64, 4, 1);
        request.source = Some(Source { image: Pixels::filled(64, 64, 3, 0), strength: 1.0 });
        assert!(request.exact_colour.is_none());
        assert!(validate(&model, &request).is_ok());

        request.set_selection_colour([0, 128, 255]);
        assert!(matches!(validate(&model, &request), Err(EngineError::Unsupported { feature, .. }) if feature == "exact_colour"));
        model.caps.exact_colour = true;
        model.caps.references = 0;
        assert_eq!(request.exact_colour, Some(ExactColour::Selection([0, 128, 255])));
        assert!(validate(&model, &request).is_ok());
        request.set_background_colour([255, 64, 0]);
        assert_eq!(request.exact_colour, Some(ExactColour::Background([255, 64, 0])));
        assert!(validate(&model, &request).is_ok());

        for operation in [Operation::Create, Operation::Refine, Operation::Fill, Operation::Upscale] {
            request.operation = operation;
            assert!(
                matches!(validate(&model, &request), Err(EngineError::BadRequest { field, .. }) if field == "exact_colour"),
                "{operation:?}"
            );
        }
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
    fn textual_inversion_requires_an_encoder_and_distinct_tokens() {
        let plain = family(Capabilities { create: true, ..Default::default() });
        let mut supported = plain.clone();
        supported.caps.embeddings = true;
        supported.caps.upscale = true;
        let mut request = create();
        request.embeddings.push(("ink.safetensors".into(), "<ink>".into()));
        assert!(matches!(validate(&plain, &request), Err(EngineError::Unsupported { feature, .. }) if feature == "embeddings"));
        assert!(validate(&supported, &request).is_ok());

        for token in ["<ink>", "", "two words", "\u{7f}"] {
            request.embeddings.push(("other.safetensors".into(), token.into()));
            assert!(matches!(validate(&supported, &request), Err(EngineError::BadRequest { field, .. }) if field == "embeddings"));
            request.embeddings.pop();
        }

        request.operation = Operation::Upscale;
        request.source = Some(Source { image: Pixels::filled(1, 1, 3, 0), strength: 1.0 });
        request.upscale = Some(crate::request::Upscale { factor: 2, model: None });
        assert!(matches!(validate(&supported, &request), Err(EngineError::Unsupported { feature, .. }) if feature == "embeddings"));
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
    fn region_conditions_are_validated_as_separate_mask_and_prompt_pairs() {
        let mut model = family(Capabilities { refine: true, max_region_conditions: 2, ..Default::default() });
        let mut fill = Request::new("f", Operation::Fill, "a garden", 64, 64, 4, 1);
        fill.source = Some(Source { image: Pixels::filled(64, 64, 3, 0), strength: 1.0 });
        let mut first = Mask { image: Pixels::filled(64, 64, 1, 0) };
        let mut second = first.clone();
        first.image.data[0] = 255;
        second.image.data[1] = 255;
        fill.add_region_condition(first.clone(), "a red rose");
        fill.add_region_condition(second.clone(), "a blue iris");
        validate(&model, &fill).unwrap();
        assert_eq!(fill.prompt, "a garden");
        assert_eq!(fill.region_conditions[0].prompt, "a red rose");
        assert_eq!(fill.region_conditions[0].mask.image, first.image);
        assert_eq!(fill.region_conditions[1].prompt, "a blue iris");
        assert_eq!(fill.region_conditions[1].mask.image, second.image);

        for max in [0, 1] {
            model.caps.max_region_conditions = max;
            assert!(matches!(validate(&model, &fill), Err(EngineError::Unsupported { feature, .. }) if feature == "region_conditions"));
        }
        model.caps.max_region_conditions = 2;
        let mut refine = fill.clone();
        refine.operation = Operation::Refine;
        assert!(matches!(validate(&model, &refine), Err(EngineError::BadRequest { field, .. }) if field == "region_conditions"));

        let mut ambiguous = fill.clone();
        ambiguous.mask = Some(first);
        assert!(matches!(validate(&model, &ambiguous), Err(EngineError::BadRequest { field, .. }) if field == "mask"));

        let mut truncated = second.image;
        truncated.data.pop();
        for image in [Pixels::filled(32, 64, 1, 255), Pixels::filled(64, 64, 3, 255), truncated] {
            let mut invalid = fill.clone();
            invalid.region_conditions[1].mask.image = image;
            assert!(matches!(validate(&model, &invalid), Err(EngineError::BadRequest { field, .. }) if field == "region_conditions[1].mask"));
        }
        fill.region_conditions[1].prompt = " ".into();
        assert!(matches!(validate(&model, &fill), Err(EngineError::BadRequest { field, .. }) if field == "region_conditions[1].prompt"));
    }

    #[test]
    fn sketch_fill_refuses_regional_conditions_even_without_a_single_mask() {
        let model = family(Capabilities {
            mask: MaskSupport::Native,
            max_region_conditions: 1,
            sketch_fill: true,
            ..Default::default()
        });
        let mut fill = Request::new("f", Operation::Fill, "", 64, 64, 4, 1);
        fill.source = Some(Source { image: Pixels::filled(64, 64, 3, 0), strength: 1.0 });
        fill.add_region_condition(Mask { image: Pixels::filled(64, 64, 1, 255) }, "a red rose");
        assert!(validate(&model, &fill).is_ok());

        for hint in [None, Some(Pixels::filled(64, 64, 3, 17))] {
            fill.set_sketch_hint(hint);
            assert!(matches!(
                validate(&model, &fill),
                Err(EngineError::BadRequest { field, .. }) if field == "sketch_hint"
            ));
        }
    }

    #[test]
    fn sketch_fill_requires_a_distinct_rgb_hint_and_native_mask() {
        let mut model = family(Capabilities {
            create: true,
            mask: MaskSupport::Native,
            sketch_fill: true,
            references: 1,
            ..Default::default()
        });
        let mut fill = Request::new("f", Operation::Fill, "", 64, 64, 4, 1);
        let image = Pixels::filled(64, 64, 3, 17);
        fill.source = Some(Source { image: Pixels::filled(64, 64, 3, 0), strength: 1.0 });
        fill.mask = Some(Mask { image: Pixels::filled(64, 64, 1, 255) });
        fill.references.push(Reference { image: image.clone(), weight: 1.0 });
        assert!(validate(&model, &fill).is_ok());

        fill.set_sketch_hint(None);
        assert!(matches!(validate(&model, &fill), Err(EngineError::BadRequest { field, .. }) if field == "sketch_hint"));

        let mut truncated = image.clone();
        truncated.data.pop().unwrap();
        for invalid in [Pixels::filled(32, 64, 3, 17), Pixels::filled(64, 64, 4, 17), truncated] {
            fill.set_sketch_hint(Some(invalid));
            assert!(matches!(validate(&model, &fill), Err(EngineError::BadRequest { field, .. }) if field == "sketch_hint"));
        }

        fill.references.clear();
        fill.set_sketch_hint(Some(image.clone()));
        assert!(validate(&model, &fill).is_ok());
        let mask = &mut fill.mask.as_mut().unwrap().image;
        let last_byte = mask.data.pop().unwrap();
        assert!(matches!(validate(&model, &fill), Err(EngineError::BadRequest { field, .. }) if field == "mask"));
        fill.mask.as_mut().unwrap().image.data.push(last_byte);

        model.caps.mask = MaskSupport::None;
        assert!(matches!(validate(&model, &fill), Err(EngineError::Unsupported { feature, .. }) if feature == "mask"));
        model.caps.mask = MaskSupport::Native;
        fill.mask = None;
        assert!(matches!(validate(&model, &fill), Err(EngineError::BadRequest { field, .. }) if field == "mask"));

        let mut create = create();
        create.set_sketch_hint(Some(image));
        assert!(matches!(validate(&model, &create), Err(EngineError::BadRequest { field, .. }) if field == "sketch_hint"));
    }

    #[test]
    fn sketch_fill_refuses_a_mask_with_a_zero_side() {
        let model = family(Capabilities { mask: MaskSupport::Native, sketch_fill: true, ..Default::default() });
        let mut fill = Request::new("f", Operation::Fill, "", 64, 64, 4, 1);
        for (width, height) in [(0, 64), (64, 0)] {
            fill.source = Some(Source { image: Pixels::filled(width, height, 3, 0), strength: 1.0 });
            fill.mask = Some(Mask { image: Pixels::filled(width, height, 1, 255) });
            fill.set_sketch_hint(Some(Pixels::filled(width, height, 3, 17)));
            assert!(matches!(validate(&model, &fill), Err(EngineError::BadRequest { field, .. }) if field == "mask"));
        }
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

    #[test]
    fn typed_manifest_values_and_dependencies_are_checked_on_a_request() {
        use serde_json::json;

        let mut model = family(Capabilities { create: true, ..Default::default() });
        let specs = json!([
            {"key":"on","kind":"bool","default":false},
            {"key":"modes","kind":"multi_select","choices":["a","b"],"visible_if":{"key":"on","equals":true}},
            {"key":"ink","kind":"color","enabled_if":{"key":"on","equals":true}},
            {"key":"palette","kind":"palette"},
            {"key":"frame","kind":"rectangle"},
            {"key":"areas","kind":"area"}
        ]);
        model.params = serde_json::from_value(specs).unwrap();
        let serialized = serde_json::to_value(&model.params).unwrap();
        assert_eq!(serialized[1]["visible_if"], json!({"key":"on","equals":true}));
        assert_eq!(serialized[0]["default"], false);
        assert!(serialized[0].get("visible_if").is_none());
        assert!(serde_json::from_value::<ParamSpec>(json!({"key":"x","kind":"unsupported"})).is_err());
        assert!(validate(&model, &create()).is_ok());

        let mut request = create();
        request.raw.insert("modes".into(), json!(["a", "b"]));
        assert!(matches!(validate(&model, &request), Err(EngineError::BadRequest { field, .. }) if field == "modes"));
        request.raw.extend([
            ("on".into(), json!(true)),
            ("ink".into(), json!("#123456")),
            ("palette".into(), json!([{"color":"#ABCDEF","weight":0.7}])),
            ("frame".into(), json!({"x":0.1,"y":0.5,"w":0.8,"h":0.5})),
            ("areas".into(), json!([{"x":0,"y":0,"w":1,"h":1}])),
        ]);
        assert!(validate(&model, &request).is_ok());
        for (key, invalid) in [
            ("modes", json!(["a", "unknown"])),
            ("modes", json!(["a", "a"])),
            ("ink", json!("red")),
            ("palette", json!([{"color":"#ABCDEF","weight":1.01}])),
            ("frame", json!({"x":0.1,"y":0.5,"w":1,"h":0.5})),
            ("areas", json!([{"x":0,"y":0,"w":0,"h":1}])),
        ] {
            let mut invalid_request = request.clone();
            invalid_request.raw.insert(key.into(), invalid);
            assert!(matches!(validate(&model, &invalid_request), Err(EngineError::BadRequest { field, .. }) if field == key), "{key}");
        }
    }

    #[test]
    fn unknown_raw_keys_and_invalid_manifest_dependencies_are_refused() {
        use serde_json::json;

        let mut model = family(Capabilities { create: true, ..Default::default() });
        let mut request = create();
        request.raw.insert("unknown".into(), json!(true));
        assert!(matches!(validate(&model, &request), Err(EngineError::BadRequest { field, .. }) if field == "unknown"));

        model.params = serde_json::from_value(json!([
            {"key":"first","kind":"bool","enabled_if":{"key":"second","equals":true}},
            {"key":"second","kind":"bool","visible_if":{"key":"first","equals":false}}
        ])).unwrap();
        assert!(matches!(validate(&model, &create()), Err(EngineError::BadRequest { detail, .. })
            if detail == "cyclic setting dependency"));

        model.params.pop();
        assert!(matches!(validate(&model, &create()), Err(EngineError::BadRequest { field, detail })
            if field == "first" && detail == "unknown setting dependency"));
    }

    #[test]
    fn the_model_names_its_required_inputs() {
        let model = family(Capabilities {
            create: true,
            refine: true,
            edit_by_words: true,
            references: 1,
            mask: MaskSupport::Native,
            required_reference: Some("Composition reference".into()),
            required_mask: Some("Subject mask".into()),
            ..Default::default()
        });
        let mut request = create();
        assert!(matches!(validate(&model, &request), Err(EngineError::BadRequest { field, detail }) if field == "references" && detail == "Composition reference"));
        request.references.push(crate::request::Reference { image: Pixels::filled(512, 512, 3, 0), weight: 1.0 });
        assert!(validate(&model, &request).is_ok());
        request.source = Some(Source { image: Pixels::filled(512, 512, 3, 0), strength: 1.0 });
        for operation in [Operation::Refine, Operation::Edit] {
            request.operation = operation;
            assert!(validate(&model, &request).is_ok());
        }
        request.operation = Operation::Fill;
        assert!(matches!(validate(&model, &request), Err(EngineError::BadRequest { field, detail }) if field == "mask" && detail == "Subject mask"));
        request.mask = Some(Mask { image: Pixels::filled(512, 512, 1, 255) });
        assert!(validate(&model, &request).is_ok());
    }

    #[test]
    fn upscale_does_not_require_generation_parameters_but_checks_supplied_values() {
        use serde_json::json;

        let mut model = family(Capabilities { create: true, upscale: true, ..Default::default() });
        model.params = serde_json::from_value(json!([
            {"key":"subject","kind":"text","required":true},
            {"key":"quality","kind":"choice","choices":["fast","fine"],"default":"fast"}
        ])).unwrap();
        let mut request = create();
        assert!(matches!(validate(&model, &request), Err(EngineError::BadRequest { field, .. }) if field == "subject"));
        request.operation = Operation::Upscale;
        request.source = Some(Source { image: Pixels::filled(512, 512, 3, 0), strength: 1.0 });
        request.upscale = Some(crate::request::Upscale { factor: 2, model: None });
        assert!(validate(&model, &request).is_ok());
        request.raw.insert("quality".into(), json!("unknown"));
        assert!(matches!(validate(&model, &request), Err(EngineError::BadRequest { field, .. }) if field == "quality"));
        request.raw.insert("quality".into(), json!("fine"));
        assert!(validate(&model, &request).is_ok());
    }

    #[test]
    fn descriptive_metadata_does_not_change_a_boolean_kind() {
        use serde_json::json;

        let plain = json!({"key":"flash_attention","kind":"bool","default":true});
        let mut described = plain.clone();
        described["label"] = json!({"en":"Flash attention"});
        let plain = serde_json::from_value::<ParamSpec>(plain).unwrap();
        let described = serde_json::from_value::<ParamSpec>(described).unwrap();
        assert_eq!(described.kind, ParamKind::Bool);
        assert_ne!(described, plain);
    }
}
