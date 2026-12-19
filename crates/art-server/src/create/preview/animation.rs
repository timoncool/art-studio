//! One optional animation per saved picture, independent of the 16-frame viewer history.
use super::{Arc, Frame as RawFrame};
const MAX_RECORDING_BYTES: usize = 256 * 1024 * 1024;
use crate::library::Library;
use std::sync::{mpsc, OnceLock};

#[derive(Default)]
pub(super) struct Recording {
    frames: Vec<RawFrame>,
    bytes: usize,
    limit: Option<usize>,
}

use std::sync::atomic::{AtomicUsize, Ordering};
const CAP: usize = 768 * 1024 * 1024;
static PENDING_BYTES: AtomicUsize = AtomicUsize::new(0);
// Deferred clips of a paused task do not run. Count only jobs handed to
// the exporter, including the one actually publishing its final file.
static EXPORTING: AtomicUsize = AtomicUsize::new(0);
pub(crate) fn publishing_previews() -> bool {
    EXPORTING.load(Ordering::Acquire) != 0
}
struct Reservation {
    bytes: usize,
    submitted: bool,
}
impl Drop for Reservation {
    fn drop(&mut self) {
        PENDING_BYTES.fetch_sub(self.bytes, Ordering::Relaxed);
        if self.submitted {
            EXPORTING.fetch_sub(1, Ordering::AcqRel);
        }
    }
}
type Job = (Recording, Arc<Library>, String, Reservation);
pub(in crate::create) struct Pending(Job);
impl Pending {
    pub(in crate::create) fn submit(self) {
        let mut job = self.0;
        EXPORTING.fetch_add(1, Ordering::AcqRel);
        job.3.submitted = true;
        // Reservation drops on failed enqueue as well as after publication.
        Recording::submit(job);
    }
}
type QueuedJob = (Job, std::time::Instant);
static EXPORT: OnceLock<Option<mpsc::SyncSender<QueuedJob>>> = OnceLock::new();

impl Recording {
    pub(super) fn limited(limit: usize) -> Self {
        Self {
            limit: Some(limit),
            ..Self::default()
        }
    }
    pub(super) fn retained(&self) -> (usize, usize) {
        (self.frames.len(), self.bytes)
    }

    // Share raw allocations. On long runs discard the most redundant interior sample.
    pub(super) fn push(&mut self, frame: &RawFrame) {
        let budget = self
            .limit
            .unwrap_or(MAX_RECORDING_BYTES)
            .min(MAX_RECORDING_BYTES);
        if frame.data.len() > budget / 2 {
            tracing::warn!(budget, bytes = frame.data.len(), "Preview frame exceeds the animation budget");
            return;
        }
        self.bytes += frame.data.len();
        self.frames.push(frame.clone());
        while self.frames.len() > 48 || self.bytes > budget {
            let Some(i) = (1..self.frames.len() - 1)
                .min_by_key(|&i| self.frames[i + 1].info.number - self.frames[i - 1].info.number)
            else {
                break;
            };
            self.bytes -= self.frames.remove(i).data.len();
        }
    }

    pub(super) fn reserve(self, library: Arc<Library>, id: String) -> Option<Pending> {
        if self.frames.len() < 2 {
            tracing::debug!(work = id, frames = self.frames.len(), "Not enough preview frames for animation");
            return None;
        }
        let bytes = self.bytes;
        if PENDING_BYTES
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |used| {
                (used + bytes <= CAP).then_some(used + bytes)
            })
            .is_err()
        {
            tracing::warn!("Preview animation skipped for {id}: memory budget exhausted");
            return None;
        }
        Some(Pending((self, library, id, Reservation { bytes, submitted: false })))
    }

    fn submit(job: Job) {
        let queue = EXPORT.get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel::<QueuedJob>(256);
            std::thread::Builder::new()
                .name("preview-animation".into())
                .spawn(move || {
                    for ((recording, library, id, _memory), submitted) in rx {
                        let queued_us = submitted.elapsed().as_micros() as u64;
                        match recording.save(&library, &id) {
                            Ok(bytes) => tracing::info!(work = id, bytes, queued_us, publish_us = submitted.elapsed().as_micros() as u64, "Preview animation published"),
                            Err(error) => tracing::warn!("Preview animation not saved for {id}: {error}"),
                        }
                    }
                })
                .ok()
                .map(|_| tx)
        });
        if !queue.as_ref().is_some_and(|tx| tx.try_send((job, std::time::Instant::now())).is_ok()) {
            tracing::warn!("Preview animation skipped: export queue unavailable or full");
        }
    }

    fn save(self, library: &Library, id: &str) -> Result<u64, String> {
        let path = library.image(id).map_err(|e| e.detail().to_owned())?;
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("missing folder")?)
            .map_err(|e| e.to_string())?;
        let started = std::time::Instant::now();
        let count = self.frames.len();
        self.encode(tmp.as_file_mut())?;
        tracing::info!(work = id, frames = count, elapsed_us = started.elapsed().as_micros() as u64, "Preview animation encoded");
        let bytes = tmp.as_file().metadata().map_err(|error| error.to_string())?.len();
        library.publish_progress(id, tmp).map_err(|e| e.detail().to_owned())?;
        tracing::info!("ART_EXPORT {}", serde_json::json!({
            "work": id, "pid": std::process::id(), "ms": crate::create::event_ms(), "frames": count, "bytes": bytes
        }));
        Ok(bytes)
    }

    fn encode(self, writer: impl std::io::Write) -> Result<(), String> {
        let first = self.frames.first().ok_or("empty preview")?;
        let (w, h, c) = (first.info.width, first.info.height, first.channels);
        if self.frames.iter().all(|f| (f.info.width, f.info.height, f.channels) == (w, h, c)) {
            return art_media::write_progress(writer, w, h, c, self.frames.into_iter().map(|f| f.data));
        }
        // A second pass may change geometry. Normalize only these mixed sequences.
        let frames = self.frames.into_iter().map(|f| {
            let (width, height) = (f.info.width, f.info.height);
            let data = Vec::from(f.data);
            let image = match f.channels {
                1 => image::DynamicImage::ImageLuma8(image::GrayImage::from_raw(width, height, data).unwrap()),
                3 => image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(width, height, data).unwrap()),
                _ => image::DynamicImage::ImageRgba8(image::RgbaImage::from_raw(width, height, data).unwrap()),
            };
            image.resize_exact(w, h, image::imageops::FilterType::Triangle).into_rgba8().into_raw()
        });
        art_media::write_progress(writer, w, h, 4, frames)
    }

}

#[cfg(test)]
mod tests {
    use super::*;
    use image::AnimationDecoder;

    fn sample(number: u32) -> RawFrame {
        RawFrame {
            info: super::super::FrameInfo {
                number,
                batch_index: None,
                width: 32,
                height: 16,
            },
            channels: 3,
            data: super::super::Bytes::from(vec![(number as u8).wrapping_mul(60); 32 * 16 * 3]),
        }
    }

    #[test]
    #[ignore = "ART_BENCH_APNG points to an existing recording; CPU replay only"]
    fn preview_transport_cost() {
        use std::time::Instant;
        let source = std::fs::read(std::env::var_os("ART_BENCH_APNG").expect("ART_BENCH_APNG")).unwrap();
        let frames = image::codecs::png::PngDecoder::new(std::io::Cursor::new(source)).unwrap().apng().unwrap()
            .into_frames().map(|frame| frame.unwrap().into_buffer()).collect::<Vec<_>>();
        for stride in [1, 2, 4] {
            for (name, format) in [("raw", None), ("jpeg82", Some(art_media::Format::Jpeg(82))), ("webp", Some(art_media::Format::Webp))] {
                let mut bytes = 0;
                let mut encode = std::time::Duration::ZERO;
                let mut decode = std::time::Duration::ZERO;
                for frame in frames.iter().step_by(stride) {
                    let Some(format) = format else { bytes += frame.len(); continue };
                    let start = Instant::now();
                    let data = art_media::encode_raw(frame, frame.width(), frame.height(), 4, format, None).unwrap();
                    encode += start.elapsed();
                    bytes += data.len();
                    let start = Instant::now();
                    let decoded = image::load_from_memory(&data).unwrap().into_rgba8();
                    decode += start.elapsed();
                    assert_eq!(decoded.dimensions(), frame.dimensions());
                    if name == "webp" { assert!(decoded == *frame); }
                }
                eprintln!("stride {stride} {name} {bytes} bytes, encode {encode:?}, decode {decode:?}");
            }
        }
    }

    #[test]
    #[ignore = "ART_BENCH_APNG points to an existing recording; CPU replay only"]
    fn recording_replay_cost() {
        use image::codecs::png::PngDecoder;
        use std::time::Instant;
        let source = std::fs::read(std::env::var_os("ART_BENCH_APNG").expect("ART_BENCH_APNG")).unwrap();
        let frames = PngDecoder::new(std::io::Cursor::new(source)).unwrap().apng().unwrap().into_frames()
            .map(|item| {
                let image = item.unwrap().into_buffer();
                art_engine_api::Pixels::new(image.width(), image.height(), 4, image.into_raw()).unwrap()
            }).collect::<Vec<_>>();
        assert!(frames.len() >= 2);
        for record in [false, true, true, false] {
            let mut clips = Vec::new();
            let mut ingest = std::time::Duration::ZERO;
            for _ in 0..10 {
                let slot = super::super::Slot::default();
                if record { slot.record(0, (256 << 20) / 10); }
                for image in &frames {
                    let image = image.clone();
                    let start = Instant::now();
                    slot.put_owned(image).unwrap();
                    ingest += start.elapsed();
                }
                let mut retained = slot.retained.lock().unwrap();
                clips.extend(retained.recordings.remove(&0));
            }
            eprintln!("record={record}, {} steps x10, ingest {ingest:?}, per step {:?}", frames.len(), ingest / (10 * frames.len() as u32));
            let mut encode = std::time::Duration::ZERO;
            let mut decode = std::time::Duration::ZERO;
            let mut bytes = 0;
            for clip in clips {
                let retained = clip.frames.len();
                let mut encoded = Vec::new();
                let start = Instant::now();
                clip.encode(&mut encoded).unwrap();
                encode += start.elapsed();
                bytes += encoded.len();
                let start = Instant::now();
                let count = PngDecoder::new(std::io::Cursor::new(encoded)).unwrap().apng().unwrap().into_frames()
                    .map(|frame| frame.unwrap()).fold(0, |n, _| n + 1);
                decode += start.elapsed();
                assert_eq!(count, retained);
            }
            eprintln!("encode {encode:?}, decode {decode:?}, {bytes} bytes");
        }
    }

    #[test]
    fn publishes_beside_a_saved_work_without_overwriting() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let work = library
            .add(crate::library::tests::new_work("Example", 7))
            .unwrap();
        let png = library.image(&work.id).unwrap();
        let before = std::fs::read(&png).unwrap();
        let gif = png.with_extension(format!("progress-{}.apng", work.id));
        let clip = || {
            let mut recording = Recording::default();
            for n in 1..=2 {
                recording.push(&sample(n));
            }
            recording
        };
        let bytes = clip().save(&library, &work.id).unwrap();
        assert_eq!(bytes, std::fs::metadata(&gif).unwrap().len());
        assert!(std::fs::read(&gif).unwrap().starts_with(b"\x89PNG"));
        assert!(clip().save(&library, &work.id).is_err());
        assert_eq!(std::fs::read(&png).unwrap(), before);
    }

    #[test]
    fn samples_the_whole_run_and_keeps_both_ends() {
        let mut clip = Recording::default();

        for n in 1..=500 {
            clip.push(&sample(n));
        }
        assert_eq!(clip.frames.len(), 48);
        assert_eq!(clip.frames[0].info.number, 1);
        assert_eq!(clip.frames.last().unwrap().info.number, 500);
        assert!(clip
            .frames
            .windows(2)
            .all(|w| w[0].info.number < w[1].info.number));
    }

    #[test]
    fn rgba_steps_keep_color_and_transparency() {
        let mut clip = Recording::default();
        for n in 1..=2 {
            let mut frame = sample(n);
            frame.channels = 4;
            frame.data = super::super::Bytes::from([255, 0, 0, 255, 0, 0, 0, 0].repeat(256));
            clip.push(&frame);
        }
        let mut data = Vec::new();
        clip.encode(&mut data).unwrap();
        let frames = image::codecs::png::PngDecoder::new(std::io::Cursor::new(data)).unwrap().apng()
            .unwrap().into_frames().collect_frames().unwrap();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].buffer()[(0, 0)].0, [255, 0, 0, 255]);
        assert_eq!(frames[0].buffer()[(1, 0)][3], 0);
    }

    #[test]
    fn animated_rgb_sequence_has_no_synthetic_frames() {
        let mut clip = Recording::default();
        for n in 1..=3 {
            clip.push(&sample(n));
        }
        let mut data = Vec::new();
        clip.encode(&mut data).unwrap();
        let frames = image::codecs::png::PngDecoder::new(std::io::Cursor::new(data)).unwrap().apng()
            .unwrap()
            .into_frames()
            .collect_frames()
            .unwrap();
        assert_eq!(frames.len(), 3);
        assert_eq!(frames[0].buffer().dimensions(), (32, 16));
        assert!(frames[0].buffer()[(0, 0)][0] < frames[2].buffer()[(0, 0)][0]);
    }
}
