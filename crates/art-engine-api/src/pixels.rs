/// A picture in memory: rows top to bottom, `channels` bytes per pixel (1 grey, 3 RGB, 4 RGBA).
#[derive(Clone, PartialEq, Eq)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub channels: u8,
    pub data: Vec<u8>,
}

impl Pixels {
    /// `None` when the bytes are not `width * height * channels`.
    pub fn new(width: u32, height: u32, channels: u8, data: Vec<u8>) -> Option<Self> {
        let expected = (width as usize).checked_mul(height as usize)?.checked_mul(channels as usize)?;
        (matches!(channels, 1 | 3 | 4) && width > 0 && height > 0 && data.len() == expected).then_some(Pixels { width, height, channels, data })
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
