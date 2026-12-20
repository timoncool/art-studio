/// A picture in memory: rows top to bottom, `channels` bytes per pixel (1 grey, 3 RGB, 4 RGBA).
#[derive(Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub channels: u8,
    #[serde(with = "serde_bytes")]
    pub data: Vec<u8>,
}

/// Layout of the borrowed 8-bit preview at the adapter boundary, before packing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewLayout {
    Gray, GrayAlpha, Rgb, Bgr, Rgba, Bgra,
}

impl Pixels {
    /// Convert only when needed. An engine owns its callback data, so copy once
    /// into the buffer shared by the viewer and the deferred animation writer.
    pub fn from_preview(width: u32, height: u32, layout: PreviewLayout, stride: usize, src: &[u8]) -> Option<Self> {
        use PreviewLayout::*;
        let channels = match layout { Gray => 1, GrayAlpha => 2, Rgb | Bgr => 3, Rgba | Bgra => 4 };
        let row = (width as usize).checked_mul(channels)?;
        let rows = height as usize;
        if row == 0 || rows == 0 || stride < row || (rows - 1).checked_mul(stride)?.checked_add(row)? > src.len() {
            return None;
        }
        let packed = if layout == GrayAlpha { 4 } else { channels };
        let mut data = Vec::with_capacity((width as usize).checked_mul(rows)?.checked_mul(packed)?);
        if layout != GrayAlpha && stride == row {
            data.extend_from_slice(&src[..row * rows]);
        } else {
            for line in src.chunks(stride).take(rows) {
                if layout == GrayAlpha {
                    for pair in line[..row].as_chunks::<2>().0 {
                        data.extend_from_slice(&[pair[0], pair[0], pair[0], pair[1]]);
                    }
                } else {
                    data.extend_from_slice(&line[..row]);
                }
            }
        }
        if matches!(layout, Bgr | Bgra) {
            for pixel in data.chunks_exact_mut(packed) { pixel.swap(0, 2); }
        }
        Self::new(width, height, packed as u8, data)
    }

    pub fn valid_layout(&self) -> bool {
        matches!(self.channels, 1 | 3 | 4) && self.width > 0 && self.height > 0
            && (self.width as usize).checked_mul(self.height as usize)
                .and_then(|n| n.checked_mul(self.channels as usize)) == Some(self.data.len())
    }

    /// `None` when the bytes are not `width * height * channels`.
    pub fn new(width: u32, height: u32, channels: u8, data: Vec<u8>) -> Option<Self> {
        let image = Self { width, height, channels, data };
        image.valid_layout().then_some(image)
    }

    pub fn filled(width: u32, height: u32, channels: u8, value: u8) -> Self {
        Pixels { width, height, channels, data: vec![value; width as usize * height as usize * channels as usize] }
    }

    pub fn pixel(&self, x: u32, y: u32) -> &[u8] {
        let at = (y as usize * self.width as usize + x as usize) * self.channels as usize;
        &self.data[at..at + self.channels as usize]
    }
}

impl std::fmt::Debug for Pixels {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Pixels({}x{}x{})", self.width, self.height, self.channels)
    }
}

#[test]
fn preview_layouts_are_packed_without_padding_or_losing_alpha() {
    use PreviewLayout::*;
    for (layout, row, packed) in [
        (Gray, vec![7], vec![7]),
        (GrayAlpha, vec![7, 0], vec![7, 7, 7, 0]),
        (Rgb, vec![1, 2, 3], vec![1, 2, 3]),
        (Rgba, vec![1, 2, 3, 0], vec![1, 2, 3, 0]),
        (Bgr, vec![3, 2, 1], vec![1, 2, 3]),
        (Bgra, vec![3, 2, 1, 8], vec![1, 2, 3, 8]),
    ] {
        let padded = [row.clone(), vec![42], row.clone()].concat();
        for (stride, bytes) in [(row.len(), row.repeat(2)), (row.len() + 1, padded)] {
            assert_eq!(Pixels::from_preview(1, 2, layout, stride, &bytes).unwrap().data, packed.repeat(2));
            assert!(Pixels::from_preview(1, 2, layout, stride, &bytes[1..]).is_none());
        }
    }
}
