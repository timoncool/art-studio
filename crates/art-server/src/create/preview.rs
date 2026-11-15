//! The latest preview frame of each running unit, kept in memory until the unit ends. A progress event carries
//! only the frame's number; the window asks for the picture when the number changes.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};

use art_engine_api::Pixels;

#[derive(Default)]
pub(crate) struct Slot {
    frame: Mutex<Option<Frame>>,
}

#[derive(Clone)]
pub(crate) struct Frame {
    /// Grows with every frame of the unit, from 1.
    pub(crate) number: u32,
    pub(crate) jpeg: Vec<u8>,
}

impl Slot {
    /// Keeps a frame and answers its number; `None` when the frame could not be encoded.
    pub(crate) fn put(&self, image: &Pixels) -> Option<u32> {
        let jpeg = encode(image)?;
        let mut frame = self.frame.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let number = frame.as_ref().map_or(1, |before| before.number + 1);
        *frame = Some(Frame { number, jpeg });
        Some(number)
    }

    pub(crate) fn latest(&self) -> Option<Frame> {
        self.frame.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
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

    pub(crate) fn latest(&self, job_id: &str) -> Option<Frame> {
        let slot = self.by_job.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(job_id)?.upgrade()?;
        slot.latest()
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
        assert!(previews.latest("j1").is_none());
        assert_eq!(slot.put(&Pixels::filled(8, 8, 3, 40)), Some(1));
        assert_eq!(slot.put(&Pixels::filled(8, 8, 3, 90)), Some(2));
        let frame = previews.latest("j1").unwrap();
        assert_eq!(frame.number, 2);
        assert_eq!(image::load_from_memory(&frame.jpeg).unwrap().width(), 8);
        drop(slot);
        assert!(previews.latest("j1").is_none());
        assert!(previews.latest("other").is_none());
    }
}
