use std::sync::Arc;

use super::error::{Opened, PromptError, Spot};

/// A parsed prompt: what is literal, what is chosen, what is looked up.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Node {
    Text(String),
    Choice(Choice),
    /// `__name__`, or `__name(season=winter)__` that sets variables for the length of the call.
    Wildcard { name: String, at: Spot, args: Vec<(String, String)> },
    Define { name: String, value: Vec<Node> },
    /// `${name}`, or `${name:default}` that needs no earlier value.
    Var { name: String, at: Spot, default: Option<String> },
    /// `{prompt}` of a style template: where the text the style wraps goes.
    Slot,
    /// Text wrapped by a style, expanded once however many slots take it.
    Group { id: usize, nodes: Arc<Vec<Node>> },
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Choice {
    pub(super) options: Vec<Opt>,
    pub(super) pick: Option<Pick>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Opt {
    pub(super) weight: f64,
    pub(super) nodes: Vec<Node>,
}

/// `{2$$a|b|c}`, `{1-2$$a|b|c}`, `{2$$ and $$a|b|c}`: a number of distinct options taken in their order.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Pick {
    pub(super) min: usize,
    pub(super) max: usize,
    pub(super) separator: String,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Template {
    pub(super) nodes: Vec<Node>,
    /// Nothing but literal text: expanding it changes nothing.
    pub(super) plain: bool,
}

const ESCAPABLE: &[char] = &['{', '}', '|', '$', '#', '/', '_', '\\'];
const RESERVED: &[&str] = &["con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9"];

/// The name of a wildcard as it lies on disk: segments of letters, digits, `-` and `_` joined by `/`; none starts
/// or ends with `_` or holds `__`, so `__name__` is read without doubt, and none is a device name of Windows.
pub(super) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.split('/').all(|segment| {
            !segment.is_empty()
                && segment.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_')
                && !segment.contains("__")
                && !segment.starts_with('_')
                && !segment.ends_with('_')
                && !RESERVED.contains(&segment.to_lowercase().as_str())
        })
}

fn is_name_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '-' | '_' | '/')
}

/// Where a comment that starts at `at` ends (at the line break), if one starts there: `#` or `//` at the start
/// of a line or after a space, so `http://` and `C#` are text.
fn comment_end(chars: &[char], at: usize) -> Option<usize> {
    let starts = chars[at] == '#' || (chars[at] == '/' && chars.get(at + 1) == Some(&'/'));
    if !starts || (at > 0 && !chars[at - 1].is_whitespace()) {
        return None;
    }
    Some(chars[at..].iter().position(|c| *c == '\n').map_or(chars.len(), |end| at + end))
}

/// The text without its comments: a line of nothing but a comment goes whole, the space before a comment goes.
pub(crate) fn strip_comments(text: &str) -> String {
    if caption_object(text) { return text.to_owned(); }
    let mut kept = Vec::new();
    let mut cut = false;
    for line in text.split('\n') {
        let chars: Vec<char> = line.chars().collect();
        let start = (0..chars.len()).find(|at| comment_end(&chars, *at).is_some());
        match start {
            None => kept.push(line.trim_end_matches('\r').to_string()),
            Some(at) => {
                cut = true;
                let before: String = chars[..at].iter().collect();
                let before = before.trim_end();
                if !before.is_empty() {
                    kept.push(before.to_string());
                }
            }
        }
    }
    if cut {
        kept.join("\n").trim().to_string()
    } else {
        text.to_string()
    }
}

// JSON captions use braces as data, not dynamic prompt alternatives.
fn caption_object(text: &str) -> bool {
    text.trim_start().starts_with('{') &&
        matches!(serde_json::from_str::<serde_json::Value>(text), Ok(serde_json::Value::Object(obj)) if !obj.is_empty())
}

#[test]
fn structured_caption_survives_choices_and_comments() {
    let text = r##"{"high_level_description":"bird # blue // sky","compositional_deconstruction":{"background":"mist","elements":[{"type":"obj","desc":"a|b"}]}}"##;
    assert_eq!(strip_comments(text), text);
    assert_eq!(parse(text, false).unwrap().nodes, vec![Node::Text(text.into())]);
    assert!(!parse("{red|blue}", false).unwrap().plain);
}

pub(super) fn parse(text: &str, slots: bool) -> Result<Template, PromptError> {
    if !slots && caption_object(text) {
        return Ok(Template { nodes: vec![Node::Text(text.to_owned())], plain: true });
    }
    let mut parser = Parser { chars: text.chars().collect(), at: 0, slots };
    let nodes = parser.sequence(Context::Top, 0, Opened::Brace)?;
    let plain = nodes.iter().all(|node| matches!(node, Node::Text(_)));
    Ok(Template { nodes, plain })
}

/// One value of a wildcard: its weight (`2::text`) and its text.
pub(super) fn parse_value(text: &str) -> Result<(f64, Template), PromptError> {
    let mut parser = Parser { chars: text.chars().collect(), at: 0, slots: false };
    let weight = parser.weight()?;
    let nodes = trimmed(parser.sequence(Context::Top, 0, Opened::Brace)?);
    let plain = nodes.iter().all(|node| matches!(node, Node::Text(_)));
    Ok((weight, Template { nodes, plain }))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Context {
    Top,
    Choice,
    Define,
}

struct Parser {
    chars: Vec<char>,
    at: usize,
    slots: bool,
}

impl Parser {
    fn spot(&self, offset: usize) -> Spot {
        Spot::at(&self.chars, offset)
    }

    fn next_is(&self, offset: usize, c: char) -> bool {
        self.chars.get(self.at + offset) == Some(&c)
    }

    fn sequence(&mut self, context: Context, opened: usize, what: Opened) -> Result<Vec<Node>, PromptError> {
        let mut nodes = Vec::new();
        let mut text = String::new();
        loop {
            let Some(&c) = self.chars.get(self.at) else {
                if context == Context::Top {
                    break;
                }
                return Err(PromptError::Unclosed { what, at: self.spot(opened) });
            };
            if let Some(end) = comment_end(&self.chars, self.at) {
                self.at = end;
                continue;
            }
            match c {
                '\\' => match self.chars.get(self.at + 1) {
                    Some(next) if ESCAPABLE.contains(next) => {
                        text.push(*next);
                        self.at += 2;
                    }
                    _ => {
                        text.push('\\');
                        self.at += 1;
                    }
                },
                '{' => {
                    flush(&mut nodes, &mut text);
                    nodes.push(self.choice()?);
                }
                '}' if context == Context::Top => return Err(PromptError::Unmatched { at: self.spot(self.at) }),
                '}' => break,
                '|' if context == Context::Choice => break,
                '$' if self.next_is(1, '{') => {
                    flush(&mut nodes, &mut text);
                    nodes.push(self.variable()?);
                }
                '_' if self.next_is(1, '_') => match self.wildcard()? {
                    Some(node) => {
                        flush(&mut nodes, &mut text);
                        nodes.push(node);
                    }
                    None => {
                        text.push('_');
                        self.at += 1;
                    }
                },
                other => {
                    text.push(other);
                    self.at += 1;
                }
            }
        }
        flush(&mut nodes, &mut text);
        Ok(nodes)
    }

    fn wildcard(&mut self) -> Result<Option<Node>, PromptError> {
        let start = self.at;
        let mut end = start + 2;
        loop {
            match self.chars.get(end) {
                None if end > start + 2 => return Err(PromptError::Unclosed { what: Opened::Wildcard, at: self.spot(start) }),
                None => return Ok(None),
                Some('_') if self.chars.get(end + 1) == Some(&'_') => break,
                Some('(') if end > start + 2 => break,
                Some(c) if is_name_char(*c) => end += 1,
                Some(_) => return Ok(None),
            }
        }
        let name: String = self.chars[start + 2..end].iter().collect::<String>().to_lowercase();
        if !valid_name(&name) {
            return Ok(None);
        }
        let at = self.spot(start);
        let mut args = Vec::new();
        let mut after = end;
        if self.chars[end] == '(' {
            let close = self.chars[end..].iter().position(|c| *c == ')').ok_or(PromptError::Unclosed { what: Opened::Wildcard, at })?;
            let inside: String = self.chars[end + 1..end + close].iter().collect();
            args = arguments(&inside).ok_or(PromptError::BadVariable { at })?;
            after = end + close + 1;
            if self.chars.get(after) != Some(&'_') || self.chars.get(after + 1) != Some(&'_') {
                return Err(PromptError::Unclosed { what: Opened::Wildcard, at });
            }
        }
        self.at = after + 2;
        Ok(Some(Node::Wildcard { name, at, args }))
    }

    fn variable(&mut self) -> Result<Node, PromptError> {
        let open = self.at;
        self.at += 2;
        let mut name = String::new();
        while let Some(c) = self.chars.get(self.at).filter(|c| c.is_alphanumeric() || **c == '_') {
            name.push(*c);
            self.at += 1;
        }
        if name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit()) {
            return Err(PromptError::BadVariable { at: self.spot(open) });
        }
        match self.chars.get(self.at) {
            Some('=') => {
                self.at += 1;
                let value = self.sequence(Context::Define, open, Opened::Variable)?;
                self.at += 1;
                Ok(Node::Define { name, value })
            }
            Some('}') => {
                let at = self.spot(open);
                self.at += 1;
                Ok(Node::Var { name, at, default: None })
            }
            Some(':') => {
                let at = self.spot(open);
                self.at += 1;
                let from = self.at;
                let end = self.chars[from..].iter().position(|c| *c == '}').ok_or(PromptError::Unclosed { what: Opened::Variable, at })?;
                let default: String = self.chars[from..from + end].iter().collect();
                self.at = from + end + 1;
                Ok(Node::Var { name, at, default: Some(default.trim().to_string()) })
            }
            None => Err(PromptError::Unclosed { what: Opened::Variable, at: self.spot(open) }),
            Some(_) => Err(PromptError::BadVariable { at: self.spot(open) }),
        }
    }

    fn choice(&mut self) -> Result<Node, PromptError> {
        let open = self.at;
        self.at += 1;
        let pick = self.pick_prefix();
        let mut options = Vec::new();
        loop {
            let weight = self.weight()?;
            let nodes = trimmed(self.sequence(Context::Choice, open, Opened::Brace)?);
            options.push(Opt { weight, nodes });
            let closed = self.chars.get(self.at) == Some(&'}');
            self.at += 1;
            if closed {
                break;
            }
        }
        if let Some(pick) = &pick {
            if pick.min > pick.max || pick.max == 0 || pick.max > options.len() {
                return Err(PromptError::BadPick { min: pick.min, max: pick.max, options: options.len(), at: self.spot(open) });
            }
        }
        if self.slots && pick.is_none() && options.len() == 1 && options[0].nodes == [Node::Text("prompt".into())] {
            return Ok(Node::Slot);
        }
        Ok(Node::Choice(Choice { options, pick }))
    }

    fn number(&mut self) -> Option<usize> {
        let start = self.at;
        while self.chars.get(self.at).is_some_and(|c| c.is_ascii_digit()) {
            self.at += 1;
        }
        let digits: String = self.chars[start..self.at].iter().collect();
        digits.parse().ok()
    }

    fn pick_prefix(&mut self) -> Option<Pick> {
        let start = self.at;
        let found = (|| {
            let min = self.number()?;
            let max = if self.next_is(0, '-') {
                self.at += 1;
                self.number()?
            } else {
                min
            };
            if !(self.next_is(0, '$') && self.next_is(1, '$')) {
                return None;
            }
            self.at += 2;
            Some((min, max))
        })();
        let Some((min, max)) = found else {
            self.at = start;
            return None;
        };
        let mut look = self.at;
        let separator = loop {
            match self.chars.get(look) {
                Some('$') if self.chars.get(look + 1) == Some(&'$') => {
                    let text: String = self.chars[self.at..look].iter().collect();
                    self.at = look + 2;
                    break text;
                }
                None | Some('|' | '{' | '}') => break ", ".to_string(),
                Some(_) => look += 1,
            }
        };
        Some(Pick { min, max, separator })
    }

    /// `2::` before an option: its weight.
    fn weight(&mut self) -> Result<f64, PromptError> {
        let start = self.at;
        let mut end = start;
        while self.chars.get(end).is_some_and(|c| *c == ' ' || *c == '\t') {
            end += 1;
        }
        let number = end;
        while self.chars.get(end).is_some_and(|c| c.is_ascii_digit() || *c == '.') {
            end += 1;
        }
        if end == number || self.chars.get(end) != Some(&':') || self.chars.get(end + 1) != Some(&':') {
            return Ok(1.0);
        }
        let text: String = self.chars[number..end].iter().collect();
        match text.parse::<f64>() {
            Ok(weight) if weight > 0.0 && weight.is_finite() => {
                self.at = end + 2;
                Ok(weight)
            }
            _ => Err(PromptError::BadWeight { text, at: self.spot(start) }),
        }
    }
}

/// `season=winter, mood="calm"`: names of variables and literal values; `None` for anything else.
fn arguments(text: &str) -> Option<Vec<(String, String)>> {
    let mut found = Vec::new();
    for part in text.split(',').filter(|part| !part.trim().is_empty()) {
        let (name, value) = part.split_once('=')?;
        let name = name.trim();
        if name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit()) || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
            return None;
        }
        let value = value.trim();
        let quoted = value.len() >= 2 && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\'')));
        found.push((name.to_string(), if quoted { value[1..value.len() - 1].to_string() } else { value.to_string() }));
    }
    Some(found)
}

fn flush(nodes: &mut Vec<Node>, text: &mut String) {
    if !text.is_empty() {
        nodes.push(Node::Text(std::mem::take(text)));
    }
}

/// An option without the space around it.
fn trimmed(mut nodes: Vec<Node>) -> Vec<Node> {
    if let Some(Node::Text(first)) = nodes.first_mut() {
        *first = first.trim_start().to_string();
    }
    if let Some(Node::Text(last)) = nodes.last_mut() {
        *last = last.trim_end().to_string();
    }
    nodes.retain(|node| !matches!(node, Node::Text(text) if text.is_empty()));
    nodes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nodes(text: &str) -> Vec<Node> {
        parse(text, false).unwrap().nodes
    }

    fn fault(text: &str) -> PromptError {
        parse(text, false).unwrap_err()
    }

    #[test]
    fn plain_text_is_one_node_and_escapes_make_literals() {
        assert_eq!(nodes("a red kite"), [Node::Text("a red kite".into())]);
        assert!(parse("a red kite", false).unwrap().plain);
        assert_eq!(nodes(r"\{a\|b\} \#1 \_\_x\_\_ http://x.y C#"), [Node::Text("{a|b} #1 __x__ http://x.y C#".into())]);
        assert_eq!(nodes(r"back\slash"), [Node::Text(r"back\slash".into())]);
    }

    #[test]
    fn a_choice_takes_weights_empty_options_and_nesting() {
        let parsed = nodes("a {2::red|0.5::{big|small} blue|} kite");
        let Node::Choice(choice) = &parsed[1] else { panic!("{parsed:?}") };
        assert_eq!(choice.options.iter().map(|option| option.weight).collect::<Vec<_>>(), [2.0, 0.5, 1.0]);
        assert!(matches!(choice.options[1].nodes[0], Node::Choice(_)));
        assert!(choice.options[2].nodes.is_empty());
        assert_eq!(parsed[0], Node::Text("a ".into()));
        assert_eq!(parsed[2], Node::Text(" kite".into()));
    }

    #[test]
    fn a_pick_names_how_many_options_and_what_joins_them() {
        let Node::Choice(choice) = &nodes("{2$$a|b|c}")[0] else { panic!() };
        assert_eq!(choice.pick, Some(Pick { min: 2, max: 2, separator: ", ".into() }));
        let Node::Choice(choice) = &nodes("{1-2$$ and $$a|b|c}")[0] else { panic!() };
        assert_eq!(choice.pick, Some(Pick { min: 1, max: 2, separator: " and ".into() }));
        let Node::Choice(choice) = &nodes("{3-4 cats|dogs}")[0] else { panic!() };
        assert_eq!(choice.pick, None, "a number that is not followed by $$ is text");
        assert_eq!(fault("{3$$a|b}").code(), "prompt_bad_pick");
        assert_eq!(fault("{0$$a|b}").code(), "prompt_bad_pick");
        assert_eq!(fault("{2-1$$a|b}").code(), "prompt_bad_pick");
    }

    #[test]
    fn variables_and_wildcards_are_read_and_names_are_lowercased() {
        let parsed = nodes("${season={summer|autumn}} __Folder/Colors__ ${season}");
        assert!(matches!(&parsed[0], Node::Define { name, .. } if name == "season"));
        assert!(matches!(&parsed[2], Node::Wildcard { name, .. } if name == "folder/colors"));
        assert!(matches!(&parsed[4], Node::Var { name, .. } if name == "season"));
        assert_eq!(nodes("a __ b __init x"), [Node::Text("a __ b __init x".into())], "underscores that close nothing are text");
    }

    #[test]
    fn a_wildcard_call_has_parameters_and_a_variable_a_default() {
        let parsed = nodes("__Clothes(season=winter, mood = 'a b')__ ${tone: grey }");
        assert!(matches!(&parsed[0], Node::Wildcard { name, args, .. } if name == "clothes" && args == &[("season".to_string(), "winter".to_string()), ("mood".to_string(), "a b".to_string())]));
        assert!(matches!(&parsed[2], Node::Var { name, default: Some(default), .. } if name == "tone" && default == "grey"));
        assert_eq!(fault("__x(a)__").code(), "prompt_bad_variable");
        assert_eq!(fault("__x(1a=2)__").code(), "prompt_bad_variable");
        assert_eq!(fault("__x(a=1").code(), "prompt_unclosed");
        assert_eq!(fault("__x(a=1)").code(), "prompt_unclosed");
        assert_eq!(fault("${a:open").code(), "prompt_unclosed");
    }

    #[test]
    fn comments_start_at_a_line_or_after_a_space_and_never_cut_what_is_not_one() {
        assert_eq!(nodes("a cat # a note { with a brace\nsat // another\nhttp://x.y/a#b"), [Node::Text("a cat \nsat \nhttp://x.y/a#b".into())]);
        assert_eq!(strip_comments("a cat # note\n# whole line\nsat // x\nhttp://x.y"), "a cat\nsat\nhttp://x.y");
        assert_eq!(strip_comments("nothing to strip  "), "nothing to strip  ");
    }

    #[test]
    fn unbalanced_text_is_refused_with_its_place_in_characters() {
        assert_eq!(fault("ab {c|d"), PromptError::Unclosed { what: Opened::Brace, at: Spot { offset: 3, line: 1, column: 4 } });
        assert_eq!(fault("ab c}"), PromptError::Unmatched { at: Spot { offset: 4, line: 1, column: 5 } });
        assert_eq!(fault("один\nдва ${x"), PromptError::Unclosed { what: Opened::Variable, at: Spot { offset: 9, line: 2, column: 5 } });
        assert_eq!(fault("x __abc").code(), "prompt_unclosed");
        assert_eq!(fault("${=x}").code(), "prompt_bad_variable");
        assert_eq!(fault("{0::a|b}").code(), "prompt_bad_weight");
        assert_eq!(fault("${a b}").code(), "prompt_bad_variable");
    }

    #[test]
    fn a_slot_is_only_a_slot_in_a_style_template() {
        assert_eq!(parse("{prompt}, sharp", true).unwrap().nodes[0], Node::Slot);
        assert!(matches!(parse("{prompt}", false).unwrap().nodes[0], Node::Choice(_)));
    }

    #[test]
    fn names_that_would_leave_the_folder_or_hide_a_device_are_not_names() {
        for good in ["colors", "folder/colors", "wild-2", "кошки/окрас"] {
            assert!(valid_name(good), "{good}");
        }
        for bad in ["", "..", "../x", "/x", "x/", "a//b", "a\\b", "c:x", "a__b", "_a", "a_", "con", "dir/NUL", "a b", "a.b"] {
            assert!(!valid_name(bad), "{bad}");
        }
    }
}
