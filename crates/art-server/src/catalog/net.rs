//! One client for every site of the catalogue, polite per host: after "too often" (HTTP 429) nothing goes to that
//! host until the moment it named (60 s when it named none), and requests to one host keep a pause between them.
//! A request that did not get through is `Unreachable`, never "not found" or an empty page.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use reqwest::Url;

use super::CatalogError;

pub(crate) const MIN_PAUSE: Duration = Duration::from_millis(200);
pub(crate) const DEFAULT_BLOCK: Duration = Duration::from_secs(60);
const TIMEOUT: Duration = Duration::from_secs(30);

/// One GET as the transport sends it.
#[derive(Debug, Clone)]
pub(crate) struct Request {
    pub(crate) url: Url,
    /// `Authorization: Bearer`, only ever for the host the key belongs to.
    pub(crate) bearer: Option<String>,
    /// The beginning of a file instead of the whole of it.
    pub(crate) span: Option<Span>,
}

/// A range of a file's bytes asked with one `Range` request. The transport stops reading as soon as `enough`
/// says so, so a server that ignores `Range` does not make us read a model.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Span {
    pub(crate) first: u64,
    pub(crate) last: u64,
    pub(crate) enough: fn(&[u8]) -> bool,
}

/// What came back, with the headers the catalogue reads.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Reply {
    pub(crate) status: u16,
    pub(crate) retry_after: Option<String>,
    pub(crate) link: Option<String>,
    /// Hugging Face's `X-Error-Code` (`GatedRepo`).
    pub(crate) error_code: Option<String>,
    pub(crate) body: Vec<u8>,
}

impl Reply {
    #[cfg(test)]
    pub(crate) fn ok(body: &str) -> Reply {
        Reply::status(200, body)
    }

    #[cfg(test)]
    pub(crate) fn status(status: u16, body: &str) -> Reply {
        Reply { status, retry_after: None, link: None, error_code: None, body: body.as_bytes().to_vec() }
    }

    pub(crate) fn excerpt(&self) -> String {
        String::from_utf8_lossy(&self.body).chars().take(200).collect()
    }
}

/// Sends one GET. `Err` is a request that did not get through, with why.
pub(crate) trait Transport: Send + Sync {
    fn get(&self, request: Request) -> BoxFuture<'static, Result<Reply, String>>;
}

/// The real transport: reqwest through the studios' proxy route.
pub(crate) struct Http {
    client: Result<reqwest::Client, String>,
}

impl Http {
    pub(crate) fn new() -> Self {
        Http { client: dub_llm::net::async_builder().timeout(TIMEOUT).build().map_err(|error| error.to_string()) }
    }
}

impl Transport for Http {
    fn get(&self, request: Request) -> BoxFuture<'static, Result<Reply, String>> {
        let client = self.client.clone();
        Box::pin(async move {
            let client = client.map_err(|error| format!("the HTTP client was not built: {error}"))?;
            let mut builder = client.get(request.url);
            if let Some(key) = request.bearer {
                builder = builder.bearer_auth(key);
            }
            if let Some(span) = request.span {
                builder = builder.header("Range", format!("bytes={}-{}", span.first, span.last));
            }
            let mut response = builder.send().await.map_err(|error| dub_llm::net::why(&error))?;
            let header = |name: &str| response.headers().get(name).and_then(|value| value.to_str().ok()).map(str::to_string);
            let (retry_after, link, error_code) = (header("retry-after"), header("link"), header("x-error-code"));
            let status = response.status().as_u16();
            let body = match request.span {
                None => response.bytes().await.map_err(|error| dub_llm::net::why(&error))?.to_vec(),
                Some(span) => {
                    let most = (span.last - span.first + 1) as usize;
                    let mut body = Vec::new();
                    while body.len() < most && !(span.enough)(&body) {
                        match response.chunk().await.map_err(|error| dub_llm::net::why(&error))? {
                            Some(chunk) => body.extend_from_slice(&chunk),
                            None => break,
                        }
                    }
                    body.truncate(most);
                    body
                }
            };
            Ok(Reply { status, retry_after, link, error_code, body })
        })
    }
}

#[derive(Default)]
struct Host {
    next_free: Option<Instant>,
    blocked_until: Option<Instant>,
}

/// The politeness of every host, on a clock the caller passes in.
#[derive(Default)]
pub(crate) struct Gate {
    hosts: HashMap<String, Host>,
}

fn seconds_left(until: Instant, now: Instant) -> u64 {
    let left = until.saturating_duration_since(now);
    left.as_secs() + u64::from(left.subsec_nanos() > 0)
}

impl Gate {
    /// How long to wait before sending to `host`, the slot then taken; `Err` with the seconds left while the host
    /// refused us.
    pub(crate) fn admit(&mut self, host: &str, now: Instant) -> Result<Duration, u64> {
        let slot = self.hosts.entry(host.to_string()).or_default();
        if let Some(until) = slot.blocked_until {
            if until > now {
                return Err(seconds_left(until, now));
            }
            slot.blocked_until = None;
        }
        let start = slot.next_free.map_or(now, |free| free.max(now));
        slot.next_free = Some(start + MIN_PAUSE);
        Ok(start - now)
    }

    /// Whether `host` refused us while a request waited for its slot.
    pub(crate) fn blocked(&self, host: &str, now: Instant) -> Option<u64> {
        self.hosts.get(host).and_then(|slot| slot.blocked_until).filter(|until| *until > now).map(|until| seconds_left(until, now))
    }

    /// The host said "too often": nothing goes to it for `wait`.
    pub(crate) fn refuse(&mut self, host: &str, now: Instant, wait: Duration) -> u64 {
        let until = now + wait;
        let slot = self.hosts.entry(host.to_string()).or_default();
        slot.blocked_until = Some(slot.blocked_until.map_or(until, |earlier| earlier.max(until)));
        seconds_left(until, now)
    }
}

/// `Retry-After` in seconds or as an HTTP date; none or unreadable is the default block.
pub(crate) fn retry_after(value: Option<&str>, now: chrono::DateTime<chrono::Utc>) -> Duration {
    let Some(value) = value.map(str::trim) else { return DEFAULT_BLOCK };
    if let Ok(seconds) = value.parse::<u64>() {
        return Duration::from_secs(seconds);
    }
    match chrono::DateTime::parse_from_rfc2822(value) {
        Ok(at) => (at.with_timezone(&chrono::Utc) - now).to_std().unwrap_or(Duration::ZERO),
        Err(_) => DEFAULT_BLOCK,
    }
}

/// The catalogue's client: the transport behind the gate.
pub(crate) struct Net {
    transport: Arc<dyn Transport>,
    gate: Mutex<Gate>,
}

/// A key and the one host it may be sent to.
pub(crate) struct Auth<'a> {
    pub(crate) host: &'static str,
    pub(crate) key: Option<&'a str>,
}

impl Net {
    pub(crate) fn new(transport: Arc<dyn Transport>) -> Self {
        Net { transport, gate: Mutex::new(Gate::default()) }
    }

    fn gate(&self) -> std::sync::MutexGuard<'_, Gate> {
        self.gate.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// One GET under the host's politeness. A 429 blocks the host and answers `RateLimited`; any other status
    /// is the caller's to read.
    pub(crate) async fn get(&self, url: Url, auth: Auth<'_>) -> Result<Reply, CatalogError> {
        self.send(url, auth, None).await
    }

    /// The beginning of a file with one `Range` request, under the same politeness.
    pub(crate) async fn get_span(&self, url: Url, auth: Auth<'_>, span: Span) -> Result<Reply, CatalogError> {
        self.send(url, auth, Some(span)).await
    }

    async fn send(&self, url: Url, auth: Auth<'_>, span: Option<Span>) -> Result<Reply, CatalogError> {
        let host = url.host_str().unwrap_or_default().to_string();
        let wait = self.gate().admit(&host, Instant::now()).map_err(|seconds| CatalogError::RateLimited { host: host.clone(), retry_after_seconds: seconds })?;
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
            if let Some(seconds) = self.gate().blocked(&host, Instant::now()) {
                return Err(CatalogError::RateLimited { host, retry_after_seconds: seconds });
            }
        }
        let bearer = auth.key.filter(|_| auth.host == host).map(str::to_string);
        let reply = self.transport.get(Request { url, bearer, span }).await.map_err(|detail| CatalogError::Unreachable { host: host.clone(), detail })?;
        if reply.status == 429 {
            let wait = retry_after(reply.retry_after.as_deref(), chrono::Utc::now());
            let seconds = self.gate().refuse(&host, Instant::now(), wait);
            return Err(CatalogError::RateLimited { host, retry_after_seconds: seconds });
        }
        if reply.status >= 500 {
            return Err(CatalogError::Unreachable { host, detail: format!("HTTP {}", reply.status) });
        }
        Ok(reply)
    }
}

/// A transport of saved answers for tests: the first route whose needle is in the URL answers; a route with
/// several answers gives them in turn and repeats its last one. Every request is recorded.
#[cfg(test)]
pub(crate) struct Fake {
    routes: Mutex<Vec<FakeRoute>>,
    pub(crate) seen: Mutex<Vec<(String, Option<String>)>>,
    /// The byte range each request asked for, beside `seen`.
    pub(crate) spans: Mutex<Vec<Option<(u64, u64)>>>,
}

#[cfg(test)]
type FakeRoute = (String, std::collections::VecDeque<Result<Reply, String>>);

#[cfg(test)]
impl Fake {
    pub(crate) fn new(routes: Vec<(&str, Vec<Result<Reply, String>>)>) -> Arc<Fake> {
        Arc::new(Fake {
            routes: Mutex::new(routes.into_iter().map(|(needle, answers)| (needle.to_string(), answers.into())).collect()),
            seen: Mutex::new(Vec::new()),
            spans: Mutex::new(Vec::new()),
        })
    }

    pub(crate) fn requests(&self) -> Vec<(String, Option<String>)> {
        self.seen.lock().unwrap().clone()
    }
}

#[cfg(test)]
impl Transport for Fake {
    fn get(&self, request: Request) -> BoxFuture<'static, Result<Reply, String>> {
        let url = request.url.to_string();
        self.seen.lock().unwrap().push((url.clone(), request.bearer.clone()));
        self.spans.lock().unwrap().push(request.span.map(|span| (span.first, span.last)));
        let mut routes = self.routes.lock().unwrap();
        let answer = match routes.iter_mut().find(|(needle, _)| url.contains(needle.as_str())) {
            Some((_, answers)) if answers.len() > 1 => answers.pop_front().unwrap(),
            Some((_, answers)) => answers.front().cloned().unwrap(),
            None => Ok(Reply { status: 599, retry_after: None, link: None, error_code: None, body: format!("no fake answer for {url}").into_bytes() }),
        };
        Box::pin(async move { answer })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_to_one_host_keep_the_minimum_pause() {
        let mut gate = Gate::default();
        let start = Instant::now();
        assert_eq!(gate.admit("civitai.com", start), Ok(Duration::ZERO));
        assert_eq!(gate.admit("civitai.com", start), Ok(MIN_PAUSE));
        assert_eq!(gate.admit("civitai.com", start + Duration::from_millis(50)), Ok(MIN_PAUSE * 2 - Duration::from_millis(50)));
        assert_eq!(gate.admit("huggingface.co", start), Ok(Duration::ZERO), "another host has its own pause");
        assert_eq!(gate.admit("civitai.com", start + Duration::from_secs(5)), Ok(Duration::ZERO));
    }

    #[test]
    fn a_refused_host_gets_nothing_until_the_moment_it_named() {
        let mut gate = Gate::default();
        let start = Instant::now();
        assert_eq!(gate.refuse("civitai.com", start, Duration::from_secs(30)), 30);
        assert_eq!(gate.admit("civitai.com", start + Duration::from_secs(10)), Err(20));
        assert_eq!(gate.admit("civitai.com", start + Duration::from_millis(29_500)), Err(1));
        assert_eq!(gate.blocked("civitai.com", start + Duration::from_secs(1)), Some(29));
        assert_eq!(gate.admit("huggingface.co", start), Ok(Duration::ZERO));
        assert_eq!(gate.admit("civitai.com", start + Duration::from_secs(30)), Ok(Duration::ZERO));
        assert_eq!(gate.blocked("civitai.com", start + Duration::from_secs(30)), None);
    }

    #[test]
    fn retry_after_is_read_in_seconds_or_as_a_date_and_defaults_to_a_minute() {
        let now = chrono::DateTime::parse_from_rfc2822("Sun, 15 Nov 2026 12:00:00 GMT").unwrap().with_timezone(&chrono::Utc);
        assert_eq!(retry_after(Some("120"), now), Duration::from_secs(120));
        assert_eq!(retry_after(Some("Sun, 15 Nov 2026 12:00:45 GMT"), now), Duration::from_secs(45));
        assert_eq!(retry_after(Some("Sun, 15 Nov 2026 11:00:00 GMT"), now), Duration::ZERO);
        assert_eq!(retry_after(None, now), DEFAULT_BLOCK);
        assert_eq!(retry_after(Some("soon"), now), DEFAULT_BLOCK);
    }

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    const OPEN: Auth<'static> = Auth { host: "civitai.com", key: None };

    #[tokio::test]
    async fn a_429_blocks_the_host_without_sending_again() {
        let mut limited = Reply::status(429, "{}");
        limited.retry_after = Some("90".into());
        let fake = Fake::new(vec![("civitai.com", vec![Ok(limited), Ok(Reply::ok("{}"))])]);
        let net = Net::new(fake.clone());
        let first = net.get(url("https://civitai.com/api/v1/models"), OPEN).await.unwrap_err();
        assert!(matches!(first, CatalogError::RateLimited { ref host, retry_after_seconds: 90 } if host == "civitai.com"), "{first:?}");
        let second = net.get(url("https://civitai.com/api/v1/models"), OPEN).await.unwrap_err();
        assert!(matches!(second, CatalogError::RateLimited { retry_after_seconds: 89..=90, .. }), "{second:?}");
        assert_eq!(fake.requests().len(), 1, "nothing was sent while the host refused us");
    }

    #[tokio::test]
    async fn a_429_without_retry_after_blocks_for_a_minute() {
        let fake = Fake::new(vec![("huggingface.co", vec![Ok(Reply::status(429, ""))])]);
        let net = Net::new(fake.clone());
        let error = net.get(url("https://huggingface.co/api/models"), OPEN).await.unwrap_err();
        assert!(matches!(error, CatalogError::RateLimited { retry_after_seconds: 60, .. }), "{error:?}");
    }

    #[tokio::test]
    async fn a_network_failure_is_unreachable_never_not_found() {
        let fake = Fake::new(vec![("civitai.com", vec![Err("connection reset".into())]), ("huggingface.co", vec![Ok(Reply::status(503, ""))])]);
        let net = Net::new(fake.clone());
        let error = net.get(url("https://civitai.com/api/v1/models/1"), OPEN).await.unwrap_err();
        assert_eq!(error, CatalogError::Unreachable { host: "civitai.com".into(), detail: "connection reset".into() });
        let error = net.get(url("https://huggingface.co/api/models/a/b"), OPEN).await.unwrap_err();
        assert_eq!(error.code(), "unreachable");
    }

    #[tokio::test]
    async fn a_key_goes_only_to_its_own_host() {
        let fake = Fake::new(vec![("", vec![Ok(Reply::ok("{}"))])]);
        let net = Net::new(fake.clone());
        net.get(url("https://civitai.com/api/v1/me"), Auth { host: "civitai.com", key: Some("k1") }).await.unwrap();
        net.get(url("https://image.civitai.com/x.jpeg"), Auth { host: "civitai.com", key: Some("k1") }).await.unwrap();
        let seen = fake.requests();
        assert_eq!(seen[0].1.as_deref(), Some("k1"));
        assert_eq!(seen[1].1, None);
        assert!(seen.iter().all(|(url, _)| !url.contains("k1")), "a key never goes into a URL");
    }
}
