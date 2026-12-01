use art_engine_api::Pixels;

use super::ColourError;

#[derive(Clone, Debug)]
pub(crate) struct Lut {
    size: usize,
    domain_min: [f32; 3],
    domain_max: [f32; 3],
    table: Vec<[f32; 3]>,
}

impl Lut {
    pub(super) fn apply(&self, picture: &mut Pixels, intensity: f32) {
        let intensity = f64::from(intensity);
        let end = self.size - 1;
        let min = self.domain_min.map(f64::from);
        let max = self.domain_max.map(f64::from);
        let scale: [f64; 3] = std::array::from_fn(|channel| end as f64 / (max[channel] - min[channel]));

        let (pixels, _) = picture.data.as_chunks_mut::<4>();
        for pixel in pixels {
            let input = [pixel[0], pixel[1], pixel[2]].map(|channel| f64::from(channel) / 255.0);
            let position: [f64; 3] = std::array::from_fn(|channel| ((input[channel] - min[channel]) * scale[channel]).clamp(0.0, end as f64));
            let [red, green, blue] = position.map(|value| value as usize);
            let [next_red, next_green, next_blue] = [red, green, blue].map(|index| (index + 1).min(end));
            let [tx, ty, tz] = position.map(f64::fract);
            for (channel, output) in pixel[..3].iter_mut().enumerate() {
                let layer = |b: usize| {
                    let row = |g: usize| {
                        let start = (b * self.size + g) * self.size;
                        let left = f64::from(self.table[start + red][channel]);
                        let right = f64::from(self.table[start + next_red][channel]);
                        left * (1.0 - tx) + right * tx
                    };
                    row(green) * (1.0 - ty) + row(next_green) * ty
                };
                let mapped = layer(blue) * (1.0 - tz) + layer(next_blue) * tz;
                let blended = f64::from(*output) * (1.0 - intensity) + mapped * 255.0 * intensity;
                *output = blended.clamp(0.0, 255.0).round_ties_even() as u8;
            }
        }
    }
}

pub(crate) fn parse_cube(text: &str) -> Result<Lut, ColourError> {
    let mut size: Option<usize> = None;
    let mut domain_min = None;
    let mut domain_max = None;
    let mut domain_line = 1;
    let mut has_title = false;
    let mut table = Vec::new();
    let mut line_number = 1;

    for (index, line) in text.trim_start_matches('\u{feff}').lines().enumerate() {
        line_number = index + 1;
        let line = line.trim();
        if let Some(title) = line.strip_prefix("TITLE").filter(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace)) {
            if has_title || !table.is_empty() {
                return Err(broken(line_number, "duplicate or misplaced TITLE"));
            }
            let tail = title
                .trim_start()
                .strip_prefix('"')
                .and_then(|title| title.split_once('"'))
                .map(|(_, tail)| tail.trim_start());
            if !tail.is_some_and(|tail| tail.is_empty() || tail.starts_with('#')) {
                return Err(broken(line_number, "expected a quoted TITLE"));
            }
            has_title = true;
            continue;
        }

        let line = line.split_once('#').map_or(line, |(data, _)| data).trim_end();
        if line.is_empty() {
            continue;
        }
        let (keyword, fields) = line.split_once(char::is_whitespace).map_or((line, ""), |(keyword, fields)| (keyword, fields.trim()));
        match keyword {
            "LUT_1D_SIZE" => return Err(ColourError::new("lut_1d_unsupported", format!("line {line_number}: 1D LUTs are not supported"))),
            "LUT_3D_SIZE" => {
                if size.is_some() {
                    return Err(broken(line_number, "duplicate LUT_3D_SIZE"));
                }
                let parsed = fields
                    .parse::<usize>()
                    .ok()
                    .filter(|value| (2..=256).contains(value))
                    .ok_or_else(|| broken(line_number, "LUT_3D_SIZE must be an integer in 2..=256"))?;
                size = Some(parsed);
            }
            "DOMAIN_MIN" | "DOMAIN_MAX" => {
                let bound = if keyword == "DOMAIN_MIN" { &mut domain_min } else { &mut domain_max };
                if bound.is_some() || !table.is_empty() {
                    return Err(broken(line_number, format_args!("duplicate or misplaced {keyword}")));
                }
                *bound = Some(numbers(fields, line_number)?);
                domain_line = line_number;
            }
            "LUT_3D_INPUT_RANGE" => {
                if domain_min.is_some() || domain_max.is_some() || !table.is_empty() {
                    return Err(broken(line_number, "duplicate or misplaced LUT_3D_INPUT_RANGE"));
                }
                let [min, max] = numbers(fields, line_number)?;
                domain_min = Some([min; 3]);
                domain_max = Some([max; 3]);
                domain_line = line_number;
            }
            _ => {
                let size = size.ok_or_else(|| broken(line_number, "expected LUT_3D_SIZE before the table"))?;
                if table.len() == size.pow(3) {
                    return Err(broken(line_number, "too many table rows"));
                }
                table.push(numbers(line, line_number)?);
            }
        }
    }

    let size = size.ok_or_else(|| broken(line_number, "missing LUT_3D_SIZE"))?;
    let domain_min = domain_min.unwrap_or([0.0; 3]);
    let domain_max = domain_max.unwrap_or([1.0; 3]);
    if domain_min.iter().zip(domain_max).any(|(&min, max)| min >= max) {
        return Err(broken(domain_line, "domain maximum must be greater than the minimum on every channel"));
    }
    if table.len() != size.pow(3) {
        return Err(broken(line_number, format_args!("expected {} table rows, found {}", size.pow(3), table.len())));
    }
    Ok(Lut { size, domain_min, domain_max, table })
}

fn numbers<const COUNT: usize>(fields: &str, line: usize) -> Result<[f32; COUNT], ColourError> {
    let mut tokens = fields.split_whitespace();
    let mut values = [0.0; COUNT];
    for value in &mut values {
        *value = tokens
            .next()
            .and_then(|token| token.parse::<f32>().ok())
            .filter(|value| value.is_finite())
            .ok_or_else(|| broken(line, format_args!("expected {COUNT} finite numbers")))?;
    }
    if tokens.next().is_some() {
        return Err(broken(line, format_args!("expected {COUNT} finite numbers")));
    }
    Ok(values)
}

fn broken(line: usize, detail: impl std::fmt::Display) -> ColourError {
    ColourError::new("lut_broken", format!("line {line}: {detail}"))
}
