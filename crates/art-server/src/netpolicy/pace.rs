//! The shared speed limit of downloads: every block read by any of the pool's threads books the time it takes at
//! the limit, so the sum of the threads stays under it.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Books time on a line that moves at `limit` bytes per second. The clock is the caller's, so the arithmetic is
/// tested without waiting.
pub(crate) struct Bucket {
    limit: AtomicU64,
    limit_updates: Mutex<()>,
    free_at: Mutex<Option<Instant>>,
}

impl Bucket {
    pub(crate) const fn new() -> Self {
        Bucket {
            limit: AtomicU64::new(0),
            limit_updates: Mutex::new(()),
            free_at: Mutex::new(None),
        }
    }

    pub(crate) fn set_limit(&self, bytes_per_second: u64) {
        self.limit.store(bytes_per_second, Ordering::Relaxed);
    }

    pub(crate) fn limit(&self) -> u64 {
        self.limit.load(Ordering::Relaxed)
    }

    /// How long a caller that just read `bytes` waits before it reads on: the time still booked by the others
    /// plus the cost of its own block. The wait is not capped.
    pub(crate) fn reserve_at(&self, bytes: u64, now: Instant) -> Duration {
        let limit = self.limit();
        if limit == 0 || bytes == 0 {
            return Duration::ZERO;
        }
        let cost = Duration::from_secs_f64(bytes as f64 / limit as f64);
        let mut free_at = self.free_at.lock().unwrap_or_else(|p| p.into_inner());
        let start = free_at.filter(|at| *at > now).unwrap_or(now);
        *free_at = Some(start + cost);
        start.saturating_duration_since(now) + cost
    }
}

static SHARED: Bucket = Bucket::new();

fn with_budget<T>(operation: impl Fn(&Bucket, Instant) -> T) -> T {
    #[cfg(any(test, debug_assertions))]
    if let Some(result) = fixture::with_budget(&operation) {
        return result;
    }
    operation(&SHARED, Instant::now())
}

/// Takes the limit of the settings for the downloads that start now.
pub(crate) fn apply_limit(models_root: &Path) {
    with_budget(|bucket, _| {
        #[cfg(any(test, debug_assertions))]
        fixture::observe_limit_update();
        // /engine/select acknowledges only after publishing; an earlier read must publish first.
        let _update = bucket.limit_updates.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let limit = super::limit_kbps(models_root).saturating_mul(1000);
        #[cfg(any(test, debug_assertions))]
        fixture::pause_after_limit_read(limit);
        bucket.set_limit(limit);
    });
}

/// How long the downloading thread that read `bytes` waits; zero without a limit.
pub(crate) fn reserve(bytes: u64) -> Duration {
    with_budget(|bucket, now| bucket.reserve_at(bytes, now))
}

/// The limit the downloads follow now, in bytes per second.
#[cfg(test)]
pub(crate) fn limit_now() -> u64 {
    SHARED.limit()
}

#[cfg(any(test, debug_assertions))]
#[path = "pace/tests.rs"]
pub(super) mod fixture;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_limit_nobody_waits() {
        let bucket = Bucket::new();
        assert_eq!(bucket.reserve_at(10_000_000, Instant::now()), Duration::ZERO);
    }

    #[test]
    fn a_block_costs_its_size_over_the_limit() {
        let bucket = Bucket::new();
        bucket.set_limit(1_000_000);
        let now = Instant::now();
        assert_eq!(bucket.reserve_at(500_000, now), Duration::from_millis(500));
    }

    #[test]
    fn threads_share_one_line() {
        let bucket = Bucket::new();
        bucket.set_limit(1_000_000);
        let now = Instant::now();
        let first = bucket.reserve_at(1_000_000, now);
        let second = bucket.reserve_at(1_000_000, now);
        assert_eq!(first, Duration::from_secs(1));
        assert_eq!(second, Duration::from_secs(2), "the second thread waits behind the first");
        let later = now + Duration::from_secs(5);
        assert_eq!(bucket.reserve_at(1_000_000, later), Duration::from_secs(1), "an idle line starts at the caller's time");
    }
}
