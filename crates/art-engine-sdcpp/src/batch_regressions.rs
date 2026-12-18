//! Exercise the C-array boundary without a native library or model.
use super::*;

#[derive(Default)]
struct Frames(Vec<(u32, Pixels)>);

impl Sink for Frames {
    fn progress(&mut self, _: Progress) {}
    fn preview(&mut self, _: &Pixels) { panic!("a joint frame lost its index") }
    fn preview_batch(&mut self, index: u32, image: Pixels) {
        self.0.push((index, image));
    }
}

fn frame(slot: usize) -> Pixels {
    Pixels::filled(2, 2, [1, 3, 4][slot % 3], slot as u8)
}

#[test]
fn wide_native_array_preserves_slots_with_duplicate_seeds_and_malformed_previews() {
    let request = Request::new("flux3-klein", Operation::Create, "test", 2, 2, 4, 91);
    for size in [4usize, 16, 32, 64] {
        let seeds = vec![91; size];
        let mut seen = Frames::default();
        let accepted = batch::previews(&mut seen, size as u32, size as c_int, |i| {
            let mut image = frame(i);
            if i == 1 { image.data.pop(); }
            Some(image)
        });
        assert_eq!(seen.0.len(), size - 1);
        assert_eq!(accepted as usize, size - 1);
        for (slot, pixels) in seen.0 {
            assert_ne!(slot, 1);
            assert_eq!(pixels, frame(slot as usize));
        }
        let result = batch::outputs(&request, &seeds, size, &Map::new(), &CancelFlag::new(),
            |i| (Some(frame(i)), String::new())).unwrap();
        assert_eq!(result.len(), size);
        for (index, item) in result.iter().enumerate() {
            assert_eq!(item.image, frame(index));
            assert_eq!(item.settings["batch_index"], index);
            assert_eq!(item.seed, 91);
        }
    }
}

#[test]
fn truncated_pixel_buffers_are_not_successful_partial_results() {
    let request = Request::new("flux3-klein", Operation::Create, "test", 2, 2, 4, 91);
    let response = batch::outputs(&request, &[91, 92, 93], 2, &Map::new(), &CancelFlag::new(), |i| {
        let mut image = frame(i);
        if i == 1 { image.data.clear(); }
        (Some(image), String::new())
    });
    assert!(matches!(response, Err(EngineError::Backend { .. })));
}

#[test]
fn startup_abort_reaches_only_the_running_generation_even_when_context_is_reused() {
    use super::{CancelFlag, CancelKind, StartupAbort};
    let mut marker = 0u8;
    let context = std::ptr::addr_of_mut!(marker).cast::<super::library::Ctx>();
    let first = CancelFlag::new();
    let mut early = StartupAbort { cancel: &first, context, delivered: false };
    first.request(CancelKind::AfterCurrent);
    assert!(!early.check(|_| panic!("must finish this pass")));
    first.request(CancelKind::Abandon);
    let mut calls = 0;
    for _ in 0..3 {
        assert!(early.check(|observed| {
            assert_eq!(observed, context);
            calls += 1;
        }));
    }
    assert_eq!(calls, 1);
    let next = CancelFlag::new();
    let mut later = StartupAbort { cancel: &next, context, delivered: false };
    assert!(!later.check(|_| panic!("previous abort leaked into a new run")));
    next.request(CancelKind::Abandon);
    assert!(later.check(|observed| assert_eq!(observed, context)));
}
