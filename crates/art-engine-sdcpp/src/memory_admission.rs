#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Admission {
    Unknown,
    Insufficient,
    Fits { remaining_bytes: u64 },
}

pub(crate) const fn mib_to_bytes(mib: u64) -> Option<u64> {
    mib.checked_mul(1 << 20)
}

/// An arbiter budget is already capped and net of any reserve. This is a check of the supplied
/// planning estimates; native workspace usage and weight placement are established at runtime.
pub(crate) fn admit_budget(
    budget_bytes: Option<u64>,
    workspace_estimate_bytes: u64,
    weights_estimate_bytes: u64,
) -> Admission {
    admit(
        budget_bytes,
        None,
        0,
        Some(workspace_estimate_bytes),
        weights_estimate_bytes,
    )
}

/// The available bytes and optional gross limit both precede reservation and workspace charges.
/// Workspace includes any staging that overlaps the resident allocation.
pub(crate) fn admit(
    available_bytes: Option<u64>,
    limit_bytes: Option<u64>,
    reserved_bytes: u64,
    workspace_bytes: Option<u64>,
    resident_bytes: u64,
) -> Admission {
    let (Some(available_bytes), Some(workspace_bytes)) = (available_bytes, workspace_bytes) else {
        return Admission::Unknown;
    };
    let capacity = available_bytes.min(limit_bytes.unwrap_or(u64::MAX));
    let remaining = capacity
        .checked_sub(reserved_bytes)
        .and_then(|bytes| bytes.checked_sub(workspace_bytes))
        .and_then(|bytes| bytes.checked_sub(resident_bytes));

    match remaining {
        Some(remaining_bytes) => Admission::Fits { remaining_bytes },
        None => Admission::Insufficient,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_arbiter_budget_is_used_without_an_additional_reserve() {
        assert_eq!(admit_budget(None, 3, 5), Admission::Unknown);
        assert_eq!(admit_budget(Some(7), 3, 5), Admission::Insufficient);
        assert_eq!(
            admit_budget(Some(8), 3, 5),
            Admission::Fits { remaining_bytes: 0 }
        );
    }

    #[test]
    fn a_missing_measurement_is_distinct_from_measured_zero() {
        assert_eq!(admit(None, Some(0), 0, Some(0), 0), Admission::Unknown);
        assert_eq!(admit(Some(0), None, 0, None, 0), Admission::Unknown);
        assert_eq!(admit(Some(0), None, 0, Some(0), 1), Admission::Insufficient);
        assert_eq!(
            admit(Some(0), None, 0, Some(0), 0),
            Admission::Fits { remaining_bytes: 0 }
        );
    }

    #[test]
    fn measured_capacity_and_gross_limit_each_bind_at_the_exact_boundary() {
        for (available, limit) in [(10, None), (20, Some(10)), (10, Some(20))] {
            assert_eq!(
                admit(Some(available), limit, 2, Some(3), 4),
                Admission::Fits { remaining_bytes: 1 }
            );
            assert_eq!(
                admit(Some(available), limit, 2, Some(3), 5),
                Admission::Fits { remaining_bytes: 0 }
            );
            assert_eq!(
                admit(Some(available), limit, 2, Some(3), 6),
                Admission::Insufficient
            );
        }
        assert_eq!(
            admit(Some(10), Some(0), 1, Some(0), 0),
            Admission::Insufficient
        );
    }

    #[test]
    fn reserve_and_workspace_cannot_exceed_capacity_even_with_no_resident_bytes() {
        assert_eq!(admit(Some(1), None, 2, Some(0), 0), Admission::Insufficient);
        assert_eq!(admit(Some(1), None, 1, Some(1), 0), Admission::Insufficient);
        assert_eq!(
            admit(Some(u64::MAX), None, u64::MAX, Some(0), 0),
            Admission::Fits { remaining_bytes: 0 }
        );
        assert_eq!(
            admit(Some(u64::MAX), None, 1, Some(u64::MAX), 0),
            Admission::Insufficient
        );
        assert_eq!(
            admit(Some(u64::MAX), None, 0, Some(u64::MAX), 1),
            Admission::Insufficient
        );
    }

    #[test]
    fn binary_mib_conversion_checks_the_u64_limit() {
        let largest_mib = u64::MAX >> 20;
        assert_eq!(mib_to_bytes(0), Some(0));
        assert_eq!(mib_to_bytes(1), Some(1_048_576));
        assert_eq!(mib_to_bytes(largest_mib), Some(largest_mib << 20));
        assert_eq!(mib_to_bytes(largest_mib + 1), None);
        assert_eq!(
            admit_budget(mib_to_bytes(largest_mib + 1), 1, 1),
            Admission::Unknown
        );
    }

    #[test]
    fn a_saturated_total_cannot_admit_an_unrepresentable_requirement() {
        let workspace = u64::MAX;
        let weights = 1;
        let displayed_total = workspace.saturating_add(weights);
        assert_eq!(
            admit_budget(Some(displayed_total), workspace, weights),
            Admission::Insufficient
        );
    }
}
