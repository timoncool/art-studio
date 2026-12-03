//! Decisions for a journaled work transfer. The executor owns observation and persistence.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Direction {
    MoveToTrash,
    Restore,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Slot {
    Missing,
    // Match the recorded identity of this payload, not just the work ID or path.
    Recorded,
    Other,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Locations {
    pub(super) active: Slot,
    pub(super) staged: Slot,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Payload {
    Image,
    Sidecar,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Next {
    // Execute one atomic transfer without replacement, then observe both payloads again.
    Transfer(Payload),
    Staged,
    Restored,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Conflict {
    SourceChanged,
    DestinationOccupied,
    MissingPayload,
}

pub(super) fn next(
    direction: Direction,
    image: Locations,
    sidecar: Locations,
) -> Result<Next, (Payload, Conflict)> {
    let mut pending = None;
    for (payload, locations) in [(Payload::Image, image), (Payload::Sidecar, sidecar)] {
        let (source, destination) = match direction {
            Direction::MoveToTrash => (locations.active, locations.staged),
            Direction::Restore => (locations.staged, locations.active),
        };
        match (source, destination) {
            (Slot::Missing, Slot::Recorded) => {}
            (Slot::Recorded, Slot::Missing) => {
                pending.get_or_insert(payload);
            }
            (Slot::Other, _) => return Err((payload, Conflict::SourceChanged)),
            (Slot::Missing, Slot::Missing) => return Err((payload, Conflict::MissingPayload)),
            (_, Slot::Other) | (Slot::Recorded, Slot::Recorded) => {
                return Err((payload, Conflict::DestinationOccupied));
            }
        }
    }
    Ok(match (pending, direction) {
        (Some(payload), _) => Next::Transfer(payload),
        (None, Direction::MoveToTrash) => Next::Staged,
        (None, Direction::Restore) => Next::Restored,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use Conflict::{DestinationOccupied, MissingPayload, SourceChanged};
    use Payload::{Image, Sidecar};
    use Slot::{Missing, Other, Recorded};

    #[test]
    fn all_payload_transitions() {
        let cases = [
            (Missing, Missing, Err(MissingPayload)),
            (Missing, Recorded, Ok(false)),
            (Missing, Other, Err(DestinationOccupied)),
            (Recorded, Missing, Ok(true)),
            (Recorded, Recorded, Err(DestinationOccupied)),
            (Recorded, Other, Err(DestinationOccupied)),
            (Other, Missing, Err(SourceChanged)),
            (Other, Recorded, Err(SourceChanged)),
            (Other, Other, Err(SourceChanged)),
        ];
        for (direction, complete) in [
            (Direction::MoveToTrash, Next::Staged),
            (Direction::Restore, Next::Restored),
        ] {
            let locations = |source, destination| match direction {
                Direction::MoveToTrash => Locations { active: source, staged: destination },
                Direction::Restore => Locations { active: destination, staged: source },
            };
            for (image_source, image_destination, image) in cases {
                for (sidecar_source, sidecar_destination, sidecar) in cases {
                    let expected = match (image, sidecar) {
                        (Err(conflict), _) => Err((Image, conflict)),
                        (_, Err(conflict)) => Err((Sidecar, conflict)),
                        (Ok(true), _) => Ok(Next::Transfer(Image)),
                        (Ok(false), Ok(true)) => Ok(Next::Transfer(Sidecar)),
                        (Ok(false), Ok(false)) => Ok(complete),
                    };
                    assert_eq!(
                        next(
                            direction,
                            locations(image_source, image_destination),
                            locations(sidecar_source, sidecar_destination),
                        ),
                        expected,
                        "{direction:?}: image {image_source:?} -> {image_destination:?}, \
                         sidecar {sidecar_source:?} -> {sidecar_destination:?}",
                    );
                }
            }
        }
    }
}
