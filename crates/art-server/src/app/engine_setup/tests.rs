use super::*;

fn model(id: &str, gb: f64, requirement: Requirement) -> ComponentStatus {
    ComponentStatus {
        id: id.into(),
        name: id.into(),
        purpose: String::new(),
        requirement,
        delivery: Delivery::Download,
        size: 0,
        installed: false,
        bytes_on_disk: 0,
        space_needed: 0,
        missing: vec![],
        detail: None,
        external_url: None,
        vram: (gb * 1024.0 * 1024.0 * 1024.0) as u64,
        fits_vram: None,
        taken_from: None,
    }
}

fn models() -> Vec<ComponentStatus> {
    vec![
        model("alpha", 5.6, Requirement::Required),
        model("alpha-q6_k", 5.1, Requirement::Optional),
        model("alpha-q4_k_m", 4.2, Requirement::Optional),
        model("beta", 8.5, Requirement::Required),
        model("beta-q8_0", 14.0, Requirement::Optional),
        model("alpha-engine", 0.0, Requirement::Required),
    ]
}

fn required(comps: &[ComponentStatus]) -> Vec<&str> {
    comps
        .iter()
        .filter(|c| c.requirement == Requirement::Required)
        .map(|c| c.id.as_str())
        .collect()
}

#[test]
fn a_downloaded_variant_stands_for_its_model_on_the_first_run() {
    let mut comps = vec![
        model("gamma", 1.1, Requirement::Required),
        model("gamma-ultra", 0.7, Requirement::Optional),
        model("beta", 8.5, Requirement::Required),
        model("alpha-engine", 0.0, Requirement::Required),
    ];
    comps[1].installed = true;
    installed_variant_covers_group(&mut comps);
    assert_eq!(
        required(&comps),
        ["beta", "alpha-engine"],
        "ultra was picked, the int8 default is no longer owed"
    );

    let mut comps = models();
    installed_variant_covers_group(&mut comps);
    assert_eq!(
        required(&comps),
        ["alpha", "beta", "alpha-engine"],
        "nothing downloaded keeps every default"
    );
}

#[test]
fn a_small_card_gets_the_largest_quant_that_fits_and_no_model_it_cannot_hold() {
    let mut comps = models();
    fit_to_vram(&mut comps, 6 * 1024 * 1024 * 1024);
    assert_eq!(required(&comps), ["alpha-q6_k", "alpha-engine"]);
    assert_eq!(comps[0].fits_vram, Some(false));
    assert_eq!(comps[1].fits_vram, Some(true));
    assert_eq!(comps[3].fits_vram, Some(false));
    assert_eq!(comps[5].fits_vram, None);

    let mut comps = models();
    fit_to_vram(&mut comps, 24 * 1024 * 1024 * 1024);
    assert_eq!(required(&comps), ["alpha", "beta", "alpha-engine"]);
    assert!(comps.iter().filter(|c| c.vram > 0).all(|c| c.fits_vram == Some(true)));

    let mut comps = models();
    comps[0].installed = true;
    fit_to_vram(&mut comps, 6 * 1024 * 1024 * 1024);
    assert_eq!(required(&comps), ["alpha", "alpha-engine"]);

    let mut comps = models();
    fit_to_vram(&mut comps, 0);
    assert_eq!(required(&comps), ["alpha", "beta", "alpha-engine"]);
    assert!(comps.iter().all(|c| c.fits_vram.is_none()));
}


#[test]
fn integrated_graphics_under_the_vulkan_build_are_judged_unless_the_processor_was_chosen() {
    const GIB: u64 = 1 << 30;
    assert!(judges_fit("cpu", false, 8 * GIB), "no CUDA build reads as cpu, yet the Vulkan build computes on the shared card");
    assert!(!judges_fit("cpu", true, 8 * GIB), "the person chose the processor");
    assert!(!judges_fit("cpu", false, 0), "no card any engine computes on");
    assert!(judges_fit("vulkan", false, 8 * GIB) && judges_fit("gpu", false, 24 * GIB));
}

