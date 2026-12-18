//! Bounded preview frames kept in memory for each running unit. A progress event carries only the frame's number.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, Weak};

use art_engine_api::Pixels;
use axum::body::Bytes;
use serde::Serialize;

const MAX_FRAMES: usize = 16;
const MAX_RAW_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct Slot {
    retained: Mutex<Retained>,
}

#[derive(Default)]
struct Retained {
    recordings: HashMap<u32, Recording>,
    frames: VecDeque<Frame>,
    bytes: usize,
    last_number: u32,
}

#[derive(Clone)]
struct Frame {
    info: FrameInfo,
    channels: u8,
    data: Bytes,
}

#[derive(Clone, Copy, Serialize)]
pub(crate) struct FrameInfo {
    number: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch_index: Option<u32>,
    width: u32,
    height: u32,
}

mod animation;
use animation::Recording;
pub(super) use animation::Pending;

impl Slot {
    pub(super) fn latest_number(&self) -> u32 {
        self.retained
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .last_number
    }

    pub(super) fn record(&self, index: u32, limit: usize) {
        self.retained
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .recordings.insert(index, Recording::limited(limit));
    }

    pub(super) fn defer(&self, batch: &mut Vec<Pending>, index: u32, library: Arc<crate::library::Library>, id: String) {
        let recording = self
            .retained
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .recordings
            .remove(&index);
        if let Some(recording) = recording {
            if let Some(job) = recording.reserve(library, id) { batch.push(job); }
        }
    }

    #[cfg(test)]
    pub(crate) fn put(&self, image: &Pixels) -> Option<u32> {
        self.put_owned(image.clone())
    }

    #[cfg(test)]
    pub(crate) fn put_owned(&self, image: Pixels) -> Option<u32> {
        self.put_indexed(None, image)
    }

    pub(super) fn put_indexed(&self, batch_index: Option<u32>, image: Pixels) -> Option<u32> {
        if !image.valid_layout() {
            tracing::warn!(?image, "Unexpected engine preview layout");
            return None;
        }
        let Pixels { width, height, channels, data } = image;
        let size = data.len();
        if size > MAX_RAW_BYTES {
            tracing::warn!(width, height, channels, "Engine preview exceeds the live frame budget");
            return None;
        }
        // Move the engine allocation into a shared body. Never encode on the sampler thread.
        let data = Bytes::from(data);
        let mut retained = self
            .retained
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(number) = retained.last_number.checked_add(1) else {
            tracing::warn!("[ERROR] the preview frame sequence is exhausted");
            return None;
        };
        while retained.frames.len() >= MAX_FRAMES || retained.bytes + data.len() > MAX_RAW_BYTES {
            let oldest = retained
                .frames
                .pop_front()
                .expect("admissible frame fits an empty slot");
            retained.bytes -= oldest.data.len();
        }
        retained.last_number = number;
        retained.bytes += data.len();
        let frame = Frame {
            info: FrameInfo {
                number,
                batch_index,
                width,
                height,
            },
            channels,
            data,
        };
        if let Some(recording) = retained.recordings.get_mut(&batch_index.unwrap_or(0)) {
            recording.push(&frame);
        }
        retained.frames.push_back(frame);
        Some(number)
    }

    fn raw(&self, number: Option<u32>) -> Option<Frame> {
        let retained = self
            .retained
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let frame = match number {
            Some(number) => retained
                .frames
                .iter()
                .find(|frame| frame.info.number == number),
            None => retained.frames.back(),
        }?;
        Some(frame.clone())
    }

    fn frames(&self) -> Vec<FrameInfo> {
        let retained = self
            .retained
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        retained.frames.iter().map(|frame| frame.info).collect()
    }
}

// Legacy image requests and static comparisons only. No encoding while retaining live frames.
fn encode(image: &Frame) -> Option<Vec<u8>> {
    art_media::encode_raw(&image.data, image.info.width, image.info.height, image.channels, art_media::Format::Jpeg(82), None).ok()
}

/// The slots of the units that run or wait, by job id. A slot lives as long as its unit holds it.
#[derive(Clone, Default)]
pub(crate) struct Previews {
    by_job: Arc<Mutex<HashMap<String, Weak<Slot>>>>,
}

impl Previews {
    pub(crate) fn bind(&self, job_id: &str, slot: &Arc<Slot>) {
        let mut by_job = self
            .by_job
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        by_job.retain(|_, slot| slot.strong_count() > 0);
        by_job.insert(job_id.to_string(), Arc::downgrade(slot));
    }

    fn slot(&self, job_id: &str) -> Option<Arc<Slot>> {
        self.by_job
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(job_id)?
            .upgrade()
    }

    pub(crate) fn jpeg(&self, job_id: &str, number: Option<u32>) -> Option<Bytes> {
        encode(&self.slot(job_id)?.raw(number)?).map(Bytes::from)
    }

    pub(crate) fn raw(&self, job_id: &str, number: u32) -> Option<(u32, u32, u8, Bytes)> {
        let frame = self.slot(job_id)?.raw(Some(number))?;
        Some((
            frame.info.width,
            frame.info.height,
            frame.channels,
            frame.data,
        ))
    }

    pub(crate) fn frames(&self, job_id: &str) -> Option<Vec<FrameInfo>> {
        Some(self.slot(job_id)?.frames())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_moves_the_buffer_and_checks_dimensions() {
        let slot = Slot::default();
        let pixels = Pixels::filled(32, 16, 3, 23);
        let ptr = pixels.data.as_ptr();
        slot.put_owned(pixels).unwrap();
        assert_eq!(slot.raw(None).unwrap().data.as_ptr(), ptr);
        let mut bad = Pixels::filled(8, 8, 3, 0);
        bad.data.pop();
        assert!(slot.put_owned(bad).is_none());
        assert_eq!(slot.latest_number(), 1);
    }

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
        assert!(slot.raw(Some(3)).is_none());
        assert!(slot.raw(Some(4)).is_some());
    }

    #[test]
    fn the_byte_budget_evicts_oldest_and_oversized_frames_never_take_a_number() {
        let slot = Slot::default();
        let half_budget = 16 * 1024 * 1024;
        assert_eq!(
            slot.put_owned(Pixels::filled((half_budget) as u32, 1, 1, 0)),
            Some(1)
        );
        assert_eq!(
            slot.put_owned(Pixels::filled((half_budget) as u32, 1, 1, 0)),
            Some(2)
        );
        assert_eq!(
            slot.put_owned(Pixels::filled((2 * half_budget + 1) as u32, 1, 1, 0)),
            None
        );
        assert_eq!(slot.raw(Some(1)).unwrap().data.len(), half_budget);
        assert_eq!(slot.raw(Some(2)).unwrap().data.len(), half_budget);

        assert_eq!(slot.put_owned(Pixels::filled((1) as u32, 1, 1, 0)), Some(3));
        assert!(slot.raw(Some(1)).is_none());
        assert_eq!(slot.raw(Some(2)).unwrap().data.len(), half_budget);
        assert_eq!(slot.raw(Some(3)).unwrap().data.len(), 1);

        assert_eq!(
            slot.put_owned(Pixels::filled((2 * half_budget) as u32, 1, 1, 0)),
            Some(4)
        );
        assert_eq!(slot.frames().len(), 1);
        assert_eq!(slot.raw(Some(4)).unwrap().data.len(), 2 * half_budget);
    }
}
