use super::*;

fn alone() -> std::sync::MutexGuard<'static, ()> {
    test_alone()
}

#[test]
fn versions_compare_by_their_numbers() {
    assert!(is_newer("1.2.0", "1.1.9"));
    assert!(is_newer("1.10.0", "1.9.0"));
    assert!(is_newer("v2.0", "1.9.9"));
    assert!(is_newer("1.0.1", "1.0"));
    assert!(!is_newer("1.0.0", "1.0"));
    assert!(!is_newer("1.0.0-beta", "1.0.0"));
    assert!(!is_newer("0.9.0", "1.0.0"));
    assert!(!is_newer("nightly", "1.0.0"));
    assert!(!is_newer("", "1.0.0"));
}

#[test]
fn an_offer_is_postponed_for_a_week_and_comes_back() {
    let mut stored = Stored::default();
    assert!(!stored.is_postponed(PROGRAM, 1000));
    stored.postponed.insert(PROGRAM.into(), 1000 + POSTPONE_SECONDS);
    assert!(stored.is_postponed(PROGRAM, 1000));
    assert!(stored.is_postponed(PROGRAM, 1000 + POSTPONE_SECONDS - 1));
    assert!(!stored.is_postponed(PROGRAM, 1000 + POSTPONE_SECONDS), "after the week the offer is shown again");
    assert!(!stored.is_postponed("engine-a", 1000), "another offer is not put off with it");
}

#[test]
fn the_news_of_a_version_is_shown_once() {
    let root = tempfile::tempdir().unwrap();
    note_start(root.path(), "1.0.0").unwrap();
    assert_eq!(Stored::load(root.path()).unwrap().whats_new("1.0.0"), None, "a first start has no news");
    assert_eq!(Stored::load(root.path()).unwrap().whats_new("1.1.0"), Some("1.1.0".into()), "an update brings them");
    note_start(root.path(), "1.1.0").unwrap();
    assert_eq!(Stored::load(root.path()).unwrap().whats_new("1.1.0"), Some("1.1.0".into()), "starting again does not mark them seen");
    mark_seen(root.path(), "1.1.0").unwrap();
    assert_eq!(Stored::load(root.path()).unwrap().whats_new("1.1.0"), None, "seen once, not shown again");
}

#[test]
fn a_stored_file_that_does_not_parse_is_an_error_not_an_empty_state() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("updates.json"), "{ not json").unwrap();
    assert!(Stored::load(root.path()).unwrap_err().contains("updates.json"));
}

#[test]
fn the_view_offers_only_a_newer_version_and_marks_what_is_postponed() {
    let _alone = alone();
    let mut stored = Stored::default();
    let engines = vec![("engine-a".to_string(), "Engine A".to_string(), "new build".to_string(), 123)];
    offer("1.2.0", Some("notes".into()), true);
    let seen = view("1.1.0", &stored, engines.clone(), 10);
    assert_eq!(seen.program.as_ref().map(|p| (p.offer.version.as_str(), p.postponed)), Some(("1.2.0", false)));
    assert_eq!(seen.engines[0].bytes, 123);
    assert!(!seen.engines[0].postponed);

    stored.postponed.insert(PROGRAM.into(), 10 + POSTPONE_SECONDS);
    stored.postponed.insert("engine-a".into(), 10 + POSTPONE_SECONDS);
    let seen = view("1.1.0", &stored, engines.clone(), 11);
    assert!(seen.program.as_ref().unwrap().postponed && seen.engines[0].postponed);

    let seen = view("1.2.0", &stored, engines, 11);
    assert!(seen.program.is_none(), "the version that is running is not offered to itself");
}

#[test]
fn installing_needs_an_offer_and_a_shell() {
    let _alone = alone();
    assert_eq!(request_check(), None, "no shell, nobody to ask");
    assert_eq!(live().asked, Check::default(), "no shell, no round");
    assert!(!request_install());
    let installed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let checked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (i, c) = (installed.clone(), checked.clone());
    set_hooks(move || { c.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }, move || { i.fetch_add(1, std::sync::atomic::Ordering::SeqCst); });
    assert_eq!(request_check(), Some(1));
    assert!(!request_install(), "nothing was offered");
    offer("2.0.0", None, false);
    assert!(request_install());
    assert_eq!((checked.load(std::sync::atomic::Ordering::SeqCst), installed.load(std::sync::atomic::Ordering::SeqCst)), (1, 1));
    report_progress(5, Some(10));
    assert_eq!(live().progress, Some(Progress::Downloading { done: 5, total: Some(10) }));
    report_failure("install_failed", "signature");
    assert_eq!(live().progress, Some(Progress::Failed { code: "install_failed".into(), detail: "signature".into() }));
    report_check_failed("dns");
    assert_eq!(live().progress, Some(Progress::CheckFailed { detail: "dns".into() }));
    assert!(!live().checked, "a failed check is not an answer");
    none_found();
    assert_eq!(live().progress, None);
}

#[test]
fn an_asked_check_is_checking_before_the_shell_runs_and_each_answer_ends_its_round() {
    let _alone = alone();
    let seen_by_hook = Arc::new(Mutex::new(Vec::new()));
    let seen = seen_by_hook.clone();
    set_hooks(move || seen.lock().unwrap().push(live().asked), || {});

    assert_eq!(request_check(), Some(1));
    assert_eq!(seen_by_hook.lock().unwrap().as_slice(), &[Check { round: 1, state: CheckState::Checking }], "the shell sees the round already running");
    none_found();
    assert_eq!(view("1.0.0", &Stored::default(), vec![], 0).check, Check { round: 1, state: CheckState::Done });

    assert_eq!(request_check(), Some(2));
    offer("2.0.0", None, true);
    assert_eq!(live().asked, Check { round: 2, state: CheckState::Done });

    assert_eq!(request_check(), Some(3));
    report_check_failed("dns");
    assert_eq!(live().asked, Check { round: 3, state: CheckState::Failed });
    none_found();
    assert_eq!(live().asked, Check { round: 3, state: CheckState::Failed }, "an answer after the round ended does not rewrite it");
}

#[test]
fn a_check_skipped_offline_ends_only_an_asked_round() {
    let _alone = alone();
    check_skipped_offline();
    let (asked, progress) = {
        let live = live();
        (live.asked, live.progress.clone())
    };
    assert_eq!((asked, progress), (Check::default(), None), "the shell's own check at start shows nothing");

    set_hooks(|| {}, || {});
    assert_eq!(request_check(), Some(1));
    check_skipped_offline();
    assert_eq!(live().asked, Check { round: 1, state: CheckState::Failed });
    let progress = live().progress.clone();
    assert!(matches!(progress, Some(Progress::CheckFailed { ref detail }) if !detail.is_empty()), "{progress:?}");
}

#[test]
fn a_check_that_timed_out_ends_its_round_as_failed_with_the_wait_named_and_can_be_asked_again() {
    let _language = crate::i18n::test_language("en");
    let _alone = alone();
    set_hooks(|| {}, || {});
    assert_eq!(request_check(), Some(1));
    assert_eq!(live().asked, Check { round: 1, state: CheckState::Checking });

    report_check_timed_out(30);
    let (asked, checked, progress) = {
        let live = live();
        (live.asked, live.checked, live.progress.clone())
    };
    assert_eq!(asked, Check { round: 1, state: CheckState::Failed }, "the round no longer reads as checking");
    assert!(!checked, "a timed-out check does not count as an answer");
    assert_eq!(progress, Some(Progress::CheckFailed { detail: "the release site gave no answer within 30 seconds".into() }));

    none_found();
    assert_eq!(live().asked, Check { round: 1, state: CheckState::Failed }, "a late answer does not rewrite the ended round");

    assert_eq!(request_check(), Some(2), "the check can be asked again");
    assert_eq!(live().asked, Check { round: 2, state: CheckState::Checking });
}
