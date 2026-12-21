//! Issue a single-use quote for the exact materialized series. Payment is never stored in a recipe.
use art_engine_api::{Operation, Request};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use super::{create_api, http::{joined, refuse}};
use crate::{create, AppState};

const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;


use art_engine_api::{CancelFlag, Engine, EngineError, MemoryBudget, ModelSet, Output, Sink};
use art_engine_cloud::{CloudCatalog, CloudEngine, CloudError, CloudStage, ConfirmedRequestQuote, Provider, SpendLedger, SpendStatus};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}};
use uuid::Uuid;
use super::{cloud_policy::{self, Route, Stage}, cloud_quote::{QuoteBinding, QuoteBook, QuoteScope}};

/// Retired on key change, catalog refresh or profile restart. Ordinary Engine::run
/// on the registry entry is deliberately not authorized for paid requests.
pub(crate) struct Session {
    profile: Uuid,
    book: QuoteBook,
    live: Arc<AtomicBool>,
    root: PathBuf,
    client: reqwest::Client,
    catalog: CloudCatalog,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Approval {
    quote_id: Uuid,
    amount_microusd: u64,
    pub(super) seed: u64,
}

struct Ticket {
    session: Arc<Session>,
    quote: ConfirmedRequestQuote,
    stage: Stage,
    seed: u64,
}

/// In memory only. Clones of a queued job share a single-use permission.
#[derive(Clone)]
pub(crate) struct Permit(Arc<Mutex<Option<Ticket>>>);

impl std::fmt::Debug for Permit {
    fn fmt(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { fmt.write_str("CloudPermit") }
}

fn stage_of(operation: Operation) -> Stage {
    match operation {
        Operation::Create => Stage::Create,
        Operation::Edit | Operation::Refine | Operation::Fill => Stage::Edit,
        Operation::Upscale => Stage::Upscale,
    }
}

impl Session {
    pub(crate) fn new(root: &Path, catalog: CloudCatalog, client: reqwest::Client, live: Arc<AtomicBool>) -> Self {
        let profile = Uuid::new_v4();
        Self { profile, book: QuoteBook::new(profile), live, root: root.to_owned(), client, catalog }
    }

    fn allowed(&self, stage: Stage) -> bool {
        self.live.load(Ordering::Acquire)
            && !crate::netpolicy::offline(&super::models_root(&self.root))
            && cloud_policy::load(&self.root).is_ok_and(|p| p.route(stage) == Route::Cloud)
    }

    fn ledger(&self) -> Result<(SpendLedger, u64), CloudError> {
        let limit = daily_limit(&super::models_root(&self.root))?;
        Ok((SpendLedger::open(&self.root.join("data"), limit)?, limit))
    }

    fn remaining(&self) -> Result<u64, CloudError> {
        let (ledger, cap) = self.ledger()?;
        if cap == 0 { return Ok(u64::MAX); }
        let entries = ledger.spend_log(chrono::Utc::now().date_naive())?;
        entries.into_iter().filter(|e| e.status != SpendStatus::Failed).try_fold(cap, |remaining, e| {
            let held = e.actual_microusd.or(e.estimated_microusd.filter(|_| e.estimate_exact)).ok_or(CloudError::CostPending)?;
            Ok(remaining.saturating_sub(held))
        })
    }
}

impl Permit {
    pub(crate) fn run(&self, set: &ModelSet, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<(Output, String), EngineError> {
        let ticket = self.0.lock().map_err(|_| CloudError::Disabled)?.take().ok_or(CloudError::Disabled)?;
        let session = ticket.session;
        if !session.allowed(ticket.stage) || request.seed != ticket.seed || stage_of(request.operation) != ticket.stage
            || session.catalog.prepare_quote(request)? != ticket.quote {
            return Err(CloudError::Disabled.into());
        }
        let (ledger, _) = session.ledger()?;
        let keys = session.clone();
        let engine = CloudEngine::with_authorization(
            session.catalog.clone(), vs_providers::http::Http { client: session.client.clone() }, Arc::new(ledger),
            move |provider| {
                if provider != Provider::Openrouter || !keys.live.load(Ordering::Acquire) { return None; }
                crate::platform::credentials::openrouter_api_key()
                    .filter(|_| keys.live.load(Ordering::Acquire)).map(|(key, _)| key)
            },
            move |provider, op| provider == Provider::Openrouter
                && matches!(op, CloudStage::Run(operation) if stage_of(operation) == ticket.stage && session.allowed(ticket.stage)),
        );
        engine.load(set, &MemoryBudget { ram_bytes: 0, vram_bytes: None })?;
        let version = engine.describe().version;
        Ok((engine.run(request, cancel, sink)?, version))
    }
}

pub(super) fn confirmation_required() -> Response {
    refuse(StatusCode::CONFLICT, "cloud_confirmation_required", t!("cloud-confirmation-required"))
}

pub(super) enum Decision {
    Quote(Value),
    Paid(Vec<Permit>),
    Denied,
    Limit,
}

pub(super) fn authorize(
    session: &Arc<Session>, actor: &str, source: Option<&str>, pairs: Vec<(Item, ConfirmedRequestQuote)>, approval: Option<Approval>,
) -> Option<Decision> {
    let (items, prices): (Vec<_>, Vec<_>) = pairs.into_iter().unzip();
    let first = items.first()?;
    let stage = match first.stage { "create" => Stage::Create, "edit" => Stage::Edit, _ => Stage::Upscale };
    if !session.allowed(stage) || crate::platform::credentials::openrouter_source().is_none() {
        return Some(Decision::Denied);
    }
    let mut answer = summary(&items)?;
    let scope = QuoteScope {
        profile: session.profile,
        session: Uuid::from_slice(&Sha256::digest(actor.as_bytes())[..16]).ok()?,
        source_work: source.map(|s| Sha256::digest(s.as_bytes()).into()),
    };
    let binding = QuoteBinding::new(scope, stage, Provider::Openrouter, &first.model, &prices).ok()?;
    let remaining = session.remaining().ok()?;
    if answer["amount_microusd"].as_u64()? > remaining { return Some(Decision::Limit); }
    if let Some(approval) = approval {
        if first.seed != approval.seed || session.book.consume(Some(approval.quote_id), &binding, approval.amount_microusd, remaining).is_err() {
            return Some(Decision::Denied);
        }
        let tickets = prices.into_iter().zip(items).map(|(quote, entry)| {
            Permit(Arc::new(Mutex::new(Some(Ticket { session: session.clone(), quote, stage, seed: entry.seed }))))
        }).collect();
        return Some(Decision::Paid(tickets));
    }
    let draft = session.book.issue(binding).ok()?;
    answer["quote_id"] = json!(draft.id);
    answer["can_submit"] = json!(true);
    Some(Decision::Quote(answer))
}

pub(super) fn decision_error(decision: Option<Decision>) -> Response {
    match decision {
        Some(Decision::Limit) => refuse(StatusCode::CONFLICT, "cloud_daily_cap", t!("cloud-daily-cap")),
        Some(Decision::Denied) => confirmation_required(),
        _ => refuse(StatusCode::CONFLICT, "cloud_price_unknown", t!("cloud-price-unknown")),
    }
}

pub(crate) fn priced(session: &Session, request: &Request) -> Option<(Item, ConfirmedRequestQuote)> {
    let price = session.catalog.prepare_quote(request).ok()?;
    Some((item(request, |_| Some(price.amount_microusd))?, price))
}

fn review(state: &AppState, actor: &str, recipe: create::Recipe, approval: Option<Approval>) -> Result<Option<Decision>, create::CreateError> {
    let Some(session) = state.engines.cloud_session() else { return Ok(Some(Decision::Denied)) };
    let source = recipe.source.as_ref().and_then(|s| s.work.clone().or_else(|| s.input.clone()));
    let items = create::preview_cloud_inputs(&create_api::deps(state), recipe, |r| priced(&session, r))?;
    Ok(items.and_then(|pairs| authorize(&session, actor, source.as_deref(), pairs, approval)))
}

pub(super) async fn approve(state: &AppState, recipe: &mut create::Recipe, payment: Option<Value>) -> Result<Vec<Permit>, Response> {
    if !recipe.model.starts_with("cloud:") && payment.is_none() { return Ok(Vec::new()); }
    let Some(payment) = payment else { return Err(confirmation_required()) };
    let Ok(approved) = serde_json::from_value::<Approval>(payment) else { return Err(confirmation_required()) };
    if recipe.seed.is_some_and(|seed| seed != approved.seed) { return Err(confirmation_required()); }
    recipe.seed = Some(approved.seed);
    let (actor, state, recipe) = (super::context::current_actor(), state.clone(), recipe.clone());
    let result = tokio::task::spawn_blocking(move || review(&state, &actor, recipe, Some(approved))).await;
    match joined(result)? {
        Ok(Some(Decision::Paid(tickets))) => Ok(tickets),
        Ok(other) => Err(decision_error(other)),
        Err(error) => Err(create_api::refused(&error)),
    }
}

pub(crate) struct Item {
    model: String,
    stage: &'static str,
    amount: u64,
    seed: u64,
    prompt: bool,
    negative: bool,
    source: bool,
    mask: bool,
    references: usize,
}

fn item(request: &Request, price: impl FnOnce(&Request) -> Option<u64>) -> Option<Item> {
    request.family.strip_prefix("cloud:openrouter:").filter(|id| !id.is_empty())?;
    let stage = match request.operation {
        Operation::Create => "create",
        Operation::Edit | Operation::Refine | Operation::Fill => "edit",
        Operation::Upscale => "upscale",
    };
    Some(Item {
        model: request.family.clone(),
        stage,
        amount: price(request)?,
        seed: request.seed,
        prompt: !request.prompt.is_empty(),
        negative: request.negative.as_deref().is_some_and(|s| !s.is_empty()),
        source: request.source.is_some(),
        mask: request.mask.is_some(),
        references: request.references.len(),
    })
}

fn summary(items: &[Item]) -> Option<Value> {
    let first = items.first()?;
    let mut total = 0u64;
    for entry in items {
        if entry.model != first.model || entry.stage != first.stage || entry.seed > MAX_SAFE_INTEGER {
            return None;
        }
        total = total.checked_add(entry.amount)?;
    }
    if total > MAX_SAFE_INTEGER {
        return None;
    }
    Some(json!({
        "can_submit": false,
        "expires_in_s": 300,
        "amount_microusd": total,
        "count": items.len(),
        "seed": first.seed,
        "provider": "openrouter",
        "model": first.model,
        "stage": first.stage,
        "sent": {
            "prompt": items.iter().any(|i| i.prompt),
            "negative": items.iter().any(|i| i.negative),
            "source": items.iter().any(|i| i.source),
            "mask": items.iter().any(|i| i.mask),
            "references": items.iter().map(|i| i.references).max().unwrap_or(0),
        },
    }))
}

pub(super) async fn quote(State(state): State<AppState>, Json(mut body): Json<Value>) -> Response {
    let project = match create_api::lift_project(&mut body) {
        Ok(project) => project,
        Err(fail) => return fail.into_response(),
    };
    if let Err(fail) = create_api::lift_first(&mut body) {
        return fail.into_response();
    }
    if body.get("kind").is_some() {
        return refuse(StatusCode::BAD_REQUEST, "bad_recipe", "Expected an image recipe");
    }
    let recipe = match create_api::recipe_of(body) {
        Ok(recipe) => recipe,
        Err(fail) => return fail.into_response(),
    };
    let actor = super::context::current_actor();
    let result = tokio::task::spawn_blocking(move || {
        if let Some(pid) = project {
            state.check_project(&pid).map_err(create::CreateError::Project)?;
        }
        review(&state, &actor, recipe, None)
    }).await;
    match joined(result) {
        Ok(Ok(Some(Decision::Quote(value)))) => Json(value).into_response(),
        Ok(Ok(other)) => decision_error(other),
        Ok(Err(error)) => create_api::refused(&error),
        Err(response) => response,
    }
}

fn daily_limit(root: &std::path::Path) -> Result<u64, CloudError> {
    let settings = crate::engines::selection::try_selection(root).map_err(|_| CloudError::Invalid)?;
    let Some(raw) = settings.get("cloud_daily_limit_usd") else { return Ok(0) };
    let raw = raw.as_str().ok_or(CloudError::Invalid)?;
    let dollars = raw.parse::<f64>().ok().filter(|v| (0.0..=10_000.0).contains(v)).ok_or(CloudError::Invalid)?;
    // Historical API selections also accept scientific notation. Expand the
    // decimal first, then take whole microdollars without binary multiplication.
    if dollars == 0.0 { return Ok(0); }
    let decimal = dollars.to_string();
    let (whole, fraction) = decimal.split_once('.').unwrap_or((&decimal, ""));
    let units = whole.parse::<u64>().map_err(|_| CloudError::Invalid)?;
    let micros = fraction.bytes().chain(std::iter::repeat(b'0')).take(6)
        .fold(0u64, |acc, digit| acc * 10 + u64::from(digit - b'0'));
    let amount = units * 1_000_000 + micros;
    Ok(amount.max(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daily_limit_rejects_corruption_and_preserves_exact_microdollars() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("active.json");
        assert_eq!(daily_limit(root.path()).unwrap(), 0);
        for invalid in ["{", "[]", r#"{"cloud_daily_limit_usd":null}"#, r#"{"cloud_daily_limit_usd":"NaN"}"#] {
            std::fs::write(&path, invalid).unwrap();
            assert!(daily_limit(root.path()).is_err());
        }
        for (value, expected) in [("2.01", 2_010_000), ("1e-3", 1000), ("0.1234567", 123456), ("0", 0)] {
            std::fs::write(&path, serde_json::json!({"cloud_daily_limit_usd":value}).to_string()).unwrap();
            assert_eq!(daily_limit(root.path()).unwrap(), expected);
        }
    }

    fn mock(seed: u64) -> Request {
        Request::new("cloud:openrouter:fixture/paint", Operation::Create, "private prompt", 1024, 1024, 8, seed)
    }

    #[test]
    fn exact_prices_sum_without_exposing_text_or_granting_consent() {
        let mut second = mock(43);
        second.negative = Some("private negative".into());
        let items = [mock(42), second].iter()
            .map(|r| item(r, |request| Some(request.seed + 1))).collect::<Option<Vec<_>>>().unwrap();
        let answer = summary(&items).unwrap();
        assert_eq!(answer["amount_microusd"], 87);
        assert_eq!(answer["count"], 2);
        assert_eq!(answer["seed"], 42);
        assert_eq!(answer["sent"]["negative"], true);
        assert_eq!(answer["can_submit"], false);
        assert!(!answer.to_string().contains("private"));
    }

    #[test]
    fn no_partial_or_rounded_quote() {
        let items = [mock(42), mock(43)].iter()
            .map(|r| item(r, |request| (request.seed == 42).then_some(90))).collect::<Option<Vec<_>>>();
        assert!(items.is_none());
        assert!(summary(&[]).is_none());
        for high in [MAX_SAFE_INTEGER, u64::MAX] {
            assert!(summary(&[item(&mock(1), |_| Some(high)).unwrap(), item(&mock(2), |_| Some(1)).unwrap()]).is_none());
        }
        let mut local = mock(3);
        local.family = "local".into();
        assert!(item(&local, |_| panic!("not a cloud model")).is_none());
    }
}
