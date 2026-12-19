use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use art_engine_api::{Capabilities, Defaults, EngineError, Family, Geometry, Operation, Request, SizeRule};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Map, Value};
use vs_providers::http::Http;
use vs_providers::schema_form::{fields_of_object, resolve, role_of, size_presets, Skip};
use vs_providers::{fal, openrouter, price, runware, Field, FieldKind, MediaKind, ModelEntry, ModelForm, PriceRule, Rate, Role, Task};

use crate::{
    bounded_json_bytes, media_value, runware_task, secure_url, CloudError, Provider, Quote, SubmitError,
    MAX_CATALOG_JSON_BYTES, MAX_SIDE, VALIDATION_TASK_ID,
};

#[derive(Clone, Debug, Serialize)]
pub struct CloudForm {
    pub family: String,
    pub provider: Provider,
    pub model: String,
    pub name: String,
    pub description: String,
    pub operations: Vec<Operation>,
    pub fields: Vec<Field>,
    pub price: PriceRule,
    pub display_only_reason: Option<&'static str>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Balance {
    pub provider: Provider,
    pub remaining_usd: Option<f64>,
    pub usage_usd: Option<f64>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    version: u32,
    models: Vec<SnapshotModel>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SnapshotModel {
    name: String,
    description: String,
    operations: Vec<Operation>,
    form: ModelForm,
    #[serde(default)]
    schema: Option<Value>,
    #[serde(default)]
    fixed_size: Option<[u32; 2]>,
    #[serde(default)]
    openrouter_uniform_price: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    exact_tariff: Option<ExactTariff>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExactTariff {
    provider: Provider,
    model: String,
    usd_per_output: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    usd_per_input_image: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfirmedRequestQuote {
    pub amount_microusd: u64,
    pub pricing_revision: PricingRevision,
    pub provider_payload_digest: [u8; 32],
}

/// Versioned tariff identity for hashing by the caller. Fields are length-prefixed
/// provider, model, USD/output, then a presence byte and optional USD/input image.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PricingRevision(Vec<u8>);

impl PricingRevision {
    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }
}

impl ExactTariff {
    fn new(
        provider: Provider, model: &str, usd_per_output: String, usd_per_input_image: Option<String>,
    ) -> Self {
        Self { provider, model: model.to_owned(), usd_per_output, usd_per_input_image }
    }

    fn revision(&self) -> Option<PricingRevision> {
        let mut bytes = b"art-cloud-pricing-revision\0v1\0".to_vec();
        let append = |bytes: &mut Vec<u8>, field: &str| {
            let len = u32::try_from(field.len()).ok()?;
            bytes.extend_from_slice(&len.to_be_bytes());
            bytes.extend_from_slice(field.as_bytes());
            Some(())
        };
        append(&mut bytes, self.provider.as_str())?;
        append(&mut bytes, &self.model)?;
        append(&mut bytes, &self.usd_per_output)?;
        if let Some(input) = &self.usd_per_input_image {
            bytes.push(1);
            append(&mut bytes, input)?;
        } else {
            bytes.push(0);
        }
        // The transport and catalogue do not supply a trusted price stamp.
        Some(PricingRevision(bytes))
    }

    fn valid_for(&self, form: &ModelForm) -> bool {
        let valid_rate = |rate: &str| {
            crate::spend::Decimal::parse(rate).and_then(crate::spend::Decimal::microusd).is_some()
        };
        self.provider == form.provider && self.model == form.id
            && match self.provider {
                Provider::Fal => self.usd_per_input_image.is_none(),
                Provider::Openrouter | Provider::Runware => true,
                Provider::Local => false,
            }
            && valid_rate(&self.usd_per_output)
            && self.usd_per_input_image.as_deref().is_none_or(valid_rate)
    }
}

#[derive(Clone, Default)]
pub struct CloudCatalog {
    models: BTreeMap<String, Model>,
}

#[derive(Clone)]
pub(crate) struct Model {
    snapshot: SnapshotModel,
    pub(crate) family: Option<Family>,
    geometry: Option<SizeMapping>,
    size_validator: Option<Arc<jsonschema::Validator>>,
    fal_validator: Option<Arc<jsonschema::Validator>>,
    output_counts: Option<Map<String, Value>>,
    runware_limits: Vec<SizeConstraint>,
}

#[derive(Clone)]
enum SizeMapping {
    Fixed([u32; 2]),
    Fields,
    OpenrouterDimensions,
    Choices { key: String, dimensions: Vec<([u32; 2], Value)>, default: [u32; 2] },
}

#[derive(Clone)]
struct SizeConstraint {
    operation: SizeOperation,
    minimum: Option<f64>,
    maximum: Option<f64>,
}

#[derive(Clone, Copy)]
enum SizeOperation {
    Area,
    Ratio { height_first: bool },
}

impl SizeOperation {
    fn measure(self, width: u32, height: u32) -> f64 {
        let (width, height) = (f64::from(width), f64::from(height));
        match self {
            Self::Area => width * height,
            Self::Ratio { height_first: false } => width / height,
            Self::Ratio { height_first: true } => height / width,
        }
    }
}

pub(crate) fn valid_model_id(provider: Provider, id: &str) -> bool {
    let extra = match provider {
        Provider::Runware => b"-_.:@".as_slice(),
        Provider::Openrouter | Provider::Fal => b"-_./".as_slice(),
        Provider::Local => return false,
    };
    !id.is_empty() && id.len() <= 256
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || extra.contains(&byte))
        && id.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

/// One text-only output at the defaults. No provider client, keys or spend ledger are needed.
#[derive(Serialize)]
pub struct CreateEstimate {
    pub family: String,
    pub name: String,
    pub provider: Provider,
    pub width: u32,
    pub height: u32,
    pub amount_microusd: Option<String>,
}

impl CloudCatalog {
    pub fn create_estimates(&self) -> Vec<CreateEstimate> {
        let mut estimates = Vec::new();
        for family in self.families() {
            let Some(model) = self.models.get(&family.id) else { continue };
            if !model.supports(Operation::Create) {
                continue;
            }
            let defaults = &family.defaults;
            let mut request = Request::new(
                &family.id, Operation::Create, "Landscape", defaults.width, defaults.height, defaults.steps, 1,
            );
            request.guidance = defaults.guidance;
            let amount = self.prepare_quote(&request).ok().map(|quote| quote.amount_microusd.to_string());
            estimates.push(CreateEstimate {
                family: family.id.clone(), provider: model.provider(), name: display_text(&model.snapshot.name),
                width: defaults.width, height: defaults.height, amount_microusd: amount,
            });
        }
        estimates.sort_by(|a, b| a.family.cmp(&b.family));
        estimates
    }

    pub(crate) fn prepare_quote(&self, request: &Request) -> Result<ConfirmedRequestQuote, CloudError> {
        let model = self.model(&request.family)?;
        model.validate(request).map_err(|_| CloudError::Invalid)?;
        let values = model.values(request)?;
        model.confirmed_request_quote(&values, request).ok_or(CloudError::PriceUnknown)
    }

    pub fn from_snapshot(bytes: &[u8]) -> Result<Self, CloudError> {
        let snapshot: Snapshot = serde_json::from_slice(bytes).map_err(|_| CloudError::Invalid)?;
        if !matches!(snapshot.version, 1 | 2) {
            return Err(CloudError::Invalid);
        }
        let mut catalog = Self::default();
        for mut model in snapshot.models {
            if snapshot.version == 1 {
                model.exact_tariff = None;
            }
            catalog.insert(model)?;
        }
        Ok(catalog)
    }

    /// Version 2 stores verified decimal tariffs alongside the normalized form and schema.
    pub fn to_snapshot(&self) -> Result<Vec<u8>, CloudError> {
        serde_json::to_vec(&Snapshot {
            version: 2,
            models: self.models.values().map(|model| model.snapshot.clone()).collect(),
        }).map_err(|_| CloudError::Invalid)
    }

    pub fn form(&self, family: &str) -> Result<CloudForm, CloudError> {
        let model = self.model(family)?;
        Ok(CloudForm {
            family: family.to_string(),
            provider: model.provider(),
            model: model.id().to_string(),
            name: display_text(&model.snapshot.name),
            description: display_text(&model.snapshot.description),
            operations: model.snapshot.operations.iter().copied().filter(|op| model.supports(*op)).collect(),
            fields: model.form().fields.iter().filter_map(public_field).collect(),
            price: public_price(&model.form().price),
            display_only_reason: model.family.is_none().then(|| {
                if model.geometry.is_none() {
                    "This model does not specify an exact image size Art Studio can request."
                } else if model.output_counts.is_none()
                    || model.field(Binding::Count).is_some_and(|field| !field_accepts(field, &json!(1)))
                {
                    "This model cannot be requested to return exactly one image."
                } else if model.field(Binding::Seed).is_none() {
                    "This model cannot accept Art Studio's required seed."
                } else {
                    "This model's required settings do not match an Art Studio image operation."
                }
            }),
        })
    }

    pub(crate) fn families(&self) -> impl Iterator<Item = &Family> {
        self.models.values().filter_map(|model| model.family.as_ref())
    }

    pub(crate) fn model(&self, family: &str) -> Result<&Model, CloudError> {
        let (prefix, rest) = family.split_once(':').ok_or(CloudError::Invalid)?;
        let (provider, id) = rest.split_once(':').ok_or(CloudError::Invalid)?;
        if prefix != "cloud" || !Provider::parse(provider).is_some_and(|provider| valid_model_id(provider, id)) {
            return Err(CloudError::Invalid);
        }
        self.models.get(family).ok_or(CloudError::Invalid)
    }

    fn insert(&mut self, mut snapshot: SnapshotModel) -> Result<(), CloudError> {
        let provider = snapshot.form.provider;
        let id = &snapshot.form.id;
        if !valid_model_id(provider, id) {
            return Err(CloudError::Invalid);
        }
        if let Some(schema) = &snapshot.schema {
            validate_schema_graph(schema)?;
        }
        let family = format!("cloud:{}:{id}", provider.as_str());
        if self.models.contains_key(&family) {
            return Err(CloudError::Invalid);
        }
        let mut runware_limits = Vec::new();
        let mut output_counts = Some(Map::new());
        let mut compiled_size = None;
        let mut budget = ProjectionBudget(MAX_SCHEMA_WORK);
        let fal_validator = match (provider, &snapshot.schema) {
            (Provider::Openrouter, None) => {
                snapshot.form.source = json!({"kind": "image"});
                snapshot.form.delivery = "sync".into();
                None
            }
            (Provider::Runware, Some(schema)) => {
                let task = schema.pointer("/components/schemas/RequestBody/items").ok_or(CloudError::Invalid)?;
                runware_limits = runware_size_constraints(task)?;
                output_counts = single_output_counts(schema, task, &mut budget)?;
                let mut dimensions_projection = TaskProjection::new(schema, dimension_key, &mut budget);
                let size_schema = dimensions_projection.project(task)?;
                let mut form = runware::form(id, schema).map_err(|_| CloudError::Invalid)?;
                if !runware_prices_complete(schema, &form.price) {
                    form.price = PriceRule {
                        rates: Vec::new(),
                        note: Some("The provider did not establish a complete image price.".into()),
                    };
                }
                let declared_presets = size_presets(task);
                let mut positive_task = task.clone();
                remove_conditional_presets(&mut positive_task);
                let presets = size_presets(&positive_task);
                let exhaustive = !presets.is_empty() && restricted_to_size_pairs(&positive_task)
                    && form.fields.iter().any(|field| matches!(field.kind, FieldKind::Size { .. }));
                if exhaustive && presets.len() != declared_presets.len() {
                    form.fields.retain_mut(|field| {
                        let FieldKind::Size { options, .. } = &mut field.kind else { return true };
                        let Some(first) = presets.first() else { return false };
                        *options = presets.clone();
                        if !options.iter().any(|option| Some(&option.value) == field.default.as_ref()) {
                            field.default = Some(first.value.clone());
                        }
                        true
                    });
                }
                if !exhaustive {
                    let mut dimensions: Vec<_> = fields_of_object(schema, task, "", &Skip { keys: &[] }, false, None)
                        .into_iter()
                        .filter(|field| dimension_key(&field.key) && matches!(field.kind, FieldKind::Integer { .. }))
                        .collect();
                    for key in dimensions_projection.property_names(task)? {
                        if !dimensions.iter().any(|field| field.key == key) {
                            dimensions.push(Field {
                                key: key.into(), label: if key == "width" { "Width".into() } else { "Height".into() },
                                kind: FieldKind::Integer { min: None, max: None }, default: None, description: None,
                                required: false, advanced: false, role: Some(Role::Size),
                            });
                        }
                    }
                    if dimensions.len() == 2 {
                        form.fields.retain(|field| !dimension_key(&field.key) && !matches!(field.kind, FieldKind::Size { .. }));
                        for field in &mut dimensions {
                            field.role = Some(Role::Size);
                        }
                        form.fields.extend(dimensions);
                        vs_providers::schema_form::order_fields(&mut form.fields);
                    }
                }
                compiled_size = Some(Arc::new(size_validator(schema, size_schema)?));
                snapshot.form = form;
                None
            }
            (Provider::Fal, Some(document)) => {
                let mut form = fal::form(id, document).map_err(|_| CloudError::Invalid)?;
                form.price = snapshot.form.price;
                let input = fal_input(document).ok_or(CloudError::Invalid)?;
                output_counts = single_output_counts(document, input, &mut budget)?;
                if let Some(size) = input.pointer("/properties/image_size") {
                    let size_schema = budget.copy(size)?;
                    compiled_size = Some(Arc::new(size_validator(document, size_schema)?));
                }
                add_fal_size(document, input, &mut form);
                snapshot.form = form;
                let mut schema = input.as_object().ok_or(CloudError::Invalid)?.clone();
                if let Some(components) = document.get("components") {
                    schema.insert("components".into(), components.clone());
                }
                Some(Arc::new(jsonschema::validator_for(&Value::Object(schema)).map_err(|_| CloudError::Invalid)?))
            }
            _ => return Err(CloudError::Invalid),
        };
        if snapshot.form.price.rates.iter().any(|rate| !rate.amount.is_finite() || rate.amount < 0.0) {
            return Err(CloudError::Invalid);
        }
        if snapshot.exact_tariff.as_ref().is_some_and(|rate| !rate.valid_for(&snapshot.form)) {
            snapshot.exact_tariff = None;
        }
        let mut model = Model {
            snapshot, family: None, geometry: None, size_validator: compiled_size, fal_validator, runware_limits, output_counts,
        };
        model.geometry = model.size_mapping();
        model.family = model.make_family(family);
        self.models.insert(model.family_id(), model);
        Ok(())
    }

    /// Return a new catalogue after every model for the requested provider has been read.
    /// The HTTP client must be HTTPS-only, disable redirects/retries of accepted requests, and carry no default auth.
    pub async fn refresh(&self, provider: Provider, http: &Http, fal_price_key: Option<&str>) -> Result<Self, CloudError> {
        let entries = match provider {
            Provider::Openrouter | Provider::Fal => image_catalogue(http, provider).await?,
            Provider::Runware => runware_catalogue(http).await?,
            Provider::Local => return Err(CloudError::Invalid),
        };
        let mut catalog = self.clone();
        catalog.models.retain(|_, model| model.provider() != provider);
        for entry in entries {
            let image_upscale = match provider {
                Provider::Runware => entry.source["capabilities"].as_array()
                    .is_some_and(|capabilities| capabilities.iter().any(|capability| capability == "image-to-image")),
                Provider::Fal => true,
                _ => false,
            };
            let operations: Vec<_> = entry.tasks.iter().filter_map(|task| match task {
                Task::Image => Some(Operation::Create),
                Task::ImageEdit => Some(Operation::Edit),
                Task::Upscale if image_upscale => Some(Operation::Upscale),
                _ => None,
            }).collect();
            if operations.is_empty() || entry.status != "live" {
                continue;
            }
            if !valid_model_id(provider, &entry.id) {
                return Err(CloudError::Invalid);
            }
            let error = |error| CloudError::provider(provider, &error);
            let mut exact_tariff = None;
            let (schema, description) = match provider {
                Provider::Openrouter => (None, entry.description.clone()),
                Provider::Runware => {
                    let url = entry.source["schema"].as_str().and_then(secure_url).filter(|url| {
                        url.host_str() == Some("runware.ai") && url.path().starts_with("/docs/models/")
                    }).ok_or(CloudError::Invalid)?;
                    let (schema, tariff) = catalog_document(http, provider, url.as_str(), None, |bytes| {
                        verified_runware_tariff(bytes, 0)
                    }).await?;
                    exact_tariff = tariff.map(|rate| ExactTariff::new(
                        provider, &entry.id, rate.usd_per_output, rate.usd_per_input,
                    ));
                    let description = runware::details(&schema).2.unwrap_or_else(|| entry.description.clone());
                    (Some(schema), description)
                }
                Provider::Fal => {
                    let url = format!("https://api.fal.ai/v1/models?endpoint_id={}&expand=openapi-3.0", entry.id);
                    let mut page = catalog_json(http, provider, &url, None).await?;
                    let document = page.pointer_mut("/models/0/openapi").map(Value::take)
                        .filter(Value::is_object).ok_or(CloudError::ProviderFailed(provider, "invalid model schema"))?;
                    (Some(document), entry.description.clone())
                }
                Provider::Local => return Err(CloudError::Invalid),
            };
            let mut openrouter_uniform_price = false;
            let form = if provider == Provider::Openrouter {
                let mut form = openrouter::form(&entry).map_err(error)?;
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
                (form.price, openrouter_uniform_price, exact_tariff) = openrouter_prices(http, &entry.id).await?;
                form
            } else {
                let price = match (provider, fal_price_key) {
                    (Provider::Fal, Some(key)) => {
                        let (price, tariff) = fal_prices(http, key, &entry.id).await?;
                        exact_tariff = tariff;
                        price
                    }
                    _ => PriceRule::default(),
                };
                ModelForm { provider, id: entry.id, fields: Vec::new(), price, delivery: String::new(), source: Value::Null }
            };
            catalog.insert(SnapshotModel {
                name: entry.name, description, operations, form, schema, fixed_size: None,
                openrouter_uniform_price, exact_tariff,
            })?;
        }
        if !catalog.models.values().any(|model| model.provider() == provider) {
            return Err(CloudError::ProviderFailed(provider, "no image models in catalogue"));
        }
        Ok(catalog)
    }
}

#[cfg(test)]
mod exact_tariff_snapshot_tests {
    use super::*;

    const FAMILY: &str = "cloud:openrouter:fixture/paint";

    fn document(version: u32) -> Value {
        json!({"version":version,"models":[{
            "name":"Fixture","description":"","operations":["create"],"openrouter_uniform_price":true,
            "form":{"provider":"openrouter","id":"fixture/paint","delivery":"sync","fields":[
                {"key":"prompt","label":"Prompt","type":"text","required":true,"role":"prompt"},
                {"key":"size","label":"Size","type":"select","options":[{"label":"64x64","value":"64x64"}],"role":"aspect"},
                {"key":"seed","label":"Seed","type":"integer","min":0,"max":100,"role":"seed"}
            ],"price":{"rates":[{"unit":"output","amount":0.01}]}}
        }]})
    }

    fn read(document: &Value) -> CloudCatalog {
        CloudCatalog::from_snapshot(&serde_json::to_vec(document).unwrap()).unwrap()
    }

    fn approximate(catalog: &CloudCatalog) -> Quote {
        let model = catalog.model(FAMILY).unwrap();
        let request = Request::new(FAMILY, Operation::Create, "fixture", 64, 64, 1, 1);
        model.quote(&Map::new(), &request).unwrap()
    }

    #[test]
    fn v1_preserves_legacy_estimates_without_inheriting_exact_tariffs() {
        let mut old = document(1);
        old["models"][0]["exact_tariff"] = json!({
            "provider":"openrouter","model":"fixture/paint","usd_per_output":"0.0001231"
        });
        let catalog = read(&old);
        assert!(catalog.model(FAMILY).unwrap().snapshot.exact_tariff.is_none());
        assert_eq!(approximate(&catalog).estimated_microusd, Some(10_000));
        let saved: Value = serde_json::from_slice(&catalog.to_snapshot().unwrap()).unwrap();
        assert_eq!(saved["version"], 2);
        assert!(saved["models"][0].get("exact_tariff").is_none());
    }

    #[test]
    fn v2_round_trips_the_raw_decimals_without_affecting_legacy_estimates() {
        let mut v2 = document(2);
        let rate = verified_openrouter_tariff(br#"{"endpoints":[{"pricing":[
            {"billable":"output_image","unit":"image","cost_usd":0.000123100},
            {"billable":"input_image","unit":"image","cost_usd":"5e-7"}
        ]}]}"#, 0).unwrap();
        let tariff = ExactTariff::new(Provider::Openrouter, "fixture/paint", rate.usd_per_output, rate.usd_per_input);
        v2["models"][0]["exact_tariff"] = serde_json::to_value(&tariff).unwrap();
        let catalog = read(&v2);
        let restored = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
        assert_eq!(restored.model(FAMILY).unwrap().snapshot.exact_tariff, Some(tariff));
        assert_eq!(approximate(&restored), approximate(&read(&document(1))));
    }

    #[test]
    fn local_estimates_use_the_verified_price_and_never_the_approximate_legacy_rate() {
        let mut fixture = document(2);
        fixture["models"][0]["exact_tariff"] = json!({
            "provider":"openrouter","model":"fixture/paint","usd_per_output":"0.0001231"
        });
        let rows = read(&fixture).create_estimates();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].family, FAMILY);
        assert_eq!(rows[0].amount_microusd.as_deref(), Some("124"));
        fixture["version"] = json!(1);
        assert!(read(&fixture).create_estimates()[0].amount_microusd.is_none());
    }

    #[test]
    fn confirmed_v2_quote_rounds_the_same_as_the_settlement_decimal() {
        for (rate, expected) in [("0.000123", 123), ("0.0001231", 124)] {
            let mut v2 = document(2);
            v2["models"][0]["exact_tariff"] = json!({
                "provider":"openrouter","model":"fixture/paint","usd_per_output":rate
            });
            let catalog = read(&v2);
            let model = catalog.model(FAMILY).unwrap();
            let request = Request::new(FAMILY, Operation::Create, "fixture", 64, 64, 1, 1);
            model.validate(&request).unwrap();
            let values = model.values(&request).unwrap();
            let quote = model.confirmed_request_quote(&values, &request).unwrap();
            assert_eq!(quote.amount_microusd, expected);
            assert_eq!(crate::spend::Decimal::parse(rate).unwrap().microusd(), Some(expected));
        }
    }

    #[test]
    fn confirmed_v2_quote_charges_for_sent_image_inputs_and_keeps_legacy_fallback() {
        let mut v2 = document(2);
        v2["models"][0]["operations"] = json!(["edit"]);
        v2["models"][0]["form"]["fields"].as_array_mut().unwrap().push(json!({
            "key":"input_references","label":"References","type":"media","media":"image",
            "min":0,"max":1,"list":true,"role":"reference"
        }));
        v2["models"][0]["exact_tariff"] = json!({
            "provider":"openrouter","model":"fixture/paint","usd_per_output":"0.000123",
            "usd_per_input_image":"0.0000005"
        });
        let mut request = Request::new(FAMILY, Operation::Edit, "fixture", 64, 64, 1, 1);
        request.source = Some(art_engine_api::Source {
            image: art_engine_api::Pixels::filled(64, 64, 3, 0),
            strength: 1.0,
        });
        let catalog = read(&v2);
        let model = catalog.model(FAMILY).unwrap();
        let mut values = model.values(&request).unwrap();
        assert_eq!(
            model.confirmed_request_quote(&values, &request).unwrap().amount_microusd,
            124,
        );
        values.remove("input_references");
        assert_eq!(model.confirmed_request_quote(&values, &request), None);

        v2["models"][0]["exact_tariff"].as_object_mut().unwrap().remove("usd_per_input_image");
        let missing = read(&v2);
        let missing = missing.model(FAMILY).unwrap();
        let values = missing.values(&request).unwrap();
        assert_eq!(missing.confirmed_request_quote(&values, &request), None);
        let old_estimate = missing.quote(&values, &request).unwrap();
        assert_eq!(old_estimate.estimated_microusd, Some(10_000));
        v2["version"] = json!(1);
        let legacy = read(&v2);
        let legacy = legacy.model(FAMILY).unwrap();
        assert_eq!(legacy.confirmed_request_quote(&values, &request), None);
        assert_eq!(legacy.quote(&values, &request).unwrap(), old_estimate);
    }

    fn confirmed_create(catalog: &CloudCatalog) -> Option<ConfirmedRequestQuote> {
        let model = catalog.model(FAMILY).unwrap();
        let request = Request::new(FAMILY, Operation::Create, "fixture", 64, 64, 1, 1);
        model.validate(&request).unwrap();
        let values = model.values(&request).unwrap();
        model.confirmed_request_quote(&values, &request)
    }

    #[test]
    fn confirmed_quote_binds_the_payload_used_to_price_the_request() {
        let mut v2 = document(2);
        v2["models"][0]["exact_tariff"] = json!({
            "provider": "openrouter",
            "model": "fixture/paint",
            "usd_per_output": "0.0001231"
        });
        let catalog = read(&v2);
        let model = catalog.model(FAMILY).unwrap();
        let prepare = |prompt| {
            let request = Request::new(FAMILY, Operation::Create, prompt, 64, 64, 1, 1);
            model.validate(&request).unwrap();
            let values = model.values(&request).unwrap();
            let quote = model.confirmed_request_quote(&values, &request).unwrap();
            let payload = openrouter::build(model.form(), &values);
            assert_eq!(
                quote.provider_payload_digest,
                crate::provider_payload_digest(Provider::Openrouter, model.id(), payload).unwrap()
            );
            quote
        };
        let original = prepare("fixture");
        assert_eq!(original, prepare("fixture"));
        let changed = prepare("changed prompt");
        assert_eq!(original.amount_microusd, 124);
        assert_eq!(original.amount_microusd, changed.amount_microusd);
        assert_eq!(original.pricing_revision, changed.pricing_revision);
        assert_ne!(
            original.provider_payload_digest,
            changed.provider_payload_digest
        );
        assert!(confirmed_create(&read(&document(1))).is_none());
    }

    #[test]
    fn pricing_revision_differs_for_equal_totals_from_different_schedules() {
        let revision = |output, input| {
            let mut v2 = document(2);
            v2["models"][0]["exact_tariff"] = json!({
                "provider":"openrouter","model":"fixture/paint",
                "usd_per_output":output,"usd_per_input_image":input
            });
            let quote = confirmed_create(&read(&v2)).unwrap();
            assert_eq!(quote.amount_microusd, 124);
            quote.pricing_revision
        };
        assert_ne!(
            revision("0.0001231", "0.0000005"),
            revision("0.0001232", "0.0000006"),
        );
        assert_ne!(
            revision("0.0001231", "0.0000005"),
            revision("0.0001231", "0.0000006"),
        );
    }

    #[test]
    fn pricing_revision_ignores_transport_order_and_display_metadata() {
        let first = r#"{"pricing":[
            {"billable":"output_image","unit":"image","cost_usd":0.000123100},
            {"billable":"input_image","unit":"image","cost_usd":"5e-7"}
        ]}"#;
        let second = r#"{"pricing":[
            {"billable":"input_image","unit":"image","cost_usd":0.0000005},
            {"billable":"output_image","unit":"image","cost_usd":"0.0001231"}
        ]}"#;

        let digest_input = |first, second, display| {
            let raw = format!(r#"{{"endpoints":[{first},{second}]}}"#);
            let rates = verified_openrouter_tariff(raw.as_bytes(), 0).unwrap();
            let tariff = ExactTariff::new(
                Provider::Openrouter, "fixture/paint", rates.usd_per_output, rates.usd_per_input,
            );
            let mut v2 = document(2);
            v2["models"][0]["description"] = json!(display);
            v2["models"][0]["name"] = json!(display);
            v2["models"][0]["form"]["price"]["rates"][0]["amount"] = json!(0.02);
            v2["models"][0]["exact_tariff"] = serde_json::to_value(tariff).unwrap();
            confirmed_create(&read(&v2)).unwrap().pricing_revision.as_bytes().to_vec()
        };
        assert_eq!(
            digest_input(first, second, "Original display"),
            digest_input(second, first, "Changed display"),
        );
        assert!(confirmed_create(&read(&document(1))).is_none());
    }

    #[test]
    fn invalid_tariff_is_dropped_without_changing_the_model_estimate() {
        let old = read(&document(1));
        let absent_wire_tariff = verified_openrouter_tariff(br#"{"endpoints":[{"pricing":[
            {"billable":"output_image","unit":"megapixel","cost_usd":0.01}
        ]}]}"#, 0);
        assert!(absent_wire_tariff.is_none());

        for tariff in [
            json!({"provider":"openrouter","model":"other","usd_per_output":"0.01"}),
            json!({"provider":"fal","model":"fixture/paint","usd_per_output":"0.01"}),
            json!({"provider":"openrouter","model":"fixture/paint","usd_per_output":"-0.01"}),
            json!({"provider":"openrouter","model":"fixture/paint","usd_per_output":"1e30"}),
        ] {
            let mut v2 = document(2);
            v2["models"][0]["exact_tariff"] = tariff;
            let catalog = read(&v2);
            assert!(catalog.model(FAMILY).unwrap().snapshot.exact_tariff.is_none());
            assert_eq!(approximate(&catalog), approximate(&old));
        }
    }
}

async fn catalog_json(http: &Http, provider: Provider, url: &str, key: Option<&str>) -> Result<Value, CloudError> {
    catalog_document(http, provider, url, key, |_| ()).await.map(|(body, ())| body)
}

async fn catalog_document<T>(
    http: &Http, provider: Provider, url: &str, key: Option<&str>,
    inspect: impl FnOnce(&[u8]) -> T,
) -> Result<(Value, T), CloudError> {
    let mut backoff = Duration::from_secs(1);
    loop {
        let mut request = http.client.get(url).timeout(Duration::from_secs(90));
        if let Some(key) = key {
            request = request.header(reqwest::header::AUTHORIZATION, format!("Key {key}"));
        }
        let error = match bounded_json_bytes(request, MAX_CATALOG_JSON_BYTES).await {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(body) => return Ok((body, inspect(&bytes))),
                Err(_) => SubmitError::Malformed,
            },
            Err(error) => error,
        };
        let Some(delay) = error.retry_delay(backoff)
            .filter(|delay| backoff <= Duration::from_secs(4) && *delay <= Duration::from_secs(30))
        else {
            return Err(error.into_cloud_error(provider));
        };
        tokio::time::sleep(delay).await;
        backoff *= 2;
    }
}

async fn runware_catalogue(http: &Http) -> Result<Vec<ModelEntry>, CloudError> {
    let provider = Provider::Runware;
    let body = catalog_json(http, provider, "https://runware.ai/docs/models/index.json", None).await?;
    let list = body.as_array().ok_or(CloudError::ProviderFailed(provider, "invalid catalogue"))?;
    let mut entries = Vec::new();
    for item in list {
        let Some(id) = item["air"].as_str().filter(|id| !id.is_empty()) else { continue };
        let name = item["name"].as_str().unwrap_or_default();
        let slug = item["id"].as_str().unwrap_or_default();
        let capabilities: Vec<_> = item["capabilities"].as_array().into_iter().flatten()
            .filter_map(Value::as_str).map(str::to_owned).collect();
        let tasks = runware::tasks_of(&capabilities, slug, name);
        if tasks.is_empty() || item["status"].as_str().is_some_and(|status| status != "live") {
            continue;
        }
        entries.push(ModelEntry {
            provider, id: id.into(), name: name.into(), tasks, status: "live".into(),
            source: json!({ "schema": item["schema"], "capabilities": capabilities }),
            description: String::new(), created: None, price: None, rates: Vec::new(), thumbnail: None,
        });
    }
    Ok(entries)
}

async fn image_catalogue(http: &Http, provider: Provider) -> Result<Vec<ModelEntry>, CloudError> {
    let pages: &[(&str, &str)] = match provider {
        Provider::Openrouter => &[("", "https://openrouter.ai/api/v1/images/models")],
        Provider::Fal => &[
            ("text-to-image", "https://api.fal.ai/v1/models?limit=12&status=active&category=text-to-image"),
            ("image-to-image", "https://api.fal.ai/v1/models?limit=12&status=active&category=image-to-image"),
        ],
        _ => return Err(CloudError::Invalid),
    };
    let mut entries: Vec<ModelEntry> = Vec::new();
    for (category, address) in pages {
        let base = secure_url(address).ok_or(CloudError::Invalid)?;
        let mut url = base.clone();
        let mut seen_cursors = HashSet::new();
        loop {
            let page = catalog_json(http, provider, url.as_str(), None).await?;
            let list = if provider == Provider::Openrouter { "data" } else { "models" };
            for item in page[list].as_array().ok_or(CloudError::ProviderFailed(provider, "invalid catalogue"))? {
                let meta = if provider == Provider::Openrouter { item } else { &item["metadata"] };
                let id_key = if provider == Provider::Openrouter { "id" } else { "endpoint_id" };
                let name_key = if provider == Provider::Openrouter { "name" } else { "display_name" };
                let id = item[id_key].as_str().ok_or(CloudError::Invalid)?;
                let name = meta[name_key].as_str().unwrap_or(id);
                let (tasks, source) = if provider == Provider::Openrouter {
                    let mut tasks = vec![Task::Image];
                    if item.pointer("/supported_parameters/input_references/max").and_then(Value::as_u64).is_some_and(|max| max > 0) {
                        tasks.push(Task::ImageEdit);
                    }
                    (tasks, json!({ "kind": "image", "parameters": item["supported_parameters"] }))
                } else {
                    if meta["kind"].as_str().is_some_and(|kind| kind != "inference")
                        || meta["category"].as_str().is_some_and(|reported| reported != *category)
                    {
                        continue;
                    }
                    (fal::tasks_of(category, id, name), Value::Null)
                };
                if entries.iter().any(|entry| entry.id == id) {
                    continue;
                }
                entries.push(ModelEntry {
                    provider, id: id.into(), name: name.into(), tasks, source,
                    description: meta["description"].as_str().map(|text| text.chars().take(300).collect()).unwrap_or_default(),
                    status: if meta["status"] == "deprecated" { "deprecated" } else { "live" }.into(),
                    created: None, price: None, rates: Vec::new(), thumbnail: None,
                });
            }
            if provider == Provider::Openrouter || page["has_more"] == false {
                break;
            }
            let Some(cursor) = page["next_cursor"].as_str().filter(|cursor| !cursor.is_empty()) else {
                if page["has_more"] == true {
                    return Err(CloudError::ProviderFailed(provider, "incomplete catalogue pagination"));
                }
                break;
            };
            if !seen_cursors.insert(cursor.to_owned()) {
                return Err(CloudError::ProviderFailed(provider, "repeated catalogue cursor"));
            }
            url = base.clone();
            url.query_pairs_mut().append_pair("cursor", cursor);
        }
    }
    Ok(entries)
}

async fn openrouter_prices(http: &Http, id: &str) -> Result<(PriceRule, bool, Option<ExactTariff>), CloudError> {
    let provider = Provider::Openrouter;
    let url = format!("https://openrouter.ai/api/v1/images/models/{id}/endpoints");
    let (body, tariff) = catalog_document(http, provider, &url, None, |bytes| {
        verified_openrouter_tariff(bytes, 0)
    }).await?;
    let exact_tariff = tariff.map(|rate| ExactTariff::new(
        provider, id, rate.usd_per_output, rate.usd_per_input,
    ));
    let endpoints = body["endpoints"].as_array().ok_or(CloudError::ProviderFailed(provider, "invalid endpoint pricing"))?;
    let mut rules = endpoints.iter().map(|endpoint| {
        let mut rule = PriceRule::default();
        for row in endpoint["pricing"].as_array().into_iter().flatten() {
            let unit = match (row["billable"].as_str(), row["unit"].as_str()) {
                (Some("output_image"), Some("image")) => Some("output"),
                (Some("output_image"), Some("megapixel")) => Some("megapixel"),
                (Some("input_image" | "input_reference"), Some("image")) => Some("image_input"),
                _ => None,
            };
            match (unit, row["cost_usd"].as_f64().filter(|amount| amount.is_finite() && *amount >= 0.0)) {
                (Some(unit), Some(amount)) => rule.rates.push(Rate {
                    amount, unit: unit.into(), label: row["variant"].as_str().map(str::to_owned),
                }),
                _ => rule.note = Some("The endpoint has charges that cannot be quoted in advance.".into()),
            }
        }
        rule
    });
    let mut listed = rules.next().unwrap_or_default();
    let uniform = !listed.rates.is_empty() && listed.note.is_none() && rules.all(|rule| rule == listed);
    if !uniform {
        listed.note = Some("The price depends on which endpoint serves the request.".into());
    }
    Ok((listed, uniform, exact_tariff))
}

async fn fal_prices(http: &Http, key: &str, id: &str) -> Result<(PriceRule, Option<ExactTariff>), CloudError> {
    const UNKNOWN: &str = "The provider did not establish a price and billing unit.";
    let url = format!("https://api.fal.ai/v1/models/pricing?endpoint_id={id}");
    let (body, tariff) = catalog_document(http, Provider::Fal, &url, Some(key), verified_fal_tariff).await?;
    let exact_tariff = tariff.map(|rate| ExactTariff::new(
        Provider::Fal, id, rate.usd_per_output, None,
    ));
    let mut rule = PriceRule::default();
    let Some(prices) = body["prices"].as_array() else {
        rule.note = Some(UNKNOWN.into());
        return Ok((rule, exact_tariff));
    };
    for raw in prices {
        let units = raw["unit"].as_str().and_then(|label| fal_billing_unit(label).map(|unit| (unit, label)));
        let amount = raw["unit_price"].as_f64().filter(|amount| amount.is_finite() && *amount >= 0.0);
        match (units, amount) {
            (Some((unit, label)), Some(amount)) => rule.rates.push(Rate {
                amount, unit: unit.into(), label: Some(label.into()),
            }),
            _ => rule.note = Some(UNKNOWN.into()),
        }
    }
    Ok((rule, exact_tariff))
}

fn fal_billing_unit(label: &str) -> Option<&'static str> {
    match label {
        "image" | "images" | "request" | "generation" => Some("output"),
        "megapixel" | "megapixels" => Some("megapixel"),
        _ => None,
    }
}

/// A single fal tariff with a confirmed per-output unit and an unrounded USD rate.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct FalTariff {
    pub(crate) usd_per_output: String,
}

/// Reads the pricing endpoint's original JSON bytes before any numeric conversion.
/// Multiple rows are ambiguous even if their values currently agree.
pub(crate) fn verified_fal_tariff(bytes: &[u8]) -> Option<FalTariff> {
    #[derive(Deserialize)]
    struct Pricing<'a> {
        #[serde(borrow)]
        prices: Vec<Row<'a>>,
    }

    #[derive(Deserialize)]
    struct Row<'a> {
        #[serde(borrow)]
        unit_price: &'a RawValue,
        unit: String,
        currency: Option<String>,
    }

    let pricing: Pricing<'_> = serde_json::from_slice(bytes).ok()?;
    let [row] = pricing.prices.as_slice() else {
        return None;
    };
    if fal_billing_unit(&row.unit) != Some("output")
        || row.currency.as_deref().is_some_and(|currency| currency != "USD")
    {
        return None;
    }

    let (usd_per_output, _) = raw_decimal_rate(row.unit_price)?;
    Some(FalTariff { usd_per_output })
}

fn raw_decimal_rate(raw: &RawValue) -> Option<(String, crate::spend::Decimal)> {
    let raw = raw.get();
    let lexeme = if raw.starts_with('"') {
        serde_json::from_str(raw).ok()?
    } else {
        raw.to_owned()
    };
    let decimal = crate::spend::Decimal::parse(&lexeme)?;
    Some((lexeme, decimal))
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct OpenrouterTariff {
    pub(crate) usd_per_output: String,
    pub(crate) usd_per_input: Option<String>,
}

/// Accepts only unqualified, per-image pricing. Treats every listed endpoint as
/// eligible because there is no verified routing filter for this response.
pub(crate) fn verified_openrouter_tariff(
    bytes: &[u8], billable_inputs: u64,
) -> Option<OpenrouterTariff> {
    #[derive(Deserialize)]
    struct Pricing<'a> {
        #[serde(borrow)]
        endpoints: Vec<Endpoint<'a>>,
        currency: Option<String>,
    }

    #[derive(Deserialize)]
    struct Endpoint<'a> {
        #[serde(borrow)]
        pricing: Vec<Row<'a>>,
        currency: Option<String>,
    }

    #[derive(Deserialize)]
    struct Row<'a> {
        #[serde(borrow)]
        cost_usd: &'a RawValue,
        billable: String,
        unit: String,
        variant: Option<String>,
        currency: Option<String>,
    }

    let usd = |currency: Option<&str>| currency.is_none_or(|currency| currency == "USD");
    let response: Pricing<'_> = serde_json::from_slice(bytes).ok()?;
    if !usd(response.currency.as_deref()) {
        return None;
    }

    let mut schedules = response.endpoints.into_iter().map(|endpoint| {
        if !usd(endpoint.currency.as_deref()) {
            return None;
        }
        let mut output = None;
        let mut input = None;
        for row in endpoint.pricing {
            if row.unit != "image" || row.variant.is_some() || !usd(row.currency.as_deref()) {
                return None;
            }
            let rate = raw_decimal_rate(row.cost_usd)?;
            let target = match row.billable.as_str() {
                "output_image" => &mut output,
                "input_image" | "input_reference" => &mut input,
                _ => return None,
            };
            if target.replace(rate).is_some() {
                return None;
            }
        }
        if billable_inputs > 0 && input.is_none() {
            return None;
        }
        Some((output?, input))
    });
    let (mut output, mut input) = schedules.next()??;
    for schedule in schedules {
        let (other_output, other_input) = schedule?;
        if output.1 != other_output.1
            || input.as_ref().map(|rate| rate.1) != other_input.as_ref().map(|rate| rate.1)
        {
            return None;
        }
        // Choose a stable original spelling when equal routes use different lexemes.
        output.0 = output.0.min(other_output.0);
        if let (Some(input), Some(other_input)) = (&mut input, other_input) {
            if other_input.0 < input.0 {
                input.0 = other_input.0;
            }
        }
    }
    Some(OpenrouterTariff {
        usd_per_output: output.0,
        usd_per_input: input.map(|rate| rate.0),
    })
}

#[cfg(test)]
mod openrouter_tariff_tests {
    use super::verified_openrouter_tariff;
    use crate::spend::quote_microusd;

    #[test]
    fn accepts_uniform_rates_independent_of_order_and_numeric_spelling() {
        let body = br#"{"endpoints":[
            {"pricing":[
                {"billable":"output_image","unit":"image","cost_usd":0.0001231},
                {"billable":"input_reference","unit":"image","cost_usd":"0.0000002"}
            ]},
            {"currency":"USD","pricing":[
                {"billable":"input_image","unit":"image","cost_usd":2e-7},
                {"billable":"output_image","unit":"image","cost_usd":"0.00012310"}
            ]}
        ]}"#;
        let tariff = verified_openrouter_tariff(body, 2).unwrap();
        assert_eq!(tariff.usd_per_output, "0.0001231");
        assert_eq!(quote_microusd([
            (tariff.usd_per_output.as_str(), 1),
            (tariff.usd_per_input.as_deref().unwrap(), 2),
        ]), Ok(Some(124)));
    }

    #[test]
    fn rejects_missing_unknown_and_ambiguous_rates() {
        let exact_output = r#"{"billable":"output_image","unit":"image","cost_usd":0.01}"#;
        for other in [
            r#"{"billable":"output_image","unit":"image","cost_usd":0.03}"#,
            r#"{"billable":"output_image","unit":"image","cost_usd":0.01,"variant":"1024x1024"}"#,
            r#"{"billable":"output_image","unit":"megapixel","cost_usd":0.01}"#,
            r#"{"billable":"request_fee","unit":"image","cost_usd":0.01}"#,
            r#"{"billable":"output_image","unit":"image","cost_usd":0.01,"currency":"EUR"}"#,
            r#"{"billable":"output_image","unit":"image"}"#,
            r#"{"billable":"input_reference","unit":"image","cost_usd":0.01}"#,
            r#"{"billable":"output_image","unit":"image","cost_usd":null}"#,
        ] {
            let body = format!(
                r#"{{"endpoints":[{{"pricing":[{exact_output}]}},{{"pricing":[{other}]}}]}}"#
            );
            assert_eq!(verified_openrouter_tariff(body.as_bytes(), 0), None, "{other}");
        }

        let body = format!(r#"{{"endpoints":[{{"pricing":[{exact_output}]}}]}}"#);
        assert!(verified_openrouter_tariff(body.as_bytes(), 0).is_some());
        assert_eq!(verified_openrouter_tariff(body.as_bytes(), 1), None);
        let body = format!(r#"{{"endpoints":[{{"pricing":[{exact_output},{exact_output}]}}]}}"#);
        assert_eq!(verified_openrouter_tariff(body.as_bytes(), 0), None);
        assert_eq!(verified_openrouter_tariff(br#"{"endpoints":[]}"#, 0), None);
    }
}

#[cfg(test)]
mod fal_tariff_tests {
    use super::verified_fal_tariff;
    use crate::spend::quote_microusd;

    #[test]
    fn keeps_the_same_exact_quote_for_number_and_string_prices() {
        for bytes in [
            br#"{"prices":[{"unit_price":0.0001231,"unit":"image"}]}"#.as_slice(),
            br#"{"prices":[{"unit_price":"0.0001231","unit":"image","currency":"USD"}]}"#,
        ] {
            let tariff = verified_fal_tariff(bytes).unwrap();
            assert_eq!(tariff.usd_per_output, "0.0001231");
            assert_eq!(quote_microusd([(tariff.usd_per_output.as_str(), 1)]), Ok(Some(124)));
        }
    }

    #[test]
    fn refuses_ambiguous_or_unverified_tariffs() {
        for bytes in [
            br#"{"prices":[]}"#.as_slice(),
            br#"{"prices":[{"unit_price":0.03,"unit":"image"},{"unit_price":0.03,"unit":"image"}]}"#,
            br#"{"prices":[{"unit_price":0.03,"unit":"image"},{"unit_price":0.06,"unit":"image"}]}"#,
            br#"{"prices":[{"unit_price":0.03,"unit":"megapixel"}]}"#,
            br#"{"prices":[{"unit_price":0.03,"unit":"unknown"}]}"#,
            br#"{"prices":[{"unit_price":0.03,"unit":"image","currency":"EUR"}]}"#,
            br#"{"prices":[{"unit_price":-0.03,"unit":"image"}]}"#,
            br#"{"prices":[{"unit_price":null,"unit":"image"}]}"#,
            br#"{"prices":[{"unit_price":0.03,"unit":"image","unit_price":0.03}]}"#,
        ] {
            assert_eq!(verified_fal_tariff(bytes), None, "{bytes:?}");
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct RunwareTariff {
    pub(crate) usd_per_output: String,
    pub(crate) usd_per_input: Option<String>,
}

/// Reads the original Runware schema. Exact billing currently covers only
/// unqualified output and input image rates with known integer quantities.
pub(crate) fn verified_runware_tariff(
    bytes: &[u8], billable_inputs: u64,
) -> Option<RunwareTariff> {
    #[derive(Deserialize)]
    struct Schema<'a> {
        #[serde(borrow)]
        info: Info<'a>,
        currency: Option<String>,
    }

    #[derive(Deserialize)]
    struct Info<'a> {
        #[serde(borrow, rename = "x-pricing")]
        pricing: Pricing<'a>,
        currency: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Pricing<'a> {
        #[serde(borrow)]
        rates: Vec<Row<'a>>,
        overview: Option<String>,
        currency: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Row<'a> {
        #[serde(borrow)]
        amount: &'a RawValue,
        unit: String,
        label: Option<String>,
        currency: Option<String>,
    }

    let usd = |currency: Option<&str>| currency.is_none_or(|currency| currency == "USD");
    let schema: Schema<'_> = serde_json::from_slice(bytes).ok()?;
    let info = schema.info;
    let pricing = info.pricing;
    if !usd(schema.currency.as_deref()) || !usd(info.currency.as_deref())
        || !usd(pricing.currency.as_deref())
        || pricing.overview.as_deref().is_some_and(|note| !note.trim().is_empty())
    {
        return None;
    }

    let mut output = None;
    let mut input = None;
    for row in pricing.rates {
        if !usd(row.currency.as_deref())
            || row.label.as_deref().is_some_and(|label| !label.trim().is_empty())
        {
            return None;
        }
        let (lexeme, _) = raw_decimal_rate(row.amount)?;
        let target = match row.unit.as_str() {
            "output" => &mut output,
            "inputImage" => &mut input,
            _ => return None,
        };
        if target.replace(lexeme).is_some() {
            return None;
        }
    }
    if billable_inputs > 0 && input.is_none() {
        return None;
    }
    Some(RunwareTariff { usd_per_output: output?, usd_per_input: input })
}

#[cfg(test)]
mod runware_tariff_tests {
    use super::verified_runware_tariff;
    use crate::spend::quote_microusd;

    #[test]
    fn preserves_decimal_rates_and_requires_a_rate_for_billable_inputs() {
        for output in ["0.0001231", "\"0.0001231\""] {
            let body = format!(r#"{{"info":{{"description":"Runware fixture","x-pricing":{{"rates":[
                {{"amount":{output},"unit":"output"}},
                {{"amount":"5e-7","unit":"inputImage","currency":"USD"}}
            ]}}}}}}"#);
            let tariff = verified_runware_tariff(body.as_bytes(), 2).unwrap();
            assert_eq!(tariff.usd_per_output, "0.0001231");
            assert_eq!(quote_microusd([
                (tariff.usd_per_output.as_str(), 1),
                (tariff.usd_per_input.as_deref().unwrap(), 2),
            ]), Ok(Some(125)));
        }

        let output_only = br#"{"info":{"x-pricing":{"rates":[{"amount":0.02,"unit":"output"}]}}}"#;
        assert!(verified_runware_tariff(output_only, 0).is_some());
        assert_eq!(verified_runware_tariff(output_only, 1), None);
    }

    #[test]
    fn rejects_partial_or_conditional_prices() {
        let output = r#"{"amount":0.02,"unit":"output"}"#;
        for row in [
            r#"{"unit":"inputImage"}"#,
            r#"{"amount":null,"unit":"inputImage"}"#,
            r#"{"amount":-0.02,"unit":"inputImage"}"#,
            r#"{"amount":0.02,"unit":"output"}"#,
            r#"{"amount":0.02,"unit":"outputMegapixel"}"#,
            r#"{"amount":0.02,"unit":"inputMegapixel"}"#,
            r#"{"amount":0.02,"unit":"points"}"#,
            r#"{"amount":0.02,"unit":"inputImage","label":"premium"}"#,
            r#"{"amount":0.02,"unit":"inputImage","currency":"EUR"}"#,
            r#"{"amount":0.02,"unit":"inputImage","surcharge":true}"#,
        ] {
            let body = format!(r#"{{"info":{{"x-pricing":{{"rates":[{output},{row}]}}}}}}"#);
            assert_eq!(verified_runware_tariff(body.as_bytes(), 0), None, "{row}");
        }
        for body in [
            br#"{"info":{"x-pricing":{"rates":[{"amount":0.01,"unit":"inputImage"}]}}}"#.as_slice(),
            br#"{"info":{"x-pricing":{"currency":"EUR","rates":[{"amount":0.02,"unit":"output"}]}}}"#,
            br#"{"info":{"x-pricing":{"overview":"Extra fees may apply","rates":[{"amount":0.02,"unit":"output"}]}}}"#,
        ] {
            assert_eq!(verified_runware_tariff(body, 0), None);
        }
    }
}

fn runware_prices_complete(schema: &Value, price: &PriceRule) -> bool {
    // A normalized rate cannot distinguish input from output area.
    let pricing = &schema["info"]["x-pricing"];
    pricing.get("overview").is_none_or(|overview| overview.is_null() || overview.is_string())
        && pricing["rates"].as_array().is_some_and(|rows| {
            !rows.is_empty() && rows.len() == price.rates.len() && rows.iter().all(|row| {
                row["amount"].as_f64().is_some_and(|amount| amount.is_finite() && amount >= 0.0)
                    && matches!(row["unit"].as_str(), Some("output" | "inputImage" | "outputMegapixel"))
                    && row.get("label").is_none_or(|label| label.is_null() || label.is_string())
            })
        })
}

fn display_text(value: &str) -> String {
    value.split_inclusive(char::is_whitespace).filter(|part| !contains_url(part)).collect()
}

fn contains_url(value: &str) -> bool {
    value.contains("://") || value.starts_with("data:")
}

fn public_field(field: &Field) -> Option<Field> {
    let leaf = field.key.rsplit('.').next()?.to_ascii_lowercase().replace(['_', '-'], "");
    if matches!(leaf.as_str(), "authorization" | "apikey" | "key" | "token" | "accesstoken" | "password" | "headers" | "webhookurl" | "uploadendpoint")
        || contains_url(&field.key)
    {
        return None;
    }
    let mut field = field.clone();
    field.label = display_text(&field.label);
    field.description = field.description.as_deref().map(display_text);
    field.default = field.default.filter(is_public_value);
    if let FieldKind::Select { options } | FieldKind::Size { options, .. } = &mut field.kind {
        options.retain(|choice| is_public_value(&choice.value));
        for choice in options {
            choice.label = display_text(&choice.label);
        }
    }
    Some(field)
}

fn is_public_value(value: &Value) -> bool {
    match value {
        Value::String(text) => !contains_url(text),
        Value::Array(items) => items.iter().all(is_public_value),
        Value::Object(map) => map.iter().all(|(key, value)| {
            matches!(key.as_str(), "width" | "height") && value.is_number()
        }),
        _ => true,
    }
}

fn public_price(price: &PriceRule) -> PriceRule {
    let mut price = price.clone();
    price.note = price.note.as_deref().map(display_text);
    for rate in &mut price.rates {
        rate.label = rate.label.as_deref().map(display_text);
        rate.unit = display_text(&rate.unit);
    }
    price
}

const MAX_SCHEMA_WORK: usize = 8 * 1024 * 1024;

struct ProjectionBudget(usize);

impl ProjectionBudget {
    fn charge(&mut self, weight: usize) -> Result<(), CloudError> {
        self.0 = self.0.checked_sub(weight).ok_or(CloudError::SchemaTooComplex)?;
        Ok(())
    }

    fn charge_tree(&mut self, value: &Value) -> Result<(), CloudError> {
        self.charge(value_weight(value))?;
        match value {
            Value::Object(entries) => entries.values().try_for_each(|child| self.charge_tree(child)),
            Value::Array(items) => items.iter().try_for_each(|child| self.charge_tree(child)),
            _ => Ok(()),
        }
    }

    fn copy(&mut self, value: &Value) -> Result<Value, CloudError> {
        self.charge_tree(value)?;
        Ok(value.clone())
    }
}

fn value_weight(value: &Value) -> usize {
    // Charge for each value and collection entry as well as the bytes of strings and keys.
    32 + match value {
        Value::Object(entries) => entries.keys().map(|key| 32 + key.len()).sum(),
        Value::Array(items) => items.len() * 32,
        Value::String(text) => text.len(),
        _ => 0,
    }
}

fn validate_schema_graph(root: &Value) -> Result<(), CloudError> {
    fn visit(
        root: &Value, node: &Value, active: &mut HashSet<*const Value>,
        complete: &mut HashMap<*const Value, (usize, usize)>, depth: usize, budget: &mut ProjectionBudget,
    ) -> Result<usize, CloudError> {
        const MAX_DEPTH: usize = 128;
        let id = std::ptr::from_ref(node);
        if depth > MAX_DEPTH || active.contains(&id) {
            return Err(CloudError::Invalid);
        }
        if let Some(&(weight, height)) = complete.get(&id) {
            if depth + height > MAX_DEPTH {
                return Err(CloudError::Invalid);
            }
            // Validators can follow a shared reference independently for each occurrence.
            budget.charge(weight)?;
            return Ok(height);
        }
        active.insert(id);
        let start = budget.0;
        budget.charge(value_weight(node))?;
        let mut height = 0;
        let mut visit_child = |child| -> Result<(), CloudError> {
            height = height.max(1 + visit(root, child, active, complete, depth + 1, budget)?);
            Ok(())
        };
        match node {
            Value::Object(map) => {
                for (key, child) in map {
                    visit_child(child)?;
                    if matches!(key.as_str(), "$ref" | "$dynamicRef" | "$recursiveRef") {
                        let target = local_schema_ref(root, child).ok_or(CloudError::Invalid)?;
                        visit_child(target)?;
                    }
                }
            }
            Value::Array(items) => {
                for child in items {
                    visit_child(child)?;
                }
            }
            _ => (),
        }
        active.remove(&id);
        complete.insert(id, (start - budget.0, height));
        Ok(height)
    }
    visit(root, root, &mut HashSet::new(), &mut HashMap::new(), 0, &mut ProjectionBudget(MAX_SCHEMA_WORK))?;
    Ok(())
}

fn runware_size_constraints(task: &Value) -> Result<Vec<SizeConstraint>, CloudError> {
    let Some(constraints) = task.get("x-constraints") else { return Ok(Vec::new()) };
    let mut result = Vec::new();
    for constraint in constraints.as_array().ok_or(CloudError::Invalid)? {
        let parameters = constraint["parameters"].as_array().ok_or(CloudError::Invalid)?;
        if !parameters.iter().any(|value| matches!(value.as_str(), Some("width" | "height"))) {
            continue;
        }
        let height_first = match parameters.as_slice() {
            [first, second] if first == "width" && second == "height" => false,
            [first, second] if first == "height" && second == "width" => true,
            _ => return Err(CloudError::Invalid),
        };
        let operation = match constraint["operation"].as_str() {
            Some("area") => SizeOperation::Area,
            Some("ratio" | "aspectRatio") => SizeOperation::Ratio { height_first },
            _ => return Err(CloudError::Invalid),
        };
        let bound = |key| {
            constraint.get(key).map(|bound| {
                bound.as_f64().filter(|value| value.is_finite() && *value >= 0.0).ok_or(CloudError::Invalid)
            }).transpose()
        };
        let minimum = bound("minimum")?;
        let maximum = bound("maximum")?;
        if minimum.zip(maximum).is_some_and(|(min, max)| min > max) {
            return Err(CloudError::Invalid);
        }
        result.push(SizeConstraint { operation, minimum, maximum });
    }
    Ok(result)
}

fn fal_input(document: &Value) -> Option<&Value> {
    document["paths"].as_object()?.iter()
        .filter(|(path, _)| !path.contains("/requests/"))
        .find_map(|(_, item)| item.pointer("/post/requestBody/content/application~1json/schema"))
        .map(|schema| resolve(document, schema))
        .or_else(|| document.pointer("/components/schemas")?.as_object()?.iter()
            .find(|(name, _)| name.ends_with("Input")).map(|(_, schema)| schema))
}

fn fal_size_object<'a>(document: &'a Value, size: &'a Value) -> Option<&'a Value> {
    let size = resolve(document, size);
    std::iter::once(size)
        .chain(["oneOf", "anyOf"].into_iter().flat_map(|key| size[key].as_array().into_iter().flatten()))
        .map(|node| resolve(document, node))
        .find(|node| node.pointer("/properties/width").is_some() && node.pointer("/properties/height").is_some())
}

fn add_fal_size(document: &Value, input: &Value, form: &mut ModelForm) {
    if let Some(object) = input.pointer("/properties/image_size").and_then(|size| fal_size_object(document, size)) {
        let fields = fields_of_object(document, object, "image_size", &Skip { keys: &[] }, false, None);
        form.fields.extend(fields.into_iter().filter_map(|mut field| {
            if !matches!(field.key.as_str(), "image_size.width" | "image_size.height") {
                return None;
            }
            // The whole image_size schema validates pairs across all branches.
            field.kind = FieldKind::Integer { min: None, max: None };
            Some(field)
        }));
    }
}

fn size_validator(root: &Value, mut schema: Value) -> Result<jsonschema::Validator, CloudError> {
    if let Some(object) = schema.as_object_mut() {
        for key in ["components", "$defs", "definitions"] {
            if let Some(value) = root.get(key) {
                object.entry(key).or_insert_with(|| value.clone());
            }
        }
    }
    jsonschema::validator_for(&schema).map_err(|_| CloudError::Invalid)
}

fn dimension_key(key: &str) -> bool {
    matches!(key, "width" | "height")
}

fn output_count_key(key: &str) -> bool {
    role_of(key, None) == Some(Role::Count)
}

fn single_output_counts(
    root: &Value, task: &Value, budget: &mut ProjectionBudget,
) -> Result<Option<Map<String, Value>>, CloudError> {
    if nested_output_count(root, task, budget)? {
        return Ok(None);
    }
    let mut projection = TaskProjection::new(root, output_count_key, budget);
    let values: Map<_, _> = projection.property_names(task)?.into_iter()
        .map(|key| (key.to_owned(), json!(1))).collect();
    if values.is_empty() {
        return Ok(Some(values));
    }
    let schema = projection.project(task)?;
    if schema.get("allOf").is_none() {
        return Ok(Some(values));
    }
    let value = Value::Object(values);
    let valid = size_validator(root, schema)?.is_valid(&value);
    Ok(match value {
        Value::Object(values) if valid => Some(values),
        _ => None,
    })
}

fn nested_output_count(root: &Value, task: &Value, budget: &mut ProjectionBudget) -> Result<bool, CloudError> {
    let mut pending = vec![(task, false)];
    let mut visited = HashSet::new();
    while let Some((node, nested)) = pending.pop() {
        budget.charge(1)?;
        if !visited.insert((std::ptr::from_ref(node), nested)) {
            continue;
        }
        if let Some(reference) = node.get("$ref") {
            budget.charge(value_weight(reference))?;
            pending.push((local_schema_ref(root, reference).ok_or(CloudError::Invalid)?, nested));
        }
        for key in ["properties", "patternProperties"] {
            if let Some(properties) = node.get(key).and_then(Value::as_object) {
                budget.charge(properties.len())?;
                if key == "properties" && nested && properties.keys().any(|key| output_count_key(key)) {
                    return Ok(true);
                }
                pending.extend(properties.values().map(|child| (child, true)));
            }
        }
        for key in ["allOf", "anyOf", "oneOf", "prefixItems"] {
            if let Some(children) = node.get(key).and_then(Value::as_array) {
                budget.charge(children.len())?;
                pending.extend(children.iter().map(|child| (child, nested || key == "prefixItems")));
            }
        }
        for key in ["if", "then", "else", "not", "items", "contains", "additionalProperties", "unevaluatedProperties"] {
            let child_is_nested = nested || !matches!(key, "if" | "then" | "else" | "not");
            pending.extend(node.get(key).map(|child| (child, child_is_nested)));
        }
    }
    Ok(false)
}

fn restricted_to_size_pairs(node: &Value) -> bool {
    ["width", "height"].into_iter().all(|key| node["properties"][key]["const"].is_u64())
        || node["allOf"].as_array().is_some_and(|nodes| nodes.iter().any(restricted_to_size_pairs))
        || ["anyOf", "oneOf"].into_iter().any(|key| node[key].as_array().is_some_and(|nodes| {
            !nodes.is_empty() && nodes.iter().all(restricted_to_size_pairs)
        }))
}

fn remove_conditional_presets(node: &mut Value) {
    let Some(schema) = node.as_object_mut() else { return };
    // A pair inside a predicate or its conditional arm is not an enumerated size.
    for key in ["not", "if", "then", "else"] {
        schema.remove(key);
    }
    for key in ["allOf", "anyOf", "oneOf"] {
        if let Some(children) = schema.get_mut(key).and_then(Value::as_array_mut) {
            for child in children {
                remove_conditional_presets(child);
            }
        }
    }
}

fn local_schema_ref<'a>(root: &'a Value, reference: &Value) -> Option<&'a Value> {
    root.pointer(reference.as_str()?.strip_prefix('#')?)
}

struct TaskProjection<'a, 'budget> {
    root: &'a Value,
    include: fn(&str) -> bool,
    budget: &'budget mut ProjectionBudget,
    only: HashMap<*const Value, bool>,
    clauses: HashMap<*const Value, Arc<Vec<Value>>>,
}

impl<'a, 'budget> TaskProjection<'a, 'budget> {
    fn new(root: &'a Value, include: fn(&str) -> bool, budget: &'budget mut ProjectionBudget) -> Self {
        Self { root, include, budget, only: HashMap::new(), clauses: HashMap::new() }
    }

    fn reference(&mut self, reference: &Value) -> Result<&'a Value, CloudError> {
        self.budget.charge(value_weight(reference))?;
        local_schema_ref(self.root, reference).ok_or(CloudError::Invalid)
    }

    fn property_names(&mut self, task: &'a Value) -> Result<BTreeSet<&'a str>, CloudError> {
        let mut keys = BTreeSet::new();
        let mut visited = HashSet::new();
        let mut pending = vec![task];
        while let Some(node) = pending.pop() {
            self.budget.charge(1)?;
            if !visited.insert(std::ptr::from_ref(node)) {
                continue;
            }
            if let Some(properties) = node.get("properties") {
                self.budget.charge(value_weight(properties))?;
                if let Some(properties) = properties.as_object() {
                    keys.extend(properties.keys().map(String::as_str).filter(|key| (self.include)(key)));
                }
            }
            if let Some(reference) = node.get("$ref") {
                pending.push(self.reference(reference)?);
            }
            for key in ["allOf", "anyOf", "oneOf"] {
                if let Some(nodes) = node.get(key).and_then(Value::as_array) {
                    self.budget.charge(nodes.len())?;
                    pending.extend(nodes);
                }
            }
            for key in ["then", "else"] {
                pending.extend(node.get(key));
            }
        }
        Ok(keys)
    }

    fn only_alternatives(&mut self, nodes: &'a Value) -> Result<bool, CloudError> {
        let Some(nodes) = nodes.as_array() else { return Ok(false) };
        for node in nodes {
            if !self.only_task_keys(node)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn only_task_keys(&mut self, node: &'a Value) -> Result<bool, CloudError> {
        self.budget.charge(1)?;
        let id = std::ptr::from_ref(node);
        if let Some(&only) = self.only.get(&id) {
            return Ok(only);
        }
        self.budget.charge(value_weight(node))?;
        let mut only = node.is_boolean();
        if let Some(entries) = node.as_object() {
            only = true;
            for (key, value) in entries {
                only = match key.as_str() {
                    "properties" => {
                        self.budget.charge(value_weight(value))?;
                        value.as_object().is_some_and(|properties| properties.keys().all(|key| (self.include)(key)))
                    }
                    "required" => {
                        self.budget.charge_tree(value)?;
                        value.as_array().is_some_and(|keys| keys.iter().all(|key| key.as_str().is_some_and(self.include)))
                    }
                    "allOf" | "anyOf" | "oneOf" => self.only_alternatives(value)?,
                    "not" | "if" | "then" | "else" => self.only_task_keys(value)?,
                    "$ref" => {
                        let target = self.reference(value)?;
                        self.only_task_keys(target)?
                    }
                    "type" => value == "object",
                    "title" | "description" | "$comment" => true,
                    _ => false,
                };
                if !only {
                    break;
                }
            }
        }
        self.only.insert(id, only);
        Ok(only)
    }

    fn append_clauses(&mut self, output: &mut Vec<Value>, task: &'a Value) -> Result<(), CloudError> {
        let clauses = self.task_clauses(task)?;
        for clause in clauses.iter() {
            output.push(self.budget.copy(clause)?);
        }
        Ok(())
    }

    fn project(&mut self, task: &'a Value) -> Result<Value, CloudError> {
        let mut clauses = Vec::new();
        self.append_clauses(&mut clauses, task)?;
        let mut schema = json!({"type": "object"});
        if !clauses.is_empty() {
            schema["allOf"] = Value::Array(clauses);
        }
        Ok(schema)
    }

    fn task_clauses(&mut self, task: &'a Value) -> Result<Arc<Vec<Value>>, CloudError> {
        self.budget.charge(1)?;
        let id = std::ptr::from_ref(task);
        if let Some(clauses) = self.clauses.get(&id) {
            return Ok(Arc::clone(clauses));
        }
        let mut clauses = Vec::new();
        if self.only_task_keys(task)? {
            clauses.push(self.budget.copy(task)?);
        } else {
            if let Some(reference) = task.get("$ref") {
                let target = self.reference(reference)?;
                self.append_clauses(&mut clauses, target)?;
            }
            for child in task["allOf"].as_array().into_iter().flatten() {
                self.append_clauses(&mut clauses, child)?;
            }
            let mut properties = Map::new();
            if let Some(fields) = task.get("properties") {
                self.budget.charge(value_weight(fields))?;
                for (key, schema) in fields.as_object().into_iter().flatten() {
                    if (self.include)(key) {
                        properties.insert(key.clone(), self.budget.copy(schema)?);
                    }
                }
            }
            if !properties.is_empty() {
                clauses.push(Value::Object(Map::from_iter([("properties".into(), Value::Object(properties))])));
            }
            for key in ["not", "anyOf", "oneOf"] {
                let Some(clause) = task.get(key) else { continue };
                let only = if key == "not" {
                    self.only_task_keys(clause)?
                } else {
                    self.only_alternatives(clause)?
                };
                if only {
                    clauses.push(Value::Object(Map::from_iter([(key.into(), self.budget.copy(clause)?)])));
                } else if key != "not" {
                    if let Some(nodes) = clause.as_array() {
                        // Removing other fields can make exclusive branches overlap.
                        let mut alternatives = Vec::new();
                        for node in nodes {
                            let mut branch = Vec::new();
                            self.append_clauses(&mut branch, node)?;
                            self.budget.charge(128)?;
                            alternatives.push(if branch.is_empty() { Value::Bool(true) } else {
                                Value::Object(Map::from_iter([("allOf".into(), Value::Array(branch))]))
                            });
                        }
                        clauses.push(Value::Object(Map::from_iter([("anyOf".into(), Value::Array(alternatives))])));
                    }
                }
            }
            if let Some(predicate) = task.get("if") {
                if self.only_task_keys(predicate)? {
                    let mut conditional = Map::from_iter([("if".into(), self.budget.copy(predicate)?)]);
                    for key in ["then", "else"] {
                        if let Some(node) = task.get(key) {
                            if self.only_task_keys(node)? {
                                conditional.insert(key.into(), self.budget.copy(node)?);
                            }
                        }
                    }
                    clauses.push(Value::Object(conditional));
                }
            }
        }
        let clauses = Arc::new(clauses);
        self.clauses.insert(id, Arc::clone(&clauses));
        Ok(clauses)
    }
}

impl Model {
    pub(crate) fn provider(&self) -> Provider { self.form().provider }
    pub(crate) fn id(&self) -> &str { &self.form().id }
    pub(crate) fn form(&self) -> &ModelForm { &self.snapshot.form }
    pub(crate) fn schema(&self) -> Option<&Value> { self.snapshot.schema.as_ref() }

    fn family_id(&self) -> String { format!("cloud:{}:{}", self.provider().as_str(), self.id()) }

    fn supports(&self, operation: Operation) -> bool {
        self.family.as_ref().is_some_and(|family| match operation {
            Operation::Create => family.caps.create,
            Operation::Edit => family.caps.edit_by_words,
            Operation::Upscale => family.caps.upscale,
            _ => false,
        })
    }

    fn field(&self, binding: Binding) -> Option<&Field> {
        self.form().fields.iter().find(|field| self.binding(field) == Some(binding))
    }

    fn binding(&self, field: &Field) -> Option<Binding> {
        if self.provider() == Provider::Openrouter
            && !matches!(field.key.as_str(), "prompt" | "seed" | "n" | "input_references")
        {
            return None;
        }
        let binding = match (&field.kind, field.role) {
            (FieldKind::Text { .. } | FieldKind::Textarea { .. }, Some(Role::Prompt)) => Binding::Prompt,
            (FieldKind::Text { .. } | FieldKind::Textarea { .. }, Some(Role::NegativePrompt)) => Binding::Negative,
            (FieldKind::Integer { .. }, Some(Role::Seed)) => Binding::Seed,
            (FieldKind::Integer { .. } | FieldKind::Select { .. }, Some(Role::Count)) => Binding::Count,
            (FieldKind::Media { media: MediaKind::Image, max: 1.., at: None, .. }, Some(Role::Source)) => Binding::Source,
            (FieldKind::Media { media: MediaKind::Image, max: 1.., at: None, .. }, Some(Role::Reference)) => Binding::Reference,
            _ => match (self.provider(), field.key.as_str(), &field.kind) {
                (Provider::Runware, "steps", FieldKind::Integer { .. })
                | (Provider::Fal, "num_inference_steps", FieldKind::Integer { .. }) => Binding::Steps,
                (Provider::Runware, "CFGScale", FieldKind::Number { .. })
                | (Provider::Fal, "guidance_scale", FieldKind::Number { .. }) => Binding::Guidance,
                (Provider::Runware, "upscaleFactor", FieldKind::Integer { .. } | FieldKind::Number { .. })
                | (Provider::Fal, "scale" | "upscale_factor", FieldKind::Integer { .. } | FieldKind::Number { .. }) => Binding::Factor,
                _ => return None,
            },
        };
        Some(binding)
    }

    fn size_mapping(&self) -> Option<SizeMapping> {
        if let Some(size) = self.snapshot.fixed_size {
            return valid_dimensions(size).then_some(SizeMapping::Fixed(size));
        }
        let has = |name| self.form().fields.iter().any(|field| field.key == name && matches!(field.kind, FieldKind::Integer { .. }));
        if (self.provider() == Provider::Runware && has("width") && has("height"))
            || (self.provider() == Provider::Fal && has("image_size.width") && has("image_size.height"))
        {
            return Some(SizeMapping::Fields);
        }
        self.form().fields.iter().find_map(|field| {
            if !matches!((self.provider(), field.key.as_str()),
                (Provider::Openrouter | Provider::Runware, "size") | (Provider::Fal, "image_size")) {
                return None;
            }
            if self.provider() == Provider::Openrouter && field.role == Some(Role::Size)
                && matches!(field.kind, FieldKind::Text { .. })
            {
                return Some(SizeMapping::OpenrouterDimensions);
            }
            let options = match &field.kind {
                FieldKind::Select { options } | FieldKind::Size { options, .. } => options,
                _ => return None,
            };
            let dimensions: Vec<_> = options.iter().filter_map(|choice| {
                if self.provider() == Provider::Openrouter && !choice.value.is_string() {
                    return None;
                }
                let size = dimensions(&choice.value)?;
                Some((size, choice.value.clone()))
            }).collect();
            let default = field.default.as_ref().and_then(|default| {
                dimensions.iter().find(|(_, value)| value == default).map(|(size, _)| *size)
            }).or_else(|| dimensions.first().map(|(size, _)| *size))?;
            Some(SizeMapping::Choices { key: field.key.clone(), dimensions, default })
        })
    }

    fn size_fields<'a>(&self, mapping: &'a SizeMapping) -> [&'a str; 2] {
        match mapping {
            SizeMapping::Fixed(_) => ["", ""],
            SizeMapping::OpenrouterDimensions => ["size", ""],
            SizeMapping::Choices { key, .. } => [key, ""],
            SizeMapping::Fields if self.provider() == Provider::Runware => ["width", "height"],
            SizeMapping::Fields => ["image_size.width", "image_size.height"],
        }
    }

    fn size_satisfies(&self, mapping: &SizeMapping, key: &str) -> bool {
        if self.provider() == Provider::Runware && matches!(mapping, SizeMapping::Choices { .. }) && dimension_key(key) {
            return true;
        }
        self.size_fields(mapping).iter().any(|part| {
            !part.is_empty() && (*part == key || part.split_once('.').is_some_and(|(parent, _)| parent == key))
        })
    }

    fn within_size_limits(&self, width: u32, height: u32) -> bool {
        valid_dimensions([width, height]) && self.runware_limits.iter().all(|limit| {
            let actual = limit.operation.measure(width, height);
            limit.minimum.is_none_or(|min| actual >= min) && limit.maximum.is_none_or(|max| actual <= max)
        })
    }

    fn size_allowed(&self, size: [u32; 2]) -> bool {
        let [width, height] = size;
        if !self.within_size_limits(width, height) {
            return false;
        }
        let value = match &self.geometry {
            Some(SizeMapping::Fixed(fixed)) => return *fixed == size,
            Some(SizeMapping::OpenrouterDimensions) => return true,
            Some(SizeMapping::Fields) => json!({ "width": width, "height": height }),
            Some(SizeMapping::Choices { dimensions, .. }) => {
                let Some((_, value)) = dimensions.iter().find(|(choice, _)| *choice == size) else { return false };
                if self.provider() == Provider::Runware {
                    json!({ "width": width, "height": height })
                } else {
                    value.clone()
                }
            }
            None => return false,
        };
        self.size_validator.as_ref().is_none_or(|validator| validator.is_valid(&value))
    }

    fn default_size(&self, geometry: &SizeMapping, defaults_match: impl Fn([u32; 2]) -> bool) -> Option<[u32; 2]> {
        let allowed = |size| self.size_allowed(size) && defaults_match(size);
        match geometry {
            SizeMapping::Fixed(size) => allowed(*size).then_some(*size),
            SizeMapping::OpenrouterDimensions => Some([1024, 1024]),
            SizeMapping::Choices { dimensions, default, .. } => std::iter::once(*default)
                .chain(dimensions.iter().map(|(size, _)| *size)).find(|size| allowed(*size)),
            SizeMapping::Fields => {
                let preferred = |key: &str| self.form().fields.iter().find(|field| field.key == key).and_then(|field| {
                    u32::try_from(field.default.as_ref()?.as_u64()?).ok()
                }).unwrap_or(1024);
                let [width, height] = self.size_fields(geometry).map(preferred);
                if allowed([width, height]) {
                    return Some([width, height]);
                }
                let root = self.schema()?;
                let object = if self.provider() == Provider::Runware {
                    root.pointer("/components/schemas/RequestBody/items")?
                } else {
                    fal_size_object(root, fal_input(root)?.pointer("/properties/image_size")?)?
                };
                let allowed_sides = |axis: &str| {
                    let validator = object["properties"].get(axis)
                        .map(|schema| size_validator(root, schema.clone())).transpose().ok()?;
                    Some((1..=MAX_SIDE).filter(|side| {
                        validator.as_ref().is_none_or(|validator| validator.is_valid(&json!(side)))
                    }).collect::<Vec<_>>())
                };
                let widths = allowed_sides("width")?;
                let heights = allowed_sides("height")?;
                if self.provider() == Provider::Runware {
                    return self.runware_default_size(widths, &heights, [width, height], allowed);
                }
                let candidates = |mut sides: Vec<u32>, target: u32| {
                    let extremes = [*sides.first()?, *sides.last()?];
                    sides.sort_unstable_by_key(|side| (side.abs_diff(target), *side));
                    sides.truncate(16);
                    sides.extend(extremes);
                    Some(sides)
                };
                let widths = candidates(widths, width)?;
                let heights = candidates(heights, height)?;
                widths.iter().flat_map(|w| heights.iter().map(move |h| [*w, *h]))
                    .filter(|size| allowed(*size))
                    .min_by_key(|[w, h]| size_distance([*w, *h], [width, height]))
            }
        }
    }

    fn runware_default_size(
        &self, widths: Vec<u32>, heights: &[u32], preferred: [u32; 2],
        allowed: impl Fn([u32; 2]) -> bool,
    ) -> Option<[u32; 2]> {
        const MAX_CANDIDATES: usize = 16_384;
        let mut rows = Vec::new();
        let mut candidates = BinaryHeap::new();
        for width in widths {
            let mut heights = heights;
            // At a fixed width, each constraint cuts a prefix or suffix of the sorted heights.
            for limit in &self.runware_limits {
                let measure = |height| limit.operation.measure(width, height);
                let increasing = !matches!(limit.operation, SizeOperation::Ratio { height_first: false });
                let first = heights.partition_point(|&height| {
                    if increasing {
                        limit.minimum.is_some_and(|min| measure(height) < min)
                    } else {
                        limit.maximum.is_some_and(|max| measure(height) > max)
                    }
                });
                heights = &heights[first..];
                let end = heights.partition_point(|&height| {
                    if increasing {
                        limit.maximum.is_none_or(|max| measure(height) <= max)
                    } else {
                        limit.minimum.is_none_or(|min| measure(height) >= min)
                    }
                });
                heights = &heights[..end];
            }
            let mut row = nearest_heights(heights, preferred[1]);
            if let Some(height) = row.next() {
                let size = [width, height];
                candidates.push(Reverse((size_distance(size, preferred), size, rows.len())));
                rows.push(row);
            }
        }
        // Merge the nearest candidates from each row so one width cannot exhaust the search.
        for _ in 0..MAX_CANDIDATES {
            let Reverse((_, size, row)) = candidates.pop()?;
            if allowed(size) {
                return Some(size);
            }
            if let Some(height) = rows[row].next() {
                let size = [size[0], height];
                candidates.push(Reverse((size_distance(size, preferred), size, row)));
            }
        }
        None
    }

    fn make_family(&self, id: String) -> Option<Family> {
        let geometry = self.geometry.as_ref()?;
        self.output_counts.as_ref()?;
        self.field(Binding::Seed)?;
        if self.field(Binding::Count).is_some_and(|field| !field_accepts(field, &json!(1))) {
            return None;
        }
        if self.provider() == Provider::Runware && !matches!(self.form().source["taskType"].as_str(), Some("imageInference" | "imageUpscale")) {
            return None;
        }
        let source = self.field(Binding::Source);
        let reference = self.field(Binding::Reference);
        let openrouter_source = self.provider() == Provider::Openrouter && reference.is_some();
        let allows = |op| self.snapshot.operations.contains(&op) && self.required_supported(op, geometry);
        let create = self.field(Binding::Prompt).is_some() && allows(Operation::Create);
        let edit = (source.is_some() || openrouter_source) && self.field(Binding::Prompt).is_some() && allows(Operation::Edit);
        let upscale = source.is_some() && self.field(Binding::Factor).is_some() && allows(Operation::Upscale);
        if !(create || edit || upscale) {
            return None;
        }
        let references = reference.and_then(|field| match field.kind {
            FieldKind::Media { max, .. } => Some(max.min(4).saturating_sub(u32::from(edit && openrouter_source)) as u8),
            _ => None,
        }).unwrap_or(0);
        let steps = self.field(Binding::Steps).map(|field| {
            field.default.as_ref().and_then(Value::as_u64).and_then(|value| u32::try_from(value).ok()).unwrap_or_else(|| {
                match field.kind {
                    FieldKind::Integer { min, .. } => min.unwrap_or(1.0).ceil().max(1.0) as u32,
                    _ => 1,
                }
            })
        }).unwrap_or(1);
        let guidance = self.field(Binding::Guidance).and_then(|field| field.default.as_ref()?.as_f64()).map(|value| value as f32);
        let runware_validator = if self.provider() == Provider::Runware {
            let schema = self.schema()?;
            let task = schema.pointer("/components/schemas/RequestBody/items")?;
            Some(size_validator(schema, task.clone()).ok()?)
        } else {
            None
        };
        let matches_defaults = |operation, size| runware_validator.as_ref().is_none_or(|validator| {
            self.runware_defaults_match(&id, operation, size, steps, guidance, validator)
        });
        let [width, height] = self.default_size(geometry, |size| {
            (create && matches_defaults(Operation::Create, size))
                || (edit && matches_defaults(Operation::Edit, size))
                || (upscale && matches_defaults(Operation::Upscale, size))
        })?;
        let create = create && matches_defaults(Operation::Create, [width, height]);
        let edit = edit && matches_defaults(Operation::Edit, [width, height]);
        let upscale = upscale && matches_defaults(Operation::Upscale, [width, height]);
        let area_limit = self.runware_limits.iter().filter_map(|limit| match limit.operation {
            SizeOperation::Area => limit.maximum.map(|maximum| maximum.floor() as u64),
            SizeOperation::Ratio { .. } => None,
        }).fold(u64::from(MAX_SIDE).pow(2), u64::min);
        let (min_side, max_side, max_pixels) = match geometry {
            SizeMapping::Fixed([w, h]) => (*w.min(h), *w.max(h), u64::from(*w) * u64::from(*h)),
            SizeMapping::Choices { dimensions, .. } => dimensions.iter().map(|(size, _)| *size)
                .filter(|size| self.size_allowed(*size))
                .fold((MAX_SIDE, 1, 0_u64), |(min, max, area), [w, h]| {
                    (min.min(w.min(h)), max.max(w.max(h)), area.max(u64::from(w) * u64::from(h)))
                }),
            SizeMapping::Fields | SizeMapping::OpenrouterDimensions => (1, MAX_SIDE, area_limit),
        };
        Some(Family {
            id,
            name: display_text(&self.snapshot.name),
            caps: Capabilities {
                create, edit_by_words: edit, upscale, references, cancel: true,
                negative_prompt: self.field(Binding::Negative).is_some(),
                ..Capabilities::default()
            },
            defaults: Defaults { width, height, steps, guidance, ..Defaults::default() },
            size: SizeRule { min_side, max_side, multiple: 1, max_pixels },
            params: Vec::new(),
        })
    }

    fn runware_defaults_match(
        &self, family: &str, operation: Operation, [width, height]: [u32; 2], steps: u32,
        guidance: Option<f32>, validator: &jsonschema::Validator,
    ) -> bool {
        let numeric_default = |binding, fallback| {
            self.field(binding).and_then(|field| {
                field.default.as_ref().and_then(Value::as_u64).or(match field.kind {
                    FieldKind::Integer { min, .. } | FieldKind::Number { min, .. } => min.map(|min| min.ceil() as u64),
                    _ => None,
                })
            }).unwrap_or(fallback)
        };
        let seed = numeric_default(Binding::Seed, 0);
        let prompt = if operation == Operation::Upscale { "" } else { "An image" };
        let mut request = Request::new(family, operation, prompt, width, height, steps, seed);
        request.guidance = guidance;
        if operation != Operation::Create {
            request.source = Some(art_engine_api::Source { image: art_engine_api::Pixels::filled(1, 1, 3, 0), strength: 1.0 });
        }
        if operation == Operation::Upscale {
            let Ok(factor) = u32::try_from(numeric_default(Binding::Factor, 2)) else { return false };
            request.upscale = Some(art_engine_api::Upscale { factor, model: None });
        } else if let Some(field) = self.field(Binding::Reference) {
            for _ in 0..media_min(field) {
                request.references.push(art_engine_api::Reference {
                    image: art_engine_api::Pixels::filled(1, 1, 3, 0), weight: 1.0,
                });
            }
        }
        let Ok(values) = self.mapped_values(&request, [width, height]) else { return false };
        let task = runware::build_task(self.id(), self.form(), &values, &VALIDATION_TASK_ID.to_string());
        validator.is_valid(&Value::Object(task))
    }

    fn required_supported(&self, op: Operation, geometry: &SizeMapping) -> bool {
        let allowed = |field: &Field| {
            if self.size_satisfies(geometry, &field.key) {
                return true;
            }
            match self.binding(field) {
                Some(Binding::Source) => op != Operation::Create && media_min(field) <= 1,
                Some(Binding::Factor) => op == Operation::Upscale,
                Some(Binding::Count) => field_accepts(field, &json!(1)),
                Some(Binding::Reference) => media_min(field) <= 4 + u32::from(
                    self.provider() == Provider::Openrouter && op == Operation::Edit
                ) && op != Operation::Upscale,
                Some(_) => true,
                None => false,
            }
        };
        if self.form().fields.iter().any(|field| field.required && !allowed(field)) {
            return false;
        }
        let root = match (&self.snapshot.schema, self.provider()) {
            (Some(schema), Provider::Runware) => schema.pointer("/components/schemas/RequestBody/items"),
            (Some(schema), Provider::Fal) => fal_input(schema),
            _ => None,
        };
        root.is_none_or(|root| root["required"].as_array().into_iter().flatten().all(|key| {
            key.as_str().is_some_and(|key| {
                (self.provider() == Provider::Runware && matches!(key, "taskType" | "taskUUID" | "model" | "includeCost" | "deliveryMethod"))
                    || self.size_satisfies(geometry, key)
                    || self.output_counts.as_ref().is_some_and(|counts| counts.contains_key(key))
                    || self.form().fields.iter().any(|field| {
                        (field.key == key || field.key.split_once('.').is_some_and(|(parent, _)| parent == key)) && allowed(field)
                    })
            })
        }))
    }

    pub(crate) fn validate(&self, request: &Request) -> Result<(), EngineError> {
        let family = self.family.as_ref().ok_or(CloudError::Invalid)?;
        if !request.raw.is_empty() {
            return Err(CloudError::Invalid.into());
        }
        match art_engine_api::validate(family, request) {
            Ok(()) | Err(EngineError::GeometryRefused { .. }) => (),
            Err(error) => return Err(error),
        }
        let requested = [request.width, request.height];
        if self.size_allowed(requested) {
            return Ok(());
        }
        if request.operation == Operation::Upscale {
            return Err(CloudError::Invalid.into());
        }
        let [width, height] = match &self.geometry {
            Some(SizeMapping::Choices { dimensions, .. }) => dimensions.iter().map(|(size, _)| *size)
                .filter(|size| self.size_allowed(*size))
                .min_by_key(|size| size_distance(*size, requested))
                .ok_or(CloudError::Invalid)?,
            _ => [family.defaults.width, family.defaults.height],
        };
        let values = self.values_for_size(request, [width, height])?;
        if self.provider() == Provider::Runware {
            runware_task(self, &values, VALIDATION_TASK_ID)?;
        }
        Err(EngineError::GeometryRefused {
            family: family.id.clone(),
            requested: Geometry { width: request.width, height: request.height },
            alternative: Geometry { width, height },
        })
    }

    pub(crate) fn values(&self, request: &Request) -> Result<Map<String, Value>, CloudError> {
        self.values_for_size(request, [request.width, request.height])
    }

    fn values_for_size(&self, request: &Request, requested: [u32; 2]) -> Result<Map<String, Value>, CloudError> {
        let family = self.family.as_ref().ok_or(CloudError::Invalid)?;
        if request.sampler.is_some() || request.scheduler.is_some()
            || (self.field(Binding::Steps).is_none() && request.steps != family.defaults.steps)
            || (self.field(Binding::Guidance).is_none() && request.guidance != family.defaults.guidance)
            || request.source.as_ref().is_some_and(|source| source.strength != 1.0)
            || request.references.iter().any(|reference| reference.weight != 1.0)
            || !self.size_allowed(requested)
        {
            return Err(CloudError::Invalid);
        }
        if let Some(upscale) = &request.upscale {
            let source = &request.source.as_ref().ok_or(CloudError::Invalid)?.image;
            if upscale.model.is_some() || source.width.checked_mul(upscale.factor) != Some(request.width)
                || source.height.checked_mul(upscale.factor) != Some(request.height) {
                return Err(CloudError::Invalid);
            }
        }
        self.mapped_values(request, requested)
    }

    fn mapped_values(&self, request: &Request, requested: [u32; 2]) -> Result<Map<String, Value>, CloudError> {
        let geometry = self.geometry.as_ref().ok_or(CloudError::Invalid)?;
        let [w, h] = self.size_fields(geometry);
        let mut values = self.output_counts.clone().ok_or(CloudError::Invalid)?;
        match geometry {
            SizeMapping::Fixed(size) if *size != requested => return Err(CloudError::Invalid),
            SizeMapping::Fixed(_) => (),
            SizeMapping::OpenrouterDimensions => {
                values.insert(w.into(), json!(format!("{}x{}", requested[0], requested[1])));
            }
            SizeMapping::Fields => {
                values.insert(w.into(), json!(requested[0]));
                values.insert(h.into(), json!(requested[1]));
            }
            SizeMapping::Choices { dimensions, .. } => {
                let (_, value) = dimensions.iter().find(|(size, _)| *size == requested).ok_or(CloudError::Invalid)?;
                values.insert(w.into(), value.clone());
            }
        }
        if self.field(Binding::Prompt).is_none() && !request.prompt.is_empty() {
            return Err(CloudError::Invalid);
        }
        for field in &self.form().fields {
            if values.contains_key(&field.key) {
                if !field_accepts(field, &values[&field.key]) {
                    return Err(CloudError::Invalid);
                }
                continue;
            }
            let role = self.binding(field);
            if role.is_some_and(|role| self.field(role).is_some_and(|first| first.key != field.key)) {
                if field.required {
                    return Err(CloudError::Invalid);
                }
                continue;
            }
            let value = match role {
                Some(Binding::Prompt) => (!request.prompt.is_empty()).then(|| json!(request.prompt)),
                Some(Binding::Negative) => request.negative.as_deref().filter(|text| !text.is_empty()).map(|text| json!(text)),
                Some(Binding::Seed) => Some(json!(request.seed)),
                Some(Binding::Steps) => Some(json!(request.steps)),
                Some(Binding::Guidance) => request.guidance.map(|guidance| {
                    serde_json::to_value(guidance).ok().filter(|value| !value.is_null()).ok_or(CloudError::Invalid)
                }).transpose()?,
                Some(Binding::Count) if self.provider() == Provider::Openrouter && !field.required
                    && matches!(field.kind, FieldKind::Integer { min: None | Some(1.0), max: Some(1.0) }) => None,
                Some(Binding::Count) => Some(json!(1)),
                Some(Binding::Factor) => request.upscale.as_ref().map(|upscale| json!(upscale.factor)),
                Some(Binding::Source) => media_value(field, request.source.iter().map(|source| &source.image))?,
                Some(Binding::Reference) => {
                    let source = request.source.iter().filter(|_| self.provider() == Provider::Openrouter);
                    let images = source.map(|source| &source.image).chain(request.references.iter().map(|reference| &reference.image));
                    if self.provider() == Provider::Openrouter && images.clone().count() < media_min(field) as usize {
                        return Err(CloudError::Invalid);
                    }
                    media_value(field, images)?
                }
                None => None,
            };
            match value {
                Some(value) if field_accepts(field, &value) => { values.insert(field.key.clone(), value); }
                Some(_) => return Err(CloudError::Invalid),
                None if field.required && !self.size_satisfies(geometry, &field.key) => return Err(CloudError::Invalid),
                None => (),
            }
        }
        if let Some(validator) = &self.fal_validator {
            if !validator.is_valid(&Value::Object(fal::build_input(&values))) {
                return Err(CloudError::Invalid);
            }
        }
        Ok(values)
    }

    /// Prices one validated request from the original decimal schedule.
    /// This is separate from the historical estimate used by the ledger cap.
    pub(crate) fn confirmed_request_quote(
        &self, values: &Map<String, Value>, request: &Request,
    ) -> Option<ConfirmedRequestQuote> {
        let rate = self.snapshot.exact_tariff.as_ref()?;
        if request.family != self.family_id() || !self.supports(request.operation) {
            return None;
        }
        let payload = match self.provider() {
            Provider::Openrouter => openrouter::build(self.form(), values),
            Provider::Fal => fal::build_input(values),
            Provider::Runware => runware_task(self, values, VALIDATION_TASK_ID).ok()?,
            Provider::Local => return None,
        };
        let one = json!(1);
        if self.provider() == Provider::Openrouter && payload.get("n").is_some_and(|n| n != &one) {
            return None;
        }
        for (key, expected) in self.output_counts.as_ref()? {
            if expected != &one || values.get(key) != Some(&one)
                || payload_field(&payload, key) != Some(&one)
            {
                return None;
            }
        }
        if let Some(field) = self.field(Binding::Count) {
            let mapped = values.get(&field.key);
            if mapped.is_some_and(|count| count != &one)
                || payload_field(&payload, &field.key) != mapped
            {
                return None;
            }
        }

        let mut actual_inputs = 0_u64;
        for binding in [Binding::Source, Binding::Reference] {
            let Some(field) = self.field(binding) else { continue };
            let sent = payload_field(&payload, &field.key);
            let mapped = values.get(&field.key);
            match (self.provider(), mapped, sent) {
                (_, None, None) => {}
                (Provider::Openrouter, Some(Value::Array(inputs)), Some(Value::Array(sent)))
                    if inputs.len() == sent.len()
                        && inputs.iter().zip(sent).all(|(input, send)| {
                            input.is_string() && send.pointer("/image_url/url") == Some(input)
                        }) =>
                {
                    actual_inputs = actual_inputs.checked_add(u64::try_from(inputs.len()).ok()?)?;
                }
                (Provider::Fal | Provider::Runware, Some(mapped), Some(sent)) if mapped == sent => {
                    let count = match mapped {
                        Value::String(_) => 1,
                        Value::Array(inputs) if inputs.iter().all(Value::is_string) => {
                            u64::try_from(inputs.len()).ok()?
                        }
                        _ => return None,
                    };
                    actual_inputs = actual_inputs.checked_add(count)?;
                }
                _ => return None,
            }
        }
        let expected_inputs = u64::try_from(request.references.len()).ok()?
            .checked_add(u64::from(request.source.is_some()))?;
        if actual_inputs != expected_inputs {
            return None;
        }

        let input = match rate.usd_per_input_image.as_deref() {
            Some(price) => Some((price, actual_inputs)),
            None if actual_inputs == 0 || self.provider() == Provider::Fal => None,
            None => return None,
        };
        let charges = std::iter::once((rate.usd_per_output.as_str(), 1)).chain(input);
        let amount_microusd = crate::spend::quote_microusd(charges).ok()??;
        let provider_payload_digest =
            crate::provider_payload_digest(self.provider(), self.id(), payload).ok()?;
        Some(ConfirmedRequestQuote {
            amount_microusd,
            pricing_revision: rate.revision()?,
            provider_payload_digest,
        })
    }

    pub(crate) fn quote(&self, values: &Map<String, Value>, request: &Request) -> Result<Quote, CloudError> {
        let mut form = self.form().clone();
        let mut values = values.clone();
        // The provider helper rounds in its input currency. Scale before asking it, not after rounding USD.
        const USD_SCALE: f64 = 1_000_000_000.0;
        for rate in &mut form.price.rates {
            rate.amount *= USD_SCALE;
        }
        let size = "__art_quote_size";
        form.fields.retain(|field| field.role != Some(Role::Size));
        form.fields.insert(0, Field {
            key: size.into(), label: String::new(), description: None,
            kind: FieldKind::Text { max_length: None }, default: None, required: false, advanced: false,
            role: Some(Role::Size),
        });
        values.insert(size.into(), json!(format!("{}x{}", request.width, request.height)));
        let Some(estimate) = price::estimate(&form, &values) else {
            return Ok(Quote { estimated_microusd: None, exact: false });
        };
        let estimated_microusd = crate::spend::microusd(estimate.usd / 1000.0).ok_or(CloudError::PriceUnknown)?;
        let outputs = form.price.rates.iter().any(|rate| rate.unit == "output");
        let megapixels = form.price.rates.iter().any(|rate| rate.unit == "megapixel");
        let input_rates: Vec<_> = form.price.rates.iter().filter(|rate| rate.unit == "image_input").collect();
        let main_rates: Vec<_> = form.price.rates.iter().filter(|rate| matches!(rate.unit.as_str(), "output" | "megapixel")).collect();
        let resolution = format!("{}p", request.width.min(request.height));
        let full_size = format!("{}x{}", request.width, request.height);
        let matches_size = |label: &str| {
            label.split(|ch: char| !ch.is_ascii_alphanumeric()).any(|part| part == resolution || part == full_size)
        };
        let unqualified = |label: &str| matches!(label, "image" | "images" | "request" | "generation" | "default" | "megapixel" | "megapixels");
        let known_rate = |rate: &Rate| rate.label.as_deref().is_none_or(|label| unqualified(label) || matches_size(label));
        let pricing_is_clear = matches!(main_rates.as_slice(), [rate] if known_rate(rate))
            && (input_rates.is_empty() || matches!(input_rates.as_slice(), [rate] if known_rate(rate)));
        let units_are_verified = self.provider() != Provider::Fal || form.price.rates.iter().all(|rate| {
            // The price API gives the unit, but not the rounding or minimum for area billing.
            rate.unit == "output" && rate.label.as_deref().and_then(fal_billing_unit) == Some("output")
        });
        let known_units = outputs != megapixels && pricing_is_clear
            && units_are_verified
            && form.price.rates.iter().all(|rate| matches!(rate.unit.as_str(), "output" | "image_input" | "megapixel"));
        let route_is_quoted = self.provider() != Provider::Openrouter || self.snapshot.openrouter_uniform_price;
        Ok(Quote { estimated_microusd: Some(estimated_microusd), exact: estimate.exact && known_units && route_is_quoted && form.price.note.is_none() })
    }
}

fn payload_field<'a>(payload: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    if let Some(value) = payload.get(key) {
        return Some(value);
    }
    let mut path = key.split('.');
    let first = payload.get(path.next()?)?;
    path.try_fold(first, |value, segment| value.get(segment))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Binding { Prompt, Negative, Seed, Count, Source, Reference, Steps, Guidance, Factor }

fn size_distance([width, height]: [u32; 2], [target_width, target_height]: [u32; 2]) -> u64 {
    u64::from(width.abs_diff(target_width)) + u64::from(height.abs_diff(target_height))
}

fn nearest_heights(heights: &[u32], target: u32) -> impl Iterator<Item = u32> + '_ {
    let nearest = heights.partition_point(|&height| height < target);
    let mut lower = heights[..nearest].iter().rev().peekable();
    let mut upper = heights[nearest..].iter().peekable();
    std::iter::from_fn(move || match (lower.peek(), upper.peek()) {
        (Some(&&lo), Some(&&hi)) if lo.abs_diff(target) <= hi.abs_diff(target) => lower.next(),
        (_, Some(_)) => upper.next(),
        _ => lower.next(),
    }).copied()
}

fn valid_dimensions([width, height]: [u32; 2]) -> bool {
    (1..=MAX_SIDE).contains(&width) && (1..=MAX_SIDE).contains(&height)
}

fn dimensions(value: &Value) -> Option<[u32; 2]> {
    let size = if let Some(text) = value.as_str() {
        let (width, height) = text.split_once('x')?;
        [width.parse().ok()?, height.parse().ok()?]
    } else {
        [u32::try_from(value["width"].as_u64()?).ok()?, u32::try_from(value["height"].as_u64()?).ok()?]
    };
    valid_dimensions(size).then_some(size)
}

fn media_min(field: &Field) -> u32 {
    match field.kind {
        FieldKind::Media { min, .. } => min,
        _ => 0,
    }
}

fn field_accepts(field: &Field, value: &Value) -> bool {
    match &field.kind {
        FieldKind::Text { max_length } | FieldKind::Textarea { max_length } =>
            value.as_str().is_some_and(|text| max_length.is_none_or(|max| text.chars().count() as u64 <= max)),
        FieldKind::Integer { min, max } | FieldKind::Number { min, max } => value.as_f64().is_some_and(|number| {
            min.is_none_or(|min| number >= min) && max.is_none_or(|max| number <= max)
                && (!matches!(field.kind, FieldKind::Integer { .. }) || value.is_i64() || value.is_u64())
        }),
        FieldKind::Boolean => value.is_boolean(),
        FieldKind::Select { options } | FieldKind::Size { options, .. } => options.iter().any(|option| option.value == *value),
        FieldKind::Media { min, max, list, .. } => {
            let count = if *list { value.as_array().map(Vec::len) } else { value.as_str().map(|_| 1) };
            count.is_some_and(|count| (*min as usize..=*max as usize).contains(&count))
        }
    }
}
