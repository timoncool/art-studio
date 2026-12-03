use super::*;

fn input(name: &str) -> DatasetInput {
    DatasetInput {
        name: name.into(),
        items: vec![DatasetItem {
            image: "subject/sample.png".into(),
            caption: "subject".into(),
        }],
    }
}

#[test]
fn dataset_store_preserves_ids_and_rejects_failed_updates() {
    let root = tempfile::tempdir().unwrap();
    let service = TrainerService::new(root.path().to_owned());
    let dataset = service.put_dataset(None, input("first")).unwrap();
    let mut invalid = input("bad");
    invalid.items[0].image = "../escape.png".into();
    assert!(matches!(
        service.put_dataset(Some(dataset.id), invalid),
        Err(Error::Invalid)
    ));
    let after = TrainerService::new(root.path().to_owned());
    assert_eq!(after.dataset(dataset.id).unwrap().name, "first");
    assert_eq!(
        after
            .put_dataset(Some(dataset.id), input("updated"))
            .unwrap()
            .id,
        dataset.id
    );
    after.delete_dataset(dataset.id).unwrap();
    assert!(TrainerService::new(root.path().to_owned())
        .datasets()
        .unwrap()
        .is_empty());
}

async fn until(
    receiver: &mut watch::Receiver<JobSnapshot>,
    test: impl Fn(&JobSnapshot) -> bool,
) -> JobSnapshot {
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let state = receiver.borrow_and_update().clone();
            if test(&state) {
                return state;
            }
            receiver.changed().await.unwrap();
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn cancels_and_resumes_at_fifo_tail_with_separate_attempt_streams() {
    let root = tempfile::tempdir().unwrap();
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let mut service = TrainerService::new(root.path().to_owned());
    service.gate = Some(gate.clone());
    let service = Arc::new(service);
    let first = service.put_dataset(None, input("first")).unwrap();
    let second = service.put_dataset(None, input("second")).unwrap();
    let submit = |dataset_id| {
        service
            .enqueue(JobRequest {
                dataset_id,
                steps: 3,
                checkpoint_every: 1,
            })
            .unwrap()
    };
    let a = submit(first.id);
    let b = submit(second.id);
    let c = submit(second.id);
    let mut a_events = service.subscribe(a.id).unwrap();
    let mut c_events = service.subscribe(c.id).unwrap();
    until(&mut a_events, |s| s.state == JobState::Running).await;
    assert!(service.job(c.id).unwrap().state == JobState::Queued);
    assert!(service.cancel(b.id).unwrap().state == JobState::Cancelled);
    gate.add_permits(1);
    until(&mut a_events, |s| s.step == 1).await;
    service.cancel(a.id).unwrap();
    let retry = service.resume(a.id, ResumeRequest::default()).unwrap();
    assert_eq!((retry.attempt, retry.step), (2, 1));
    assert!(matches!(
        service.resume(a.id, ResumeRequest::default()),
        Err(Error::Conflict)
    ));
    assert!(a_events.borrow().state == JobState::Cancelled);
    assert_eq!(a_events.borrow().attempt, 1);

    gate.add_permits(1);
    until(&mut c_events, |s| s.state == JobState::Running).await;
    assert!(service.job(a.id).unwrap().state == JobState::Queued);
    gate.add_permits(3);
    until(&mut c_events, |s| s.state == JobState::Done).await;
    let mut retry_events = service.subscribe(a.id).unwrap();
    until(&mut retry_events, |s| s.state == JobState::Running).await;
    gate.add_permits(2);
    let done = until(&mut retry_events, |s| s.state == JobState::Done).await;
    assert_eq!(
        (done.attempt, done.step, done.checkpoints),
        (2, 3, vec![1, 2, 3])
    );
    assert_eq!(service.job(b.id).unwrap().step, 0);
}
