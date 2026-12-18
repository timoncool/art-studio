//! Bounded technical measurements, not a learned aesthetic rating.
use super::*;
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Metrics {
    version: u8,
    pub(super) detail: u8,
    brightness: u8,
    saturation: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) score: Option<u8>,
    pub(super) tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) prompt_tags: Vec<String>,
}
pub(super) fn measure(p: &Pixels, prompt: &str) -> Option<Metrics> {
    let c = p.channels as usize;
    if !matches!(c, 1 | 3 | 4) || p.width == 0 || p.height == 0 {
        return None;
    }
    let sample = |x: u32, y: u32| {
        let pos = (y as usize * p.width as usize + x as usize) * c;
        let v = p.data.get(pos..pos + c)?;
        if c == 4 && v[3] == 0 {
            return None;
        }
        let (r, g, b) = if c == 1 {
            (v[0], v[0], v[0])
        } else {
            (v[0], v[1], v[2])
        };
        let l = ((54 * r as u32 + 183 * g as u32 + 19 * b as u32) >> 8) as u8;
        Some((l, r.max(g).max(b) - r.min(g).min(b)))
    };
    let (mut n, mut lum, mut sat, mut edges, mut pairs) = (0u64, 0u64, 0u64, 0u64, 0u64);
    let mut squares = 0u64;
    for y in (0..p.height).step_by(p.height.div_ceil(128) as usize) {
        for x in (0..p.width).step_by(p.width.div_ceil(128) as usize) {
            let Some((l, s)) = sample(x, y) else { continue };
            n += 1;
            lum += l as u64;
            squares += u64::from(l).pow(2);
            sat += s as u64;
            for (a, b) in [(x + 1, y), (x, y + 1)] {
                if a < p.width && b < p.height {
                    if let Some((other, _)) = sample(a, b) {
                        edges += l.abs_diff(other) as u64;
                        pairs += 1;
                    }
                }
            }
        }
    }
    if n == 0 {
        return None;
    }
    let brightness = (lum / n) as u8;
    let saturation = (sat / n) as u8;
    let detail = (100 * edges / (255 * pairs.max(1))) as u8;
    let mut tags = vec![];
    if brightness < 64 {
        tags.push("dark".into())
    } else if brightness > 191 {
        tags.push("bright".into())
    }
    if saturation < 8 {
        tags.push("monochrome".into())
    } else if saturation > 96 {
        tags.push("colorful".into())
    }
    // Tonal spread and local contrast are technical properties, not an aesthetic judgement.
    let spread = ((squares * n - lum * lum) as f64).sqrt() / n as f64;
    let score = (50.0 * (spread / 64.0).min(1.0) + 50.0 * (detail as f64 / 12.0).min(1.0)).round() as u8;
    let mut prompt_tags = Vec::new();
    for part in prompt.split([',', ';', '，', '、', '\n']).take(64) {
        let tag = part.trim().to_lowercase();
        if !tag.is_empty() && tag.len() <= 80 && tag.split_whitespace().count() <= 4
            && tag.chars().all(|c| c.is_alphanumeric() || " -_".contains(c))
            && !prompt_tags.contains(&tag) {
            prompt_tags.push(tag);
        }
        if prompt_tags.len() == 16 { break; }
    }
    Some(Metrics {
        version: 2,
        score: Some(score),
        prompt_tags,
        detail,
        brightness,
        saturation,
        tags,
    })
}
#[test]
fn detail_is_opt_in_preserved_and_sorted() {
    let temp = tempfile::tempdir().unwrap();
    let lib = Library::new(temp.path().join("data"));
    let old = lib.add(super::tests::new_work("old", 7)).unwrap();
    assert!(old.metrics.is_none());
    crate::engines::selection::set_selection(&temp.path().join("models"), "image_metrics", "on")
        .unwrap();
    let mut new = super::tests::new_work("detail", 8);
    new.image = Pixels::new(
        8,
        8,
        1,
        (0..64).map(|n| if n % 2 == 0 { 0 } else { 255 }).collect(),
    )
    .unwrap();
    let sharp = lib.add(new).unwrap();
    let flat = lib.add(super::tests::new_work("flat", 9)).unwrap();
    assert!(sharp.metrics.as_ref().unwrap().detail > flat.metrics.as_ref().unwrap().detail);
    assert_eq!(lib.get(&sharp.id).unwrap().work.metrics, sharp.metrics);
    let q = Query {
        limit: 2,
        ..Default::default()
    };
    let page = lib.list_sorted(&q, SortOrder::Detail, None).unwrap();
    assert_eq!(page.works[0].id, sharp.id);
    assert_eq!(
        lib.list_sorted(
            &q,
            SortOrder::Detail,
            Some(&page.next_cursor.unwrap().unwrap())
        )
        .unwrap()
        .works[0]
            .id,
        old.id
    );
    let (_, _, meta) = files::read_managed(
        std::fs::File::open(lib.image(&sharp.id).unwrap()).unwrap(),
        &sharp.id,
    )
    .unwrap();
    assert_eq!(
        meta["metrics"],
        serde_json::to_value(&sharp.metrics).unwrap()
    );
}

#[test]
fn review_filters_and_technical_scores_are_independent() {
    let temp = tempfile::tempdir().unwrap();
    let lib = Library::new(temp.path().join("data"));
    let old = lib.add(super::tests::new_work("unrated", 12)).unwrap();
    crate::engines::selection::set_selection(&temp.path().join("models"), "image_metrics", "on").unwrap();
    let mut new = super::tests::new_work("Forest, forest, blue sky", 13);
    new.image = Pixels::new(8, 8, 1, vec![0; 64]).unwrap();
    let work = lib.add(new).unwrap();
    let metrics = work.metrics.as_ref().unwrap();
    assert_eq!(metrics.score, Some(0));
    assert_eq!(metrics.prompt_tags, ["forest", "blue sky"]);
    let query = Query { limit: 1, ..Default::default() };
    let first = lib.list_sorted(&query, SortOrder::Score, None).unwrap();
    assert_eq!(first.works[0].id, work.id);
    let token = first.next_cursor.unwrap().unwrap();
    assert_eq!(lib.list_sorted(&query, SortOrder::Score, Some(&token)).unwrap().works[0].id, old.id);
    assert!(lib.list_sorted(&query, SortOrder::Detail, Some(&token)).is_err());
    let filtered = Query { metric_tag: Some("dark".into()), prompt_tag: Some("blue sky".into()), kept: Some(true), ..query.clone() };
    assert!(lib.list(&filtered).unwrap().works.is_empty());
    assert!(lib.review(&work.id, None, None, Some(true)).unwrap().kept);
    assert_eq!(lib.list(&filtered).unwrap().works[0].id, work.id);
    assert!(!lib.mark(&work.id, None, Some(true)).unwrap().kept);
    let restored = lib.mark(&work.id, None, Some(false)).unwrap();
    assert!(!restored.favorite && !restored.disliked && !restored.kept);
}
