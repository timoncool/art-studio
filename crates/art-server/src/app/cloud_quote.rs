#![allow(dead_code)]

use std::{
    collections::{hash_map::Entry, HashMap},
    sync::Mutex,
    time::{Duration, Instant},
};

use art_engine_cloud::{ConfirmedRequestQuote, Provider};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::cloud_policy::Stage;

const TTL: Duration = Duration::from_secs(300);
const CAPACITY: usize = 128;
const MAX_ITEMS: usize = 256;
const MAX_MODEL_BYTES: usize = 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct QuoteScope {
    pub(super) profile: Uuid,
    pub(super) session: Uuid,
    /// Hash of the resolved source work ID; None for a new generation without a source.
    pub(super) source_work: Option<[u8; 32]>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Item {
    payload_digest: [u8; 32],
    pricing_digest: [u8; 32],
    amount_microusd: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct QuoteBinding {
    scope: QuoteScope,
    stage: Stage,
    provider: Provider,
    model: Box<str>,
    items: Box<[Item]>,
}

impl QuoteBinding {
    pub(super) fn new(
        scope: QuoteScope,
        stage: Stage,
        provider: Provider,
        model: &str,
        quotes: &[ConfirmedRequestQuote],
    ) -> Result<Self, QuoteError> {
        if !Provider::ALL.contains(&provider) || model.is_empty() || model.len() > MAX_MODEL_BYTES
            || quotes.is_empty() || quotes.len() > MAX_ITEMS
        {
            return Err(QuoteError::InvalidBinding);
        }
        let items = quotes.iter().map(|quote| Item {
            payload_digest: quote.provider_payload_digest,
            pricing_digest: Sha256::digest(quote.pricing_revision.as_bytes()).into(),
            amount_microusd: quote.amount_microusd,
        }).collect();
        Ok(Self { scope, stage, provider, model: model.into(), items })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum QuoteError {
    InvalidBinding,
    InvalidAmount,
    Full,
    Unapproved,
    Unavailable,
    Mismatch,
    State,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct DraftQuote {
    pub(super) id: Uuid,
    pub(super) deadline: Instant,
    pub(super) count: usize,
    pub(super) total_microusd: u64,
}

struct Draft {
    binding: QuoteBinding,
    deadline: Instant,
}

/// One book per live profile instance. A draft ID is not approval or permission to use a provider.
pub(super) struct QuoteBook {
    profile: Uuid,
    drafts: Mutex<HashMap<Uuid, Draft>>,
    now: Box<dyn Fn() -> Instant + Send + Sync>,
}

impl QuoteBook {
    pub(super) fn new(profile: Uuid) -> Self {
        Self { profile, drafts: Mutex::new(HashMap::new()), now: Box::new(Instant::now) }
    }

    pub(super) fn issue(&self, binding: QuoteBinding) -> Result<DraftQuote, QuoteError> {
        if binding.scope.profile != self.profile {
            return Err(QuoteError::InvalidBinding);
        }
        let total_microusd = binding.items.iter()
            .try_fold(0_u64, |total, item| total.checked_add(item.amount_microusd))
            .filter(|&total| total != 0 && i64::try_from(total).is_ok())
            .ok_or(QuoteError::InvalidAmount)?;
        let mut drafts = self.drafts.lock().map_err(|_| QuoteError::State)?;
        let now = (self.now)();
        drafts.retain(|_, draft| now < draft.deadline);
        if drafts.len() >= CAPACITY {
            return Err(QuoteError::Full);
        }
        let id = Uuid::new_v4();
        let deadline = now.checked_add(TTL).ok_or(QuoteError::State)?;
        let issued = DraftQuote {
            id, deadline, count: binding.items.len(), total_microusd,
        };
        let Entry::Vacant(slot) = drafts.entry(id) else {
            return Err(QuoteError::State);
        };
        slot.insert(Draft { binding, deadline });
        Ok(issued)
    }

    // The caller supplies an ID only for explicit approval. A mismatch preserves the live
    // draft, so a changed request cannot spend or invalidate the original approval.
    pub(super) fn consume(
        &self,
        approved_id: Option<Uuid>,
        binding: &QuoteBinding,
        approved_microusd: u64,
        remaining_cap_microusd: u64,
    ) -> Result<(), QuoteError> {
        let id = approved_id.ok_or(QuoteError::Unapproved)?;
        let mut drafts = self.drafts.lock().map_err(|_| QuoteError::State)?;
        let now = (self.now)();
        drafts.retain(|_, draft| now < draft.deadline);
        let Entry::Occupied(slot) = drafts.entry(id) else {
            return Err(QuoteError::Unavailable);
        };
        if slot.get().binding.scope != binding.scope {
            return Err(QuoteError::Unavailable);
        }
        if &slot.get().binding != binding {
            return Err(QuoteError::Mismatch);
        }
        // Only consume a fresh, server-recomputed binding for the exact displayed sum.
        // The spend ledger must still reserve atomically before submission.
        let amount = binding.items.iter().try_fold(0u64, |sum, item| sum.checked_add(item.amount_microusd));
        if amount != Some(approved_microusd) || approved_microusd > remaining_cap_microusd {
            return Err(QuoteError::InvalidAmount);
        }
        slot.remove();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};

    #[test]
    fn quote_drafts_expire_and_can_be_consumed_only_once() {
        let start = Instant::now();
        let clock = Arc::new(Mutex::new(start));
        let profile = Uuid::new_v4();
        let book = QuoteBook {
            now: Box::new({
                let clock = clock.clone();
                move || *clock.lock().unwrap()
            }),
            ..QuoteBook::new(profile)
        };
        let binding = QuoteBinding {
            scope: QuoteScope { profile, session: Uuid::new_v4(), source_work: None },
            stage: Stage::Create,
            provider: Provider::Openrouter,
            model: "catalog-model".into(),
            items: Box::new([
                Item { payload_digest: [1; 32], pricing_digest: [2; 32], amount_microusd: 3 },
                Item { payload_digest: [4; 32], pricing_digest: [2; 32], amount_microusd: 5 },
            ]),
        };
        for amounts in [[0, 0], [u64::MAX, 1], [i64::MAX as u64, 1]] {
            let mut invalid = binding.clone();
            for (item, amount) in invalid.items.iter_mut().zip(amounts) {
                item.amount_microusd = amount;
            }
            assert_eq!(book.issue(invalid), Err(QuoteError::InvalidAmount));
        }

        let draft = book.issue(binding.clone()).unwrap();
        assert_eq!((draft.count, draft.total_microusd, draft.deadline), (2, 8, start + TTL));
        let id = Some(draft.id);
        assert_eq!(book.consume(None, &binding, 8, 8), Err(QuoteError::Unapproved));
        assert_eq!(QuoteBook::new(profile).consume(id, &binding, 8, 8), Err(QuoteError::Unavailable));
        assert_eq!(book.consume(id, &binding, 7, 8), Err(QuoteError::InvalidAmount));
        assert_eq!(book.consume(id, &binding, 8, 7), Err(QuoteError::InvalidAmount));
        let mut changed_input = binding.clone();
        changed_input.items[0].payload_digest[0] ^= 1;
        assert_eq!(book.consume(id, &changed_input, 8, 8), Err(QuoteError::Mismatch));
        let mut different_work = binding.clone();
        different_work.scope.source_work = Some([3; 32]);
        assert_eq!(book.consume(id, &different_work, 8, 8), Err(QuoteError::Unavailable));
        let mut other_session = binding.clone();
        other_session.scope.session = Uuid::new_v4();
        assert_eq!(book.consume(id, &other_session, 8, 8), Err(QuoteError::Unavailable));

        let mut reordered = binding.clone();
        reordered.items.swap(0, 1);
        assert_eq!(book.consume(id, &reordered, 8, 8), Err(QuoteError::Mismatch));
        let mut repriced = binding.clone();
        repriced.items[0].pricing_digest = [6; 32];
        assert_eq!(book.consume(id, &repriced, 8, 8), Err(QuoteError::Mismatch));
        repriced = binding.clone();
        repriced.items[0].amount_microusd += 1;
        repriced.items[1].amount_microusd -= 1;
        assert_eq!(book.consume(id, &repriced, 8, 8), Err(QuoteError::Mismatch));

        *clock.lock().unwrap() = draft.deadline - Duration::from_nanos(1);
        let barrier = Barrier::new(2);
        let consume = || {
            barrier.wait();
            book.consume(id, &binding, 8, 8)
        };
        let (first, second) = std::thread::scope(|scope| {
            let first = scope.spawn(consume);
            let second = scope.spawn(consume);
            (first.join().unwrap(), second.join().unwrap())
        });
        assert!(matches!(
            (first, second),
            (Ok(()), Err(QuoteError::Unavailable)) | (Err(QuoteError::Unavailable), Ok(()))
        ));

        let expiring = book.issue(binding.clone()).unwrap();
        let live = book.issue(binding.clone()).unwrap();
        for _ in 2..CAPACITY {
            book.issue(binding.clone()).unwrap();
        }
        assert_eq!(book.issue(binding.clone()), Err(QuoteError::Full));
        assert_eq!(book.consume(Some(live.id), &binding, 8, 8), Ok(()));
        book.issue(binding.clone()).unwrap();
        *clock.lock().unwrap() = expiring.deadline;
        assert_eq!(book.consume(Some(expiring.id), &binding, 8, 8), Err(QuoteError::Unavailable));
        let next = book.issue(binding.clone()).unwrap();
        *clock.lock().unwrap() = next.deadline + Duration::from_nanos(1);
        assert!(book.issue(binding.clone()).is_ok());
        assert_eq!(book.consume(Some(next.id), &binding, 8, 8), Err(QuoteError::Unavailable));
    }
}
