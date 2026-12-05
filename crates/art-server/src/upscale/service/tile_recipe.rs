use super::*;

const EDGE: u32 = 1024;
const MIN_OVERLAP: u32 = 64;
const MAX_OVERLAP: u32 = 256;
const MAX_RECIPE_BYTES: usize = 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TileRecipe {
    version: u32,
    tile: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    overlap: Option<u32>,
    tiles: Vec<TileSettings>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TileSettings {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    strength: f32,
    source_crop: SourceCrop,
    material_prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    region_prompt: Option<String>,
    model: String,
    loras: Vec<create::LoraRef>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SourceCrop {
    source_work: String,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

impl SourceCrop {
    fn tile(&self) -> Tile {
        Tile { x: self.x, y: self.y, w: self.width, h: self.height }
    }
}

pub(super) struct PreparedTile {
    pub(super) model: models::Resolved,
    pub(super) model_id: String,
    pub(super) request: Request,
}

impl TileRecipe {
    pub(super) fn deserialize_submission<'de, D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Self>, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct SubmittedTileRecipe {
            version: u32,
            tile: u32,
            tiles: Vec<TileSettings>,
        }

        let SubmittedTileRecipe { version, tile, tiles } = SubmittedTileRecipe::deserialize(deserializer)?;
        Ok(Some(Self { version, tile, overlap: None, tiles }))
    }

    fn check_header(&self, asked: &Enlargement) -> Result<(), UpscaleError> {
        if !matches!(asked.mode, Mode::Huge) || self.version != 1 || self.tile != EDGE {
            return Err(invalid("tile_recipe: huge; version 1; tile 1024"));
        }
        if !(1..=MAX_TILES).contains(&self.tiles.len())
            || self.tiles.iter().any(|entry| !(0.0..=1.0).contains(&entry.strength))
        {
            return Err(invalid("tile_recipe.tiles: tile count or strength"));
        }
        if serde_json::to_vec(self).map_err(|_| invalid("tile_recipe"))?.len() > MAX_RECIPE_BYTES {
            return Err(invalid(format!("tile_recipe <= {MAX_RECIPE_BYTES} B")));
        }
        Ok(())
    }

    pub(super) fn resolve(&mut self, deps: &Deps, asked: &mut Enlargement) -> Result<(), Failure> {
        self.check_header(asked)?;
        if self.overlap.is_some() {
            return Ok(self.check_resolved(asked)?);
        }
        let strength = self.tiles.iter().map(|entry| entry.strength).fold(0.0, f32::max);
        let overlap = MIN_OVERLAP + (f64::from(strength) * f64::from(MAX_OVERLAP - MIN_OVERLAP)).floor() as u32;
        if asked.tile.is_some_and(|tile| tile != EDGE) || asked.overlap.is_some_and(|value| value != overlap) {
            return Err(invalid("tile, overlap: must match tile_recipe").into());
        }
        let options = asked.options.as_mut().ok_or_else(|| invalid("tile_recipe: common options"))?;
        if options.steps.is_none() {
            let first = &self.tiles[0].model;
            let model = models::resolve(&deps.engines, first).ok_or_else(|| CreateError::UnknownModel(first.clone()))?;
            options.steps = Some(model.family.defaults.steps);
        }
        options.seed.get_or_insert_with(create::new_seed);
        self.overlap = Some(overlap);
        asked.tile = Some(EDGE);
        asked.overlap = Some(overlap);
        Ok(self.check_resolved(asked)?)
    }

    pub(super) fn check_resolved(&self, asked: &Enlargement) -> Result<(), UpscaleError> {
        self.check_header(asked)?;
        if !self.overlap.is_some_and(|value| (MIN_OVERLAP..=MAX_OVERLAP).contains(&value))
            || asked.tile != Some(EDGE) || asked.overlap != self.overlap
            || !asked.options.as_ref().is_some_and(|options| options.seed.is_some() && options.steps.is_some_and(|steps| steps > 0))
        {
            return Err(invalid("tile_recipe: exact tile, overlap, options.seed and options.steps"));
        }
        Ok(())
    }

    pub(super) fn check_layout(&self, source_work: &str, planned: &[Tile]) -> Result<(), UpscaleError> {
        if planned.len() != self.tiles.len() {
            return Err(invalid("tile_recipe.tiles: complete ordered coverage"));
        }
        for (index, (entry, &tile)) in self.tiles.iter().zip(planned).enumerate() {
            let output = Tile { x: entry.x, y: entry.y, w: entry.width, h: entry.height };
            if output != tile || entry.source_crop.tile() != tile || entry.source_crop.source_work != source_work {
                return Err(invalid(format!("tile_recipe.tiles[{index}]: planned tile coordinates and source lineage")));
            }
        }
        Ok(())
    }

    pub(super) fn prepare(
        &self, deps: &Deps, common: &RegionOptions, size: Size, tiled: &Tiled, canvas: &RgbaImage,
    ) -> Result<Vec<PreparedTile>, Failure> {
        let seed = common.seed.ok_or_else(|| invalid("tile_recipe: options.seed"))?;
        let steps = common.steps.ok_or_else(|| invalid("tile_recipe: options.steps"))?;
        let mut prepared = Vec::with_capacity(self.tiles.len());
        let mut native_pixels = 0;
        for entry in &self.tiles {
            check_cancel()?;
            let mut options = common.clone();
            options.model = entry.model.clone();
            options.loras = entry.loras.clone();
            options.strength = entry.strength;
            options.prompt = match &entry.region_prompt {
                Some(region) => format!("{}\n{region}", entry.material_prompt),
                None => entry.material_prompt.clone(),
            };
            let (model, native) = refine_geometry(deps, &options, size, Some(tiled))?;
            native_pixels += u64::from(native.0) * u64::from(native.1);
            if native_pixels > 2 * MAX_PIXELS {
                return Err(invalid(format!("tile_recipe: total native tile px <= {}", 2 * MAX_PIXELS)).into());
            }
            let image = refine_source(canvas, entry.source_crop.tile(), native);
            let request = refine_request(deps, &model, &options, native, image, seed, steps)?;
            deps.engines.plan(&model.model, &request).map_err(CreateError::from)?;
            prepared.push(PreparedTile { model, model_id: entry.model.clone(), request });
        }
        Ok(prepared)
    }
}
