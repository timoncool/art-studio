//! Remote image generation through the Art Studio engine contract.

mod catalog;
mod payload_identity;
mod spend;
#[cfg(test)]
mod test_tls;
#[cfg(test)]
mod tests;

use std::io::Cursor;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use art_engine_api::{
    About, Backend, BackendId, CancelFlag, Engine, EngineError, EngineManifest, Fit, Loaded,
    MemoryBudget, ModelFile, ModelSet, Output, Pixels, Place, Plan, Progress, Request, Sink, Stage, Timings,
};
use base64::Engine as _;
use chrono::NaiveDate;
use reqwest::{RequestBuilder, Response, StatusCode, Url};
use serde_json::{json, value::RawValue, Map, Value};
use uuid::Uuid;
use vs_providers::http::Http;
use vs_providers::{fal, openrouter, runware, Field, FieldKind, MediaPayload, ProviderError};

pub use art_engine_api::Operation;
pub use catalog::{Balance, CloudCatalog, CloudForm, ConfirmedRequestQuote, CreateEstimate, PricingRevision};
pub use payload_identity::provider_payload_digest;
pub use spend::{Quote, SpendEntry, SpendLedger, SpendStatus};
pub use vs_providers::Provider;

use catalog::Model;

const PIN: &str = "03eabb3d4dbcaa345d81ce196e9c8b7ec7264c8a";
const MAX_SIDE: u32 = 4096;
const MAX_IMAGE_BYTES: usize = 32 * 1024 * 1024;
const MAX_INLINE_RESPONSE_BYTES: usize = MAX_IMAGE_BYTES.div_ceil(3) * 4 + 64 * 1024;
const MAX_SUBMISSION_JSON_BYTES: usize = 1024 * 1024;
const MAX_CATALOG_JSON_BYTES: usize = 8 * 1024 * 1024;
const SUBMIT_DEADLINE: Duration = Duration::from_secs(120);
const POLL_DEADLINE: Duration = Duration::from_secs(300);
const POLL_INTERVAL: Duration = Duration::from_millis(250);
const MAX_POLL_BACKOFF: Duration = Duration::from_secs(4);
const VALIDATION_TASK_ID: Uuid = Uuid::from_u128(0x00000000_0000_4000_8000_000000000001);
const CANCEL_DEADLINE: Duration = Duration::from_secs(5);
const DOWNLOAD_DEADLINE: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, thiserror::Error, PartialEq, Eq)]
pub enum CloudError {
    #[error("cloud_disabled: Enable this cloud provider for this operation.")]
    Disabled,
    #[error("cloud_missing_key: Add an API key for this provider.")]
    MissingKey,
    #[error("cloud_invalid: Check the model, geometry, and required cloud settings.")]
    Invalid,
    #[error("cloud_invalid: The model schema exceeds the catalogue projection budget.")]
    SchemaTooComplex,
    #[error("cloud_price_unknown: Refresh the model price before running with a daily cap.")]
    PriceUnknown,
    #[error("cloud_daily_cap: The request would exceed the daily cloud spend cap.")]
    DailyCap,
    #[error("cloud_provider_failed: {provider} ({category}). Check the provider settings and spend log.", provider = .0.as_str(), category = .1)]
    ProviderFailed(Provider, &'static str),
    #[error("cloud_cost_pending: Check the provider account and reconcile the pending charge.")]
    CostPending,
    #[error("cloud_output_invalid: The provider did not return one valid image at the requested size.")]
    OutputInvalid,
    #[error("cloud_ledger_failed: Check access to the cloud spend ledger and its integrity.")]
    LedgerFailed,
}

impl CloudError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::Disabled => "cloud_disabled",
            Self::MissingKey => "cloud_missing_key",
            Self::Invalid | Self::SchemaTooComplex => "cloud_invalid",
            Self::PriceUnknown => "cloud_price_unknown",
            Self::DailyCap => "cloud_daily_cap",
            Self::ProviderFailed(..) => "cloud_provider_failed",
            Self::CostPending => "cloud_cost_pending",
            Self::OutputInvalid => "cloud_output_invalid",
            Self::LedgerFailed => "cloud_ledger_failed",
        }
    }

    fn provider(provider: Provider, error: &ProviderError) -> Self {
        let category = match error {
            ProviderError::Network(_) => "transport or response",
            ProviderError::Busy(_) => "busy",
            ProviderError::NoKey(_) => "authentication",
            ProviderError::Refused(_) if matches!(status_of(provider, error), Some(401 | 403)) => "authentication",
            ProviderError::Refused(_) => "request or response refused",
        };
        Self::ProviderFailed(provider, category)
    }
}

impl From<CloudError> for EngineError {
    fn from(error: CloudError) -> Self {
        let code = error.code().to_string();
        let message = error.to_string();
        let detail = message[code.len() + 2..].to_string();
        match error {
            CloudError::Invalid | CloudError::SchemaTooComplex => Self::BadRequest { field: code, detail },
            CloudError::Disabled | CloudError::MissingKey | CloudError::PriceUnknown | CloudError::DailyCap => {
                Self::Unavailable { code, detail }
            }
            _ => Self::Backend { code, detail },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloudStage {
    Run(Operation),
    Balance,
}

type Credentials = dyn Fn(Provider) -> Option<String> + Send + Sync;
type Authorization = dyn Fn(Provider, CloudStage) -> bool + Send + Sync;

pub struct CloudEngine {
    catalog: CloudCatalog,
    http: Http,
    ledger: Arc<SpendLedger>,
    credentials: Box<Credentials>,
    authorized: Box<Authorization>,
    loaded: Mutex<Option<Loaded>>,
    in_flight: Mutex<()>,
}

impl CloudEngine {
    /// Without an explicit authorization policy, all network operations are denied.
    pub fn new(
        catalog: CloudCatalog, http: Http, ledger: Arc<SpendLedger>,
        credentials: impl Fn(Provider) -> Option<String> + Send + Sync + 'static,
    ) -> Self {
        Self::with_authorization(catalog, http, ledger, credentials, |_, _| false)
    }

    /// Supply a client with HTTPS only, redirects and transport retries disabled, and no default auth.
    /// The host owns the proxy and egress policy and must enforce it on the supplied client.
    pub fn with_authorization(
        catalog: CloudCatalog, http: Http, ledger: Arc<SpendLedger>,
        credentials: impl Fn(Provider) -> Option<String> + Send + Sync + 'static,
        authorized: impl Fn(Provider, CloudStage) -> bool + Send + Sync + 'static,
    ) -> Self {
        Self {
            catalog, http, ledger,
            credentials: Box::new(credentials), authorized: Box::new(authorized),
            loaded: Mutex::new(None), in_flight: Mutex::new(()),
        }
    }

    pub fn estimate(&self, request: &Request) -> Result<Quote, CloudError> {
        let model = self.catalog.model(&request.family)?;
        model.validate(request).map_err(|_| CloudError::Invalid)?;
        Self::estimate_validated(model, request)
    }

    /// Prepare a quote for a materialized request, including its resolved inputs and seed.
    /// The provider payload used for the digest is also used to verify the price.
    pub fn prepare_quote(&self, request: &Request) -> Result<ConfirmedRequestQuote, CloudError> {
        self.catalog.prepare_quote(request)
    }

    fn estimate_validated(model: &Model, request: &Request) -> Result<Quote, CloudError> {
        let values = model.values(request)?;
        if model.provider() == Provider::Runware {
            runware_task(model, &values, VALIDATION_TASK_ID)?;
        }
        model.quote(&values, request)
    }

    pub fn spend_log(&self, day: NaiveDate) -> Result<Vec<SpendEntry>, CloudError> {
        self.ledger.spend_log(day)
    }

    pub async fn balance(&self, provider: Provider) -> Result<Balance, CloudError> {
        let key = self.key(provider, CloudStage::Balance)?;
        let answer = match provider {
            Provider::Openrouter => openrouter::key_money(&self.http, &key).await,
            Provider::Runware => runware::balance(&self.http, &key).await.map(|balance| (balance, None)),
            Provider::Fal => {
                let request = self.http.client.get("https://api.fal.ai/v1/account/billing?expand=credits")
                    .header(reqwest::header::AUTHORIZATION, format!("Key {key}"));
                let remaining_usd = match bounded_json(request, MAX_SUBMISSION_JSON_BYTES).await {
                    Ok(body) => match body.pointer("/credits/current_balance") {
                        Some(Value::Null) => None,
                        Some(value) if value.is_number() => value.as_f64(),
                        _ => return Err(CloudError::ProviderFailed(provider, "invalid balance response")),
                    },
                    Err(SubmitError::Http(StatusCode::FORBIDDEN, _)) => None,
                    Err(error) => return Err(error.into_cloud_error(provider)),
                };
                return Ok(Balance { provider, remaining_usd, usage_usd: None });
            }
            Provider::Local => return Err(CloudError::Invalid),
        };
        let (remaining_usd, usage_usd) = answer.map_err(|error| CloudError::provider(provider, &error))?;
        Ok(Balance { provider, remaining_usd, usage_usd })
    }

    fn key(&self, provider: Provider, stage: CloudStage) -> Result<String, CloudError> {
        if !Provider::ALL.contains(&provider) {
            return Err(CloudError::Invalid);
        }
        if !(self.authorized)(provider, stage) {
            return Err(CloudError::Disabled);
        }
        (self.credentials)(provider).filter(|key| !key.is_empty() && key.bytes().all(|b| b.is_ascii_graphic()))
            .ok_or(CloudError::MissingKey)
    }

    fn model_for_set(&self, set: &ModelSet) -> Result<(), CloudError> {
        if !set.parts.is_empty() || self.catalog.model(&set.family)?.family.is_none() {
            return Err(CloudError::Invalid);
        }
        Ok(())
    }

    async fn execute(
        &self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink,
    ) -> Result<Output, EngineError> {
        let provider = model.provider();
        let key = self.key(provider, CloudStage::Run(request.operation))?;
        model.validate(request)?;
        let values = model.values(request)?;
        let quote = model.quote(&values, request)?;
        let task_id = (provider == Provider::Runware).then(Uuid::new_v4);
        let task = task_id.map(|id| runware_task(model, &values, id)).transpose()?;
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        let reservation = self.ledger.reserve(provider, model.id(), quote, task_id)?;
        if cancel.requested().is_some() {
            self.ledger.record(reservation, SpendStatus::Failed, None, None)?;
            return Err(EngineError::Cancelled);
        }
        let started = Instant::now();
        let submit = tokio::time::timeout(SUBMIT_DEADLINE, self.submit(model, &key, &values, task));
        let submitted = tokio::select! {
            biased;
            result = submit => result,
            () = abandoned(cancel) => {
                self.ledger.record(reservation, SpendStatus::Pending, None, None)?;
                return Err(EngineError::Cancelled);
            }
        };
        let submitted = match submitted {
            Ok(Ok(submitted)) => submitted,
            Ok(Err(error)) => {
                let status = if error.confirmed_rejection() { SpendStatus::Failed } else { SpendStatus::Pending };
                self.ledger.record(reservation, status, None, None)?;
                if cancel.abandoned() {
                    return Err(EngineError::Cancelled);
                }
                return Err(error.into_cloud_error(provider).into());
            }
            Err(_) => {
                self.ledger.record(reservation, SpendStatus::Pending, None, None)?;
                if cancel.abandoned() {
                    return Err(EngineError::Cancelled);
                }
                return Err(CloudError::ProviderFailed(provider, "submission timed out").into());
            }
        };
        let (outputs, cost, observed_id) = match submitted {
            Submitted::Done { outputs, cost } => (outputs, cost, None),
            Submitted::Pending { handle } => {
                let observed_id = if provider == Provider::Fal {
                    fal_request_id(&handle)
                } else {
                    None
                };
                if observed_id.is_some() {
                    self.ledger.record(reservation, SpendStatus::Reserved, None, observed_id)?;
                }
                let poll = self.poll(provider, &key, &handle, cancel);
                match tokio::time::timeout(POLL_DEADLINE, poll).await {
                    Ok(Ok((outputs, cost))) => (outputs, cost, observed_id),
                    result => {
                        self.ledger.record(reservation, SpendStatus::Pending, None, observed_id)?;
                        if cancel.abandoned() {
                            if provider == Provider::Fal {
                                self.cancel_fal(&key, &handle).await?;
                            }
                            return Err(EngineError::Cancelled);
                        }
                        return match result {
                            Ok(Err(error)) => Err(error),
                            _ => Err(CloudError::ProviderFailed(provider, "polling timed out").into()),
                        };
                    }
                }
            }
        };
        let actual = cost.and_then(spend::Decimal::microusd);
        let status = if actual.is_some() { SpendStatus::Settled } else { SpendStatus::Pending };
        self.ledger.record(reservation, status, actual, observed_id)?;
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        let sampling_ms = started.elapsed().as_millis() as u64;
        let decode_start = Instant::now();
        let [output] = outputs.as_slice() else { return Err(CloudError::OutputInvalid.into()) };
        let steps = request.steps.max(1);
        sink.progress(Progress { stage: Stage::Decoding, step: steps - 1, steps, fraction: 0.9 });
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        let image = self.decode(provider, output, request, cancel).await?;
        if provider != Provider::Openrouter && actual.is_none() && (cost.is_some() || provider != Provider::Fal) {
            return Err(CloudError::CostPending.into());
        }
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        let mut settings = Map::from_iter([
            ("provider".into(), json!(provider)), ("model".into(), json!(model.id())),
            ("cloud_spend_id".into(), json!(reservation)), ("cloud_spend_status".into(), json!(status)),
        ]);
        if let Some(value) = actual {
            settings.insert("actual_microusd".into(), json!(value));
        }
        Ok(Output {
            image, seed: request.seed, peak_vram_bytes: None, peak_source: None,
            timings: Timings { load_ms: 0, steps_ms: sampling_ms, decode_ms: decode_start.elapsed().as_millis() as u64 },
            settings,
        })
    }

    async fn submit(
        &self, model: &Model, key: &str, values: &Map<String, Value>, task: Option<Map<String, Value>>,
    ) -> Result<Submitted, SubmitError> {
        let provider = model.provider();
        let (url, body) = match provider {
            Provider::Openrouter => (
                "https://openrouter.ai/api/v1/images".into(), Value::Object(openrouter::build(model.form(), values)),
            ),
            Provider::Fal => (
                format!("https://queue.fal.run/{}", model.id()), Value::Object(fal::build_input(values)),
            ),
            Provider::Runware => (
                "https://api.runware.ai/v1".into(), json!([task.ok_or(SubmitError::Malformed)?]),
            ),
            Provider::Local => return Err(SubmitError::Malformed),
        };
        let auth_scheme = if provider == Provider::Fal { "Key" } else { "Bearer" };
        // A paid submission is attempted once, including when the server returns 429.
        let request = self.http.client.post(url).header(reqwest::header::AUTHORIZATION, format!("{auth_scheme} {key}")).json(&body);
        let limit = if provider == Provider::Openrouter { MAX_INLINE_RESPONSE_BYTES } else { MAX_SUBMISSION_JSON_BYTES };
        let mut answer = bounded_priced_json(request, limit, provider).await?;
        match provider {
            Provider::Openrouter => {
                let cost = answer.pointer("/usage/cost").and_then(Value::as_str).and_then(spend::Decimal::parse);
                let mut outputs = Vec::new();
                if let Some(Value::Array(images)) = answer.get_mut("data").map(Value::take) {
                    for mut image in images {
                        if let Some(Value::String(data_base64)) = image.get_mut("b64_json").map(Value::take) {
                            let mime = image["media_type"].as_str().unwrap_or("image/png").to_owned();
                            outputs.push(vs_providers::Output::Data { data_base64, mime });
                        } else if let Some(Value::String(url)) = image.get_mut("url").map(Value::take) {
                            outputs.push(vs_providers::Output::Url { url, mime: None });
                        }
                    }
                }
                if outputs.is_empty() && cost.is_none() {
                    return Err(SubmitError::Malformed);
                }
                Ok(Submitted::Done { outputs, cost })
            }
            Provider::Runware => runware_submission(&body[0], &answer),
            Provider::Fal if fal_request_id(&answer).is_some()
                || (answer["status_url"].is_string() && answer["response_url"].is_string()) =>
            {
                Ok(Submitted::Pending { handle: answer })
            }
            _ => Err(SubmitError::Malformed),
        }
    }

    async fn poll(
        &self, provider: Provider, key: &str, handle: &Value, cancel: &CancelFlag,
    ) -> Result<RemoteImage, EngineError> {
        if provider == Provider::Fal && !["status_url", "response_url", "cancel_url"].iter().all(|name| {
            (handle[name].is_null() && *name == "cancel_url") || fal_queue_url(&handle[name]).is_some()
        }) {
            return Err(CloudError::ProviderFailed(provider, "invalid queue address").into());
        }
        loop {
            if cancel.abandoned() {
                return Err(EngineError::Cancelled);
            }
            let polled = tokio::select! {
                biased;
                result = self.poll_once(provider, key, handle) => result.map_err(|error| error.into_cloud_error(provider))?,
                () = abandoned(cancel) => return Err(EngineError::Cancelled),
            };
            if let Some(result) = polled {
                return Ok(result);
            }
            tokio::select! {
                () = tokio::time::sleep(POLL_INTERVAL) => (),
                () = abandoned(cancel) => return Err(EngineError::Cancelled),
            }
        }
    }

    async fn poll_once(&self, provider: Provider, key: &str, handle: &Value) -> Result<Option<RemoteImage>, SubmitError> {
        match provider {
            Provider::Fal => {
                let auth = format!("Key {key}");
                let status_url = fal_queue_url(&handle["status_url"]).ok_or(SubmitError::Malformed)?;
                let status = poll_json(provider, || {
                    self.http.client.get(status_url.clone()).header(reqwest::header::AUTHORIZATION, &auth)
                }, Ok).await?;
                match status["status"].as_str() {
                    Some("IN_QUEUE" | "IN_PROGRESS") => return Ok(None),
                    Some("COMPLETED") if status["error"].is_null() || status["error"] == "" => (),
                    Some("COMPLETED" | "FAILED" | "CANCELLED") => return Err(SubmitError::QueueFailed),
                    _ => return Err(SubmitError::Malformed),
                }
                let result_url = fal_queue_url(&handle["response_url"]).ok_or(SubmitError::Malformed)?;
                let body = poll_json(provider, || {
                    self.http.client.get(result_url.clone()).header(reqwest::header::AUTHORIZATION, &auth)
                }, Ok).await?;
                Ok(Some((fal::outputs_of(&body), None)))
            }
            Provider::Runware => {
                let body = json!([{ "taskType": "getResponse", "taskUUID": handle["taskUUID"] }]);
                let answer = poll_json(provider, || {
                    self.http.client.post("https://api.runware.ai/v1").bearer_auth(key).json(&body)
                }, |answer| runware_poll_reply(answer, &handle["taskUUID"])).await?;
                let items: Vec<_> = runware_items(&answer, &handle["taskUUID"]).collect();
                if items.iter().any(|item| item["status"] == "error") {
                    return Err(SubmitError::QueueFailed);
                }
                if !answer["data"].is_array() {
                    return Err(SubmitError::Malformed);
                }
                let completed = !items.is_empty() && items.iter().all(|item| {
                    item["status"] == "success" || (item.get("status").is_none() && (
                        item["imageURL"].is_string() || item["mediaURL"].is_string()
                        || item.pointer("/outputs/files").and_then(Value::as_array).is_some_and(|files| !files.is_empty())
                    ))
                });
                Ok(completed.then(|| runware_result(items.into_iter())))
            }
            _ => Err(SubmitError::Malformed),
        }
    }

    async fn cancel_fal(&self, key: &str, handle: &Value) -> Result<(), CloudError> {
        let error = CloudError::ProviderFailed(Provider::Fal, "cancellation not confirmed");
        let url = fal_queue_url(&handle["cancel_url"]).ok_or_else(|| error.clone())?;
        let response = self.http.client.put(url).header(reqwest::header::AUTHORIZATION, format!("Key {key}"))
            .timeout(CANCEL_DEADLINE).send().await.map_err(|_| error.clone())?;
        if !response.status().is_success() {
            return Err(error);
        }
        // The queue acknowledges the cancellation request, not whether the job was billed.
        Ok(())
    }

    async fn decode(
        &self, provider: Provider, output: &vs_providers::Output, request: &Request, cancel: &CancelFlag,
    ) -> Result<Pixels, EngineError> {
        let bytes = match output {
            vs_providers::Output::Data { data_base64, mime } => decode_base64(data_base64, mime)?,
            vs_providers::Output::Url { url, .. } => {
                if let Some(data) = url.strip_prefix("data:") {
                    let (mime, encoded) = data.split_once(";base64,").ok_or(CloudError::OutputInvalid)?;
                    decode_base64(encoded, mime)?
                } else {
                    let url = secure_url(url).filter(|url| output_origin(provider, url)).ok_or(CloudError::OutputInvalid)?;
                    tokio::select! {
                        result = tokio::time::timeout(DOWNLOAD_DEADLINE, self.download(url)) =>
                            result.map_err(|_| CloudError::OutputInvalid)??,
                        () = abandoned(cancel) => return Err(EngineError::Cancelled),
                    }
                }
            }
            _ => return Err(CloudError::OutputInvalid.into()),
        };
        let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| CloudError::OutputInvalid)?;
        // /images providers accepting ratios/resolution tiers pick their own
        // exact pixels. Never resize the result or trust it without limits.
        let provider_size = provider == Provider::Openrouter
            && self.catalog.model(&request.family)?.or_provider_dimensions(request);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(if provider_size { MAX_SIDE } else { request.width });
        limits.max_image_height = Some(if provider_size { MAX_SIDE } else { request.height });
        limits.max_alloc = Some(128 * 1024 * 1024);
        reader.limits(limits);
        let image = reader.decode().map_err(|_| CloudError::OutputInvalid)?;
        if !provider_size && (image.width() != request.width || image.height() != request.height) {
            return Err(CloudError::OutputInvalid.into());
        }
        let image = image.into_rgba8();
        Pixels::new(image.width(), image.height(), 4, image.into_raw()).ok_or_else(|| CloudError::OutputInvalid.into())
    }

    async fn download(&self, url: Url) -> Result<Vec<u8>, CloudError> {
        let response = self.http.client.get(url.clone()).send().await.map_err(|_| CloudError::OutputInvalid)?;
        if !response.status().is_success() || response.url() != &url {
            return Err(CloudError::OutputInvalid);
        }
        bounded_body(response, MAX_IMAGE_BYTES).await.map_err(|_| CloudError::OutputInvalid)
    }
}

impl Engine for CloudEngine {
    fn describe(&self) -> EngineManifest {
        EngineManifest {
            id: "cloud".into(), name: "Cloud".into(), version: env!("CARGO_PKG_VERSION").into(),
            pin: Some(PIN.into()), place: Place::Cloud,
            about: About {
                author: "Art Studio".into(), license: env!("CARGO_PKG_LICENSE").into(),
                url: "https://github.com/timoncool/videosos".into(), ..About::default()
            },
            backends: vec![Backend { id: BackendId::Remote, unavailable: None }],
            families: self.catalog.families().cloned().collect(),
        }
    }

    fn probe(&self, _path: &Path) -> Result<ModelFile, EngineError> {
        Err(CloudError::Invalid.into())
    }

    fn plan(&self, set: &ModelSet, request: &Request, _budget: &MemoryBudget) -> Result<Plan, EngineError> {
        self.model_for_set(set)?;
        if request.family != set.family {
            return Err(CloudError::Invalid.into());
        }
        let model = self.catalog.model(&set.family)?;
        model.validate(request)?;
        Self::estimate_validated(model, request)?;
        Ok(Plan { fit: Fit::Fits, vram_bytes: 0, ram_bytes: 0, seconds: None, strategy: "remote".into() })
    }

    fn load(&self, set: &ModelSet, _budget: &MemoryBudget) -> Result<(), EngineError> {
        self.model_for_set(set)?;
        *self.loaded.lock().map_err(|_| CloudError::Invalid)? = Some(Loaded {
            set: set.id.clone(), family: set.family.clone(), vram_bytes: None,
        });
        Ok(())
    }

    fn unload(&self) {
        *self.loaded.lock().unwrap_or_else(|poison| poison.into_inner()) = None;
    }

    fn loaded(&self) -> Option<Loaded> {
        self.loaded.lock().unwrap_or_else(|poison| poison.into_inner()).clone()
    }

    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        let model = self.catalog.model(&request.family)
            .map_err(|_| EngineError::UnknownFamily { family: request.family.clone() })?;
        if self.loaded().is_none_or(|loaded| loaded.family != request.family) {
            return Err(EngineError::NotLoaded);
        }
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        let _running = self.in_flight.try_lock().map_err(|_| EngineError::Unavailable {
            code: "cloud_disabled".into(), detail: "Wait for the current cloud operation to finish.".into(),
        })?;
        let steps = request.steps.max(1);
        sink.progress(Progress { stage: Stage::Encoding, step: 0, steps, fraction: 0.0 });
        let output = std::thread::scope(|scope| {
            let sink = &mut *sink;
            let bridge_error = || CloudError::ProviderFailed(model.provider(), "local worker unavailable");
            std::thread::Builder::new().name("art-cloud".into()).spawn_scoped(scope, move || {
                let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|_| bridge_error())?;
                runtime.block_on(self.execute(model, request, cancel, sink))
            }).map_err(|_| bridge_error())?.join().map_err(|_| bridge_error())?
        })?;
        sink.progress(Progress { stage: Stage::Decoding, step: steps, steps, fraction: 1.0 });
        Ok(output)
    }
}

fn runware_task(model: &Model, values: &Map<String, Value>, id: Uuid) -> Result<Map<String, Value>, CloudError> {
    let task = runware::build_task(model.id(), model.form(), values, &id.to_string());
    runware::pick_valid(model.schema().ok_or(CloudError::Invalid)?, task, None).map_err(|_| CloudError::Invalid)
}

fn status_of(provider: Provider, error: &ProviderError) -> Option<u16> {
    let text = match error {
        ProviderError::Refused(text) | ProviderError::Busy(text) => text,
        _ => return None,
    };
    if provider == Provider::Runware {
        let category = text.strip_prefix("Runware answered ")?;
        let code = category.split_once(' ')?.0.parse().ok()?;
        return (category == reqwest::StatusCode::from_u16(code).ok()?.to_string()).then_some(code);
    }
    text.split_once(' ')?.0.parse().ok()
}

#[derive(Debug)]
enum SubmitError {
    Http(StatusCode, Option<Duration>),
    InvalidInput(&'static str),
    Busy,
    TaskRejected,
    Transport,
    TooLarge,
    Malformed,
    QueueFailed,
}

impl SubmitError {
    fn confirmed_rejection(&self) -> bool {
        matches!(self, Self::TaskRejected | Self::InvalidInput(_))
            || matches!(self, Self::Http(status, _) if matches!(status.as_u16(), 400 | 401 | 402 | 403 | 404 | 405 | 413 | 415 | 422 | 429))
    }

    fn from_transport(error: reqwest::Error) -> Self {
        if error.is_builder() || error.is_redirect() {
            Self::Malformed
        } else {
            Self::Transport
        }
    }

    fn retry_delay(&self, backoff: Duration) -> Option<Duration> {
        match self {
            Self::Transport | Self::Busy => Some(backoff),
            Self::Http(status, requested) if *status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error() =>
                Some(requested.map_or(backoff, |delay| delay.max(backoff))),
            _ => None,
        }
    }

    fn into_cloud_error(self, provider: Provider) -> CloudError {
        let category = match self {
            Self::Http(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN, _) => "authentication",
            Self::Http(StatusCode::TOO_MANY_REQUESTS, _) | Self::Busy => "busy",
            Self::Http(status, _) if status.is_server_error() => "server error",
            Self::InvalidInput(reason) => reason,
            Self::Http(StatusCode::PAYMENT_REQUIRED, _) => "HTTP 402",
            Self::Http(StatusCode::BAD_REQUEST, _) => "HTTP 400",
            Self::Http(StatusCode::NOT_FOUND, _) => "HTTP 404",
            Self::Http(StatusCode::UNPROCESSABLE_ENTITY, _) => "HTTP 422",
            Self::Http(StatusCode::PAYLOAD_TOO_LARGE, _) => "HTTP 413",
            Self::Http(StatusCode::UNSUPPORTED_MEDIA_TYPE, _) => "HTTP 415",
            Self::Http(StatusCode::REQUEST_TIMEOUT, _) => "HTTP 408",
            Self::Http(..) | Self::TaskRejected => "request refused",
            Self::Transport => "transport or response",
            Self::TooLarge => "response too large",
            Self::Malformed => "invalid provider response",
            Self::QueueFailed => "queued job failed",
        };
        CloudError::ProviderFailed(provider, category)
    }
}

async fn poll_json(
    provider: Provider,
    request: impl Fn() -> RequestBuilder,
    check: impl Fn(Value) -> Result<Value, SubmitError>,
) -> Result<Value, SubmitError> {
    let mut backoff = POLL_INTERVAL;
    loop {
        match bounded_priced_json(request(), MAX_SUBMISSION_JSON_BYTES, provider).await.and_then(&check) {
            Ok(body) => return Ok(body),
            Err(error) => {
                let delay = error.retry_delay(backoff).ok_or(error)?;
                // The enclosing poll deadline also bounds this wait; do not retry early.
                tokio::time::sleep(delay.min(POLL_DEADLINE)).await;
            }
        }
        backoff = (backoff * 2).min(MAX_POLL_BACKOFF);
    }
}

async fn bounded_json(request: RequestBuilder, limit: usize) -> Result<Value, SubmitError> {
    let bytes = bounded_json_bytes(request, limit).await?;
    serde_json::from_slice(&bytes).map_err(|_| SubmitError::Malformed)
}

async fn bounded_priced_json(
    request: RequestBuilder, limit: usize, provider: Provider,
) -> Result<Value, SubmitError> {
    let bytes = bounded_json_bytes(request, limit).await?;
    parse_provider_response(&bytes, provider)
}

async fn bounded_json_bytes(request: RequestBuilder, limit: usize) -> Result<Vec<u8>, SubmitError> {
    let response = request.send().await.map_err(SubmitError::from_transport)?;
    if !response.status().is_success() {
        let delay = response.headers().get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| retry_after(value, chrono::Utc::now()));
        let status = response.status();
        if matches!(status.as_u16(), 400 | 422) {
            // Never interpolate the provider body: it can contain user text or credentials.
            if let Ok(bytes) = bounded_body(response, 32768).await {
                if let Some(reason) = refusal_reason(&bytes) {
                    return Err(SubmitError::InvalidInput(reason));
                }
            }
        }
        return Err(SubmitError::Http(status, delay));
    }
    bounded_body(response, limit).await
}

fn refusal_reason(bytes: &[u8]) -> Option<&'static str> {
    let data: Value = serde_json::from_slice(bytes).ok()?;
    for field in ["/error/param", "/error/metadata/raw", "/error/message", "/message"] {
        let Some(text) = data.pointer(field).and_then(Value::as_str) else { continue };
        let text = text.to_ascii_lowercase();
        for (category, patterns) in [
            ("moderation", &["content policy", "moderation", "safety filter", "sensitive content", "sensitivecontent", "content_filter"][..]),
            ("invalid seed", &["invalid seed", "seed must", "seed should", "parameter seed", "seed value", "seed is", "seed:"][..]),
            ("image size", &["resolution", "aspect_ratio", "image size", "image_size", "pixels"][..]),
            ("prompt length", &["prompt length", "prompt is too long"][..]),
        ] {
            if patterns.iter().any(|pattern| text.contains(pattern)) {
                return Some(category);
            }
        }
        if text == "seed" { return Some("invalid seed"); }
    }
    None
}

#[test]
fn cloud_error_reasons_are_fixed_labels_never_remote_text() {
    assert_eq!(refusal_reason(br#"{"error":{"message":"seed must be positive; PRIVATE"}} "#), Some("invalid seed"));
    assert_eq!(refusal_reason(br#"{"error":{"message":"PRIVATE"}} "#), None);
    assert_eq!(refusal_reason(b"not json"), None);
}

fn parse_provider_response(bytes: &[u8], provider: Provider) -> Result<Value, SubmitError> {
    use std::collections::HashMap;

    let mut answer: Value = serde_json::from_slice(bytes).map_err(|_| SubmitError::Malformed)?;
    type RawObject<'a> = HashMap<String, &'a RawValue>;
    let preserve = |object: &mut Value, raw: RawObject<'_>| {
        if let Some(cost) = object.get_mut("cost") {
            *cost = match raw.get("cost").filter(|_| cost.is_number()) {
                Some(raw) => Value::String(raw.get().to_owned()),
                None => Value::Null,
            };
        }
    };
    match provider {
        Provider::Openrouter if answer["usage"].get("cost").is_some() => {
            let root: RawObject<'_> = serde_json::from_slice(bytes).map_err(|_| SubmitError::Malformed)?;
            let usage = serde_json::from_str(root.get("usage").ok_or(SubmitError::Malformed)?.get()).map_err(|_| SubmitError::Malformed)?;
            preserve(&mut answer["usage"], usage);
        }
        Provider::Runware if answer["data"].is_array() => {
            let root: RawObject<'_> = serde_json::from_slice(bytes).map_err(|_| SubmitError::Malformed)?;
            let raw_rows: Vec<&RawValue> = serde_json::from_str(root.get("data").ok_or(SubmitError::Malformed)?.get()).map_err(|_| SubmitError::Malformed)?;
            for (row, raw_row) in answer["data"].as_array_mut().into_iter().flatten().zip(raw_rows) {
                if row.get("cost").is_some() {
                    let raw = serde_json::from_str(raw_row.get()).map_err(|_| SubmitError::Malformed)?;
                    preserve(row, raw);
                }
            }
        }
        _ => {}
    }
    Ok(answer)
}

fn retry_after(value: &str, now: chrono::DateTime<chrono::Utc>) -> Option<Duration> {
    let value = value.trim();
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    let until = chrono::DateTime::parse_from_rfc2822(value).ok()?;
    Some((until.to_utc() - now).to_std().unwrap_or(Duration::ZERO))
}

async fn bounded_body(mut response: Response, limit: usize) -> Result<Vec<u8>, SubmitError> {
    if response.content_length().is_some_and(|length| length > limit as u64) {
        return Err(SubmitError::TooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(SubmitError::from_transport)? {
        if chunk.len() > limit - bytes.len() {
            return Err(SubmitError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

type RemoteImage = (Vec<vs_providers::Output>, Option<spend::Decimal>);

enum Submitted {
    Done { outputs: Vec<vs_providers::Output>, cost: Option<spend::Decimal> },
    Pending { handle: Value },
}

fn runware_items<'a>(answer: &'a Value, task_uuid: &'a Value) -> impl Iterator<Item = &'a Value> {
    answer["data"].as_array().into_iter().flatten().filter(move |item| &item["taskUUID"] == task_uuid)
}

fn runware_poll_reply(answer: Value, task_uuid: &Value) -> Result<Value, SubmitError> {
    if runware_items(&answer, task_uuid).next().is_none() {
        if let Some(errors) = answer["errors"].as_array().filter(|errors| !errors.is_empty()) {
            let transient = errors.iter().all(|error| {
                error.get("taskUUID").is_none_or(|id| id == task_uuid)
                    && matches!(error["code"].as_str(), Some(
                        "rateLimitExceeded" | "inferenceRateLimitExceeded" | "serviceOverloaded" | "serviceUnavailable"
                    ))
            });
            return Err(if transient { SubmitError::Busy } else { SubmitError::QueueFailed });
        }
    }
    Ok(answer)
}

fn runware_submission(task: &Value, answer: &Value) -> Result<Submitted, SubmitError> {
    if let Some(errors) = answer.get("errors") {
        let errors = errors.as_array().ok_or(SubmitError::Malformed)?;
        if !errors.is_empty() {
            let task_id = |item: &Value| item["taskUUID"].as_str().and_then(|id| Uuid::parse_str(id).ok())
                .filter(|id| !id.is_nil());
            let submitted_id = task_id(task).ok_or(SubmitError::Malformed)?;
            let no_acceptance = match answer.get("data") {
                None => true,
                Some(Value::Array(items)) => items.iter().all(|item| task_id(item).is_some_and(|id| id != submitted_id)),
                Some(_) => false,
            };
            let rejects_task = |error: &Value| {
                task_id(error) == Some(submitted_id)
                    && error.get("taskType").is_none_or(|task_type| task_type == &task["taskType"])
                    && matches!(error["code"].as_str(), Some(
                        "invalidTaskType" | "invalidTaskUUID" | "invalidModel" | "invalidWidth" | "invalidHeight"
                            | "invalidPositivePrompt" | "invalidNumberResults"
                    ))
            };
            return Err(if no_acceptance && errors.iter().all(rejects_task) {
                SubmitError::TaskRejected
            } else {
                SubmitError::Malformed
            });
        }
    }
    let mut items = runware_items(answer, &task["taskUUID"]).peekable();
    if items.peek().is_none() {
        return Err(SubmitError::Malformed);
    }
    if task["deliveryMethod"] == "async" {
        return Ok(Submitted::Pending { handle: json!({ "taskUUID": task["taskUUID"], "taskType": task["taskType"] }) });
    }
    let (outputs, cost) = runware_result(items);
    Ok(Submitted::Done { outputs, cost })
}

fn runware_result<'a>(items: impl Iterator<Item = &'a Value>) -> RemoteImage {
    let mut outputs = Vec::new();
    let mut cost = Some(spend::Decimal::ZERO);
    let mut has_rows = false;
    for item in items {
        has_rows = true;
        let component = item["cost"].as_str().and_then(spend::Decimal::parse);
        cost = cost.zip(component).and_then(|(total, amount)| total.checked_add(amount));
        for key in ["imageURL", "mediaURL"] {
            if let Some(url) = item[key].as_str() {
                outputs.push(vs_providers::Output::Url { url: url.to_owned(), mime: None });
            }
        }
        for file in item.pointer("/outputs/files").and_then(Value::as_array).into_iter().flatten() {
            if let Some(url) = file["url"].as_str() {
                outputs.push(vs_providers::Output::Url { url: url.to_owned(), mime: None });
            }
        }
    }
    (outputs, cost.filter(|_| has_rows))
}

async fn abandoned(cancel: &CancelFlag) {
    while !cancel.abandoned() {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn secure_url(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    (url.scheme() == "https" && url.host_str().is_some() && url.port().is_none()
        && url.username().is_empty() && url.password().is_none() && url.fragment().is_none()).then_some(url)
}

fn fal_request_id(handle: &Value) -> Option<Uuid> {
    handle["request_id"].as_str().and_then(|id| Uuid::parse_str(id).ok()).filter(|id| !id.is_nil())
}

fn fal_queue_url(value: &Value) -> Option<Url> {
    value.as_str().and_then(secure_url).filter(|url| url.host_str() == Some("queue.fal.run"))
}

fn output_origin(provider: Provider, url: &Url) -> bool {
    match (provider, url.host_str()) {
        #[cfg(test)]
        (Provider::Runware | Provider::Fal, Some("cdn.art-fixture.invalid")) => true,
        (Provider::Openrouter, Some("openrouter.ai")) => true,
        (Provider::Runware, Some("runware.ai" | "api.runware.ai" | "im.runware.ai" | "assets.runware.ai")) => true,
        (Provider::Fal, Some("fal.media" | "cdn.fal.ai")) => true,
        (Provider::Fal, Some(host)) => host.ends_with(".fal.media"),
        _ => false,
    }
}

fn decode_base64(data: &str, mime: &str) -> Result<Vec<u8>, CloudError> {
    if !matches!(mime, "image/png" | "image/jpeg" | "image/webp") || data.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err(CloudError::OutputInvalid);
    }
    base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| CloudError::OutputInvalid)
}

fn media_value<'a>(field: &Field, pixels: impl Iterator<Item = &'a Pixels>) -> Result<Option<Value>, CloudError> {
    let FieldKind::Media { min, max, list, .. } = field.kind else { return Err(CloudError::Invalid) };
    let pixels: Vec<_> = pixels.collect();
    if pixels.is_empty() && !field.required {
        return Ok(None);
    }
    if pixels.len() < min as usize || pixels.len() > max as usize || (!list && pixels.len() != 1) {
        return Err(CloudError::Invalid);
    }
    let mut media = Vec::new();
    for image in pixels {
        let expected = u64::from(image.width) * u64::from(image.height);
        if image.width == 0 || image.height == 0 || image.width > MAX_SIDE || image.height > MAX_SIDE
            || expected * u64::from(image.channels) != image.data.len() as u64
        {
            return Err(CloudError::Invalid);
        }
        let bytes = art_media::encode(image, art_media::Format::Png, None)
            .map_err(|_| CloudError::Invalid)?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(CloudError::Invalid);
        }
        media.push(json!(MediaPayload { bytes, mime: "image/png".into(), name: "input.png".into() }.data_uri()));
    }
    Ok(if list { Some(Value::Array(media)) } else { media.pop() })
}
