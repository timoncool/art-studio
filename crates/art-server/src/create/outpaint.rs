//! Outpaint in a source-space window, with real image context and a
//! denoising overlap. The original rectangle remains byte-identical.
use super::{
    CreateError,
    recipe::{Recipe, Sides},
};
use art_engine_api::{EngineError, Pixels, Request, SizeRule};

#[derive(Clone, Copy, Debug)]
pub(super) struct Window {
    x: u32,
    y: u32,
    pub width: u32,
    pub height: u32,
}

impl Window {
    pub(super) fn for_recipe(recipe: &Recipe, rule: &SizeRule) -> Option<Self> {
        let sides = recipe.extend?;
        let (width, height) = (recipe.width?, recipe.height?);
        let mut win = Self {
            x: 0,
            y: 0,
            width,
            height,
        };
        let step = rule.multiple.max(1);
        let depth = recipe.extend_context.unwrap_or(384).max(64);
        let span = |extra: u32, total: u32| {
            let want = extra.saturating_add(depth).max(rule.min_side).min(total);
            total - (total - want) / step * step
        };
        match sides {
            Sides {
                left,
                right: 0,
                top: 0,
                bottom: 0,
            } => win.width = span(left, width),
            Sides {
                left: 0,
                right,
                top: 0,
                bottom: 0,
            } => {
                win.width = span(right, width);
                win.x = width - win.width;
            }
            Sides {
                left: 0,
                right: 0,
                top,
                bottom: 0,
            } => win.height = span(top, height),
            Sides {
                left: 0,
                right: 0,
                top: 0,
                bottom,
            } => {
                win.height = span(bottom, height);
                win.y = height - win.height;
            }
            _ => {} // multiple edges require the whole bounding rectangle
        }
        Some(win)
    }
}

fn mismatch() -> CreateError {
    EngineError::Backend {
        code: "extend_output".into(),
        detail: "outpaint window geometry mismatch".into(),
    }
    .into()
}

pub(super) struct Pass {
    window: Window,
    source: Pixels, // full, edge-padded RGB
    sides: Sides,
}

impl Pass {
    pub(super) fn begin(
        request: &mut Request,
        recipe: &Recipe,
        rule: &SizeRule,
    ) -> Result<Option<Self>, CreateError> {
        let Some(window) = Window::for_recipe(recipe, rule) else {
            return Ok(None);
        };
        let source = &mut request.source.as_mut().ok_or_else(mismatch)?.image;
        let mask = &mut request.mask.as_mut().ok_or_else(mismatch)?.image;
        let sides = recipe.extend.ok_or_else(mismatch)?;
        let Window {
            x,
            y,
            width,
            height,
        } = window;
        if source.channels != 3
            || (source.width, source.height)
                != (recipe.width.unwrap_or(0), recipe.height.unwrap_or(0))
            || (request.width, request.height) != (width, height)
            || width == 0
            || height == 0
        {
            return Err(mismatch());
        }
        let mut strip = Pixels::filled(width, height, 3, 0);
        let mut coverage = Pixels::filled(width, height, 1, 0);
        let horizontal = (width - sides.left - sides.right) / 4;
        let vertical = (height - sides.top - sides.bottom) / 4;
        let band = |n: u32, limit: u32| if n == 0 { 0 } else { n + limit.min(32) };
        let left = band(sides.left, horizontal);
        let right = width - band(sides.right, horizontal);
        let top = band(sides.top, vertical);
        let bottom = height - band(sides.bottom, vertical);
        // SDCPP thresholds its latent mask. Include a real band of source
        // pixels for denoising, then blend *after* VAE decoding.
        for row in 0..height {
            let start = ((row + y) * source.width + x) as usize * 3;
            let stride = width as usize * 3;
            let at = row as usize * stride;
            strip.data[at..at + stride].copy_from_slice(&source.data[start..start + stride]);
            let i = (row * width) as usize;
            let line = &mut coverage.data[i..i + width as usize];
            if row < top || row >= bottom {
                line.fill(255);
            } else {
                line[..left as usize].fill(255);
                line[right as usize..].fill(255);
            }
        }
        *mask = coverage;
        let source = std::mem::replace(source, strip);
        tracing::info!(
            "ART_EXTEND input={}x{} window={}x{}+{}+{} context={:?} sides={:?}",
            source.width,
            source.height,
            width,
            height,
            x,
            y,
            recipe.extend_context,
            sides
        );
        Ok(Some(Self {
            source,
            window,
            sides,
        }))
    }

    // Keep the non-generated part of the frame in streamed and saved previews.
    pub(super) fn preview(&self, image: Pixels) -> Pixels {
        let win = self.window;
        if image.channels < 3 || image.width == 0 || image.height == 0 {
            return image;
        }
        let scale = (image.width as f64 / win.width as f64)
            .min(image.height as f64 / win.height as f64)
            .min(768. / self.source.width.max(self.source.height) as f64);
        let w = ((self.source.width as f64 * scale).round() as u32).max(1);
        let h = ((self.source.height as f64 * scale).round() as u32).max(1);
        // Neighbours must reach distinct decoded texels even in a small preview.
        let stride = (
            win.width.div_ceil(image.width),
            win.height.div_ceil(image.height),
        );
        let sample = |x: u32, y: u32| {
            image.pixel(
                (x - win.x) * image.width / win.width,
                (y - win.y) * image.height / win.height,
            )
        };
        let mut result = Pixels::filled(w, h, 3, 0);
        for y in 0..h {
            for x in 0..w {
                let sx = x * self.source.width / w;
                let sy = y * self.source.height / h;
                let index = (y * w + x) as usize * 3;
                let pixel = &mut result.data[index..index + 3];
                if self.inside(sx, sy) {
                    pixel.copy_from_slice(&self.source.pixel(sx, sy)[..3]);
                } else {
                    let corrected = self.blend(sx, sy, sample(sx, sy), stride, sample);
                    pixel.copy_from_slice(&corrected);
                }
            }
        }
        result
    }

    fn inside(&self, x: u32, y: u32) -> bool {
        let s = self.sides;
        x >= s.left
            && x < self.source.width - s.right
            && y >= s.top
            && y < self.source.height - s.bottom
    }

    // Offsets are in source pixels even for a small preview. Only sample
    // the decoded edge inside the correction band; never upscale the strip.
    fn blend<'a>(
        &self,
        x: u32,
        y: u32,
        pixel: &[u8],
        stride: (u32, u32),
        sample: impl Fn(u32, u32) -> &'a [u8],
    ) -> [u8; 3] {
        let s = self.sides;
        let bx = x.clamp(s.left, self.source.width - s.right - 1);
        let by = y.clamp(s.top, self.source.height - s.bottom - 1);
        let d = x.abs_diff(bx).max(y.abs_diff(by));
        if d >= 48 {
            return [pixel[0], pixel[1], pixel[2]];
        }
        // Fade the correction, not the texture, over the new pixels only.
        let t = d as f32 / 48.;
        let fade = 1. - t * t * (3. - 2. * t);
        // A single anomalous edge pixel would paint a 48 px streak (a
        // square at a corner). Filter only the signed seam offsets,
        // never of the generated texture. At a corner follow both edges.
        let win = self.window;
        let left = s.left.max(win.x);
        let top = s.top.max(win.y);
        let right = (self.source.width - s.right).min(win.x + win.width) - 1;
        let bottom = (self.source.height - s.bottom).min(win.y + win.height) - 1;
        let left_x = bx.saturating_sub(stride.0).max(left);
        let right_x = bx.saturating_add(stride.0).min(right);
        let top_y = by.saturating_sub(stride.1).max(top);
        let bottom_y = by.saturating_add(stride.1).min(bottom);
        let (a, b) = if left < bx && bx < right {
            ((left_x, by), (right_x, by))
        } else if top < by && by < bottom {
            ((bx, top_y), (bx, bottom_y))
        } else {
            let nx = if bx == left { right_x } else { left_x };
            let ny = if by == top { bottom_y } else { top_y };
            ((nx, by), (bx, ny))
        };
        let offset = |(u, v)| -> [i16; 3] {
            let edge = self.source.pixel(u, v);
            let decoded = sample(u, v);
            std::array::from_fn(|c| i16::from(edge[c]) - i16::from(decoded[c]))
        };
        let mid = offset((bx, by));
        let lo = offset(a);
        let hi = offset(b);
        std::array::from_fn(|c| {
            // Interpolate only when the neighbours agree more with each
            // other than either does with the centre. Thus one bad neighbour
            // cannot pull an otherwise smooth gradient towards itself.
            let nearest = mid[c].abs_diff(lo[c]).min(mid[c].abs_diff(hi[c]));
            let delta = if nearest > lo[c].abs_diff(hi[c]) {
                f32::from(lo[c] + hi[c]) * 0.5
            } else {
                f32::from(mid[c])
            };
            let v = pixel[c] as f32 + fade * delta;
            v.round().clamp(0., 255.) as u8
        })
    }

    pub(super) fn finish(&self, image: Pixels) -> Result<Pixels, CreateError> {
        let win = self.window;
        if (image.width, image.height) != (win.width, win.height)
            || !matches!(image.channels, 3 | 4)
            || image.data.len()
                != image.width as usize * image.height as usize * image.channels as usize
        {
            return Err(mismatch());
        }
        let mut out = self.source.clone();
        for row in 0..win.height {
            for col in 0..win.width {
                let (x, y) = (col + win.x, row + win.y);
                if self.inside(x, y) {
                    continue;
                }
                let p = self.blend(x, y, image.pixel(col, row), (1, 1), |bx, by| {
                    image.pixel(bx - win.x, by - win.y)
                });
                let at = (y * out.width + x) as usize * 3;
                out.data[at..at + 3].copy_from_slice(&p);
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use art_engine_api::{Mask, Operation, Source};
    fn sky() -> Pass {
        let mut source = Pixels::filled(160, 160, 3, 0);
        for (i, pixel) in source.data.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            let y = (i / 160) as u8;
            pixel.copy_from_slice(&[y / 2 + 20, y / 2 + 60, y / 2 + 100]);
        }
        Pass {
            source,
            window: Window {
                x: 0,
                y: 0,
                width: 160,
                height: 160,
            },
            sides: Sides {
                left: 64,
                top: 64,
                ..Default::default()
            },
        }
    }

    #[test]
    fn sky_outliers_do_not_streak_into_the_strip_or_corner() {
        let pass = sky();
        let mut painted = pass.source.clone();
        for (i, p) in painted.data.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            let (x, y) = (i % 160, i / 160);
            // Fine generated detail must survive the tone adjustment.
            let texture = if x < 64 || y < 64 { (i % 7) as u8 } else { 0 };
            p[0] += 24 + texture;
            p[1] -= 16;
            p[2] += 8;
        }
        let clean = pass.finish(painted.clone()).unwrap();
        for (x, y) in [(64, 110), (111, 64), (64, 64), (64, 159), (159, 64)] {
            let i = (y * 160 + x) * 3;
            painted.data[i..i + 3].copy_from_slice(&[255, 0, 255]);
        }
        assert_eq!(pass.preview(painted.clone()), clean);
        assert_eq!(pass.finish(painted).unwrap(), clean);
        for y in 64..160 {
            for x in 64..160 {
                assert_eq!(clean.pixel(x, y), pass.source.pixel(x, y));
            }
        }
        // Halfway across the correction band, the signed offsets halve.
        let texture = ((110 * 160 + 40) % 7) as u8;
        assert_eq!(clean.pixel(40, 110), &[75 + texture + 12, 107, 159]);
    }

    #[test]
    fn zero_seam_offset_preserves_every_generated_detail() {
        let pass = sky();
        let mut painted = pass.source.clone();
        for (i, pixel) in painted.data.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            if i % 160 < 64 || i / 160 < 64 {
                pixel.copy_from_slice(&[i as u8, 100, (i % 31) as u8]);
            }
        }
        assert_eq!(pass.preview(painted.clone()), painted);
        assert_eq!(pass.finish(painted.clone()).unwrap(), painted);
    }

    #[test]
    fn preview_outlier_is_filtered_at_the_decoded_resolution() {
        let pass = sky();
        let mut image = Pixels::filled(40, 40, 3, 120);
        let baseline = pass.preview(image.clone());
        let at = (27 * 40 + 16) * 3;
        image.data[at..at + 3].fill(255);
        assert_eq!(pass.preview(image), baseline);
    }

    #[test]
    fn all_four_context_strips_overlap_and_preserve_original_and_full_preview() {
        let rule = SizeRule {
            min_side: 64,
            max_side: 4096,
            multiple: 16,
            max_pixels: 16_777_216,
        };
        for edge in ["left", "right", "top", "bottom"] {
            let recipe: Recipe = serde_json::from_value(serde_json::json!({
                "model":"test", "operation":"extend", "width":512, "height":512,
                "extend":{ (edge):128 }, "extend_context":120
            }))
            .unwrap();
            let win = Window::for_recipe(&recipe, &rule).unwrap();
            assert_eq!(win.width * win.height, 256 * 512);
            let mut req = Request::new("test", Operation::Fill, "", win.width, win.height, 8, 1);
            req.source = Some(Source {
                image: Pixels::filled(512, 512, 3, 125),
                strength: 0.5,
            });
            req.mask = Some(Mask {
                image: Pixels::filled(512, 512, 1, 0),
            });
            let pass = Pass::begin(&mut req, &recipe, &rule).unwrap().unwrap();
            assert_eq!(
                req.mask
                    .unwrap()
                    .image
                    .data
                    .iter()
                    .filter(|&&v| v == 255)
                    .count(),
                160 * 512
            );
            let painted = Pixels::filled(win.width, win.height, 3, 215);
            let thumb = pass.preview(painted.clone());
            assert_eq!((thumb.width, thumb.height), (512, 512));
            assert_eq!(thumb.pixel(256, 256), &[125; 3]);
            let out = pass.finish(painted).unwrap();
            assert_eq!(thumb.data, out.data, "{edge} preview seam");
            let small = pass.preview(Pixels::filled(win.width / 4, win.height / 4, 3, 215));
            assert_eq!((small.width, small.height), (128, 128));
            for y in 0..small.height {
                for x in 0..small.width {
                    assert_eq!(small.pixel(x, y), out.pixel(x * 4, y * 4), "{edge} {x},{y}");
                }
            }
            let probe = |d: u32| match edge {
                "left" => out.pixel(128 - d, 240),
                "right" => out.pixel(383 + d, 240),
                "top" => out.pixel(240, 128 - d),
                _ => out.pixel(240, 383 + d),
            };
            assert_eq!(probe(0), &[125; 3]);
            assert_eq!(probe(1), &[125; 3]);
            assert_eq!(probe(64), &[215; 3]);
        }
    }
}
