use std::sync::Arc;

use super::error::PromptError;
use super::expand::Env;
use super::styles::{self, Style};
use super::syntax::{Choice, Node, Opt, Template};

/// The prompt and the negative part with the styles around them.
pub(super) struct Composed {
    pub(super) prompt: Template,
    pub(super) negative: Option<Template>,
}

/// Wraps the typed prompt in the styles, the first style innermost. Each text stays a tree of its own, so what a
/// person typed is never parsed again as part of a style and a style's `{prompt}` takes it whole.
pub(super) fn compose(typed: Template, negative: Option<Template>, chosen: &[Style], env: &Env) -> Result<Composed, PromptError> {
    if chosen.is_empty() {
        return Ok(Composed { prompt: typed, negative });
    }
    let mut next = 0;
    let mut prompt = typed.nodes;
    let mut negative = negative.map(|template| template.nodes);
    for style in chosen {
        styles::check_style(style, env)?;
        let (own_prompt, own_negative) = styles::parsed(style)?;
        if !style.prompt.trim().is_empty() {
            prompt = wrap(own_prompt.nodes, prompt, &mut next);
        }
        if let Some(own) = own_negative {
            negative = Some(wrap(own.nodes, negative.unwrap_or_default(), &mut next));
        }
    }
    Ok(Composed { prompt: Template { nodes: prompt, plain: false }, negative: negative.map(|nodes| Template { nodes, plain: false }) })
}

fn wrap(own: Vec<Node>, inner: Vec<Node>, next: &mut usize) -> Vec<Node> {
    let empty = inner.is_empty();
    let group = Node::Group { id: *next, nodes: Arc::new(inner) };
    *next += 1;
    if has_slot(&own) {
        splice(own, &group)
    } else if empty {
        own
    } else {
        let mut nodes = vec![group, Node::Text(", ".into())];
        nodes.extend(own);
        nodes
    }
}

fn has_slot(nodes: &[Node]) -> bool {
    nodes.iter().any(|node| match node {
        Node::Slot => true,
        Node::Choice(choice) => choice.options.iter().any(|option| has_slot(&option.nodes)),
        Node::Define { value, .. } => has_slot(value),
        _ => false,
    })
}

fn splice(nodes: Vec<Node>, group: &Node) -> Vec<Node> {
    nodes
        .into_iter()
        .map(|node| match node {
            Node::Slot => group.clone(),
            Node::Choice(choice) => Node::Choice(Choice {
                options: choice.options.into_iter().map(|option| Opt { weight: option.weight, nodes: splice(option.nodes, group) }).collect(),
                pick: choice.pick,
            }),
            Node::Define { name, value } => Node::Define { name, value: splice(value, group) },
            other => other,
        })
        .collect()
}
