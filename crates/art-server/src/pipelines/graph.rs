use std::collections::{BTreeSet, HashMap, HashSet};

use super::{Edge, PipelineError};

pub(super) fn dependency_order<'a>(
    step_ids: &[&'a str],
    edges: &[Edge],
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
    for edge in edges {
        let (Some(&producer), Some(&consumer)) = (
            positions.get(edge.from.step.as_str()),
            positions.get(edge.to.step.as_str()),
        ) else {
            return Err(PipelineError::Invalid("steps.dependencies"));
        };
        if !seen_edges.insert(edge) {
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
    use crate::pipelines::PortRef;

    fn edge(from: &str, to: &str, port: &str) -> Edge {
        Edge {
            from: PortRef {
                step: from.into(),
                port: "image".into(),
            },
            to: PortRef {
                step: to.into(),
                port: port.into(),
            },
        }
    }

    #[test]
    fn orders_fork_join_and_disconnected_step_by_definition_order() {
        let steps = ["join", "right", "left", "fork", "isolated"];
        let mut edges = [
            edge("fork", "left", "source"),
            edge("fork", "right", "source"),
            edge("left", "join", "source"),
            edge("right", "join", "mask"),
        ];
        let expected = ["fork", "right", "left", "join", "isolated"];
        assert_eq!(dependency_order(&steps, &edges).unwrap(), expected);
        edges.reverse();
        assert_eq!(dependency_order(&steps, &edges).unwrap(), expected);
    }

    #[test]
    fn rejects_cycle() {
        assert!(matches!(
            dependency_order(
                &["a", "b", "isolated"],
                &[edge("a", "b", "source"), edge("b", "a", "source")],
            ),
            Err(PipelineError::Invalid("steps.dependencies"))
        ));
    }

    #[test]
    fn rejects_dangling_reference() {
        for edge in [edge("a", "missing", "source"), edge("missing", "a", "source")] {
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
            dependency_order(
                &["a", "b"],
                &[edge("a", "b", "source"), edge("a", "b", "source")],
            ),
            Err(PipelineError::Invalid("steps.dependencies"))
        ));
    }

    #[test]
    fn accepts_distinct_port_pairs_between_the_same_steps() {
        let edges = [edge("a", "b", "source"), edge("a", "b", "mask")];
        assert_eq!(dependency_order(&["b", "a"], &edges).unwrap(), ["a", "b"]);
    }
}
