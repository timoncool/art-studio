use super::*;

fn base() -> Value {
    json!({
        "model": "flux3-klein",
        "prompt": "a red fox in a snowy forest, photograph",
        "steps": 16,
        "guidance": 1.0,
        "sampler": "euler",
        "loras": [ { "asset": "lora-a", "weight": 1.0 }, { "asset": "lora-b", "weight": 0.5 } ]
    })
}

fn value(field: &str, values: Vec<Value>) -> Axis {
    Axis::Value { field: field.into(), values, range: None }
}

#[test]
fn cells_go_along_the_first_axis_first_and_share_one_seed() {
    let grid = expand(&base(), &[value("steps", vec![json!(8), json!(16)]), value("sampler", vec![json!("euler"), json!("dpm++2m"), json!("lcm")])], || 4242).unwrap();
    assert_eq!(grid.labels, [vec!["8", "16"], vec!["euler", "dpm++2m", "lcm"]]);
    assert_eq!(grid.cells.len(), 6);
    let at: Vec<Vec<usize>> = grid.cells.iter().map(|cell| cell.at.clone()).collect();
    assert_eq!(at, [vec![0, 0], vec![1, 0], vec![0, 1], vec![1, 1], vec![0, 2], vec![1, 2]]);
    assert_eq!((grid.cells[3].recipe["steps"].clone(), grid.cells[3].recipe["sampler"].clone()), (json!(16), json!("dpm++2m")));
    assert!(grid.cells.iter().all(|cell| cell.recipe["seed"] == 4242 && cell.recipe["count"] == 1), "one seed and one picture for every cell");
    // a seed the base has is kept; a seed axis takes its place
    let mut seeded = base();
    seeded["seed"] = json!(7);
    assert_eq!(expand(&seeded, &[value("steps", vec![json!(8)])], || 1).unwrap().cells[0].recipe["seed"], 7);
    let seeds = expand(&base(), &[value("seed", vec![json!(1), json!(2)])], || 99).unwrap();
    assert_eq!(seeds.cells.iter().map(|cell| cell.recipe["seed"].clone()).collect::<Vec<_>>(), [json!(1), json!(2)]);
}

#[test]
fn a_range_is_counted_by_its_step_and_shown_without_float_noise() {
    let guidance = Axis::Value { field: "guidance".into(), values: Vec::new(), range: Some(Range { from: 3.0, to: 4.0, step: 0.3 }) };
    let grid = expand(&base(), &[guidance], || 1).unwrap();
    assert_eq!(grid.labels[0], ["3", "3.3", "3.6", "3.9"]);
    let down = Axis::Value { field: "steps".into(), values: Vec::new(), range: Some(Range { from: 20.0, to: 8.0, step: 4.0 }) };
    assert_eq!(expand(&base(), &[down], || 1).unwrap().labels[0], ["20", "16", "12", "8"]);
    let long = Axis::Value { field: "steps".into(), values: Vec::new(), range: Some(Range { from: 1.0, to: 50.0, step: 1.0 }) };
    assert_eq!(expand(&base(), &[long], || 1).unwrap_err().code, "too_many_values", "a range longer than an axis is refused, not cut");
    let still = Axis::Value { field: "steps".into(), values: Vec::new(), range: Some(Range { from: 1.0, to: 5.0, step: 0.0 }) };
    assert_eq!(expand(&base(), &[still], || 1).unwrap_err().code, "bad_range");
}

#[test]
fn what_a_grid_cannot_be_is_refused_with_its_reason() {
    let refused = |base: &Value, axes: &[Axis]| expand(base, axes, || 1).unwrap_err().code;
    assert_eq!(refused(&base(), &[]), "too_many_axes");
    let four: Vec<Axis> = ["steps", "guidance", "sampler", "scheduler"].iter().map(|field| value(field, vec![json!(1)])).collect();
    assert_eq!(refused(&base(), &four), "too_many_axes");
    assert_eq!(refused(&base(), &[value("prompt", vec![json!("x")])]), "bad_field");
    assert_eq!(refused(&base(), &[value("steps", Vec::new())]), "no_values");
    assert_eq!(refused(&base(), &[value("steps", vec![json!(8)]), value("steps", vec![json!(16)])]), "field_twice");
    assert_eq!(refused(&base(), &[value("width", vec![json!(512)]), value("size", vec![json!("512x512")])]), "field_twice");
    let twelve: Vec<Value> = (1..=12).map(|step| json!(step)).collect();
    let cells = [value("steps", twelve.clone()), value("guidance", twelve.clone()), value("seed", twelve)];
    assert_eq!(refused(&base(), &cells), "too_many_cells");
    let mut many = base();
    many["count"] = json!(4);
    assert_eq!(refused(&many, &[value("steps", vec![json!(8)])]), "bad_count");
    let mut fixed = base();
    fixed["template"] = json!("a {red|blue} fox");
    assert_eq!(refused(&fixed, &[Axis::Replace { find: "red".into(), values: vec!["blue".into()] }]), "prompt_final");
    assert_eq!(refused(&base(), &[Axis::Replace { find: "wolf".into(), values: vec!["bear".into()] }]), "find_not_in_prompt");
    assert_eq!(refused(&base(), &[Axis::LoraWeight { asset: "lora-c".into(), values: vec![1.0], range: None }]), "lora_not_in_recipe");
    assert_eq!(refused(&base(), &[Axis::LoraWeight { asset: "lora-a".into(), values: vec![5.0], range: None }]), "bad_range");
    let six = Axis::Matrix { fragments: (0..6).map(|at| format!("f{at}")).collect() };
    assert_eq!(refused(&base(), &[six]), "too_many_fragments");
}

#[test]
fn a_lora_weight_axis_changes_that_lora_alone_and_keeps_a_weight_of_zero() {
    let grid = expand(&base(), &[Axis::LoraWeight { asset: "lora-b".into(), values: vec![0.0, 1.5], range: None }], || 1).unwrap();
    assert_eq!(grid.labels[0], ["0", "1.5"]);
    let loras = |at: usize| grid.cells[at].recipe["loras"].clone();
    assert_eq!(loras(0), json!([ { "asset": "lora-a", "weight": 1.0 }, { "asset": "lora-b", "weight": 0.0 } ]));
    assert_eq!(loras(1)[1]["weight"], 1.5);
}

#[test]
fn the_prompt_is_replaced_combined_and_checked_word_by_word() {
    let replaced = expand(&base(), &[Axis::Replace { find: "red fox".into(), values: vec!["white wolf".into(), "brown bear".into()] }], || 1).unwrap();
    assert_eq!(replaced.labels[0], ["red fox", "white wolf", "brown bear"]);
    assert_eq!(replaced.cells[1].recipe["prompt"], "a white wolf in a snowy forest, photograph");

    let matrix = expand(&base(), &[Axis::Matrix { fragments: vec!["at dusk".into(), "film grain".into()] }], || 1).unwrap();
    assert_eq!(matrix.labels[0], ["-", "at dusk", "film grain", "at dusk + film grain"]);
    assert_eq!(matrix.cells[0].recipe["prompt"], "a red fox in a snowy forest, photograph");
    assert_eq!(matrix.cells[3].recipe["prompt"], "a red fox in a snowy forest, photograph, at dusk, film grain");
    let five = Axis::Matrix { fragments: (0..5).map(|at| format!("f{at}")).collect() };
    assert_eq!(expand(&base(), &[five], || 1).unwrap().cells.len(), 32, "the matrix may pass the twelve values of an axis");

    let dropped = expand(&base(), &[Axis::Drop { fragments: vec!["snowy".into(), "photograph".into()] }], || 1).unwrap();
    assert_eq!(dropped.labels[0], ["-", "- snowy", "- photograph"]);
    assert_eq!(dropped.cells[1].recipe["prompt"], "a red fox in a  forest, photograph");
    assert_eq!(dropped.cells[2].recipe["prompt"], "a red fox in a snowy forest");
}

#[test]
fn a_model_axis_leaves_each_model_its_own_defaults() {
    let grid = expand(&base(), &[Axis::Model { values: vec!["flux3-klein".into(), "krea2-turbo".into()] }, value("steps", vec![json!(8)])], || 1).unwrap();
    assert_eq!(grid.reset, ["guidance", "sampler"], "what the form set for one model is dropped, the steps an axis sets are kept");
    assert!(grid.cells.iter().all(|cell| cell.recipe.get("guidance").is_none() && cell.recipe["steps"] == 8));
    assert_eq!(grid.cells[1].recipe["model"], "krea2-turbo");
    assert_eq!(grid.cells[0].recipe["loras"], base()["loras"], "the LoRAs stay; a LoRA of another family is refused when the cell is planned");
}

#[test]
fn a_raw_setting_and_a_size_axis_land_where_the_recipe_keeps_them() {
    let grid = expand(&base(), &[value("raw.flow_shift", vec![json!(1.5), json!(3)]), value("size", vec![json!("1024x768"), json!("768x1024")])], || 1).unwrap();
    assert_eq!(grid.cells[0].recipe["raw"], json!({ "flow_shift": 1.5 }));
    assert_eq!((grid.cells[2].recipe["width"].clone(), grid.cells[2].recipe["height"].clone()), (json!(768), json!(1024)));
}
