//! A contact sheet is a download, never another generation or library entry.
use super::*;

impl Library {
    pub(crate) fn batch_grid(&self, id: &str) -> Result<Vec<u8>, LibraryError> {
        let selected = self.get(id)?.work;
        let task = selected.task
            .ok_or_else(|| LibraryError::NotFound(id.to_owned()))?;
        let page = self.list(&Query {
            task: Some(task),
            limit: 64,
            ..Default::default()
        })?;
        if page.next.is_some() || page.works.len() < 2 {
            return Err(LibraryError::Image("expected 2–64 batch results".into()));
        }
        let count = page.works.len() as u32;
        let cols = (count as f64).sqrt().ceil() as u32;
        let rows = count.div_ceil(cols);
        let max_w = page.works.iter().map(|w| w.width).max().unwrap().max(1);
        let max_h = page.works.iter().map(|w| w.height).max().unwrap().max(1);
        let scale = (4096.0 / (cols as f64 * max_w as f64))
            .min(4096.0 / (rows as f64 * max_h as f64))
            .min(1.0);
        let cw = (max_w as f64 * scale).floor().max(1.0) as u32;
        let ch = (max_h as f64 * scale).floor().max(1.0) as u32;
        let mut sheet = image::RgbaImage::new(cw * cols, ch * rows);
        let mut works = page.works;
        works.reverse();
        if selected.origin.settings.contains_key("batch_group") {
            // A retried pass may have been saved after the next pass.
            let mut positions = std::collections::HashMap::new();
            for work in &works {
                let settings = self.get(&work.id)?.work.origin.settings;
                let coordinate = |key: &str| settings.get(key).and_then(|v| v.as_u64()).unwrap_or(u64::MAX);
                positions.insert(work.id.clone(), (coordinate("batch_group"), coordinate("batch_index")));
            }
            works.sort_by_key(|work| positions[&work.id]);
        }
        for (i, work) in works.into_iter().enumerate() {
            let rgba = read_pixels(&self.image(&work.id)?, 4)?;
            let input = image::RgbaImage::from_raw(rgba.width, rgba.height, rgba.data)
                .ok_or_else(|| LibraryError::Image("invalid pixels".into()))?;
            let tile = if input.width() <= cw && input.height() <= ch {
                input
            } else {
                image::DynamicImage::ImageRgba8(input)
                    .thumbnail(cw, ch)
                    .into_rgba8()
            };
            let x = i as u32 % cols * cw + (cw - tile.width()) / 2;
            let y = i as u32 / cols * ch + (ch - tile.height()) / 2;
            image::imageops::replace(&mut sheet, &tile, x.into(), y.into());
        }
        art_media::encode_raw(
            &sheet,
            sheet.width(),
            sheet.height(),
            4,
            art_media::Format::Png,
            None,
        )
        .map_err(LibraryError::Image)
    }
}

#[test]
fn joint_grid_places_retried_members_in_pass_order() {
    let temp = tempfile::tempdir().unwrap();
    let lib = Library::new(temp.path().join("data"));
    let mut id = String::new();
    for i in [0,2,3,1] {
        let mut work = super::tests::new_work("test", 7);
        work.task = Some("batch".into());
        work.origin.settings.insert("batch_group".into(), serde_json::json!(i / 2));
        work.origin.settings.insert("batch_index".into(), serde_json::json!(i % 2));
        work.image = art_engine_api::Pixels::filled(4, 4, 3, i);
        id = lib.add(work).unwrap().id;
    }
    let grid = image::load_from_memory(&lib.batch_grid(&id).unwrap()).unwrap().into_rgba8();
    for i in 0..4 {
        assert_eq!(grid.get_pixel(i % 2 * 4, i / 2 * 4).0[0], i as u8);
    }
}

#[test]
fn grid_is_on_demand_transparent_in_order_and_not_indexed() {
    let temp = tempfile::tempdir().unwrap();
    let lib = Library::new(temp.path().join("data"));
    let mut id = String::new();
    for i in 1..=4 {
        let mut work = super::tests::new_work("test", i);
        work.task = Some("batch".into());
        work.image = art_engine_api::Pixels::new(4, 4, 4, [i as u8, 0, 0, 99].repeat(16)).unwrap();
        id = lib.add(work).unwrap().id;
    }
    let grid = image::load_from_memory(&lib.batch_grid(&id).unwrap())
        .unwrap()
        .into_rgba8();
    assert_eq!(grid.dimensions(), (8, 8));
    assert_eq!(grid.get_pixel(0, 0).0, [1, 0, 0, 99]);
    assert_eq!(grid.get_pixel(4, 4).0, [4, 0, 0, 99]);
    assert_eq!(
        lib.list(&Query {
            limit: 10,
            ..Default::default()
        })
        .unwrap()
        .works
        .len(),
        4
    );
}
