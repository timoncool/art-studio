use crate::error::{EngineError, Geometry};
use crate::manifest::{Family, MaskSupport};
use crate::request::{Operation, Request};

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
        raw: _,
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
        if !(0.0..=1.0).contains(&source.strength) {
            return Err(bad("source.strength", "from 0 to 1"));
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{Capabilities, Defaults, SizeRule};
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
}
