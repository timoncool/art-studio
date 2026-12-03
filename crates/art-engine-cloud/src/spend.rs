use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use uuid::Uuid;

use crate::{catalog::valid_model_id, CloudError, Provider};

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub struct Quote {
    pub estimated_microusd: Option<u64>,
    pub exact: bool,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpendStatus {
    Reserved,
    Settled,
    Failed,
    Pending,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpendEntry {
    pub id: Uuid,
    pub provider: Provider,
    pub model: String,
    pub utc_time: DateTime<Utc>,
    pub provider_task_id: Option<Uuid>,
    pub estimated_microusd: Option<u64>,
    pub estimate_exact: bool,
    pub actual_microusd: Option<u64>,
    pub status: SpendStatus,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Book {
    version: u32,
    entries: Vec<SpendEntry>,
}

pub struct SpendLedger {
    dir: PathBuf,
    daily_limit_microusd: u64,
    clock: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>,
}

impl SpendLedger {
    pub fn open(dir: &Path, daily_limit_microusd: u64) -> Result<Self, CloudError> {
        Self::with_clock(dir, daily_limit_microusd, Utc::now)
    }

    pub(crate) fn with_clock(
        dir: &Path,
        daily_limit_microusd: u64,
        clock: impl Fn() -> DateTime<Utc> + Send + Sync + 'static,
    ) -> Result<Self, CloudError> {
        fs::create_dir_all(dir).map_err(|_| CloudError::LedgerFailed)?;
        let ledger = Self {
            dir: dir.to_path_buf(),
            daily_limit_microusd,
            clock: Arc::new(clock),
        };
        let mut lock = ledger.lock(true)?;
        let mut marker = Vec::new();
        lock.read_to_end(&mut marker).map_err(|_| CloudError::LedgerFailed)?;
        match marker.as_slice() {
            b"1" => {
                ledger.read()?;
            }
            b"" => {
                match ledger.path().try_exists().map_err(|_| CloudError::LedgerFailed)? {
                    true => { ledger.read()?; }
                    false => ledger.write(&Book { version: 1, entries: Vec::new() })?,
                }
                lock.write_all(b"1").and_then(|_| lock.sync_all()).map_err(|_| CloudError::LedgerFailed)?;
            }
            _ => return Err(CloudError::LedgerFailed),
        }
        Ok(ledger)
    }

    fn path(&self) -> PathBuf {
        self.dir.join("cloud-spend.json")
    }

    fn lock(&self, create: bool) -> Result<File, CloudError> {
        // The lock is on a separate file whose identity survives atomic replacements of the ledger.
        let file = OpenOptions::new()
            .read(true).write(true).create(create).truncate(false)
            .open(self.dir.join("cloud-spend.lock"))
            .map_err(|_| CloudError::LedgerFailed)?;
        file.lock().map_err(|_| CloudError::LedgerFailed)?;
        Ok(file)
    }

    fn read(&self) -> Result<Book, CloudError> {
        let file = File::open(self.path()).map_err(|_| CloudError::LedgerFailed)?;
        let book: Book = serde_json::from_reader(std::io::BufReader::new(file))
            .map_err(|_| CloudError::LedgerFailed)?;
        let mut ids = HashSet::new();
        if book.version != 1 || book.entries.iter().any(|entry| {
            entry.id.is_nil() || !ids.insert(entry.id) || !valid_model_id(entry.provider, &entry.model)
                || (entry.estimate_exact && entry.estimated_microusd.is_none())
                || (entry.status == SpendStatus::Settled) != entry.actual_microusd.is_some()
        }) {
            return Err(CloudError::LedgerFailed);
        }
        Ok(book)
    }

    fn write(&self, book: &Book) -> Result<(), CloudError> {
        let mut file = NamedTempFile::new_in(&self.dir).map_err(|_| CloudError::LedgerFailed)?;
        serde_json::to_writer(file.as_file_mut(), book).map_err(|_| CloudError::LedgerFailed)?;
        file.as_file().sync_all().map_err(|_| CloudError::LedgerFailed)?;
        file.persist(self.path()).map_err(|_| CloudError::LedgerFailed)?;
        #[cfg(unix)]
        File::open(&self.dir).and_then(|dir| dir.sync_all()).map_err(|_| CloudError::LedgerFailed)?;
        Ok(())
    }

    pub fn spend_log(&self, day: NaiveDate) -> Result<Vec<SpendEntry>, CloudError> {
        let _lock = self.lock(false)?;
        Ok(self.read()?.entries.into_iter().filter(|entry| entry.utc_time.date_naive() == day).collect())
    }

    pub(crate) fn reserve(
        &self,
        provider: Provider,
        model: &str,
        quote: Quote,
        provider_task_id: Option<Uuid>,
    ) -> Result<Uuid, CloudError> {
        let _lock = self.lock(false)?;
        let mut book = self.read()?;
        let utc_time = (self.clock)();
        if self.daily_limit_microusd != 0 {
            let estimate = quote.estimated_microusd.filter(|_| quote.exact).ok_or(CloudError::PriceUnknown)?;
            let total = book.entries.iter()
                .filter(|entry| entry.utc_time.date_naive() == utc_time.date_naive() && entry.status != SpendStatus::Failed)
                .try_fold(estimate, |total, entry| {
                    let held = entry.actual_microusd
                        .or_else(|| entry.estimated_microusd.filter(|_| entry.estimate_exact))
                        .ok_or(CloudError::CostPending)?;
                    total.checked_add(held).ok_or(CloudError::DailyCap)
                })?;
            if total > self.daily_limit_microusd {
                return Err(CloudError::DailyCap);
            }
        }
        let id = Uuid::new_v4();
        book.entries.push(SpendEntry {
            id, provider, model: model.into(), utc_time, provider_task_id,
            estimated_microusd: quote.estimated_microusd,
            estimate_exact: quote.exact,
            actual_microusd: None,
            status: SpendStatus::Reserved,
        });
        self.write(&book)?;
        Ok(id)
    }

    pub(crate) fn record(
        &self,
        id: Uuid,
        status: SpendStatus,
        actual: Option<u64>,
        task: Option<Uuid>,
    ) -> Result<(), CloudError> {
        self.update(id, status, actual, task, false)
    }

    /// Reconcile with an independently verified charge, or with proof no charge was incurred.
    /// The caller must ensure the job is no longer running before reconciling a reservation.
    pub fn reconcile(&self, id: Uuid, actual_microusd: Option<u64>) -> Result<(), CloudError> {
        let status = if actual_microusd.is_some() { SpendStatus::Settled } else { SpendStatus::Failed };
        self.update(id, status, actual_microusd, None, true)
    }

    fn update(
        &self,
        id: Uuid,
        status: SpendStatus,
        actual: Option<u64>,
        task: Option<Uuid>,
        reconcile: bool,
    ) -> Result<(), CloudError> {
        let _lock = self.lock(false)?;
        let mut book = self.read()?;
        let entry = book.entries.iter_mut().find(|entry| entry.id == id).ok_or(CloudError::LedgerFailed)?;
        if !(entry.status == SpendStatus::Reserved || (reconcile && entry.status == SpendStatus::Pending))
            || (status == SpendStatus::Settled) != actual.is_some()
        {
            return Err(CloudError::LedgerFailed);
        }
        entry.status = status;
        entry.actual_microusd = actual;
        entry.provider_task_id = task.or(entry.provider_task_id);
        self.write(&book)
    }
}

pub(crate) fn microusd(scaled: f64) -> Option<u64> {
    (scaled.is_finite() && scaled >= 0.0 && scaled.ceil() < u64::MAX as f64)
        .then(|| scaled.ceil() as u64)
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Decimal {
    coefficient: u128,
    scale: u32,
}

impl Decimal {
    pub(crate) const ZERO: Self = Self { coefficient: 0, scale: 0 };

    pub(crate) fn parse(text: &str) -> Option<Self> {
        if text.len() > 80 {
            return None;
        }
        let (mantissa, exponent) = match text.split_once(['e', 'E']) {
            Some((mantissa, exponent)) => (mantissa, exponent.parse::<i32>().ok()?),
            None => (text, 0),
        };
        let (whole, fraction) = match mantissa.split_once('.') {
            Some((whole, fraction)) if !fraction.is_empty() => (whole, fraction),
            Some(_) => return None,
            None => (mantissa, ""),
        };
        if whole.is_empty() || !(-38..=38).contains(&exponent) {
            return None;
        }
        let coefficient = whole.bytes().chain(fraction.bytes()).try_fold(0_u128, |total, digit| {
            if !digit.is_ascii_digit() {
                return None;
            }
            total.checked_mul(10)?.checked_add(u128::from(digit - b'0'))
        })?;
        let scale = fraction.len() as i32 - exponent;
        if scale < 0 {
            return Some(Self {
                coefficient: coefficient.checked_mul(10_u128.checked_pow(scale.unsigned_abs())?)?,
                scale: 0,
            });
        }
        Self::normalized(coefficient, scale as u32)
    }

    fn normalized(mut coefficient: u128, mut scale: u32) -> Option<Self> {
        while scale > 0 && coefficient.is_multiple_of(10) {
            coefficient /= 10;
            scale -= 1;
        }
        (scale <= 38).then_some(Self { coefficient, scale })
    }

    pub(crate) fn checked_add(self, other: Self) -> Option<Self> {
        let scale = self.scale.max(other.scale);
        let align = |value: Self| value.coefficient.checked_mul(10_u128.checked_pow(scale - value.scale)?);
        Self::normalized(align(self)?.checked_add(align(other)?)?, scale)
    }

    pub(crate) fn checked_mul(self, quantity: u64, quantity_scale: u32) -> Option<Self> {
        let quantity = Self::normalized(u128::from(quantity), quantity_scale)?;
        Self::normalized(self.coefficient.checked_mul(quantity.coefficient)?, self.scale + quantity.scale)
    }

    pub(crate) fn microusd(self) -> Option<u64> {
        let units = if self.scale <= 6 {
            self.coefficient.checked_mul(10_u128.pow(6 - self.scale))?
        } else {
            self.coefficient.div_ceil(10_u128.pow(self.scale - 6))
        };
        u64::try_from(units).ok()
    }
}

/// Sums a complete schedule of USD rates and integer billable quantities.
/// An empty schedule is unknown. The caller must reject unsupported billing units
/// before passing a schedule to this function.
pub(crate) fn quote_microusd<'a>(
    lines: impl IntoIterator<Item = (&'a str, u64)>,
) -> Result<Option<u64>, CloudError> {
    let mut total = Decimal::ZERO;
    let mut has_rates = false;
    for (rate, quantity) in lines {
        let charge = Decimal::parse(rate)
            .and_then(|rate| rate.checked_mul(quantity, 0))
            .ok_or(CloudError::PriceUnknown)?;
        total = total.checked_add(charge).ok_or(CloudError::PriceUnknown)?;
        has_rates = true;
    }
    if has_rates {
        total.microusd().map(Some).ok_or(CloudError::PriceUnknown)
    } else {
        Ok(None)
    }
}

#[cfg(test)]
mod quote_tests {
    use super::*;

    #[test]
    fn sums_integer_quantities_before_rounding_up() {
        assert_eq!(quote_microusd([("0.000123", 1)]), Ok(Some(123)));
        assert_eq!(quote_microusd([("0.0001231", 1)]), Ok(Some(124)));
        assert_eq!(
            quote_microusd([("0.000123", 2), ("0.0001231", 3)]),
            Ok(Some(616))
        );
        assert_eq!(quote_microusd([("5e-7", 1), ("0.0000005", 1)]), Ok(Some(1)));
    }

    #[test]
    fn distinguishes_no_schedule_from_known_zero() {
        assert_eq!(quote_microusd([]), Ok(None));
        assert_eq!(quote_microusd([("0", u64::MAX), ("0.000123", 0)]), Ok(Some(0)));
    }

    #[test]
    fn rejects_bad_rates_and_overflow() {
        for rates in [
            [("-1", 0), ("0", 1)],
            [("null", 1), ("0", 1)],
            [("340282366920938463463374607431768211455", 2), ("0", 1)],
            [("340282366920938463463374607431768211455", 1), ("1", 1)],
            [("18446744073709.551615", 1), ("1e-7", 1)],
        ] {
            assert_eq!(quote_microusd(rates), Err(CloudError::PriceUnknown));
        }
        assert_eq!(
            quote_microusd([("18446744073709.551615", 1)]),
            Ok(Some(u64::MAX))
        );
    }
}
