use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::{Arc, OnceLock};

use regex::Regex;

use super::error::PromptError;
use super::syntax::{Node, Template};

/// How deep wildcards may call wildcards.
pub(super) const MAX_DEPTH: usize = 12;
/// The most characters one expansion may make.
pub(super) const MAX_OUTPUT: usize = 20_000;

/// One value of a wildcard, parsed: its weight and its text.
#[derive(Debug)]
pub(super) struct Line {
    pub(super) weight: f64,
    pub(super) number: u32,
    pub(super) nodes: Vec<Node>,
}

/// Where wildcards come from. `None` is a wildcard that does not exist.
pub(super) trait Source {
    fn lines(&self, name: &str) -> Result<Option<Arc<Vec<Line>>>, PromptError>;
}

/// A source with what it has already read, for the expansions of one request.
pub(super) struct Env<'a> {
    source: &'a dyn Source,
    cache: RefCell<HashMap<String, Option<Arc<Vec<Line>>>>>,
    /// Wildcards that passed `check` with the variables known at the call (sorted), and how deep their calls go.
    checked: RefCell<HashMap<(String, Vec<String>), usize>>,
}

impl<'a> Env<'a> {
    pub(super) fn new(source: &'a dyn Source) -> Self {
        Env { source, cache: RefCell::new(HashMap::new()), checked: RefCell::new(HashMap::new()) }
    }

    fn lines(&self, name: &str) -> Result<Option<Arc<Vec<Line>>>, PromptError> {
        if let Some(known) = self.cache.borrow().get(name) {
            return Ok(known.clone());
        }
        let read = self.source.lines(name)?;
        self.cache.borrow_mut().insert(name.to_string(), read.clone());
        Ok(read)
    }
}

/// Where the choices of an expansion come from.
pub(super) trait Chooser {
    /// The text `field` of the request starts: the prompt is 0, the negative part 1.
    fn begin(&mut self, _field: u64) {}
    /// One of `count` options (at least two); `weights` are the options' weights when they have them.
    fn pick(&mut self, count: usize, weights: Option<&[f64]>) -> usize;
}

/// Choices that depend on a seed alone: the same seed makes the same choices on every computer.
pub(super) struct Seeded {
    seed: u64,
    state: u64,
}

impl Seeded {
    pub(super) fn new(seed: u64) -> Self {
        Seeded { seed, state: seed }
    }

    fn next(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

impl Chooser for Seeded {
    fn begin(&mut self, field: u64) {
        self.state = self.seed ^ field.wrapping_mul(0xD1B5_4A32_D192_ED03);
        self.next();
    }

    fn pick(&mut self, count: usize, weights: Option<&[f64]>) -> usize {
        let draw = self.next();
        match weights {
            Some(weights) if weights.iter().any(|weight| *weight != weights[0]) => {
                let total: f64 = weights.iter().sum();
                let mut left = (draw >> 11) as f64 / (1u64 << 53) as f64 * total;
                for (at, weight) in weights.iter().enumerate() {
                    if left < *weight {
                        return at;
                    }
                    left -= weight;
                }
                count - 1
            }
            _ => (draw % count as u64) as usize,
        }
    }
}

/// Every way an expansion can go, one after the other: each choice is a digit of a counter.
#[derive(Default)]
struct Odometer {
    path: Vec<(usize, usize)>,
    cursor: usize,
}

impl Odometer {
    fn rewind(&mut self) {
        self.cursor = 0;
    }

    /// Moves to the next way; false when the last way was this one.
    fn advance(&mut self) -> bool {
        while let Some((picked, count)) = self.path.pop() {
            if picked + 1 < count {
                self.path.push((picked + 1, count));
                return true;
            }
        }
        false
    }
}

impl Chooser for Odometer {
    fn pick(&mut self, count: usize, _weights: Option<&[f64]>) -> usize {
        if let Some((picked, _)) = self.path.get(self.cursor) {
            self.cursor += 1;
            return *picked;
        }
        self.path.push((0, count));
        self.cursor += 1;
        0
    }
}

#[derive(Default)]
pub(super) struct Fragment {
    pub(super) text: String,
    // Sorted, coalesced byte ranges on character boundaries.
    style: Vec<Range<usize>>,
}

impl Fragment {
    fn push(&mut self, text: &str, styled: bool) {
        let start = self.text.len();
        self.text.push_str(text);
        if styled && !text.is_empty() {
            self.mark(start..self.text.len());
        }
    }

    fn mark(&mut self, range: Range<usize>) {
        if let Some(last) = self.style.last_mut().filter(|last| last.end == range.start) {
            last.end = range.end;
        } else {
            self.style.push(range);
        }
    }

    fn append(&mut self, source: &Self) {
        self.append_slice(source, 0..source.text.len());
    }

    fn append_slice(&mut self, source: &Self, slice: Range<usize>) {
        let offset = self.text.len();
        self.text.push_str(&source.text[slice.clone()]);
        let first = source.style.partition_point(|range| range.end <= slice.start);
        for range in source.style[first..].iter().take_while(|range| range.start < slice.end) {
            let start = range.start.max(slice.start);
            let end = range.end.min(slice.end);
            if start < end {
                self.mark((offset + start - slice.start)..(offset + end - slice.start));
            }
        }
    }

    fn trim(self) -> Self {
        let end = self.text.trim_end().len();
        let start = end - self.text[..end].trim_start().len();
        if start == 0 && end == self.text.len() {
            return self;
        }
        let mut trimmed = Self::default();
        trimmed.append_slice(&self, start..end);
        trimmed
    }

    fn replace(self, pattern: &Regex, replacement: &str) -> Self {
        if self.style.is_empty() {
            return Self { text: pattern.replace_all(&self.text, replacement).into_owned(), ..self };
        }
        let mut out = Self::default();
        let mut start = 0;
        for matched in pattern.find_iter(&self.text) {
            out.append_slice(&self, start..matched.start());
            if !replacement.is_empty() {
                // A collapsed separator takes the origin of the final space, tab, or comma in the match.
                let kept = matched.end() - 1;
                let at = self.style.partition_point(|range| range.end <= kept);
                out.push(replacement, self.style.get(at).is_some_and(|range| range.contains(&kept)));
            }
            start = matched.end();
        }
        out.append_slice(&self, start..self.text.len());
        out
    }

    fn tidy_lines(self) -> Self {
        let mut out = Self::default();
        let mut start = 0;
        for line in self.text.split_inclusive('\n') {
            out.append_slice(&self, start..start + line.trim_end().len());
            start += line.len();
            if line.ends_with('\n') {
                out.append_slice(&self, start - 1..start);
            }
        }
        out.trim()
    }

    pub(super) fn style_ranges(&self) -> Vec<[usize; 2]> {
        let mut byte = 0;
        let mut utf16 = 0;
        let mut ranges = Vec::new();
        let separator = |c: char| c.is_whitespace() || c == ',';
        for range in &self.style {
            let text = &self.text[range.clone()];
            let without_leading = text.trim_start_matches(separator);
            let words = without_leading.trim_end_matches(separator);
            if words.is_empty() {
                continue;
            }
            let start = range.end - without_leading.len();
            utf16 += self.text[byte..start].encode_utf16().count();
            let end = utf16 + words.encode_utf16().count();
            ranges.push([utf16, end]);
            byte = start + words.len();
            utf16 = end;
        }
        ranges
    }
}

fn tidy(text: Fragment) -> Fragment {
    static PATTERNS: OnceLock<[Regex; 4]> = OnceLock::new();
    let [spaces, commas, before_comma, edges] = PATTERNS.get_or_init(|| {
        [
            Regex::new(r"[ \t]+").expect("a pattern"),
            Regex::new(r"(?:\s*,){2,}").expect("a pattern"),
            Regex::new(r" +,").expect("a pattern"),
            Regex::new(r"^[\s,]+|[\s,]+$").expect("a pattern"),
        ]
    });
    text.replace(spaces, " ").replace(commas, ",").replace(before_comma, ",").replace(edges, "")
}

/// A text without the space at the end of its lines and without empty lines at its ends.
pub(super) fn tidy_lines(text: &str) -> String {
    Fragment { text: text.to_string(), ..Fragment::default() }.tidy_lines().text
}

struct Run<'a, 'e> {
    env: &'e Env<'a>,
    vars: HashMap<String, Fragment>,
    groups: HashMap<usize, Fragment>,
    typed_group: Option<usize>,
}

impl Run<'_, '_> {
    fn eval(&mut self, chooser: &mut dyn Chooser, nodes: &[Node], depth: usize, styled: bool, out: &mut Fragment) -> Result<(), PromptError> {
        for node in nodes {
            match node {
                Node::Text(text) => out.push(text, styled),
                Node::Choice(choice) => {
                    let count = choice.options.len();
                    let taken: Vec<usize> = match &choice.pick {
                        None if count == 1 => vec![0],
                        None => {
                            let weights: Vec<f64> = choice.options.iter().map(|option| option.weight).collect();
                            vec![chooser.pick(count, Some(&weights))]
                        }
                        Some(pick) => {
                            let number = pick.min + if pick.max > pick.min { chooser.pick(pick.max - pick.min + 1, None) } else { 0 };
                            let mut from = 0;
                            let mut taken = Vec::with_capacity(number);
                            for done in 0..number {
                                let last = count - (number - done);
                                let at = from + if last > from { chooser.pick(last - from + 1, None) } else { 0 };
                                taken.push(at);
                                from = at + 1;
                            }
                            taken
                        }
                    };
                    let separator = choice.pick.as_ref().map_or("", |pick| pick.separator.as_str());
                    for (index, at) in taken.into_iter().enumerate() {
                        if index > 0 {
                            out.push(separator, styled);
                        }
                        let mut part = Fragment::default();
                        self.eval(chooser, &choice.options[at].nodes, depth, styled, &mut part)?;
                        out.append(&part);
                    }
                }
                Node::Wildcard { name, at, args } => {
                    if depth >= MAX_DEPTH {
                        return Err(PromptError::TooDeep { name: name.clone() });
                    }
                    let lines = self.env.lines(name)?.ok_or_else(|| PromptError::UnknownWildcard { name: name.clone(), at: *at })?;
                    let weights: Vec<f64> = lines.iter().map(|line| line.weight).collect();
                    let chosen = if lines.len() == 1 { 0 } else { chooser.pick(lines.len(), Some(&weights)) };
                    let kept: Vec<_> = args.iter().map(|(key, value)| {
                        let mut argument = Fragment::default();
                        argument.push(value, styled);
                        (key.clone(), self.vars.insert(key.clone(), argument))
                    }).collect();
                    let mut value = Fragment::default();
                    let done = self.eval(chooser, &lines[chosen].nodes, depth + 1, styled, &mut value);
                    for (key, before) in kept.into_iter().rev() {
                        match before {
                            Some(text) => self.vars.insert(key, text),
                            None => self.vars.remove(&key),
                        };
                    }
                    done.map_err(|error| in_wildcard(name, lines[chosen].number, error))?;
                    out.append(&value);
                }
                Node::Define { name, value } => {
                    let mut text = Fragment::default();
                    self.eval(chooser, value, depth, styled, &mut text)?;
                    self.vars.insert(name.clone(), text.trim());
                }
                Node::Var { name, at, default } => match (self.vars.get(name), default) {
                    (Some(text), _) => out.append(text),
                    (None, Some(fallback)) => out.push(fallback, styled),
                    (None, None) => return Err(PromptError::UnknownVariable { name: name.clone(), at: *at }),
                },
                Node::Slot => unreachable!("slots are replaced when styles are composed"),
                Node::Group { id, nodes } => {
                    if let Some(text) = self.groups.get(id) {
                        out.append(text);
                    } else {
                        let mut text = Fragment::default();
                        let styled = styled && self.typed_group != Some(*id);
                        self.eval(chooser, nodes, depth, styled, &mut text)?;
                        out.append(&text);
                        self.groups.insert(*id, text);
                    }
                }
            }
            if out.text.len() > MAX_OUTPUT {
                return Err(PromptError::TooLong { max: MAX_OUTPUT });
            }
        }
        Ok(())
    }
}

fn in_wildcard(name: &str, line: u32, error: PromptError) -> PromptError {
    match error {
        PromptError::InWildcard { .. } | PromptError::TooDeep { .. } | PromptError::TooLong { .. } => error,
        other => PromptError::InWildcard { name: name.to_string(), line, inner: Box::new(other) },
    }
}

fn once(templates: &[&Template], env: &Env, chooser: &mut dyn Chooser, typed_groups: &[Option<usize>]) -> Result<Vec<Fragment>, PromptError> {
    let mut run = Run { env, vars: HashMap::new(), groups: HashMap::new(), typed_group: None };
    let mut texts = Vec::with_capacity(templates.len());
    for (field, template) in templates.iter().enumerate() {
        chooser.begin(field as u64);
        let typed_group = typed_groups.get(field).copied().flatten();
        run.typed_group = typed_group;
        let mut out = Fragment::default();
        run.eval(chooser, &template.nodes, 0, typed_group.is_some(), &mut out)?;
        let out = if template.plain { out } else { tidy(out) };
        texts.push(out.tidy_lines());
    }
    Ok(texts)
}

/// The texts of the templates for one seed; the same seed always makes the same texts.
pub(super) fn random(templates: &[&Template], env: &Env, seed: u64) -> Result<Vec<String>, PromptError> {
    Ok(once(templates, env, &mut Seeded::new(seed), &[])?.into_iter().map(|fragment| fragment.text).collect())
}

pub(super) fn random_with_origins(templates: &[&Template], env: &Env, seed: u64, typed_groups: [Option<usize>; 2]) -> Result<Vec<Fragment>, PromptError> {
    once(templates, env, &mut Seeded::new(seed), &typed_groups)
}

pub(super) struct Enumerated {
    pub(super) items: Vec<Vec<String>>,
    /// How many ways there are, counted up to the limit asked for.
    pub(super) total: u64,
    /// There are more ways than `total` says.
    pub(super) capped: bool,
}

/// Every way the templates can expand, in a fixed order: the first `keep` are kept, `limit` ways are counted at most.
pub(super) fn enumerate(templates: &[&Template], env: &Env, keep: usize, limit: u64) -> Result<Enumerated, PromptError> {
    let mut odometer = Odometer::default();
    let mut found = Enumerated { items: Vec::new(), total: 0, capped: false };
    loop {
        odometer.rewind();
        let texts = once(templates, env, &mut odometer, &[])?;
        found.total += 1;
        if found.items.len() < keep {
            found.items.push(texts.into_iter().map(|fragment| fragment.text).collect());
        }
        if !odometer.advance() {
            break;
        }
        if found.total >= limit {
            found.capped = true;
            break;
        }
    }
    Ok(found)
}

/// Every wildcard and variable the template names exists, in every branch and however deep wildcards go, so a
/// refusal does not depend on the seed that happens to be drawn.
pub(super) fn check(template: &Template, env: &Env) -> Result<(), PromptError> {
    check_nodes(&template.nodes, env, &mut HashSet::new(), &mut Vec::new()).map(|_| ())
}

/// Checks the nodes and gives how many wildcards deep the deepest call inside them goes.
fn check_nodes(nodes: &[Node], env: &Env, defined: &mut HashSet<String>, stack: &mut Vec<String>) -> Result<usize, PromptError> {
    let mut height = 0;
    for node in nodes {
        match node {
            Node::Text(_) | Node::Slot => {}
            Node::Choice(choice) => {
                for option in &choice.options {
                    height = height.max(check_nodes(&option.nodes, env, &mut defined.clone(), stack)?);
                }
            }
            Node::Wildcard { name, at, args } => {
                if stack.len() >= MAX_DEPTH || stack.contains(name) {
                    return Err(PromptError::TooDeep { name: name.clone() });
                }
                let lines = env.lines(name)?.ok_or_else(|| PromptError::UnknownWildcard { name: name.clone(), at: *at })?;
                let mut known = defined.clone();
                known.extend(args.iter().map(|(key, _)| key.clone()));
                let mut key_names: Vec<String> = known.iter().cloned().collect();
                key_names.sort();
                let key = (name.clone(), key_names);
                let seen = env.checked.borrow().get(&key).copied();
                if let Some(below) = seen.filter(|below| stack.len() + below <= MAX_DEPTH) {
                    height = height.max(below);
                    continue;
                }
                stack.push(name.clone());
                let mut below = 1;
                for line in lines.iter() {
                    let inner = check_nodes(&line.nodes, env, &mut known.clone(), stack).map_err(|error| in_wildcard(name, line.number, error))?;
                    below = below.max(inner + 1);
                }
                stack.pop();
                env.checked.borrow_mut().insert(key, below);
                height = height.max(below);
            }
            Node::Define { name, value } => {
                height = height.max(check_nodes(value, env, defined, stack)?);
                defined.insert(name.clone());
            }
            Node::Var { name, at, default } => {
                if default.is_none() && !defined.contains(name) {
                    return Err(PromptError::UnknownVariable { name: name.clone(), at: *at });
                }
            }
            Node::Group { nodes, .. } => height = height.max(check_nodes(nodes, env, defined, stack)?),
        }
    }
    Ok(height)
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::syntax::parse;
    use super::*;

    /// Wildcards of a test, by name, one text per line.
    pub(in super::super) struct Fixed(pub(in super::super) HashMap<String, Vec<String>>);

    impl Fixed {
        pub(in super::super) fn of(entries: &[(&str, &[&str])]) -> Fixed {
            Fixed(entries.iter().map(|(name, values)| (name.to_string(), values.iter().map(|value| value.to_string()).collect())).collect())
        }
    }

    impl Source for Fixed {
        fn lines(&self, name: &str) -> Result<Option<Arc<Vec<Line>>>, PromptError> {
            let Some(values) = self.0.get(name) else { return Ok(None) };
            let mut lines = Vec::new();
            for (at, value) in values.iter().enumerate() {
                let template = parse(value, false).map_err(|error| PromptError::InWildcard { name: name.into(), line: at as u32 + 1, inner: Box::new(error) })?;
                lines.push(Line { weight: 1.0, number: at as u32 + 1, nodes: template.nodes });
            }
            Ok(Some(Arc::new(lines)))
        }
    }

    fn texts(source: &Fixed, text: &str, seed: u64) -> Result<String, PromptError> {
        let template = parse(text, false)?;
        let env = Env::new(source);
        check(&template, &env)?;
        Ok(random(&[&template], &env, seed)?.remove(0))
    }

    fn all(source: &Fixed, text: &str) -> Vec<String> {
        let template = parse(text, false).unwrap();
        enumerate(&[&template], &Env::new(source), usize::MAX, 10_000).unwrap().items.into_iter().map(|mut texts| texts.remove(0)).collect()
    }

    #[test]
    fn the_same_seed_makes_the_same_text_and_other_seeds_make_other_ones() {
        let none = Fixed::of(&[]);
        let template = "a {red|green|blue|black|white} {kite|ball|hat} in {summer|winter|autumn|spring}";
        let first = texts(&none, template, 41).unwrap();
        assert_eq!(first, texts(&none, template, 41).unwrap());
        let seen: HashSet<String> = (0..40).map(|seed| texts(&none, template, seed).unwrap()).collect();
        assert!(seen.len() > 10, "{seen:?}");
        assert_eq!(texts(&none, "a plain kite", 7).unwrap(), "a plain kite");
        assert_eq!(texts(&none, "x {a|b|c|d|e|f|g|h}", 41).unwrap(), "x e", "the generator is fixed: a seed gives this text on every computer");
    }

    #[test]
    fn weights_pull_the_choice_and_a_pick_takes_distinct_options_in_order() {
        let none = Fixed::of(&[]);
        let heavy: Vec<String> = (0..200).map(|seed| texts(&none, "{20::a|b}", seed).unwrap()).collect();
        assert!(heavy.iter().filter(|text| *text == "a").count() > 160);
        for seed in 0..30 {
            let two = texts(&none, "{2$$a|b|c|d}", seed).unwrap();
            let parts: Vec<&str> = two.split(", ").collect();
            assert!(parts.len() == 2 && parts[0] < parts[1], "{two}");
            let range = texts(&none, "{1-3$$ + $$a|b|c}", seed).unwrap();
            assert!((1..=3).contains(&range.split(" + ").count()), "{range}");
        }
    }

    #[test]
    fn a_variable_keeps_its_first_choice_and_wildcards_nest() {
        let source = Fixed::of(&[("animal", &["cat", "dog", "{fox|wolf}"]), ("scene/place", &["a __animal__ on a roof", "a __animal__ in a field"])]);
        for seed in 0..20 {
            let text = texts(&source, "${pet={cat|dog|fox}} ${pet} and ${pet}, __scene/place__", seed).unwrap();
            let (pets, place) = text.split_once(", ").unwrap();
            let words: Vec<&str> = pets.split(' ').collect();
            assert_eq!(words[0], words[2], "{text}");
            assert!(place.starts_with("a ") && (place.ends_with("roof") || place.ends_with("field")), "{text}");
        }
        assert_eq!(texts(&source, "${a=x} ${b=${a}${a}} ${b}", 1).unwrap(), "xx", "the definitions themselves print nothing");
    }

    #[test]
    fn comments_never_reach_the_text() {
        let none = Fixed::of(&[]);
        assert_eq!(texts(&none, "a cat # {not a brace\nsat // done\nhttp://x.y", 1).unwrap(), "a cat\nsat\nhttp://x.y");
        assert!(!texts(&none, "{a // x\n|b} cat", 1).unwrap().contains("//"));
    }

    #[test]
    fn empty_options_leave_no_double_spaces_or_commas() {
        let none = Fixed::of(&[]);
        let seen: HashSet<String> = (0..30).map(|seed| texts(&none, "a cat, {|big|} , {fluffy|}, in a hat", seed).unwrap()).collect();
        for text in &seen {
            assert!(!text.contains("  ") && !text.contains(", ,") && !text.contains(" ,"), "{text:?}");
        }
    }

    #[test]
    fn every_unknown_name_is_refused_in_every_branch_before_any_seed_is_drawn() {
        let source = Fixed::of(&[("known", &["x"]), ("loop", &["__loop__"]), ("a", &["__b__"]), ("b", &["__a__"])]);
        let error = |text: &str| texts(&source, text, 1).unwrap_err();
        assert_eq!(error("{a|__missing__}").code(), "wildcard_unknown");
        assert_eq!(error("{a|__missing__}"), PromptError::UnknownWildcard { name: "missing".into(), at: Spot { offset: 3, line: 1, column: 4 } });
        assert_eq!(error("__init__ x").code(), "wildcard_unknown", "a closed double underscore is a wildcard call");
        assert_eq!(texts(&source, r"\_\_init\_\_ x", 1).unwrap(), "__init__ x", "escaped underscores are text");
        assert_eq!(texts(&source, "__init x", 1).unwrap(), "__init x");
        assert_eq!(error("${x} then").code(), "variable_unknown");
        assert_eq!(error("__loop__").code(), "prompt_too_deep");
        assert_eq!(error("__a__").code(), "prompt_too_deep");
        assert_eq!(error("{x|${v}}").details()["column"], 4);
        assert!(texts(&source, "__known__ ${v=1}${v}", 1).is_ok());
    }

    #[test]
    fn a_wide_nested_pack_is_checked_once_per_wildcard() {
        let lines: Vec<String> = (0..6).map(|n| format!("v{n} __next__ __next__")).collect();
        let owned: Vec<(String, Vec<String>)> = (0..10)
            .map(|level| (if level == 0 { "top".to_string() } else { format!("level{level}") }, if level == 9 { vec!["end".to_string()] } else { lines.iter().map(|line| line.replace("__next__", &format!("__level{}__", level + 1))).collect() }))
            .collect();
        let source = Fixed(owned.into_iter().collect());
        let template = parse("__top__ __top__", false).unwrap();
        assert!(check(&template, &Env::new(&source)).is_ok());
    }

    #[test]
    fn a_taller_wildcard_that_passed_near_the_top_is_refused_when_reached_deep() {
        let mut entries: Vec<(String, Vec<String>)> = vec![("s".into(), vec!["__s2__".into()]), ("s2".into(), vec!["__s3__".into()]), ("s3".into(), vec!["x".into()])];
        for n in 0..10 {
            entries.push((format!("g{n}"), vec![if n == 9 { "__s__".to_string() } else { format!("__g{}__", n + 1) }]));
        }
        let source = Fixed(entries.into_iter().collect());
        assert!(texts(&source, "__s__", 1).is_ok());
        assert_eq!(texts(&source, "__s__ __g0__", 1).unwrap_err().code(), "prompt_too_deep");
    }

    #[test]
    fn a_wildcard_that_passed_with_a_variable_known_is_still_refused_without_it() {
        let source = Fixed::of(&[("w", &["fine", "a ${v} b"])]);
        assert!(texts(&source, "${v=1}__w__", 1).is_ok());
        let error = texts(&source, "{${v=1}__w__|x} __w__", 1).unwrap_err();
        assert_eq!(error.code(), "wildcard_syntax");
        assert_eq!(error.details()["value_line"], 2);
        assert_eq!(error.details()["inner"]["code"], "variable_unknown");
    }

    #[test]
    fn a_fault_inside_a_wildcard_names_the_wildcard_and_its_line() {
        let source = Fixed::of(&[("broken", &["fine", "{open"])]);
        let error = texts(&source, "__broken__", 1).unwrap_err();
        assert_eq!(error.code(), "wildcard_syntax");
        assert_eq!(error.details()["name"], "broken");
        assert_eq!(error.details()["value_line"], 2);
        assert_eq!(error.details()["inner"]["code"], "prompt_unclosed");
    }

    #[test]
    fn a_wildcard_takes_parameters_for_the_length_of_its_call_and_a_variable_may_have_a_default() {
        let source = Fixed::of(&[("clothes", &["In ${season}, I wear ${season} shirts"]), ("soft", &["${tone:grey} coat"])]);
        assert_eq!(texts(&source, "__clothes(season=winter)__", 1).unwrap(), "In winter, I wear winter shirts");
        assert_eq!(texts(&source, "__clothes(season = \"late summer\", x=1)__", 1).unwrap(), "In late summer, I wear late summer shirts");
        assert_eq!(texts(&source, "${season=autumn} __clothes__", 1).unwrap(), "In autumn, I wear autumn shirts", "a variable set before the call is seen inside");
        assert_eq!(texts(&source, "__soft__", 1).unwrap(), "grey coat");
        assert_eq!(texts(&source, "__soft(tone=red)__ __soft__", 1).unwrap(), "red coat grey coat", "a parameter does not outlive its call");
        let unset = texts(&source, "__clothes__", 1).unwrap_err();
        assert_eq!((unset.code(), unset.details()["inner"]["code"].as_str()), ("wildcard_syntax", Some("variable_unknown")));
        assert_eq!(texts(&source, "__soft(tone=red)__ ${tone}", 1).unwrap_err().code(), "variable_unknown");
        assert_eq!(texts(&source, "${tone:none} and ${tone=x}${tone}", 1).unwrap(), "none and x");
    }

    #[test]
    fn a_variable_defined_in_one_option_or_one_wildcard_value_is_known_only_there_whatever_the_seed() {
        let source = Fixed::of(&[("sets", &["${a=x}", "plain"])]);
        for seed in 0..12 {
            assert_eq!(texts(&source, "{${a=x}|y} ${a}", seed).unwrap_err().code(), "variable_unknown");
            assert_eq!(texts(&source, "__sets__ ${a}", seed).unwrap_err().code(), "variable_unknown");
            assert!(texts(&source, "{${a=x} ${a}|y}", seed).is_ok());
        }
    }

    #[test]
    fn all_ways_are_counted_listed_in_order_and_each_once() {
        let source = Fixed::of(&[("color", &["red", "blue", "{pale|dark} green"])]);
        assert_eq!(all(&source, "{a|b} {c|d}"), ["a c", "a d", "b c", "b d"]);
        assert_eq!(all(&source, "{2$$a|b|c}"), ["a, b", "a, c", "b, c"]);
        assert_eq!(all(&source, "__color__ kite"), ["red kite", "blue kite", "pale green kite", "dark green kite"]);
        assert_eq!(all(&source, "plain"), ["plain"]);
        assert_eq!(all(&source, "${x={p|q}} ${x}${x}"), ["pp", "qq"], "a variable is one way, not two");

        let template = parse("{a|b|c|d} {a|b|c|d} {a|b|c|d} {a|b|c|d}", false).unwrap();
        let found = enumerate(&[&template], &Env::new(&source), 3, 100).unwrap();
        assert_eq!((found.items.len(), found.total, found.capped), (3, 100, true));
        let found = enumerate(&[&template], &Env::new(&source), 3, 10_000).unwrap();
        assert_eq!((found.total, found.capped), (256, false));
    }

    #[test]
    fn a_negative_part_shares_the_variables_of_the_prompt_and_has_its_own_choices() {
        let none = Fixed::of(&[]);
        let prompt = parse("${c={red|blue}} a ${c} kite", false).unwrap();
        let negative = parse("not ${c}, {blur|noise}", false).unwrap();
        let env = Env::new(&none);
        let made = random(&[&prompt, &negative], &env, 9).unwrap();
        let color = if made[0].contains("red") { "red" } else { "blue" };
        assert!(made[1].starts_with(&format!("not {color}, ")), "{made:?}");
        assert_eq!(made, random(&[&prompt, &negative], &env, 9).unwrap());
    }

    #[test]
    fn a_runaway_expansion_is_stopped() {
        let big = "x".repeat(900);
        let source = Fixed::of(&[("big", &[big.as_str()])]);
        let text = (0..30).map(|_| "__big__").collect::<String>();
        assert_eq!(texts(&source, &text, 1).unwrap_err().code(), "prompt_too_long");
    }

    use super::super::error::Spot;
}
