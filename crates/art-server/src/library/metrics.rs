//! Bounded technical measurements, not a learned aesthetic rating.
use super::*;
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Metrics {
    version: u8,
    pub(super) detail: u8,
    brightness: u8,
    saturation: u8,
    tags: Vec<String>,
}
pub(super) fn measure(p: &Pixels) -> Option<Metrics> {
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
    for y in (0..p.height).step_by(p.height.div_ceil(128) as usize) {
        for x in (0..p.width).step_by(p.width.div_ceil(128) as usize) {
            let Some((l, s)) = sample(x, y) else { continue };
            n += 1;
            lum += l as u64;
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
    Some(Metrics {
        version: 1,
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
