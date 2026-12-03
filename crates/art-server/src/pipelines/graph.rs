use std::collections::{BTreeSet, HashMap, HashSet};

use super::PipelineError;

pub(super) fn dependency_order<'a>(
    step_ids: &[&'a str],
    edges: &[(&str, &str)],
) -> Result<Vec<&'a str>, PipelineError> {
    let mut positions = HashMap::with_capacity(step_ids.len());
    for (index, &id) in step_ids.iter().enumerate() {
        if positions.insert(id, index).is_some() {
            return Err(PipelineError::Invalid("steps.id"));
        }
    }

    let mut incoming = vec![0; step_ids.len()];
    let mut consumers = vec![Vec::new(); step_ids.len()];
    let mut seen_edges = HashSet::with_capacity(edges.len());
    for &(producer, consumer) in edges {
        let (Some(&producer), Some(&consumer)) = (positions.get(producer), positions.get(consumer))
        else {
            return Err(PipelineError::Invalid("steps.dependencies"));
        };
        if !seen_edges.insert((producer, consumer)) {
            return Err(PipelineError::Invalid("steps.dependencies"));
        }
        consumers[producer].push(consumer);
        incoming[consumer] += 1;
    }

    let mut ready: BTreeSet<_> = incoming
        .iter()
        .enumerate()
        .filter_map(|(index, &count)| (count == 0).then_some(index))
        .collect();
    let mut ordered = Vec::with_capacity(step_ids.len());
    while let Some(producer) = ready.pop_first() {
        ordered.push(step_ids[producer]);
        for &consumer in &consumers[producer] {
            incoming[consumer] -= 1;
            if incoming[consumer] == 0 {
                ready.insert(consumer);
            }
        }
    }
    if ordered.len() != step_ids.len() {
        return Err(PipelineError::Invalid("steps.dependencies"));
    }
    Ok(ordered)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_fork_join_and_disconnected_step_by_definition_order() {
        let steps = ["join", "right", "left", "fork", "isolated"];
        let mut edges = [
            ("fork", "left"),
            ("fork", "right"),
            ("left", "join"),
            ("right", "join"),
        ];
        let expected = ["fork", "right", "left", "join", "isolated"];
        assert_eq!(dependency_order(&steps, &edges).unwrap(), expected);
        edges.reverse();
        assert_eq!(dependency_order(&steps, &edges).unwrap(), expected);
    }

    #[test]
    fn rejects_cycle() {
        assert!(matches!(
            dependency_order(&["a", "b", "isolated"], &[("a", "b"), ("b", "a")]),
            Err(PipelineError::Invalid("steps.dependencies"))
        ));
    }

    #[test]
    fn rejects_dangling_reference() {
        for edge in [("a", "missing"), ("missing", "a")] {
            assert!(matches!(
                dependency_order(&["a"], &[edge]),
                Err(PipelineError::Invalid("steps.dependencies"))
            ));
        }
    }

    #[test]
    fn rejects_duplicate_nodes_and_edges() {
        assert!(matches!(
            dependency_order(&["a", "a"], &[]),
            Err(PipelineError::Invalid("steps.id"))
        ));
        assert!(matches!(
            dependency_order(&["a", "b"], &[("a", "b"), ("a", "b")]),
            Err(PipelineError::Invalid("steps.dependencies"))
        ));
    }
}
