//! What a run asks of the engine beyond words and a picture: the second pass at a larger size, the step cache,
//! the engine's own upscalers, and the facts about files and failures the engine does not say plainly.

use std::io::Read;
use std::path::Path;

use art_engine_api::{BackendId, EngineError, ParamKind, ParamSpec, Pixels};
use serde_json::{json, Map, Value};

pub(crate) const HIRES_SCALE: &str = "hires_scale";
pub(crate) const HIRES_DENOISE: &str = "hires_denoise";
pub(crate) const HIRES_STEPS: &str = "hires_steps";
pub(crate) const CACHE_MODE: &str = "cache_mode";
pub(crate) const CACHE_THRESHOLD: &str = "cache_threshold";

const MAX_HIRES_SCALE: f64 = 2.0;
pub(crate) const DEFAULT_HIRES_DENOISE: f64 = 0.5;
pub(crate) const MAX_HIRES_STEPS: u32 = 60;

pub(crate) fn localized(kind: ParamKind, translations: [(&str, &str, &str); 6]) -> ParamKind {
    let mut kind = ParamKind::Configured(Box::new((kind, Default::default())));
    let ParamKind::Configured(configured) = &mut kind else { unreachable!() };
    for (language, label, hint) in translations {
        configured.1.label.insert(language.into(), label.into());
        configured.1.hint.insert(language.into(), hint.into());
    }
    kind
}

/// The settings of the second pass and of the step cache a family that was checked with them offers.
pub(crate) fn params(hires: bool, cache: bool) -> Vec<ParamSpec> {
    let mut all = Vec::new();
    if hires {
        all.push(ParamSpec {
            key: HIRES_SCALE.into(),
            kind: localized(ParamKind::Float, [
                ("en", "Second-pass scale", "Multiplies the image width and height for the second pass. A scale of 1 skips that pass."),
                ("ru", "Масштаб второго прохода", "Во столько раз увеличиваются ширина и высота изображения для второго прохода. При масштабе 1 второго прохода нет."),
                ("zh", "第二遍放大倍率", "按此倍率放大图像的宽和高，再进行第二遍处理。倍率为 1 时跳过第二遍。"),
                ("es", "Escala de la segunda pasada", "Multiplica el ancho y el alto de la imagen en la segunda pasada. Con una escala de 1 se omite esa pasada."),
                ("fr", "Facteur d’agrandissement de la seconde passe", "Multiplie la largeur et la hauteur de l’image pour la seconde passe. Un facteur de 1 désactive cette passe."),
                ("pt", "Escala da segunda passagem", "Multiplica a largura e a altura da imagem na segunda passagem. A escala 1 pula essa passagem."),
            ]),
            min: Some(1.0),
            max: Some(MAX_HIRES_SCALE),
            step: Some(0.05),
            default: json!(1.0),
            choices: Vec::new(),
        });
        all.push(ParamSpec {
            key: HIRES_DENOISE.into(),
            kind: localized(ParamKind::Float, [
                ("en", "Second-pass denoising", "Controls how much the second pass redraws the enlarged image. Higher values allow more change."),
                ("ru", "Сила перерисовки во втором проходе", "Чем выше значение, тем сильнее второй проход меняет увеличенное изображение."),
                ("zh", "第二遍去噪强度", "控制第二遍处理重绘放大图像的程度。值越高，图像变化可能越大。"),
                ("es", "Reducción de ruido en la segunda pasada", "Controla cuánto se redibuja la imagen ampliada. Los valores más altos permiten cambios mayores."),
                ("fr", "Débruitage de la seconde passe", "Détermine dans quelle mesure la seconde passe redessine l’image agrandie. Une valeur plus élevée permet davantage de changements."),
                ("pt", "Redução de ruído na segunda passagem", "Controla quanto da imagem ampliada é redesenhado. Valores maiores permitem mudanças mais acentuadas."),
            ]),
            min: Some(0.05),
            max: Some(1.0),
            step: Some(0.05),
            default: json!(DEFAULT_HIRES_DENOISE),
            choices: Vec::new(),
        });
        all.push(ParamSpec {
            key: HIRES_STEPS.into(),
            kind: localized(ParamKind::Int, [
                ("en", "Second-pass steps", "Sets the number of steps in the second pass. Set it to 0 to use the first pass’s step count."),
                ("ru", "Шаги второго прохода", "Задаёт число шагов второго прохода. При значении 0 используется число шагов первого прохода."),
                ("zh", "第二遍步数", "设置第二遍处理的步数。设为 0 时沿用第一遍的步数。"),
                ("es", "Pasos de la segunda pasada", "Fija el número de pasos de la segunda pasada. Con 0 se usa el mismo número de pasos que en la primera."),
                ("fr", "Étapes de la seconde passe", "Définit le nombre d’étapes de la seconde passe. Avec 0, elle utilise le même nombre d’étapes que la première."),
                ("pt", "Etapas da segunda passagem", "Define o número de etapas da segunda passagem. Use 0 para manter o mesmo número de etapas da primeira."),
            ]),
            min: Some(0.0),
            max: Some(f64::from(MAX_HIRES_STEPS)),
            step: Some(1.0),
            default: json!(0),
            choices: Vec::new(),
        });
    }
    if cache {
        all.push(ParamSpec {
            key: CACHE_MODE.into(),
            kind: localized(ParamKind::Choice, [
                ("en", "Step cache mode", "EasyCache reuses computations from earlier steps to speed up generation. You can also leave the cache off."),
                ("ru", "Режим кеширования шагов", "EasyCache ускоряет генерацию, повторно используя вычисления предыдущих шагов. Кеш можно оставить выключенным."),
                ("zh", "步进缓存模式", "EasyCache 复用先前步骤的计算结果来加快生成，也可以关闭缓存。"),
                ("es", "Modo de caché de pasos", "EasyCache reutiliza cálculos de pasos anteriores para acelerar la generación. También puedes dejar la caché desactivada."),
                ("fr", "Mode de cache des étapes", "EasyCache réutilise les calculs des étapes précédentes pour accélérer la génération. Le cache peut aussi rester désactivé."),
                ("pt", "Modo de cache de etapas", "O EasyCache reutiliza cálculos de etapas anteriores para acelerar a geração. Você também pode deixar o cache desativado."),
            ]),
            min: None,
            max: None,
            step: None,
            default: json!("disabled"),
            choices: vec!["disabled".into(), "easycache".into()],
        });
        let mut threshold = localized(ParamKind::Float, [
                ("en", "Cache reuse threshold", "Controls when EasyCache reuses previous computations. It has no effect when the cache is off."),
                ("ru", "Порог повторного использования кеша", "Определяет, когда EasyCache повторно использует результаты вычислений. Не действует, если кеш выключен."),
                ("zh", "缓存复用阈值", "控制 EasyCache 何时复用先前的计算结果。关闭缓存时，此设置不起作用。"),
                ("es", "Umbral de reutilización de la caché", "Controla cuándo EasyCache reutiliza cálculos anteriores. No tiene efecto si la caché está desactivada."),
                ("fr", "Seuil de réutilisation du cache", "Détermine quand EasyCache réutilise les calculs précédents. Sans effet si le cache est désactivé."),
                ("pt", "Limiar de reutilização do cache", "Controla quando o EasyCache reutiliza cálculos anteriores. Não tem efeito quando o cache está desativado."),
            ]);
        if let ParamKind::Configured(config) = &mut threshold {
            config.1.enabled_if = Some(art_engine_api::ParamPredicate {
                key: CACHE_MODE.into(),
                equals: art_engine_api::PredicateValue::Text("easycache".into()),
            });
        }
        all.push(ParamSpec {
            key: CACHE_THRESHOLD.into(),
            kind: threshold,
            min: Some(0.05),
            max: Some(1.0),
            step: Some(0.05),
            default: json!(0.2),
            choices: Vec::new(),
        });
    }
    all
}

fn number(raw: &Map<String, Value>, key: &str) -> Result<Option<f64>, EngineError> {
    match raw.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_f64().map(Some).ok_or_else(|| EngineError::BadRequest { field: key.to_string(), detail: "a number".into() }),
    }
}

/// The second pass: the picture is made at the size asked, enlarged in its latent space to the target and
/// redrawn there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Hires {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) denoise: f64,
    /// 0 asks for as many steps as the first pass.
    pub(crate) steps: u32,
}

impl Hires {
    /// `None` when the request asks for no second pass (no scale, or 1). The ranges are the `params`' own, which
    /// `validate` holds a request to before this reads it.
    pub(crate) fn of(raw: &Map<String, Value>, width: u32, height: u32, multiple: u32) -> Result<Option<Self>, EngineError> {
        let Some(scale) = number(raw, HIRES_SCALE)?.filter(|scale| *scale > 1.0) else { return Ok(None) };
        let denoise = number(raw, HIRES_DENOISE)?.unwrap_or(DEFAULT_HIRES_DENOISE);
        let steps = number(raw, HIRES_STEPS)?.unwrap_or(0.0);
        let round = |side: u32| ((side as f64 * scale / multiple as f64).round() as u32).max(1) * multiple;
        Ok(Some(Hires { width: round(width), height: round(height), denoise, steps: steps as u32 }))
    }
}

/// The step cache the engine offers for the families checked with it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct StepCache {
    pub(crate) mode: String,
    pub(crate) threshold: Option<f64>,
}

impl StepCache {
    /// `None` when the cache is off or not asked for.
    pub(crate) fn of(raw: &Map<String, Value>) -> Result<Option<Self>, EngineError> {
        let mode = match raw.get(CACHE_MODE) {
            None | Some(Value::Null) => return Ok(None),
            Some(Value::String(mode)) if mode == "disabled" => return Ok(None),
            Some(Value::String(mode)) if mode == "easycache" => mode.clone(),
            Some(_) => return Err(EngineError::BadRequest { field: CACHE_MODE.into(), detail: "disabled or easycache".into() }),
        };
        let threshold = number(raw, CACHE_THRESHOLD)?;
        Ok(Some(StepCache { mode, threshold }))
    }
}

/// What the engine does with a file it cannot build an upscaler from: it exits as if it had worked and the
/// picture comes back as it went in. An upscaler is therefore asked what it is before it is used, and the
/// result is held to the size it must have.
pub(crate) fn upscaled_size(width: u32, height: u32, scale: u32) -> (u32, u32) {
    (width * scale, height * scale)
}

/// The passes a model of `scale` times needs to reach at least `factor` times, and the size to resample the
/// last pass to so that the picture is exactly `factor` times larger.
pub(crate) fn passes(scale: u32, factor: u32) -> u32 {
    let (mut reached, mut passes) = (1u32, 0u32);
    while reached < factor {
        reached = reached.saturating_mul(scale.max(2));
        passes += 1;
    }
    passes
}

/// Bilinear resampling of an RGB picture to a size; used to land on the factor asked when the model's own
/// scale does not divide it.
pub(crate) fn resample(image: &Pixels, width: u32, height: u32) -> Pixels {
    let channels = image.channels as usize;
    let (source_width, source_height) = (image.width as usize, image.height as usize);
    let mut data = Vec::with_capacity(width as usize * height as usize * channels);
    for y in 0..height as usize {
        let at_y = ((y as f32 + 0.5) * source_height as f32 / height as f32 - 0.5).clamp(0.0, source_height as f32 - 1.0);
        let (y0, fy) = (at_y.floor() as usize, at_y.fract());
        let y1 = (y0 + 1).min(source_height - 1);
        for x in 0..width as usize {
            let at_x = ((x as f32 + 0.5) * source_width as f32 / width as f32 - 0.5).clamp(0.0, source_width as f32 - 1.0);
            let (x0, fx) = (at_x.floor() as usize, at_x.fract());
            let x1 = (x0 + 1).min(source_width - 1);
            for channel in 0..channels {
                let pixel = |px: usize, py: usize| image.data[(py * source_width + px) * channels + channel] as f32;
                let top = pixel(x0, y0) * (1.0 - fx) + pixel(x1, y0) * fx;
                let bottom = pixel(x0, y1) * (1.0 - fx) + pixel(x1, y1) * fx;
                data.push((top * (1.0 - fy) + bottom * fy).round() as u8);
            }
        }
    }
    Pixels::new(width, height, image.channels, data).expect("the data is as long as the size says")
}

pub(crate) fn holds_fp8(path: &Path) -> Result<bool, EngineError> {
    let gone = |_: std::io::Error| EngineError::MissingFile { path: path.display().to_string() };
    let mut file = std::fs::File::open(path).map_err(gone)?;
    // A file with no room for a header (or a header that is not one) is not a safetensors file with 8-bit weights.
    let mut length = [0u8; 8];
    match file.read_exact(&mut length) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(false),
        Err(error) => return Err(gone(error)),
    }
    let length = u64::from_le_bytes(length);
    if length == 0 || length > 64 << 20 {
        return Ok(false);
    }
    let mut header = vec![0u8; length as usize];
    match file.read_exact(&mut header) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(false),
        Err(error) => return Err(gone(error)),
    }
    Ok(String::from_utf8_lossy(&header).contains("\"F8_"))
}

pub(crate) fn bytes_in_memory(path: &Path, bytes: u64, backend: BackendId) -> Result<u64, EngineError> {
    Ok(if backend == BackendId::Vulkan && holds_fp8(path)? { bytes * 2 } else { bytes })
}

/// A failure of the engine that a smaller memory budget cures: the device was lost, which on a card nearly full
/// is the driver giving up on an allocation. Told apart so that the window can offer more room once.
pub(crate) fn device_lost(detail: &str) -> bool {
    let detail = detail.to_ascii_lowercase();
    ["device lost", "device_lost", "devicelost", "device hung", "vk_error_device_lost", "dxgi_error_device_removed"].iter().any(|sign| detail.contains(sign))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(pairs: &[(&str, Value)]) -> Map<String, Value> {
        pairs.iter().map(|(key, value)| (key.to_string(), value.clone())).collect()
    }

    #[test]
    fn the_manifest_localizes_every_second_pass_and_cache_parameter() {
        use art_engine_api::Engine;

        let manifest = crate::SdcppEngine::new(Vec::new()).describe();
        let family = manifest.family("krea2-turbo").unwrap();
        let expected = [
            (HIRES_SCALE, "float", json!(1.0), json!(2.0), json!(0.05)),
            (HIRES_DENOISE, "float", json!(0.05), json!(1.0), json!(0.05)),
            (HIRES_STEPS, "int", json!(0.0), json!(60.0), json!(1.0)),
            (CACHE_MODE, "choice", Value::Null, Value::Null, Value::Null),
            (CACHE_THRESHOLD, "float", json!(0.05), json!(1.0), json!(0.05)),
        ];
        assert_eq!(family.params.len(), expected.len());
        for (spec, (key, kind, min, max, step)) in family.params.iter().zip(expected) {
            let wire = serde_json::to_value(spec).unwrap();
            assert_eq!(wire["key"], json!(key));
            if key == CACHE_THRESHOLD {
                assert_eq!(wire["enabled_if"], json!({"key": CACHE_MODE, "equals": "easycache"}));
            }
            assert_eq!(wire["kind"], json!(kind), "{key}");
            assert_eq!(wire["min"], min, "{key}");
            assert_eq!(wire["max"], max, "{key}");
            assert_eq!(wire["step"], step, "{key}");
            for field in ["label", "hint"] {
                let translations = wire[field].as_object().unwrap_or_else(|| panic!("{key}: missing {field}"));
                for language in ["en", "ru", "zh", "es", "fr", "pt"] {
                    assert!(
                        translations.get(language).and_then(Value::as_str).is_some_and(|text| {
                            let text = text.trim();
                            !text.is_empty() && text != key
                        }),
                        "{key}: missing localized {field} for {language}"
                    );
                }
                assert_eq!(translations.len(), 6, "{key}: {field}");
            }
        }
    }

    #[test]
    fn a_second_pass_is_asked_by_a_scale_above_one_and_lands_on_the_size_the_family_takes() {
        assert_eq!(Hires::of(&raw(&[]), 768, 768, 16).unwrap(), None);
        assert_eq!(Hires::of(&raw(&[(HIRES_SCALE, json!(1.0))]), 768, 768, 16).unwrap(), None);
        let hires = Hires::of(&raw(&[(HIRES_SCALE, json!(1.5))]), 768, 512, 16).unwrap().unwrap();
        assert_eq!((hires.width, hires.height, hires.steps), (1152, 768, 0));
        assert_eq!(hires.denoise, DEFAULT_HIRES_DENOISE);
        let odd = Hires::of(&raw(&[(HIRES_SCALE, json!(1.3)), (HIRES_STEPS, json!(6))]), 768, 768, 16).unwrap().unwrap();
        assert_eq!((odd.width % 16, odd.height % 16, odd.steps), (0, 0, 6));
        assert_eq!(Hires::of(&raw(&[(HIRES_SCALE, json!("big"))]), 768, 768, 16).unwrap_err().code(), "bad_request");
    }

    #[test]
    fn every_setting_of_the_second_pass_and_the_cache_is_held_to_its_published_range() {
        let family = art_engine_api::Family {
            id: "f".into(),
            name: "F".into(),
            caps: art_engine_api::Capabilities { create: true, ..Default::default() },
            defaults: Default::default(),
            size: art_engine_api::SizeRule { min_side: 64, max_side: 4096, multiple: 16, max_pixels: 0 },
            params: params(true, true),
        };
        let with = |pairs: &[(&str, Value)]| {
            let mut request = art_engine_api::Request::new("f", art_engine_api::Operation::Create, "x", 768, 768, 8, 1);
            request.raw = raw(pairs);
            art_engine_api::validate(&family, &request)
        };
        for spec in &family.params {
            let (Some(min), Some(max)) = (spec.min, spec.max) else { continue };
            let check = |value: f64| {
                let mut pairs = vec![(spec.key.as_str(), json!(value))];
                if spec.key == CACHE_THRESHOLD {
                    pairs.push((CACHE_MODE, json!("easycache")));
                }
                with(&pairs)
            };
            assert!(check(min).is_ok() && check(max).is_ok(), "{}", spec.key);
            let step = spec.step.unwrap_or(1.0);
            for outside in [min - step, max + step] {
                assert!(matches!(check(outside), Err(EngineError::OutOfRange { field, .. }) if field == spec.key), "{} at {outside}", spec.key);
            }
        }
        assert!(matches!(with(&[(HIRES_STEPS, json!(61))]), Err(EngineError::OutOfRange { max: Some(max), .. }) if max == 60.0), "hires_steps stops at 60");
        assert!(matches!(with(&[(HIRES_SCALE, json!(3.0))]), Err(EngineError::OutOfRange { .. })));
        assert!(matches!(with(&[(CACHE_MODE, json!("ucache"))]), Err(EngineError::BadRequest { field, .. }) if field == CACHE_MODE));
    }

    #[test]
    fn the_step_cache_is_off_unless_a_mode_is_named_and_a_mode_the_engine_lacks_is_refused() {
        assert_eq!(StepCache::of(&raw(&[])).unwrap(), None);
        assert_eq!(StepCache::of(&raw(&[(CACHE_MODE, json!("disabled"))])).unwrap(), None);
        let cache = StepCache::of(&raw(&[(CACHE_MODE, json!("easycache")), (CACHE_THRESHOLD, json!(0.3))])).unwrap().unwrap();
        assert_eq!((cache.mode.as_str(), cache.threshold), ("easycache", Some(0.3)));
        assert_eq!(StepCache::of(&raw(&[(CACHE_MODE, json!("ucache"))])).unwrap_err().code(), "bad_request");
    }

    #[test]
    fn an_upscaler_is_run_until_the_factor_is_reached_and_the_picture_is_then_resampled_to_it() {
        assert_eq!((passes(4, 2), passes(4, 4), passes(4, 8), passes(2, 8), passes(4, 16)), (1, 1, 2, 3, 2));
        assert_eq!(upscaled_size(100, 50, 4), (400, 200));
        let image = Pixels::new(2, 2, 3, vec![0, 0, 0, 100, 100, 100, 100, 100, 100, 200, 200, 200]).unwrap();
        let bigger = resample(&image, 4, 4);
        assert_eq!((bigger.width, bigger.height, bigger.data.len()), (4, 4, 48));
        assert_eq!(&bigger.data[..3], &[0, 0, 0], "a corner stays what it was");
        assert_eq!(&bigger.data[45..], &[200, 200, 200]);
        let smaller = resample(&bigger, 2, 2);
        assert_eq!((smaller.width, smaller.height), (2, 2));
    }

    #[test]
    fn eight_bit_float_weights_take_twice_their_size_on_vulkan_and_nothing_else_does() {
        let dir = std::env::temp_dir().join(format!("art-sdcpp-extras-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, header: &str| {
            let path = dir.join(name);
            let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
            bytes.extend_from_slice(header.as_bytes());
            std::fs::write(&path, bytes).unwrap();
            path
        };
        let fp8 = file("fp8.safetensors", r#"{"w":{"dtype":"F8_E4M3","shape":[1],"data_offsets":[0,1]}}"#);
        let bf16 = file("bf16.safetensors", r#"{"w":{"dtype":"BF16","shape":[1],"data_offsets":[0,2]}}"#);
        assert!(holds_fp8(&fp8).unwrap() && !holds_fp8(&bf16).unwrap());
        assert!(matches!(holds_fp8(&dir.join("gone")), Err(EngineError::MissingFile { .. })), "a file that cannot be read is an error, not a guess");
        assert_eq!(bytes_in_memory(&fp8, 100, BackendId::Vulkan).unwrap(), 200);
        assert_eq!(bytes_in_memory(&fp8, 100, BackendId::Cuda12).unwrap(), 100);
        assert_eq!(bytes_in_memory(&bf16, 100, BackendId::Vulkan).unwrap(), 100);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_lost_device_is_told_by_what_the_driver_and_the_engine_say() {
        assert!(device_lost("ggml_vulkan: vk::Queue::submit: ErrorDeviceLost"));
        assert!(device_lost("VK_ERROR_DEVICE_LOST"));
        assert!(device_lost("the device was removed: DXGI_ERROR_DEVICE_REMOVED"));
        assert!(!device_lost("out of memory"));
    }
}
