//! Opt-in grouping within one text-to-image task. Historical timings do not change manual recipes.
use super::{recipe, Engines, Op, Prepared, Run};
use crate::prompts::Launch;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Decision {
    reason: String,
    batch_count: u32,
    batch_size: u32,
    /// Largest divisor supported by observed pixel area. Not a speed or fit prediction.
    #[serde(skip_serializing_if = "Option::is_none")]
    area_hint: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    single_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    peak_vram_bytes: Option<u64>,
}

impl Decision {
    fn unchanged(count: u32, size: u32, reason: &str) -> Self {
        Self { reason: reason.into(), batch_count: count, batch_size: size,
            area_hint: None, single_ms: None, batch_ms: None, peak_vram_bytes: None }
    }
}

/// The signature deliberately excludes dimensions: other resolutions can suggest a pixel ceiling,
/// but only observed timings for the exact requested width and height can justify grouping.
pub(super) fn profile(engines: &Engines, prepared: &Prepared) -> Option<(String, u64)> {
    let recipe = &prepared.recipe;
    if recipe.operation != Op::Create || prepared.purpose.is_some() || !recipe.references.is_empty()
        || recipe.source.is_some() || recipe.mask.is_some() { return None; }
    let model = &prepared.model.model;
    let (environment, budget) = engines.batch_environment(&model.engine)?;
    let selection = crate::engines::selection::load_selection(&crate::app::models_root(engines.root()));
    let parameters = json!({
        "v": 1, "environment": environment, "engine": model.engine, "family": prepared.model.family.id,
        "model": recipe.model, "set": model.set.id, "quant": prepared.model.quant, "steps": recipe.steps,
        "sampler": recipe.sampler, "scheduler": recipe.scheduler, "guidance": recipe.guidance,
        "raw": recipe.raw, "loras": recipe.loras, "embeddings": recipe.embeddings,
        "preview": [selection["preview_mode"], selection["preview_interval"], selection["preview_source"],
            selection["save_preview_gif"]]
    });
    let mut digest = Sha256::new();
    digest.update(serde_json::to_vec(&parameters).ok()?);
    for part in &model.set.parts {
        let meta = part.path.metadata().ok()?;
        digest.update(serde_json::to_vec(&(part.role, &part.slot, &part.path, meta.len(), meta.modified().ok()?)).ok()?);
    }
    Some((digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect(), budget))
}

fn median(times: &mut [u64]) -> f64 {
    times.sort_unstable();
    (times[(times.len() - 1) / 2] as f64 + times[times.len() / 2] as f64) * 0.5
}

/// The journal has one row per completed pass. Do not count cold load time once per image;
/// compare sampling plus decoding and use the worst measured card peak for each size.
fn choose(rows: &[Run], count: u32, limit: u32, size: (u32, u32), budget: u64) -> Decision {
    let mut decision = Decision::unchanged(count, 1, "no_measurements");
    let mut groups = BTreeMap::<u32,(Vec<u64>,u64)>::new();
    let mut area = 0u128;
    let Some(build) = rows.first().and_then(|row| row.build_id.as_deref()).filter(|id| !id.is_empty()) else {
        return decision;
    };
    // A requested TAE can fall back to projection. Never compare different effective decoders.
    let latest = &rows[0].settings;
    for row in rows {
        if row.settings["preview_missing"].as_u64().unwrap_or(0) > 0
            || row.settings.get("preview") != latest.get("preview")
            || row.settings.get("preview_recording") != latest.get("preview_recording")
            || row.build_id.as_deref() != Some(build) || row.engine_version != build || row.operation != "create" {
            continue;
        }
        let (Some(steps), Some(decode), Some(peak)) = (row.steps_ms, row.decode_ms, row.peak_vram_bytes) else { continue };
        if steps == 0 || peak == 0 || !matches!(row.peak_source.as_deref(), Some("card" | "process" | "engine")) { continue; }
        let Some(ms) = steps.checked_add(decode) else { continue };
        let Some(n) = row.settings["batch_size"].as_u64().and_then(|n| u32::try_from(n).ok())
            .filter(|n| (1..=limit).contains(n)) else { continue };
        if let Some(stats) = row.settings.get("preview_stats") {
            let expected = row.settings["preview"]["interval"].as_u64()
                .is_some_and(|step| step > 0 && step <= u64::from(row.steps) && row.settings["preview"]["mode"] != "none");
            if stats["rejected"].as_u64().unwrap_or(0) > 0 ||
                (expected && stats["members"].as_u64() != Some(u64::from(n))) {
                continue;
            }
        }
        if peak <= budget {
            area = area.max(u128::from(row.width) * u128::from(row.height) * u128::from(n));
        }
        if (row.width,row.height) != size || !count.is_multiple_of(n) { continue; }
        let (times, max_peak) = groups.entry(n).or_default();
        times.push(ms);
        *max_peak = (*max_peak).max(peak);
    }
    let pixels = u128::from(size.0) * u128::from(size.1);
    decision.area_hint = (2..=count.min(limit)).rev()
        .find(|n| count.is_multiple_of(*n) && pixels * u128::from(*n) <= area);
    let Some((mut single,_)) = groups.remove(&1) else { return decision };
    let baseline = median(&mut single);
    decision.single_ms = Some(baseline);
    if !groups.is_empty() { decision.reason = "no_gain".into(); }
    let mut best = baseline;
    for (n,(mut times, peak)) in groups {
        let elapsed = median(&mut times);
        let per_image = elapsed / f64::from(n);
        // Close calls reverse under repeated CUDA runs. Manual sizes remain unrestricted.
        // Require at least 5% savings over the singleton baseline.
        if per_image >= best || per_image > baseline * 0.95 { continue; }
        if peak > budget {
            if decision.batch_size == 1 { decision.reason = "memory".into(); }
            continue;
        }
        best = per_image;
        decision.batch_size = n;
        decision.batch_count = count / n;
        decision.reason = "selected".into();
        decision.batch_ms = Some(elapsed);
        decision.peak_vram_bytes = Some(peak);
    }
    decision
}

pub(super) fn resolve(engines: &Engines, prepared: &mut Prepared, written: &mut Vec<Launch>) -> Option<Decision> {
    // Persist only the resolved parameters: task repeat, restart and queue transfer must not re-plan.
    if !std::mem::take(&mut prepared.recipe.auto_batch) { return None; }
    let r = &prepared.recipe;
    let unchanged = |why| Some(Decision::unchanged(r.unit_count(), r.batch_size, why));
    if r.batch_size != 1 { return unchanged("manual"); }
    if r.operation != Op::Create || r.loopback_count != 1 { return unchanged("unsupported"); }
    if r.count < 2 { return unchanged("single"); }
    if written.windows(2).any(|pair| pair[0].prompt != pair[1].prompt || pair[0].negative != pair[1].negative) {
        return unchanged("different_prompts");
    }
    let request = recipe::planned(prepared);
    let limit = engines.batch_limit(&prepared.model.model.engine, &request);
    if limit < 2 { return unchanged("unsupported"); }
    let Some((key,budget)) = profile(engines,prepared) else { return unchanged("no_measurements") };
    let rows = engines.runs().batch_samples(&key);
    let decision = choose(&rows, r.count, limit, (request.width, request.height), budget);
    if decision.batch_size > 1 {
        prepared.recipe.count = decision.batch_count;
        prepared.recipe.batch_size = decision.batch_size;
        // Preserve the originally expanded prompt even for template variants on a later retry.
        if let Some(first) = written.first() {
            super::prompting::apply(prepared, first.clone());
        }
        written.truncate(decision.batch_count as usize);
    }
    Some(decision)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::Runs;

    fn row(n: u32, ms: u64, peak: u64) -> Run {
        Run {
            engine_version: "rev".into(), build_id: Some("rev".into()), operation: "create".into(),
            width: 1024, height: 1024, steps: 8, steps_ms: Some(ms), decode_ms: Some(10),
            peak_source: Some("card".into()), peak_vram_bytes: Some(peak),
            settings: json!({"batch_size":n,"batch_profile":"current"}), ..Default::default()
        }
    }

    #[test]
    fn faster_pass_must_divide_the_count_and_fit_the_budget() {
        let rows = [row(1,100,100), row(2,160,200), row(4,250,400), row(8,300,800)];
        let pick = |n, limit, budget| choose(&rows,n,limit,(1024,1024),budget);
        assert_eq!(pick(64,64,800).batch_size,8);
        assert_eq!(pick(64,4,800).batch_size,4);
        assert_eq!(pick(64,64,799).batch_size,4);
        assert_eq!(pick(10,64,800).batch_size,2);
        assert_eq!(pick(11,64,800).batch_size,1);
        assert_eq!(pick(64,64,199).reason,"memory");
        let small = choose(&rows,32,64,(512,512),800);
        assert_eq!((small.area_hint,small.batch_size),(Some(32),1));
        assert_eq!(small.reason,"no_measurements");
        assert_eq!(choose(&rows,32,64,(2048,512),800).batch_size,1);
    }

    #[test]
    fn missing_frames_or_a_cheaper_decoder_cannot_make_auto_look_faster() {
        let measured = |n, ms, mode: &str, recording: bool, members: u32| {
            let mut sample = row(n, ms, 100);
            sample.settings["preview"] = json!({"mode":mode, "interval":1, "noisy":false});
            sample.settings["preview_recording"] = json!(recording);
            sample.settings["preview_stats"] = json!({"members":members, "rejected":0});
            sample
        };
        let baseline = measured(1, 500, "tae", true, 1);
        let mut damaged = measured(2, 20, "tae", true, 2);
        damaged.settings["preview_missing"] = json!(1);
        for other in [damaged, measured(2, 20, "proj", true, 2), measured(2, 20, "tae", false, 2),
                      measured(2, 20, "tae", true, 1), row(2, 20, 100)] {
            assert_eq!(choose(&[baseline.clone(), other], 4, 4, (1024,1024), 100).batch_size, 1);
        }
        let good = measured(2, 800, "tae", true, 2);
        assert_eq!(choose(&[baseline, good], 4, 4, (1024,1024), 100).batch_size, 2);
        let off = [measured(1, 500, "none", false, 0), measured(2, 800, "none", false, 0)];
        assert_eq!(choose(&off, 4, 4, (1024,1024), 100).batch_size, 2);
    }

    #[test]
    fn a_timing_tie_does_not_switch_to_a_larger_group() {
        let rows = [row(1, 990, 50), row(4, 3940, 90), row(4, 4000, 90)];
        assert_eq!(choose(&rows, 4, 4, (1024,1024), 100).batch_size, 1);
        let faster = [row(1, 990, 50), row(4, 3700, 90), row(4, 3800, 90)];
        assert_eq!(choose(&faster, 4, 4, (1024,1024), 100).batch_size, 4);
    }

    #[test]
    fn ignore_other_devices_builds_and_incomplete_or_nonwinning_passes() {
        let runs = Runs::memory();
        let mut foreign = row(2,5,10);
        foreign.settings["batch_profile"] = json!("different-device-or-parameters");
        let mut older = row(2,5,10);
        older.build_id = Some("old".into());
        older.engine_version = "old".into();
        let mut incomplete = row(2,5,10);
        incomplete.decode_ms = None;
        for item in [foreign,older,incomplete,row(2,210,200),row(1,100,100)] {
            runs.record(item).unwrap();
        }
        let rows = runs.batch_samples("current");
        assert_eq!(rows.len(),4);
        assert_eq!(choose(&rows,4,4,(1024,1024),200).reason,"no_gain");
        assert_eq!(choose(&[row(4,100,150)],4,4,(1024,1024),200).reason,"no_measurements");
        let repeated = [row(1,100,100),row(2,100,200),row(2,50,210),row(2,999,100)];
        assert_eq!(choose(&repeated,4,4,(1024,1024),210).batch_ms,Some(110.));
        assert_eq!(choose(&repeated,4,4,(1024,1024),209).reason,"memory");
    }
}
