use std::path::Path;

use serde_json::Value;

use super::error::FileFault;

/// What a file of wildcards holds: a list of values, or names that each hold one (and so on, deeper).
#[derive(Debug, PartialEq)]
pub(super) enum Tree {
    List(Vec<String>),
    Map(Vec<(String, Tree)>),
}

/// The files an import reads, by extension.
pub(super) fn is_importable(path: &Path) -> bool {
    matches!(extension(path).as_str(), "txt" | "yaml" | "yml" | "json")
}

fn extension(path: &Path) -> String {
    path.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_lowercase()
}

/// A file's text without a byte order mark.
pub(super) fn read_text(path: &Path) -> Result<String, FileFault> {
    let bytes = std::fs::read(path).map_err(|error| FileFault::Read(error.to_string()))?;
    let text = String::from_utf8(bytes).map_err(|_| FileFault::Encoding)?;
    Ok(text.strip_prefix('\u{feff}').map(str::to_string).unwrap_or(text))
}

/// The wildcards of one file as (name, values); a file that is a list is named by its own name, a map names
/// its entries, joined with `/` where they nest.
pub(super) fn read(path: &Path) -> Result<Vec<(String, Vec<String>)>, FileFault> {
    let stem = path.file_stem().and_then(|stem| stem.to_str()).unwrap_or_default().to_string();
    let text = read_text(path)?;
    let tree = match extension(path).as_str() {
        "txt" => Tree::List(text.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#')).map(str::to_string).collect()),
        "json" => from_json(&serde_json::from_str::<Value>(&text).map_err(|error| FileFault::Json(error.to_string()))?)?,
        _ => parse_yaml(&text).map_err(|line| FileFault::Yaml { line })?,
    };
    let mut found = Vec::new();
    flatten(&stem, &tree, true, &mut found);
    if found.is_empty() {
        return Err(FileFault::Shape);
    }
    Ok(found)
}

fn flatten(name: &str, tree: &Tree, top: bool, into: &mut Vec<(String, Vec<String>)>) {
    match tree {
        Tree::List(values) => into.push((name.to_string(), values.clone())),
        Tree::Map(entries) => {
            for (key, child) in entries {
                let named = if top { key.clone() } else { format!("{name}/{key}") };
                flatten(&named, child, false, into);
            }
        }
    }
}

fn from_json(value: &Value) -> Result<Tree, FileFault> {
    match value {
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::String(text) => Ok(text.trim().to_string()),
                Value::Number(number) => Ok(number.to_string()),
                Value::Bool(on) => Ok(on.to_string()),
                _ => Err(FileFault::Shape),
            })
            .collect::<Result<Vec<_>, _>>()
            .map(|values| Tree::List(values.into_iter().filter(|value| !value.is_empty()).collect())),
        Value::Object(entries) => entries.iter().map(|(key, child)| Ok((key.clone(), from_json(child)?))).collect::<Result<Vec<_>, FileFault>>().map(Tree::Map),
        _ => Err(FileFault::Shape),
    }
}

struct YamlLine {
    number: u32,
    indent: usize,
    text: String,
}

impl YamlLine {
    fn is_item(&self) -> bool {
        self.text == "-" || self.text.starts_with("- ")
    }
}

/// The text of a line without a comment at its end; a `#` inside quotes is text.
fn without_comment(line: &str) -> &str {
    let mut quote: Option<char> = None;
    let mut before = ' ';
    for (at, c) in line.char_indices() {
        match quote {
            Some(open) if c == open => quote = None,
            Some(_) => {}
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '#' && before.is_whitespace() => return &line[..at],
            None => {}
        }
        before = c;
    }
    line
}

fn unquote(text: &str) -> String {
    let text = text.trim();
    let quoted = text.len() >= 2 && ((text.starts_with('"') && text.ends_with('"')) || (text.starts_with('\'') && text.ends_with('\'')));
    if !quoted {
        return text.to_string();
    }
    let inner = &text[1..text.len() - 1];
    if text.starts_with('"') {
        inner.replace("\\\"", "\"").replace("\\\\", "\\")
    } else {
        inner.replace("''", "'")
    }
}

/// The text before the first `:` that is outside quotes and ends the text or is followed by a space.
fn split_key(text: &str) -> Option<(&str, &str)> {
    let mut quote: Option<char> = None;
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    for (at, (offset, c)) in chars.iter().enumerate() {
        match quote {
            Some(open) if *c == open => quote = None,
            Some(_) => {}
            None if *c == '"' || *c == '\'' => quote = Some(*c),
            None if *c == ':' && chars.get(at + 1).is_none_or(|(_, next)| *next == ' ') => return Some((&text[..*offset], &text[offset + 1..])),
            None => {}
        }
    }
    None
}

fn flow_list(text: &str) -> Option<Vec<String>> {
    let inner = text.trim().strip_prefix('[')?.strip_suffix(']')?;
    let mut items = Vec::new();
    let (mut quote, mut current) = (None, String::new());
    for c in inner.chars() {
        match quote {
            Some(open) if c == open => {
                quote = None;
                current.push(c);
            }
            Some(_) => current.push(c),
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                current.push(c);
            }
            None if c == ',' => items.push(std::mem::take(&mut current)),
            None => current.push(c),
        }
    }
    items.push(current);
    Some(items.iter().map(|item| unquote(item)).filter(|item| !item.is_empty()).collect())
}

/// Lists and maps of lists, nested as deep as needed, written the usual way (`- item`, `key:`, `key: [a, b]`).
/// Anything else is refused with the number of its line.
pub(super) fn parse_yaml(text: &str) -> Result<Tree, u32> {
    let mut lines = Vec::new();
    for (at, raw) in text.lines().enumerate() {
        let number = at as u32 + 1;
        let content = without_comment(raw).trim_end();
        if content.trim().is_empty() || content.trim() == "---" || content.trim() == "..." {
            continue;
        }
        let indent = content.len() - content.trim_start_matches(' ').len();
        if content[indent..].starts_with('\t') {
            return Err(number);
        }
        lines.push(YamlLine { number, indent, text: content[indent..].to_string() });
    }
    if lines.is_empty() {
        return Ok(Tree::Map(Vec::new()));
    }
    let mut at = 0;
    let tree = block(&lines, &mut at, lines[0].indent)?;
    match lines.get(at) {
        Some(line) => Err(line.number),
        None => Ok(tree),
    }
}

fn block(lines: &[YamlLine], at: &mut usize, indent: usize) -> Result<Tree, u32> {
    if lines[*at].is_item() {
        let mut values = Vec::new();
        while let Some(line) = lines.get(*at).filter(|line| line.indent == indent && line.is_item()) {
            let item = line.text[1..].trim();
            if item.is_empty() || split_key(item).is_some() && !item.starts_with(['"', '\'']) {
                return Err(line.number);
            }
            values.push(unquote(item));
            *at += 1;
        }
        return match lines.get(*at) {
            Some(line) if line.indent > indent => Err(line.number),
            _ => Ok(Tree::List(values.into_iter().filter(|value| !value.is_empty()).collect())),
        };
    }
    let mut entries = Vec::new();
    while let Some(line) = lines.get(*at).filter(|line| line.indent == indent && !line.is_item()) {
        let (key, rest) = split_key(&line.text).ok_or(line.number)?;
        let (key, rest, number) = (unquote(key), rest.trim().to_string(), line.number);
        *at += 1;
        let child = if rest.is_empty() {
            let next = lines.get(*at).ok_or(number)?;
            if next.indent > indent || (next.indent == indent && next.is_item()) {
                let child_indent = next.indent;
                block(lines, at, child_indent)?
            } else {
                return Err(number);
            }
        } else if rest.starts_with('[') {
            Tree::List(flow_list(&rest).ok_or(number)?)
        } else {
            return Err(number);
        };
        entries.push((key, child));
    }
    match lines.get(*at) {
        Some(line) if line.indent > indent => Err(line.number),
        _ => Ok(Tree::Map(entries)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(items: &[&str]) -> Tree {
        Tree::List(items.iter().map(|item| item.to_string()).collect())
    }

    #[test]
    fn yaml_lists_and_maps_of_lists_are_read_at_any_depth() {
        let text = "# colours\ncolors:\n  - red  # warm\n  - \"dark: blue\"\n  - 'it''s green'\nanimals: [cat, \"dog, big\", fox]\nshapes:\n  round:\n    - circle\n  flat:\n  - square\nplain:\n- one\n- two\n";
        assert_eq!(
            parse_yaml(text),
            Ok(Tree::Map(vec![
                ("colors".into(), list(&["red", "dark: blue", "it's green"])),
                ("animals".into(), list(&["cat", "dog, big", "fox"])),
                ("shapes".into(), Tree::Map(vec![("round".into(), list(&["circle"])), ("flat".into(), list(&["square"]))])),
                ("plain".into(), list(&["one", "two"])),
            ]))
        );
        assert_eq!(parse_yaml("- a\n- b\n"), Ok(list(&["a", "b"])));
        assert_eq!(parse_yaml("---\n- a\n"), Ok(list(&["a"])));
    }

    #[test]
    fn what_is_outside_the_subset_is_refused_with_its_line() {
        assert_eq!(parse_yaml("a:\n  - x\nb: plain value\n"), Err(3));
        assert_eq!(parse_yaml("a:\n  - k: v\n"), Err(2));
        assert_eq!(parse_yaml("a:\n\tb:\n"), Err(2));
        assert_eq!(parse_yaml("a:\nb:\n  - x\n"), Err(1));
        assert_eq!(parse_yaml("- a\n    - b\n"), Err(2));
        assert_eq!(parse_yaml("a: [x, y\n"), Err(1));
    }

    #[test]
    fn files_are_read_by_their_kind_and_named_by_where_the_values_are() {
        let root = tempfile::tempdir().unwrap();
        let put = |name: &str, text: &str| {
            let path = root.path().join(name);
            std::fs::write(&path, text).unwrap();
            path
        };
        assert_eq!(read(&put("Cats.txt", "\u{feff}tabby\n\n# a note\n  siamese  \n")).unwrap(), [("Cats".to_string(), vec!["tabby".to_string(), "siamese".to_string()])]);
        let mut found = read(&put("t.json", r#"{"warm": ["red", 7, true], "cold": {"light": ["sky"]}}"#)).unwrap();
        found.sort();
        assert_eq!(found, [("cold/light".to_string(), vec!["sky".to_string()]), ("warm".to_string(), vec!["red".to_string(), "7".to_string(), "true".to_string()])]);
        assert_eq!(read(&put("list.json", r#"["a", "b"]"#)).unwrap(), [("list".to_string(), vec!["a".to_string(), "b".to_string()])]);
        assert_eq!(read(&put("bad.json", r#"{"a": [{"x": 1}]}"#)).unwrap_err(), FileFault::Shape);
        assert_eq!(read(&put("n.json", "5")).unwrap_err(), FileFault::Shape);
        assert!(matches!(read(&put("broken.json", "{")).unwrap_err(), FileFault::Json(_)));
        assert_eq!(read(&put("y.yaml", "a:\n  - x\nb: v\n")).unwrap_err(), FileFault::Yaml { line: 3 });
        assert_eq!(read(&put("empty.yml", "")).unwrap_err(), FileFault::Shape);
        std::fs::write(root.path().join("latin.txt"), [0xE9, b'\n']).unwrap();
        assert_eq!(read(&root.path().join("latin.txt")).unwrap_err(), FileFault::Encoding);
        assert!(matches!(read(&root.path().join("nothing.txt")).unwrap_err(), FileFault::Read(_)));
    }
}
