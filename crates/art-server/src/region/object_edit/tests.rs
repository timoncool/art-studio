use super::*;

#[test]
fn placement_checks_source_and_destination_before_generation() {
    let source = Pixels { width: 8, height: 8, channels: 4, data: vec![123; 8 * 8 * 4] };
    let mut coverage = vec![0; 64];
    for index in [26, 27, 34, 35] {
        coverage[index] = 128;
    }
    let selection = Mask::new(8, 8, coverage.clone()).unwrap();

    assert_eq!(
        plan_object_placement(&source, &selection, (6, 1), None).unwrap(),
        ObjectPlacement { source: (2, 3, 4, 5), destination: (6, 1, 8, 3) },
    );
    assert_eq!(
        plan_object_placement(&source, &selection, (3, 4), Some((4, 4))).unwrap(),
        ObjectPlacement { source: (2, 3, 4, 5), destination: (3, 4, 7, 8) },
    );

    let empty = Mask::new(8, 8, vec![0; 64]).unwrap();
    let mismatched = Mask::new(4, 16, coverage.clone()).unwrap();
    for (mask, origin, size, code) in [
        (&empty, (0, 0), None, "region_empty_selection"),
        (&mismatched, (0, 0), None, "region_size_mismatch"),
        (&selection, (0, 0), Some((0, 2)), "region_invalid"),
        (&selection, (0, 0), Some((2, 0)), "region_invalid"),
        (&selection, (1, 0), Some((u32::MAX, 2)), "region_invalid"),
        (&selection, (0, 1), Some((2, u32::MAX)), "region_invalid"),
        (&selection, (-1, 0), None, "region_invalid"),
        (&selection, (7, 0), None, "region_invalid"),
        (&selection, (0, 7), None, "region_invalid"),
    ] {
        assert_eq!(plan_object_placement(&source, mask, origin, size).unwrap_err().code, code);
    }
    assert_eq!(source.data, vec![123; 8 * 8 * 4]);
    assert_eq!(selection.data(), coverage.as_slice());
}
