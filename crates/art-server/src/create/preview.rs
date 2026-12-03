//! Bounded preview frames kept in memory for each running unit. A progress event carries only the frame's number.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, Weak};

use art_engine_api::Pixels;
use axum::body::Bytes;
use serde::Serialize;

const MAX_FRAMES: usize = 16;
const MAX_JPEG_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct Slot {
    retained: Mutex<Retained>,
}

#[derive(Default)]
struct Retained {
    frames: VecDeque<Frame>,
    bytes: usize,
    last_number: u32,
}

struct Frame {
    info: FrameInfo,
    jpeg: Bytes,
}

#[derive(Clone, Copy, Serialize)]
pub(crate) struct FrameInfo {
    number: u32,
    width: u32,
    height: u32,
}

impl Slot {
    pub(crate) fn put(&self, image: &Pixels) -> Option<u32> {
        let jpeg = encode(image)?;
        self.keep(jpeg, image.width, image.height)
    }

    fn keep(&self, jpeg: Vec<u8>, width: u32, height: u32) -> Option<u32> {
        if jpeg.len() > MAX_JPEG_BYTES {
            tracing::warn!("[ERROR] a preview frame exceeds the JPEG byte budget");
            return None;
        }
        let jpeg = Bytes::from(jpeg.into_boxed_slice());
        let mut retained = self.retained.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(number) = retained.last_number.checked_add(1) else {
            tracing::warn!("[ERROR] the preview frame sequence is exhausted");
            return None;
        };
        while retained.frames.len() >= MAX_FRAMES || retained.bytes + jpeg.len() > MAX_JPEG_BYTES {
            let oldest = retained.frames.pop_front().expect("admissible JPEG fits an empty slot");
            retained.bytes -= oldest.jpeg.len();
        }
        retained.last_number = number;
        retained.bytes += jpeg.len();
        retained.frames.push_back(Frame { info: FrameInfo { number, width, height }, jpeg });
        Some(number)
    }

    fn jpeg(&self, number: Option<u32>) -> Option<Bytes> {
        let retained = self.retained.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let frame = match number {
            Some(number) => retained.frames.iter().find(|frame| frame.info.number == number),
            None => retained.frames.back(),
        }?;
        Some(frame.jpeg.clone())
    }

    fn frames(&self) -> Vec<FrameInfo> {
        let retained = self.retained.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        retained.frames.iter().map(|frame| frame.info).collect()
    }
}

fn encode(image: &Pixels) -> Option<Vec<u8>> {
    let color = match image.channels {
        1 => image::ExtendedColorType::L8,
        3 => image::ExtendedColorType::Rgb8,
        _ => return None,
    };
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 82);
    match encoder.encode(&image.data, image.width, image.height, color) {
        Ok(()) => Some(jpeg),
        Err(error) => {
            tracing::warn!("[ERROR] a preview frame was not encoded: {error}");
            None
        }
    }
}

/// The slots of the units that run or wait, by job id. A slot lives as long as its unit holds it.
#[derive(Clone, Default)]
pub(crate) struct Previews {
    by_job: Arc<Mutex<HashMap<String, Weak<Slot>>>>,
}

impl Previews {
    pub(crate) fn bind(&self, job_id: &str, slot: &Arc<Slot>) {
        let mut by_job = self.by_job.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        by_job.retain(|_, slot| slot.strong_count() > 0);
        by_job.insert(job_id.to_string(), Arc::downgrade(slot));
    }

    fn slot(&self, job_id: &str) -> Option<Arc<Slot>> {
        self.by_job.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(job_id)?.upgrade()
    }

    pub(crate) fn jpeg(&self, job_id: &str, number: Option<u32>) -> Option<Bytes> {
        self.slot(job_id)?.jpeg(number)
    }

    pub(crate) fn frames(&self, job_id: &str) -> Option<Vec<FrameInfo>> {
        Some(self.slot(job_id)?.frames())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_shows_its_latest_frame_until_its_unit_ends() {
        let previews = Previews::default();
        let slot = Arc::new(Slot::default());
        previews.bind("j1", &slot);
        assert!(previews.frames("j1").unwrap().is_empty());
        assert!(previews.jpeg("j1", None).is_none());
        assert_eq!(slot.put(&Pixels::filled(8, 8, 3, 40)), Some(1));
        assert_eq!(slot.put(&Pixels::filled(8, 8, 3, 90)), Some(2));
        let latest = previews.jpeg("j1", None).unwrap();
        assert_eq!(latest, previews.jpeg("j1", Some(2)).unwrap());
        assert_ne!(latest, previews.jpeg("j1", Some(1)).unwrap());
        assert_eq!(image::load_from_memory(&latest).unwrap().width(), 8);
        drop(slot);
        assert!(previews.jpeg("j1", None).is_none());
        assert!(previews.jpeg("j1", Some(2)).is_none());
        assert!(previews.frames("j1").is_none());
        assert!(previews.frames("other").is_none());
    }

    #[test]
    fn the_count_budget_keeps_only_the_sixteen_newest_frames() {
        let slot = Slot::default();
        let pixels = Pixels::filled(8, 8, 3, 40);
        for number in 1..=19 {
            assert_eq!(slot.put(&pixels), Some(number));
        }
        let numbers: Vec<_> = slot.frames().iter().map(|frame| frame.number).collect();
        assert_eq!(numbers, (4..=19).collect::<Vec<_>>());
        assert!(slot.jpeg(Some(3)).is_none());
        assert!(slot.jpeg(Some(4)).is_some());
    }

    #[test]
    fn the_byte_budget_evicts_oldest_and_oversized_frames_never_take_a_number() {
        let slot = Slot::default();
        let half_budget = 16 * 1024 * 1024;
        assert_eq!(slot.keep(vec![0; half_budget], 8, 8), Some(1));
        assert_eq!(slot.keep(vec![0; half_budget], 8, 8), Some(2));
        assert_eq!(slot.keep(vec![0; 2 * half_budget + 1], 8, 8), None);
        assert_eq!(slot.jpeg(Some(1)).unwrap().len(), half_budget);
        assert_eq!(slot.jpeg(Some(2)).unwrap().len(), half_budget);

        assert_eq!(slot.keep(vec![0], 8, 8), Some(3));
        assert!(slot.jpeg(Some(1)).is_none());
        assert_eq!(slot.jpeg(Some(2)).unwrap().len(), half_budget);
        assert_eq!(slot.jpeg(Some(3)).unwrap().len(), 1);

        assert_eq!(slot.keep(vec![0; 2 * half_budget], 8, 8), Some(4));
        assert_eq!(slot.frames().len(), 1);
        assert_eq!(slot.jpeg(Some(4)).unwrap().len(), 2 * half_budget);
    }
}
