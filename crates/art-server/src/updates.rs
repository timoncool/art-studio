//! Updates as the window shows them: the program's own (offered by the shell, which holds the signed updater), the
//! engines' (a component of the manifest that has an earlier version on the disk), what to postpone, and the
//! "What's new" that is shown once after the version changed.

mod store;
mod version;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::Serialize;

pub(crate) use store::{Stored, POSTPONE_SECONDS};
pub(crate) use version::is_newer;

/// The id the program's own update is postponed by; an engine's is the id of its component.
pub(crate) const PROGRAM: &str = "program";

/// An update of the program the shell found.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Offer {
    pub version: String,
    pub notes: Option<String>,
    /// Whether the shell can install it in place; otherwise the person is taken to the release's page.
    pub in_place: bool,
}

/// Where the installation of an offered update stands.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Progress {
    Idle,
    Downloading { done: u64, total: Option<u64> },
    /// The installation did not happen: `code` is `install_failed` (the detail is the installer's own words) or
    /// `no_update_found`.
    Failed { code: String, detail: String },
    /// The check for a newer version could not be made: the answer "nothing newer" is not known.
    CheckFailed { detail: String },
}

/// How a check asked through the service stands.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum CheckState {
    #[default]
    Idle,
    Checking,
    /// The check ended with an answer: an offer or nothing newer.
    Done,
    Failed,
}

/// The last check asked through the service: `round` grows with every ask, so an answer can be told from an older one.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Default)]
pub struct Check {
    pub round: u64,
    pub state: CheckState,
}

type Hook = Arc<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct Live {
    offer: Option<Offer>,
    progress: Option<Progress>,
    check: Option<Hook>,
    install: Option<Hook>,
    checked: bool,
    asked: Check,
}

static LIVE: Mutex<Live> = Mutex::new(Live {
    offer: None,
    progress: None,
    check: None,
    install: None,
    checked: false,
    asked: Check { round: 0, state: CheckState::Idle },
});

/// Ends the asked check with `state` when one is running; a check the shell makes by itself has no round.
fn end_asked(live: &mut Live, state: CheckState) {
    if live.asked.state == CheckState::Checking {
        live.asked.state = state;
    }
}

fn live() -> std::sync::MutexGuard<'static, Live> {
    LIVE.lock().unwrap_or_else(|p| p.into_inner())
}

/// The shell tells that a newer version of the program exists.
pub fn offer(version: &str, notes: Option<String>, in_place: bool) {
    let mut live = live();
    live.offer = Some(Offer { version: version.to_string(), notes, in_place });
    live.checked = true;
    live.progress = None;
    end_asked(&mut live, CheckState::Done);
}

/// The shell tells that its check ended with nothing newer.
pub fn none_found() {
    let mut live = live();
    live.offer = None;
    live.checked = true;
    if matches!(live.progress, Some(Progress::CheckFailed { .. })) {
        live.progress = None;
    }
    end_asked(&mut live, CheckState::Done);
}

/// The shell tells that its check could not be made, and why.
pub fn report_check_failed(detail: &str) {
    let mut live = live();
    live.checked = false;
    live.progress = Some(Progress::CheckFailed { detail: detail.to_string() });
    end_asked(&mut live, CheckState::Failed);
}

/// The shell's check got no answer from the release feed within `seconds`: it ends as a failed check whose words
/// name the wait, so a stalled connection never leaves an asked round checking.
pub fn report_check_timed_out(seconds: u64) {
    report_check_failed(&crate::i18n::text("update-check-timeout", &[("seconds", seconds.to_string())]));
}

/// The shell skipped its check because the mode without the network is on. A check asked through the service ends
/// as failed with the words of that mode; the shell's own check at start leaves nothing to show.
pub fn check_skipped_offline() {
    let mut live = live();
    if live.asked.state == CheckState::Checking {
        live.progress = Some(Progress::CheckFailed { detail: crate::i18n::text("network-offline", &[]) });
        live.asked.state = CheckState::Failed;
    }
}

/// The shell gives the two things only it can do: ask the updater, and install what it found.
pub fn set_hooks(check: impl Fn() + Send + Sync + 'static, install: impl Fn() + Send + Sync + 'static) {
    let mut live = live();
    live.check = Some(Arc::new(check));
    live.install = Some(Arc::new(install));
}

/// The shell tells how much of the installer is downloaded.
pub fn report_progress(done: u64, total: Option<u64>) {
    live().progress = Some(Progress::Downloading { done, total });
}

/// The shell tells that the installation did not happen, and why.
pub fn report_failure(code: &str, detail: &str) {
    live().progress = Some(Progress::Failed { code: code.to_string(), detail: detail.to_string() });
}

pub(crate) fn current_offer() -> Option<Offer> {
    live().offer.clone()
}

/// Asks the shell to check now and gives the round of this ask; `None` when there is no shell to ask (the service
/// on its own). The round is marked as checking before the shell is asked, so its answer cannot come first.
pub(crate) fn request_check() -> Option<u64> {
    let (hook, round) = {
        let mut live = live();
        let hook = live.check.clone()?;
        live.asked = Check { round: live.asked.round + 1, state: CheckState::Checking };
        (hook, live.asked.round)
    };
    hook();
    Some(round)
}

/// Asks the shell to install the offered update; `false` when there is none or no shell.
pub(crate) fn request_install() -> bool {
    let (offered, hook) = {
        let live = live();
        (live.offer.is_some(), live.install.clone())
    };
    match (offered, hook) {
        (true, Some(hook)) => {
            hook();
            true
        }
        _ => false,
    }
}

/// An update of an engine: a component of the manifest the release replaces.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct EngineOffer {
    pub id: String,
    pub name: String,
    pub reason: String,
    /// What is still to be downloaded, in bytes.
    pub bytes: u64,
    pub postponed: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct View {
    pub current: String,
    pub checked: bool,
    pub check: Check,
    pub program: Option<ProgramView>,
    pub engines: Vec<EngineOffer>,
    /// The version whose news is shown once; absent when the person has seen it.
    pub whats_new: Option<String>,
    pub progress: Progress,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct ProgramView {
    #[serde(flatten)]
    pub offer: Offer,
    pub postponed: bool,
}

/// The state of every update at `now` (unix seconds). The engine offers come from the manifest, the rest from
/// what the shell told and what was stored.
pub(crate) fn view(current: &str, stored: &Stored, engines: Vec<(String, String, String, u64)>, now: i64) -> View {
    let offered = current_offer().filter(|offer| is_newer(&offer.version, current));
    let (live_progress, checked, check) = {
        let live = live();
        (live.progress.clone(), live.checked, live.asked)
    };
    View {
        current: current.to_string(),
        checked,
        check,
        program: offered.map(|offer| ProgramView { postponed: stored.is_postponed(PROGRAM, now), offer }),
        engines: engines.into_iter().map(|(id, name, reason, bytes)| EngineOffer { postponed: stored.is_postponed(&id, now), id, name, reason, bytes }).collect(),
        whats_new: stored.whats_new(current),
        progress: live_progress.unwrap_or(Progress::Idle),
    }
}

/// Stores that the person has seen the news of `current`.
pub(crate) fn mark_seen(root: &Path, current: &str) -> Result<(), String> {
    let mut stored = Stored::load(root)?;
    stored.last_seen_version = Some(current.to_string());
    stored.save(root)
}

/// The first start of an installation has no news to show: the version is noted as seen.
pub fn note_start(root: &Path, current: &str) -> Result<(), String> {
    let stored = Stored::load(root)?;
    if stored.last_seen_version.is_none() {
        mark_seen(root, current)?;
    }
    Ok(())
}

/// Puts an offer off for a week.
pub(crate) fn postpone(root: &Path, id: &str, now: i64) -> Result<BTreeMap<String, i64>, String> {
    let mut stored = Stored::load(root)?;
    stored.postponed.insert(id.to_string(), now + POSTPONE_SECONDS);
    stored.save(root)?;
    Ok(stored.postponed)
}

/// The offer and the hooks are the process's: a test that sets them holds this for its whole body.
#[cfg(test)]
pub(crate) static TEST_LOCK: Mutex<()> = Mutex::new(());

/// Holds [`TEST_LOCK`] with nothing offered and no shell.
#[cfg(test)]
pub(crate) fn test_alone() -> std::sync::MutexGuard<'static, ()> {
    let guard = TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    *live() = Live::default();
    guard
}

#[cfg(test)]
mod tests;
