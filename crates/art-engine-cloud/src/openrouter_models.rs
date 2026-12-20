//! OpenRouter's general catalogue lists modalities and routes, not the schema
//! for POST /images. Join only by exact id and never follow URLs from a list.
use super::*;
use art_engine_api::{ParamKind, ParamSpec};

const ENUMS: [&str; 5] = ["aspect_ratio", "resolution", "quality", "background", "output_format"];

fn document(bytes: &[u8]) -> Result<Value, CloudError> {
    if bytes.len() > MAX_CATALOG_JSON_BYTES {
        return Err(CloudError::Invalid);
    }
    serde_json::from_slice(bytes).map_err(|_| CloudError::Invalid)
}

fn items(page: &Value) -> Result<&[Value], CloudError> {
    page.get("data").unwrap_or(page).as_array().map(Vec::as_slice).ok_or(CloudError::Invalid)
}

fn modalities(row: &Value, key: &str) -> Vec<String> {
    row["architecture"][key].as_array().or_else(|| row[key].as_array())
        .into_iter().flatten()
        .filter_map(|v| v.as_str().or_else(|| v["type"].as_str()))
        .filter(|s| matches!(*s, "text" | "image" | "audio" | "video" | "file"))
        .map(str::to_owned).collect()
}

impl CloudCatalog {
    pub fn replace_openrouter(&mut self, fresh: CloudCatalog) {
        self.models.retain(|_, m| m.provider() != Provider::Openrouter);
        self.models.extend(fresh.models.into_iter().filter(|(_, m)| m.provider() == Provider::Openrouter));
    }

    pub fn openrouter_forms(&self) -> Vec<CloudForm> {
        self.models.iter().filter(|(_, m)| m.provider() == Provider::Openrouter)
            .filter_map(|(key, _)| self.form(key).ok()).collect()
    }

    pub fn set_openrouter_rankings(
        &mut self, as_of: Option<&str>, rank: impl Fn(&str, Option<&str>) -> Option<usize>,
    ) {
        for model in self.models.values_mut().filter(|m| m.provider() == Provider::Openrouter) {
            let id = model.id().to_owned();
            let meta = &mut model.snapshot.form.source["or_meta"];
            if !meta.is_object() { continue; }
            if let Some(position) = rank(&id, meta["canonical"].as_str()).filter(|p| (1..=50).contains(p)) {
                meta["rank"] = json!(position);
                meta["rankings_as_of"] = json!(as_of);
            }
        }
    }

    pub fn openrouter_price_ids(&self) -> Vec<String> {
        self.models.values().filter(|m| m.or_image_route() && m.family.is_some())
            .map(|m| m.id().to_owned()).collect()
    }

    /// The service quotes *tokens* in the general list. Only a verified
    /// /images/models/{id}/endpoints schedule can establish a flat per-image price.
    pub fn set_openrouter_prices(&mut self, id: &str, endpoints: &[u8]) -> Result<(), CloudError> {
        let model = self.models.get_mut(&format!("cloud:openrouter:{id}"))
            .filter(|m| m.or_image_route()).ok_or(CloudError::Invalid)?;
        let row = &mut model.snapshot;
        row.form.price = PriceRule::default();
        row.openrouter_uniform_price = false;
        row.exact_tariff = None;
        let body = document(endpoints)?;
        if body["id"].as_str() != Some(id) || body["endpoints"].as_array().is_none_or(Vec::is_empty) {
            return Err(CloudError::Invalid);
        }
        let routes = body["endpoints"].as_array().ok_or(CloudError::Invalid)?;
        // /images/models includes both style references and editable sources.
        // The definitive input role and limits are per endpoint, not per vendor.
        let mut editable = true;
        let mut flat_edit = true;
        for route in routes {
            let role = route.get("input_image_role");
            let edits = role.and_then(Value::as_str) == Some("edit");
            let refs = &route["supported_parameters"]["input_references"];
            let images = modalities(route, "input_modalities").iter().any(|v| v == "image");
            let limit = refs["max"].as_u64().and_then(|n| u32::try_from(n).ok());
            let one_source = images && limit.is_some_and(|n| n >= 1) && refs["min"].as_u64().is_some_and(|n| n <= 1);
            editable &= role.is_none() || (edits && one_source);
            flat_edit &= edits && one_source && route["pricing"].as_array().is_some_and(|lines| lines.len() == 1);
            if let Some(limit) = limit {
                for field in &mut row.form.fields {
                    if field.key == "input_references" {
                        if let FieldKind::Media { max, .. } = &mut field.kind {
                            *max = (*max).min(limit);
                        }
                    }
                }
            }
        }
        let mut tariff = verified_openrouter_tariff(endpoints, 0);
        // A complete, uniform output-only image schedule on an explicit edit
        // route bills per result. Never infer this from the general model list,
        // a missing endpoint, a token/variant price, or a reference-only role.
        if let Some(rate) = tariff.as_mut().filter(|r| flat_edit && r.usd_per_input.is_none()) {
            rate.usd_per_input = Some("0".into());
        }
        if !editable || tariff.as_ref().is_none_or(|r| r.usd_per_input.is_none()) {
            row.operations.retain(|op| *op != Operation::Edit);
        }
        (row.form.price, row.openrouter_uniform_price, row.exact_tariff) =
            openrouter_price_rows(id, &body, tariff)?;
        if row.exact_tariff.as_ref().is_some_and(|rate| !rate.valid_for(&row.form)) {
            row.exact_tariff = None;
        }
        model.family = model.make_family(model.family_id());
        Ok(())
    }

    pub fn from_openrouter_models(bytes: &[u8]) -> Result<Self, CloudError> {
        Self::from_openrouter_lists(bytes, b"[]")
    }

    /// The first list is authoritative for user selection. An absent detailed
    /// schema must never silently become a guessed /images request.
    pub fn from_openrouter_lists(models: &[u8], images: &[u8]) -> Result<Self, CloudError> {
        let general = document(models)?;
        let specific = document(images)?;
        let details: HashMap<_, _> = items(&specific)?.iter()
            .filter_map(|v| Some((v["id"].as_str()?, v))).collect();
        let mut seen = HashSet::new();
        let mut out = Self::default();
        for row in items(&general)? {
            let Some(id) = row["id"].as_str() else { continue };
            if !valid_model_id(Provider::Openrouter, id) || !seen.insert(id) {
                continue;
            }
            let detail = details.get(id).copied().unwrap_or(row);
            let inputs = modalities(row, "input_modalities");
            let outputs = modalities(row, "output_modalities");
            if !outputs.iter().any(|s| s == "image") {
                continue;
            }
            let detailed_inputs = modalities(detail, "input_modalities");
            let detailed_outputs = modalities(detail, "output_modalities");
            let input = |name: &str| inputs.iter().any(|s| s == name)
                && (detailed_inputs.is_empty() || detailed_inputs.iter().any(|s| s == name));
            let routes = row["endpoints"].as_array();
            let image_route = routes.is_none_or(|r| r.iter().any(|v| v == "/api/v1/images"))
                && !id.ends_with(":batch") && detail["supported_parameters"].is_object()
                && (detailed_outputs.is_empty() || detailed_outputs.iter().any(|s| s == "image"));
            let mut params = if image_route { detail["supported_parameters"].clone() } else { json!({}) };
            if let Some(map) = params.as_object_mut() {
                if !input("image") {
                    map.remove("input_references");
                }
                if map.get("seed").is_some_and(|v| v.is_null() || v == false) {
                    map.remove("seed");
                }
            }
            // SVG-only endpoints cannot be decoded into the studio's Pixels.
            let mut vector_only = false;
            if let Some(values) = params.pointer_mut("/output_format/values").and_then(Value::as_array_mut) {
                values.retain(|v| matches!(v.as_str(), Some("png" | "jpeg" | "webp")));
                vector_only = values.is_empty();
            }
            let refs = &params["input_references"];
            let editable = refs["max"].as_u64().is_some_and(|n| n > 0);
            let create = input("text") && refs["min"].as_u64().unwrap_or(0) == 0;
            let mut tasks = Vec::new();
            let mut operations = Vec::new();
            if image_route && create && !vector_only {
                tasks.push(Task::Image);
                operations.push(Operation::Create);
            }
            if image_route && editable && input("text") && !vector_only {
                tasks.push(Task::ImageEdit);
                operations.push(Operation::Edit);
            }
            let entry = ModelEntry {
                provider: Provider::Openrouter, id: id.into(), tasks,
                name: row["name"].as_str().unwrap_or(id).to_owned(),
                description: row["description"].as_str().unwrap_or_default().chars().take(1000).collect(),
                source: json!({"kind":"image", "parameters": params}),
                status: "live".into(), created: None, price: None, rates: Vec::new(), thumbnail: None,
            };
            let mut form = image_form(&entry)?;
            // Generic /models defaults often contain only chat options. Only retain
            // explicit defaults for fields in this image schema, never the first option.
            let mut defaults = Map::new();
            for key in ENUMS {
                if let Some(value) = params[key].get("default")
                    .or_else(|| detail["default_parameters"].get(key))
                    .or_else(|| row["default_parameters"].get(key))
                    .filter(|v| v.is_string() && is_public_value(v)) {
                    defaults.insert(key.to_owned(), value.clone());
                }
            }
            form.source["image_defaults"] = Value::Object(defaults);
            form.source["or_meta"] = json!({"inputs":inputs,"outputs":outputs,"images":image_route,"vector_only":vector_only,"canonical":row["canonical_slug"].as_str()});
            out.insert(SnapshotModel {
                name: entry.name, description: entry.description, form, operations, schema: None,
                fixed_size: None, openrouter_uniform_price: false, exact_tariff: None,
            })?;
        }
        Ok(out)
    }
}

// Applies equally to fresh discovery and older snapshots. BytePlus' Image
// Generation tutorial specifies >= 3,686,400 pixels for 4.5 and 5.0 Lite.
// OpenRouter's image list AND endpoint list advertised 1K for 4.5; a live
// 4:3 request failed at 1K and succeeded at 2K. Never add unadvertised tiers.
pub(super) fn normalize_image_options(form: &mut ModelForm) {
    let large = matches!(form.id.as_str(), "bytedance-seed/seedream-4.5" | "bytedance-seed/seedream-5-0-lite");
    for field in &mut form.fields {
        if !ENUMS.contains(&field.key.as_str()) { continue; }
        let FieldKind::Select { options } = &mut field.kind else { continue; };
        if large && field.key == "resolution" {
            options.retain(|o| !matches!(o.value.as_str(), Some("512" | "768" | "1K" | "1.5K")));
        }
        field.default = form.source["image_defaults"].get(&field.key)
            .filter(|v| options.iter().any(|o| &o.value == *v)).cloned();
    }
}

impl Model {
    pub(super) fn or_modalities(&self, key: &str) -> Option<Vec<String>> {
        (self.provider() == Provider::Openrouter).then_some(())?;
        let list = self.form().source["or_meta"][key].as_array()?;
        Some(list.iter().filter_map(Value::as_str).map(str::to_owned).collect())
    }

    pub(super) fn or_image_route(&self) -> bool {
        self.provider() == Provider::Openrouter && self.form().source["or_meta"]["images"] == true
    }

    pub(super) fn or_reason(&self) -> Option<(&'static str, &'static str)> {
        if self.provider() != Provider::Openrouter || !self.form().source["or_meta"].is_object() {
            return None;
        }
        if !self.or_image_route() {
            return Some(("noApi", "No synchronous OpenRouter /images schema for this model."));
        }
        if self.form().source["or_meta"]["vector_only"] == true {
            return Some(("vector", "Only vector output is available; this canvas requires raster images."));
        }
        if self.snapshot.operations.is_empty() {
            return Some(("noPrompt", "This model does not accept a text prompt for image generation."));
        }
        if self.snapshot.exact_tariff.is_none() {
            return Some(("noPrice", "No verified flat per-image tariff is available."));
        }
        None
    }

    pub(crate) fn or_provider_dimensions(&self, request: &Request) -> bool {
        self.or_image_route() && (!self.form().fields.iter().any(|f| f.key == "size")
            || self.form().fields.iter().any(|f| matches!(f.key.as_str(), "aspect_ratio" | "resolution"))
            || request.raw.contains_key("aspect_ratio") || request.raw.contains_key("resolution"))
    }

    pub(super) fn or_params(&self) -> Vec<ParamSpec> {
        if !self.or_image_route() {
            return Vec::new();
        }
        self.form().fields.iter().filter_map(|field| {
            if !ENUMS.contains(&field.key.as_str()) {
                return None;
            }
            let FieldKind::Select { options } = &field.kind else { return None };
            let choices: Vec<_> = options.iter().filter(|o| is_public_value(&o.value))
                .filter_map(|o| o.value.as_str()).map(str::to_owned).collect();
            if choices.is_empty() { return None; }
            let default = field.default.clone().unwrap_or(Value::Null);
            Some(ParamSpec {
                key: field.key.clone(), kind: ParamKind::Choice,
                min: None, max: None, step: None, default, choices,
            })
        }).collect()
    }

    pub(super) fn or_raw_valid(&self, raw: &Map<String, Value>) -> bool {
        raw.is_empty() || (self.or_image_route() && raw.iter().all(|(k, v)| {
            ENUMS.contains(&k.as_str()) && v.is_string() && is_public_value(v)
                && self.form().fields.iter().any(|f| f.key == *k && field_accepts(f, v))
        }))
    }
}

pub(super) fn image_form(entry: &ModelEntry) -> Result<ModelForm, CloudError> {
    let mut form = openrouter::form(entry).map_err(|_| CloudError::Invalid)?;
    let count = &entry.source["parameters"]["n"];
    if count.get("min").is_some() || count.get("max").is_some() {
        let bound = |key| count.get(key).map(|value| value.as_u64().ok_or(CloudError::Invalid)).transpose();
        let min = bound("min")?;
        let max = bound("max")?;
        if min.zip(max).is_some_and(|(min, max)| max < min) {
            return Err(CloudError::Invalid);
        }
        let kind = FieldKind::Integer { min: min.map(|min| min as f64), max: max.map(|max| max as f64) };
        let default = Some(json!(min.unwrap_or(1).max(1).min(max.unwrap_or(u64::MAX))));
        if let Some(field) = form.fields.iter_mut().find(|field| field.key == "n") {
            field.kind = kind;
            field.default = default;
        } else {
            form.fields.push(Field {
                key: "n".into(), label: "Images".into(), description: None, kind, default,
                required: false, advanced: false, role: Some(Role::Count),
            });
            vs_providers::schema_form::order_fields(&mut form.fields);
        }
    }
    if entry.source.pointer("/parameters/size/type").and_then(Value::as_str) == Some("boolean")
        && !form.fields.iter().any(|field| field.key == "size")
    {
        // The catalogue flag advertises support, not the type of the request value.
        form.fields.push(Field {
            key: "size".into(), label: "Size".into(), description: None,
            kind: FieldKind::Text { max_length: None }, default: None,
            required: false, advanced: false, role: Some(Role::Size),
        });
    }
    if let Some(field) = form.fields.iter_mut().find(|field| field.key == "input_references") {
        if let FieldKind::Media { min, max, .. } = &mut field.kind {
            let declared = &entry.source["parameters"]["input_references"];
            let limit = |key| declared.get(key).map(|value| {
                value.as_u64().and_then(|value| u32::try_from(value).ok()).ok_or(CloudError::Invalid)
            }).transpose();
            *min = limit("min")?.unwrap_or(0);
            *max = limit("max")?.ok_or(CloudError::Invalid)?;
            if *min > *max {
                return Err(CloudError::Invalid);
            }
        }
    }
    Ok(form)
}
