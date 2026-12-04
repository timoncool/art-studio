//! The server's words in the language the window shows. Every message a person reads - progress, an
//! error, a setup status - is a key of the Fluent catalogues in `locales/<lang>/server.ftl`, looked up
//! in the language the window last reported, so the six interface languages read the server too.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::RwLock;

use fluent_templates::fluent_bundle::FluentValue;
use fluent_templates::{static_loader, LanguageIdentifier, Loader};

static_loader! {
    static LOCALES = {
        locales: "./locales",
        fallback_language: "en",
        customise: |bundle| bundle.set_use_isolating(false),
    };
}

/// The interface languages; the window reports one of these.
pub const LANGUAGES: [&str; 6] = ["en", "ru", "es", "fr", "pt", "zh"];

static CURRENT: RwLock<Option<LanguageIdentifier>> = RwLock::new(None);

/// Tests run in parallel and the language is global: a test that sets the language or compares a message
/// with one language holds this for its whole body.
#[cfg(test)]
static TEST_LANGUAGE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
pub(crate) struct TestLanguage {
    previous: Option<LanguageIdentifier>,
    _guard: std::sync::MutexGuard<'static, ()>,
}

#[cfg(test)]
impl Drop for TestLanguage {
    fn drop(&mut self) {
        *CURRENT.write().expect("the language lock is not poisoned") = self.previous.take();
    }
}

#[cfg(test)]
pub(crate) fn test_language(code: &str) -> TestLanguage {
    let guard = TEST_LANGUAGE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let previous = CURRENT.read().expect("the language lock is not poisoned").clone();
    set_language(code).expect("an interface language");
    TestLanguage { previous, _guard: guard }
}

/// The language the window shows now; English until it reports one.
pub fn language() -> LanguageIdentifier {
    CURRENT.read().ok().and_then(|current| current.clone()).unwrap_or_else(|| "en".parse().expect("a language tag"))
}

/// Whether the window has told its language yet.
pub fn reported() -> bool {
    CURRENT.read().is_ok_and(|current| current.is_some())
}

pub fn set_language(code: &str) -> Result<(), String> {
    if !LANGUAGES.contains(&code) {
        return Err(format!("unknown interface language {code}; one of {}", LANGUAGES.join(", ")));
    }
    let id: LanguageIdentifier = code.parse().map_err(|_| format!("not a language tag: {code}"))?;
    *CURRENT.write().map_err(|_| "the language lock is poisoned".to_string())? = Some(id);
    Ok(())
}

pub fn tr(key: &str, args: Vec<(&'static str, FluentValue<'static>)>) -> String {
    let map: HashMap<Cow<'static, str>, FluentValue<'static>> = args.into_iter().map(|(name, value)| (Cow::Borrowed(name), value)).collect();
    let lang = language();
    let text = LOCALES.try_lookup_with_args(&lang, key, &map).unwrap_or_else(|| key.to_string());
    let en = english();
    if lang != en {
        if let Some(english) = LOCALES.try_lookup_with_args(&en, key, &map) {
            remember_english(&text, english);
        }
    }
    text
}


fn english() -> LanguageIdentifier {
    "en".parse().expect("a language tag")
}

/// The messages lately said in another language than English, each with its English: what `in_english` reads back.
static SAID: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());
const SAID_KEEPS: usize = 512;

fn remember_english(text: &str, english: String) {
    if text == english || text.is_empty() {
        return;
    }
    let mut said = SAID.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    said.retain(|(t, _)| t != text);
    said.push((text.to_string(), english));
    if said.len() > SAID_KEEPS {
        said.remove(0);
    }
}

/// `text` (an error the window showed in its language) in English, as the hub counts one cause as one row whatever the
/// window's language: every message the catalogues said in it lately is put back in English, the longest first, so a
/// message that carries another (the cause inside «translation failed: …») comes back whole.
pub fn in_english(text: &str) -> String {
    let mut said = SAID.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
    said.sort_by_key(|(t, _)| std::cmp::Reverse(t.len()));
    let mut out = text.to_string();
    for (localized, english) in &said {
        if out.contains(localized.as_str()) {
            out = out.replace(localized.as_str(), english);
        }
    }
    out
}

/// A message for a caller outside this crate (the desktop shell), with text arguments.
pub fn text(key: &str, args: &[(&'static str, String)]) -> String {
    tr(key, args.iter().map(|(name, value)| (*name, FluentValue::from(value.clone()))).collect())
}

/// `t!("key")` or `t!("key", name = value, ...)`: a message of the catalogues in the current language.
#[macro_export]
macro_rules! t {
    ($key:literal) => {
        $crate::i18n::tr($key, Vec::new())
    };
    ($key:literal, $($name:ident = $value:expr),+ $(,)?) => {
        $crate::i18n::tr($key, vec![$((stringify!($name), fluent_templates::fluent_bundle::FluentValue::from($value))),+])
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    use proc_macro2::{Delimiter, Group, Spacing, TokenStream, TokenTree};
    use syn::ext::IdentExt;
    use syn::parse::{ParseStream, Parser};
    use syn::{Expr, Ident, LitStr, Token};

    /// Every key the code asks for is in every language's catalogue.
    #[test]
    fn every_key_is_in_every_catalogue() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let pattern = regex::Regex::new(r#"t!\(\s*"([a-z0-9-]+)""#).unwrap();
        let mut keys = std::collections::BTreeSet::new();
        let mut stack = vec![root];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.file_name().is_some_and(|name| name == "i18n.rs") {
                    continue;
                }
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    for found in pattern.captures_iter(&std::fs::read_to_string(&path).unwrap()) {
                        keys.insert(found[1].to_string());
                    }
                }
            }
        }
        assert!(!keys.is_empty());
        let defined = regex::Regex::new(r"(?m)^([a-z0-9-]+)\s*=").unwrap();
        let catalogues = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("locales");
        let mut missing = Vec::new();
        for code in LANGUAGES {
            let mut have = std::collections::BTreeSet::new();
            for entry in std::fs::read_dir(catalogues.join(code)).unwrap().flatten() {
                for found in defined.captures_iter(&std::fs::read_to_string(entry.path()).unwrap()) {
                    have.insert(found[1].to_string());
                }
            }
            missing.extend(keys.iter().filter(|key| !have.contains(*key)).map(|key| format!("{code}: {key}")));
        }
        assert!(missing.is_empty(), "keys missing from catalogues: {missing:?}");
    }

    /// Prefixes of keys built at run time; none today, every key is a literal in the source.
    const DYNAMIC_KEYS: &[&str] = &[];

    /// No catalogue keeps a message that nothing asks for, so a removed feature leaves no text behind.
    #[test]
    fn no_catalogue_keeps_a_message_the_code_never_asks_for() {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let pattern = regex::Regex::new(r#"\b(?:t!|(?:i18n::)?(?:tr|text))\(\s*"([a-z0-9-]+)""#).unwrap();
        let mut asked = std::collections::BTreeSet::new();
        let mut stack = vec![manifest.join(".."), manifest.join("../../desktop/src-tauri/src")];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    if path.file_name().is_some_and(|name| name != "target") {
                        stack.push(path);
                    }
                } else if path.extension().is_some_and(|extension| extension == "rs") && path.file_name().is_some_and(|name| name != "i18n.rs") {
                    for found in pattern.captures_iter(&std::fs::read_to_string(&path).unwrap()) {
                        asked.insert(found[1].to_string());
                    }
                }
            }
        }
        assert!(asked.len() > 100, "the calls were not found: {}", asked.len());
        let defined = regex::Regex::new(r"(?m)^([a-z0-9-]+)\s*=").unwrap();
        let catalogues = manifest.join("locales");
        let mut unused = Vec::new();
        for code in LANGUAGES {
            for entry in std::fs::read_dir(catalogues.join(code)).unwrap().flatten() {
                for found in defined.captures_iter(&std::fs::read_to_string(entry.path()).unwrap()) {
                    let key = &found[1];
                    if !asked.contains(key) && !DYNAMIC_KEYS.iter().any(|prefix| key.starts_with(prefix)) {
                        unused.push(format!("{code}: {key}"));
                    }
                }
            }
        }
        assert!(unused.is_empty(), "messages nothing asks for: {unused:?}");
    }

    /// An error the window showed in Russian reaches the hub in English, the cause inside it too.
    #[test]
    fn a_failure_said_in_the_window_language_is_counted_in_english() {
        let _lang = test_language("ru");
        let inner = crate::t!("engine-missing-file", path = "a.png");
        let outer = crate::t!("library-failed", detail = inner.clone());
        set_language("en").unwrap();
        let want = crate::t!("library-failed", detail = crate::t!("engine-missing-file", path = "a.png"));
        set_language("ru").unwrap();
        assert_ne!(outer, want);
        assert_eq!(in_english(&outer), want);
        assert_eq!(in_english("plain engine text"), "plain engine text");
    }

    /// The source files of the crate, except this one.
    fn sources() -> Vec<std::path::PathBuf> {
        let mut found = Vec::new();
        let mut stack = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|extension| extension == "rs") && path.file_name().is_some_and(|name| name != "i18n.rs") {
                    found.push(path);
                }
            }
        }
        found
    }

    type TranslationCall = (String, Vec<String>);
    type MatcherBindings = HashMap<String, MatcherBinding>;

    struct MatcherBinding {
        fragment: Ident,
        repetition_depth: usize,
    }

    fn call_arguments(
        input: ParseStream<'_>,
        bindings: Option<&MatcherBindings>,
        repetition_depth: usize,
    ) -> syn::Result<Option<TranslationCall>> {
        // Only source-level string keys are checkable; macro metavariables and other dynamic keys are not.
        if !input.peek(LitStr) {
            input.parse::<TokenStream>()?;
            return Ok(None);
        }

        let key = input.parse::<LitStr>()?.value();
        let parse_names = |input: ParseStream<'_>| {
            let mut names = Vec::new();
            while !input.is_empty() {
                input.parse::<Token![,]>()?;
                if input.is_empty() {
                    break;
                }
                let name = input.call(Ident::parse_any)?;
                input.parse::<Token![=]>()?;
                input.parse::<Expr>()?;
                names.push(name.to_string());
            }
            Ok(names)
        };
        let names = match bindings {
            Some(bindings) => {
                let (arguments, _) = normalize_template(input.parse()?, bindings, repetition_depth)?;
                parse_names.parse2(arguments)?
            }
            None => parse_names(input)?,
        };
        Ok(Some((key, names)))
    }

    fn matcher_bindings(
        matcher: TokenStream,
        bindings: &mut MatcherBindings,
        repetition_depth: usize,
    ) -> syn::Result<()> {
        let tokens: Vec<_> = matcher.into_iter().collect();
        let mut remaining = tokens.as_slice();
        while let [token, rest @ ..] = remaining {
            remaining = rest;
            match token {
                TokenTree::Punct(dollar) if dollar.as_char() == '$' => match rest {
                    [TokenTree::Group(body), suffix @ ..] => {
                        remaining = after_repetition(suffix, body)?;
                        matcher_bindings(body.stream(), bindings, repetition_depth + 1)?;
                    }
                    [TokenTree::Ident(name), TokenTree::Punct(colon), TokenTree::Ident(fragment), tail @ ..]
                        if colon.as_char() == ':' =>
                    {
                        let binding = MatcherBinding { fragment: fragment.clone(), repetition_depth };
                        if bindings.insert(name.unraw().to_string(), binding).is_some() {
                            return Err(syn::Error::new(name.span(), format!("duplicate macro metavariable '${name}'")));
                        }
                        remaining = tail;
                    }
                    _ => return Err(syn::Error::new(dollar.span(), "expected a matcher binding or repetition")),
                },
                TokenTree::Group(group) => matcher_bindings(group.stream(), bindings, repetition_depth)?,
                _ => {}
            }
        }
        Ok(())
    }

    // Joint punctuation can encode one separator (e.g. "=>") or a separator and operator (e.g. ",*").
    fn macro_token_width(tokens: &[TokenTree]) -> usize {
        let [TokenTree::Punct(first), second, tail @ ..] = tokens else {
            return 1;
        };
        if first.spacing() != Spacing::Joint {
            return 1;
        }
        match second {
            TokenTree::Ident(_) if first.as_char() == '\'' => 2,
            TokenTree::Punct(second) => match (first.as_char(), second.as_char()) {
                ('.', '.') | ('<', '<') | ('>', '>') => {
                    let has_third = second.spacing() == Spacing::Joint
                        && matches!(tail.first(), Some(TokenTree::Punct(third))
                            if third.as_char() == '=' || (first.as_char() == '.' && third.as_char() == '.'));
                    2 + usize::from(has_third)
                }
                ('+' | '-' | '*' | '/' | '%' | '^' | '&' | '|' | '=' | '!' | '<' | '>', '=')
                | ('-' | '=', '>')
                | ('&', '&')
                | ('|', '|')
                | (':', ':') => 2,
                _ => 1,
            },
            _ => 1,
        }
    }

    fn after_repetition<'a>(tokens: &'a [TokenTree], body: &Group) -> syn::Result<&'a [TokenTree]> {
        if body.delimiter() != Delimiter::Parenthesis {
            return Err(syn::Error::new(body.span(), "expected a parenthesized macro repetition"));
        }
        if let [first, rest @ ..] = tokens {
            let width = macro_token_width(tokens);
            if width == 1 && matches!(first, TokenTree::Punct(op) if matches!(op.as_char(), '*' | '+' | '?')) {
                return Ok(rest);
            }
            let after_separator = &tokens[width..];
            if let [TokenTree::Punct(op), rest @ ..] = after_separator {
                if !matches!(first, TokenTree::Group(_))
                    && matches!(op.as_char(), '*' | '+')
                    && macro_token_width(after_separator) == 1
                {
                    return Ok(rest);
                }
            }
        }
        Err(syn::Error::new(
            body.span(),
            "expected a repetition operator, optionally preceded by a separator for '*' or '+'",
        ))
    }

    fn normalize_repetition(
        body: &Group,
        bindings: &MatcherBindings,
        depth: usize,
    ) -> syn::Result<(TokenStream, usize)> {
        let (iteration, deepest_binding) = normalize_template(body.stream(), bindings, depth)?;
        // A nested binding drives its enclosing levels too; a shallower one cannot drive this level.
        if deepest_binding < depth {
            return Err(syn::Error::new(
                body.span(),
                format!("repetition at depth {depth} has no matcher metavariable bound at that level"),
            ));
        }
        Ok((iteration, deepest_binding))
    }

    fn normalize_template(
        tokens: TokenStream,
        bindings: &MatcherBindings,
        repetition_depth: usize,
    ) -> syn::Result<(TokenStream, usize)> {
        let mut result = TokenStream::new();
        let mut deepest_binding = 0;
        let tokens: Vec<_> = tokens.into_iter().collect();
        let mut remaining = tokens.as_slice();
        while let [token, rest @ ..] = remaining {
            remaining = rest;
            let token = match token {
                TokenTree::Punct(dollar) if dollar.as_char() == '$' => match rest {
                    [TokenTree::Ident(name), path @ ..] if name == "crate" => {
                        if !matches!(path, [TokenTree::Punct(first), TokenTree::Punct(second), ..]
                            if first.as_char() == ':' && first.spacing() == Spacing::Joint && second.as_char() == ':')
                        {
                            return Err(syn::Error::new(name.span(), "expected a '$crate::' path"));
                        }
                        remaining = path;
                        TokenTree::Ident(name.clone())
                    }
                    [TokenTree::Ident(name), tail @ ..] => {
                        let Some(binding) = bindings.get(&name.unraw().to_string()) else {
                            return Err(syn::Error::new(name.span(), format!("undeclared macro metavariable '${name}'")));
                        };
                        if binding.repetition_depth > repetition_depth {
                            return Err(syn::Error::new(
                                name.span(),
                                format!(
                                    "macro metavariable '${name}' is bound at repetition depth {}, but used at depth {repetition_depth}",
                                    binding.repetition_depth,
                                ),
                            ));
                        }
                        deepest_binding = deepest_binding.max(binding.repetition_depth);
                        remaining = tail;
                        if binding.fragment == "expr" || binding.fragment == "expr_2021" {
                            // A bare block can end a statement before the next operator.
                            let mut placeholder = Group::new(Delimiter::Parenthesis, TokenStream::new());
                            placeholder.set_span(dollar.span());
                            TokenTree::Group(placeholder)
                        } else {
                            result.extend([token.clone()]);
                            TokenTree::Ident(name.clone())
                        }
                    }
                    [TokenTree::Group(body), suffix @ ..] => {
                        remaining = after_repetition(suffix, body)?;
                        let (iteration, iteration_binding) = normalize_repetition(body, bindings, repetition_depth + 1)?;
                        deepest_binding = deepest_binding.max(iteration_binding);
                        result.extend(iteration);
                        continue;
                    }
                    _ => return Err(syn::Error::new(dollar.span(), "expected a macro metavariable or repetition")),
                },
                TokenTree::Group(group) => {
                    let prefix = &tokens[..tokens.len() - rest.len() - 1];
                    if is_macro_rules_body(prefix) {
                        // Each nested arm has its own bindings and cannot drive an enclosing repetition.
                        result.extend([token.clone()]);
                        continue;
                    }
                    let (stream, group_binding) = normalize_template(group.stream(), bindings, repetition_depth)?;
                    deepest_binding = deepest_binding.max(group_binding);
                    let mut normalized = Group::new(group.delimiter(), stream);
                    normalized.set_span(group.span());
                    TokenTree::Group(normalized)
                }
                _ => token.clone(),
            };
            result.extend([token]);
        }
        Ok((result, deepest_binding))
    }

    fn is_macro_rules_body(prefix: &[TokenTree]) -> bool {
        matches!(prefix,
            [before @ .., TokenTree::Ident(keyword), TokenTree::Punct(bang), TokenTree::Ident(_)]
                if keyword == "macro_rules" && bang.as_char() == '!'
                    && !matches!(before.last(), Some(TokenTree::Punct(punct)) if matches!(punct.as_char(), '$' | '\'' | ':'))
        )
    }

    fn collect_macro_calls(body: &Group, found: &mut Vec<TranslationCall>) -> Result<(), String> {
        let parse_arms = |input: ParseStream<'_>| {
            let mut arms = Vec::new();
            while !input.is_empty() {
                let matcher = input.parse::<Group>()?;
                input.parse::<Token![=>]>()?;
                let template = input.parse::<Group>()?;
                arms.push((matcher, template));
                if !input.is_empty() {
                    input.parse::<Token![;]>()?;
                }
            }
            Ok(arms)
        };
        let arms = parse_arms
            .parse2(body.stream())
            .map_err(|error| format!("cannot parse macro_rules!{body}: {error}"))?;
        for (matcher, template) in arms {
            // A binding in one matcher says nothing about the other arms or surrounding source.
            let mut bindings = HashMap::new();
            matcher_bindings(matcher.stream(), &mut bindings, 0)
                .map_err(|error| format!("cannot parse macro_rules! matcher {matcher}: {error}"))?;
            collect_calls(template.stream(), Some(&bindings), 0, found)?;
        }
        Ok(())
    }

    fn collect_calls(
        tokens: TokenStream,
        bindings: Option<&MatcherBindings>,
        repetition_depth: usize,
        found: &mut Vec<TranslationCall>,
    ) -> Result<(), String> {
        let tokens: Vec<_> = tokens.into_iter().collect();
        for (index, token) in tokens.iter().enumerate() {
            let TokenTree::Group(group) = token else {
                continue;
            };
            if is_macro_rules_body(&tokens[..index]) {
                collect_macro_calls(group, found)?;
                continue;
            }
            if let [prefix @ .., TokenTree::Ident(name), TokenTree::Punct(bang)] = &tokens[..index] {
                let is_macro_name = (name == "t" || name == "r#t")
                    && !matches!(prefix.last(), Some(TokenTree::Punct(punct)) if matches!(punct.as_char(), '$' | '\''));
                if is_macro_name && bang.as_char() == '!' {
                    let parse_call = |input: ParseStream<'_>| call_arguments(input, bindings, repetition_depth);
                    let call = parse_call
                        .parse2(group.stream())
                        .map_err(|error| format!("cannot parse {name}!{group}: {error}"))?;
                    found.extend(call);
                }
            }
            let group_depth = if let Some(bindings) = bindings.filter(|_| {
                matches!(&tokens[..index], [.., TokenTree::Punct(dollar)] if dollar.as_char() == '$')
            }) {
                let depth = repetition_depth + 1;
                after_repetition(&tokens[index + 1..], group)
                    .and_then(|_| normalize_repetition(group, bindings, depth))
                    .map_err(|error| format!("cannot parse macro template repetition {group}: {error}"))?;
                depth
            } else {
                repetition_depth
            };
            collect_calls(group.stream(), bindings, group_depth, found)?;
        }
        Ok(())
    }

    fn calls(code: &str) -> Result<Vec<TranslationCall>, String> {
        let tokens = code.parse::<TokenStream>().map_err(|error| format!("cannot tokenize Rust source: {error}"))?;
        let mut found = Vec::new();
        collect_calls(tokens, None, 0, &mut found)?;
        Ok(found)
    }

    #[test]
    fn calls_skip_nested_comment_before_raw_byte_lookalike() {
        let code = r##"fn example() { /* /* nested */ br#"x" */ crate::t!("llm-cut-short", model = 0, max_tokens = 2); }"##;
        assert_eq!(
            calls(code).unwrap(),
            vec![("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()])]
        );
    }

    #[test]
    fn calls_keep_token_boundaries_around_nested_comments() {
        let cases = [
            r###"
                tokens!(
                    /* " /* /* third level */ ' */ t!("fake-after-inner", ignored = 0) */
                    crate::t!("engine-missing-file", path = 0)/* /* nested */ " */
                    crate::t!("llm-cut-short", model = 0, max_tokens = 2)
                );
                // /* br#" t!("fake-line-comment")
            "###,
            r###"
                crate::t!(
                    /* /* " */ t!("fake-key"), br#" */ "engine-missing-file",
                    path /* /* ) */ ' */ = format!("{:?}", (')', b',', '\'', b"\"")),
                );
                crate::t!("llm-cut-short", model = /* /* , */ r#" */ 0,
                    // */ t!("fake-argument")
                    max_tokens = [1, 2][1],
                );
            "###,
            r###"
                fn example<'br>(_: &'br str) {
                    tokens!('\''br"\"" "x"br"\"" r#br"\"");
                    let _ = r##"/* t!("fake-raw-text") */ "# "##;
                    crate::t!("engine-missing-file", path = format!("{:?}", br"\\?\"));
                    /* /* nested */ r#" */
                    let _ = br#"t!("fake-raw-byte")"#;
                    let _ = cr#"t!("fake-raw-c")"#;
                    crate::t!("llm-cut-short", model = r"model\", max_tokens = 2);
                }
            "###,
        ];
        let expected = vec![
            ("engine-missing-file".to_string(), vec!["path".to_string()]),
            ("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()]),
        ];
        for (index, code) in cases.into_iter().enumerate() {
            assert_eq!(calls(code).unwrap(), expected, "case {}", index + 1);
        }
    }

    #[test]
    fn calls_report_unterminated_outer_block_comment() {
        let error = calls(r##"/* /* nested */ br#"x" t!("fake") *"##).unwrap_err();
        assert!(error.starts_with("cannot tokenize Rust source:"), "{error}");
    }

    #[test]
    fn calls_skip_literal_suffix_before_adjacent_escaped_string() {
        let code = r##"
            macro_rules! accept {
                ($first:literal $second:literal) => {};
            }

            fn example() {
                accept!(r#"x"#br"\"");
                crate::t!("llm-cut-short", model = 0, max_tokens = 2);
            }
        "##;
        assert_eq!(
            calls(code).unwrap(),
            vec![("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()])]
        );
    }

    #[test]
    fn calls_skip_raw_identifiers_before_escaped_strings() {
        let code = r###"
            macro_rules! accept {
                ($name:ident $value:literal) => {};
            }

            fn example() {
                accept!(r#text r#"t!("fake-text", ignored = 0)"#);
                accept!(r#имя br#"t!("fake-byte", ignored = 0)"#);
                accept!(r#bytes b"\"");
                accept!(r#r"\"");
                accept!(r#br"\"");
                crate::t!("llm-cut-short", model = 0, max_tokens = 2);
            }
        "###;
        assert_eq!(
            calls(code).unwrap(),
            vec![("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()])]
        );
    }

    #[test]
    fn calls_skip_windows_raw_byte_prefix_ending_in_backslash() {
        let code = r#"
            assert!(path.as_os_str().as_encoded_bytes().starts_with(br"\\?\"));
            crate::t!("engine-missing-file", path = path.display().to_string());
        "#;
        assert_eq!(
            calls(code).unwrap(),
            vec![("engine-missing-file".to_string(), vec!["path".to_string()])]
        );
    }

    #[test]
    fn calls_skip_fake_calls_and_quotes_in_hashed_raw_literals() {
        let code = r###"
            let _ = br##"not the end "# and t!("fake-byte", ignored = 0)"##;
            crate::t!("engine-missing-file", path = format!("{:?}", br#"a", )"#));
            let _ = r#"t!("fake-text", ignored = 0)"#;
            crate::t!("llm-cut-short", model = r##"a", )"#b"##, max_tokens = [1, 2][1]);
        "###;
        assert_eq!(
            calls(code).unwrap(),
            vec![
                ("engine-missing-file".to_string(), vec!["path".to_string()]),
                ("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()]),
            ]
        );
    }

    #[test]
    fn calls_find_macros_across_boundary_trivia() {
        let code = r##"
            crate::t!/* outer /* nested */ br#"x" */("llm-cut-short", model = 0, max_tokens = 2);
            crate::r#t /* outer /* nested */ t!("fake-before-bang") */ ! ["engine-missing-file", path = 0];
        "##;
        assert_eq!(
            calls(code).unwrap(),
            vec![
                ("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()]),
                ("engine-missing-file".to_string(), vec!["path".to_string()]),
            ]
        );
    }

    #[test]
    fn calls_parse_string_keys_and_expressions_and_visit_nested_calls() {
        let code = r##"
            crate::t! {
                r#"library-failed"#,
                detail = format!(
                    "{} {}",
                    t!("engine-missing-\x66ile", path = render::<A, B>()),
                    r#t!("llm-cut-short", model = |a: A, b: B| render(a, b), max_tokens = 2,),
                ),
            };
        "##;
        assert_eq!(
            calls(code).unwrap(),
            vec![
                ("library-failed".to_string(), vec!["detail".to_string()]),
                ("engine-missing-file".to_string(), vec!["path".to_string()]),
                ("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()]),
            ]
        );
    }

    #[test]
    fn calls_ignore_doc_text_and_unresolved_macro_names_or_keys() {
        let code = r##"
            //! t!("fake-inner-doc")
            /// t!("fake-outer-doc")
            /** t!("fake-block-doc") */
            macro_rules! forward {
                ($t:ident, $key:literal) => {
                    $t!("fake-metavariable");
                    t!($key, path = 0);
                };
            }
            let _ = "t!(\"fake-string\")";
            not_t!("fake-different-name");
            t!(dynamic_key(), nested = t!("engine-missing-file", path = "a"));
        "##;
        assert_eq!(
            calls(code).unwrap(),
            vec![("engine-missing-file".to_string(), vec!["path".to_string()])]
        );
    }

    #[test]
    fn calls_find_fixed_key_with_expression_metavariable_in_macro_template() {
        let code = r#"
            macro_rules! report {
                ($path:expr) => { crate::t!("engine-missing-file", path = $path) };
            }
            report!("a.png");
        "#;
        assert_eq!(
            calls(code).unwrap(),
            vec![("engine-missing-file".to_string(), vec!["path".to_string()])]
        );
    }

    #[test]
    fn calls_parse_expressions_around_declared_placeholders() {
        let code = r#"
            macro_rules! report {
                (($path:expr_2021), $count:expr) => {
                    crate::t!("llm-cut-short", model = render::<A, B>($path), max_tokens = 1 + $count)
                };
            }
        "#;
        assert_eq!(
            calls(code).unwrap(),
            vec![("llm-cut-short".to_string(), vec!["model".to_string(), "max_tokens".to_string()])]
        );
    }

    #[test]
    fn calls_keep_placeholder_operand_boundaries() {
        let expected = vec![("engine-missing-file".to_string(), vec!["path".to_string()])];
        for (expression, valid) in [
            ("{ $path + 1 }", true),
            ("{ $path 0 }", false),
            ("render(({ $path + 1 },))", true),
            ("render(({ $path 0 },))", false),
        ] {
            let code = format!(
                r#"macro_rules! report {{
                    ($path:expr) => {{ t!("engine-missing-file", path = {expression}) }};
                }}"#
            );
            let result = calls(&code);
            if valid {
                assert_eq!(result.unwrap(), expected, "{expression}");
            } else {
                let error = result.unwrap_err();
                assert!(error.starts_with("cannot parse t!"), "{expression}: {error}");
                assert!(error.contains("engine-missing-file"), "{expression}: {error}");
            }
        }
    }

    #[test]
    fn calls_find_fixed_key_with_repeated_expression_metavariable() {
        let code = r#"
            macro_rules! report {
                ($($path:expr),+) => {
                    crate::t!("engine-missing-file", path = [$($path),*].join("/"))
                };
            }
            report!("a", "b");
        "#;
        assert_eq!(
            calls(code).unwrap(),
            vec![("engine-missing-file".to_string(), vec!["path".to_string()])]
        );
    }

    #[test]
    fn calls_parse_nested_repetitions_and_crate_paths() {
        let cases = [
            r#"macro_rules! report {
                ($([$($path:expr_2021),+]);+) => {
                    $crate::t!("engine-missing-file", path = {
                        $($crate::collect(([$($path),+],));)+
                        $crate::finish()
                    })
                };
            }"#,
            r#"macro_rules! report {
                ($($path:expr)?) => {
                    crate::t!("engine-missing-file", path = {
                        $(collect($path);)?
                        finish()
                    })
                };
            }"#,
            r#"macro_rules! report {
                ($($path:expr),+) => {
                    crate::t!("engine-missing-file", path = ($($path)||+).to_string())
                };
            }"#,
            r#"macro_rules! report {
                () => { crate::t!("engine-missing-file", path = $crate::finish()) };
            }"#,
            r#"macro_rules! report {
                ($label:expr; $($path:expr),+) => {
                    $(crate::t!("engine-missing-file", path = ($label, $path));)+
                };
            }"#,
        ];
        let expected = vec![("engine-missing-file".to_string(), vec!["path".to_string()])];
        for code in cases {
            assert_eq!(calls(code).unwrap(), expected, "{code}");
        }
    }

    #[test]
    fn calls_check_matcher_repetition_depth() {
        let expected = vec![("engine-missing-file".to_string(), vec!["path".to_string()])];
        let repeated = r#"macro_rules! report {
            ($($path:expr),+) => { t!("engine-missing-file", path = [$($path),*]) };
        }"#;
        assert_eq!(calls(repeated).unwrap(), expected);

        for (code, diagnostic) in [
            (
                r#"macro_rules! report {
                    ($path:expr) => { t!("engine-missing-file", path = [$($path),*]) };
                }"#,
                "repetition at depth 1 has no matcher metavariable",
            ),
            (
                r#"macro_rules! report {
                    ($($path:expr),+) => { t!("engine-missing-file", path = [$([$($path),*]),*]) };
                }"#,
                "repetition at depth 2 has no matcher metavariable",
            ),
            (
                r#"macro_rules! report {
                    ($([$($path:expr),+]);+) => { t!("engine-missing-file", path = [$($path),*]) };
                }"#,
                "bound at repetition depth 2, but used at depth 1",
            ),
        ] {
            let error = calls(code).unwrap_err();
            assert!(error.starts_with("cannot parse t!"), "{error}");
            assert!(error.contains("engine-missing-file"), "{error}");
            assert!(error.contains(diagnostic), "{error}");
        }
    }

    #[test]
    fn calls_check_repetition_depth_across_call_boundaries() {
        let expected = vec![("engine-missing-file".to_string(), vec!["path".to_string()])];
        for (matcher, operator, valid) in [
            ("$path:expr", '*', false),
            ("$($path:expr),+", '+', true),
        ] {
            for template in [
                format!(r#"t!("engine-missing-file", path = [$($path),{operator}])"#),
                format!(r#"$(t!("engine-missing-file", path = $path);){operator}"#),
                format!(r#"t!("engine-missing-file", path = {{ $($path;){operator} "a" }})"#),
                format!(r#"$($path; t!("engine-missing-file", path = "a");){operator}"#),
            ] {
                let code = format!("macro_rules! report {{ ({matcher}) => {{ {template} }}; }}");
                let result = calls(&code);
                if valid {
                    assert_eq!(result.unwrap(), expected, "{code}");
                } else {
                    let error = result.unwrap_err();
                    assert!(error.contains("repetition at depth 1 has no matcher metavariable"), "{code}: {error}");
                    assert!(error.contains("engine-missing-file"), "{code}: {error}");
                }
            }
        }
    }

    #[test]
    fn calls_require_parenthesized_repetitions_across_call_boundaries() {
        for template in [
            r#"t!("engine-missing-file", path = $[$path]*)"#,
            r#"$[t!("engine-missing-file", path = $path);]*"#,
        ] {
            let code = format!("macro_rules! report {{ ($path:expr) => {{ {template} }}; }}");
            let error = calls(&code).unwrap_err();
            assert!(error.contains("expected a parenthesized macro repetition"), "{code}: {error}");
            assert!(error.contains("engine-missing-file"), "{code}: {error}");
        }
    }

    #[test]
    fn calls_keep_nested_macro_bindings_out_of_enclosing_repetitions() {
        let code = r#"macro_rules! report {
            ($($path:expr),+) => {
                $({
                    let _ = $path;
                    macro_rules! inner {
                        ($local:expr) => { t!("engine-missing-file", path = $local) };
                    }
                    let _ = inner!("a");
                })+
            };
        }"#;
        assert_eq!(
            calls(code).unwrap(),
            vec![("engine-missing-file".to_string(), vec!["path".to_string()])]
        );

        let code = r#"macro_rules! report {
            ($($path:expr),+) => {
                $({
                    macro_rules! inner {
                        ($path:expr) => { t!("engine-missing-file", path = $path) };
                    }
                    let _ = inner!("a");
                })+
            };
        }"#;
        let error = calls(code).unwrap_err();
        assert!(error.contains("repetition at depth 1 has no matcher metavariable"), "{error}");
        assert!(error.contains("engine-missing-file"), "{error}");
    }

    #[test]
    fn calls_report_malformed_arguments_for_string_keys() {
        for code in [
            r#"t!("engine-missing-file", path = )"#,
            r##"t!(r#"engine-missing-file"#, path "a")"##,
            r#"t!("engine-missing-file", path = $path)"#,
            r#"macro_rules! report { ($path:expr) => { t!("engine-missing-file", path = $path +) }; }"#,
            r#"macro_rules! report { ($path:tt) => { t!("engine-missing-file", path = $path) }; }"#,
            r#"macro_rules! report {
                ($path:expr) => {};
                () => { t!("engine-missing-file", path = $path) };
            }"#,
        ] {
            let error = calls(code).unwrap_err();
            assert!(error.starts_with("cannot parse t!"), "{error}");
            assert!(error.contains("engine-missing-file"), "{error}");
        }
    }

    #[test]
    fn calls_report_invalid_macro_template_expressions() {
        for code in [
            r#"t!("engine-missing-file", path = [$($path),*].join("/"))"#,
            r#"t!("engine-missing-file", path = $crate::finish())"#,
            r#"macro_rules! report {
                ($($path:expr),+) => { t!("engine-missing-file", path = [$($path +),*]) };
            }"#,
            r#"macro_rules! report {
                ($($path:expr),+) => { t!("engine-missing-file", path = [$($path),?]) };
            }"#,
            r#"macro_rules! report {
                ($($path:expr),+) => { t!("engine-missing-file", path = [$($path),;*]) };
            }"#,
            r#"macro_rules! report {
                ($($path:expr),+) => { t!("engine-missing-file", path = [$($path)]) };
            }"#,
            r#"macro_rules! report {
                ($($path:expr),+) => { t!("engine-missing-file", path = [$("constant"),*]) };
            }"#,
            r#"macro_rules! report {
                ($($path:expr),+) => {};
                ($($other:expr),+) => { t!("engine-missing-file", path = [$($path),*]) };
            }"#,
            r#"macro_rules! report {
                () => { t!("engine-missing-file", path = stringify!($unknown)) };
            }"#,
            r#"macro_rules! report {
                () => { t!("engine-missing-file", path = $crate) };
            }"#,
        ] {
            let error = calls(code).unwrap_err();
            assert!(error.starts_with("cannot parse t!"), "{error}");
            assert!(error.contains("engine-missing-file"), "{error}");
        }
    }

    /// Every `t!` call formats in every language with exactly the arguments it passes: a message that
    /// refers to an argument the call does not give fails here, where at run time `tr` would hand back the
    /// bare key.
    #[test]
    fn every_call_formats_in_every_language_with_its_arguments() {
        use fluent_templates::fluent_bundle::{FluentArgs, FluentBundle, FluentResource};
        let mut all = Vec::new();
        for path in sources() {
            let place = path.file_name().unwrap().to_string_lossy().to_string();
            let code = std::fs::read_to_string(&path).unwrap();
            let calls = calls(&code).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
            all.extend(calls.into_iter().map(|(key, names)| (place.clone(), key, names)));
        }
        assert!(all.len() > 100, "the calls were not found: {}", all.len());
        let catalogues = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("locales");
        let mut problems = Vec::new();
        for code in LANGUAGES {
            let mut bundle = FluentBundle::new(vec![code.parse::<LanguageIdentifier>().unwrap()]);
            bundle.set_use_isolating(false);
            for entry in std::fs::read_dir(catalogues.join(code)).unwrap().flatten() {
                let resource = FluentResource::try_new(std::fs::read_to_string(entry.path()).unwrap())
                    .unwrap_or_else(|(_, errors)| panic!("{code}: {errors:?}"));
                bundle.add_resource(resource).unwrap_or_else(|errors| panic!("{code}: {errors:?}"));
            }
            for (place, key, names) in &all {
                let Some(pattern) = bundle.get_message(key).and_then(|message| message.value()) else {
                    problems.push(format!("{code} {place}: {key} is not in the catalogue"));
                    continue;
                };
                for count in [1, 3, 5, 21] {
                    let mut args = FluentArgs::new();
                    for name in names {
                        args.set(name.clone(), count);
                    }
                    let mut errors = Vec::new();
                    bundle.format_pattern(pattern, Some(&args), &mut errors);
                    if !errors.is_empty() {
                        problems.push(format!("{code} {place}: {key} with {names:?}: {errors:?}"));
                        break;
                    }
                }
            }
        }
        assert!(problems.is_empty(), "{} messages do not format:\n{}", problems.len(), problems.join("\n"));
    }

    #[test]
    fn the_language_follows_the_window_and_counts_in_russian() {
        let _language = test_language("ru");
        assert!(t!("llm-cut-short", model = "m", max_tokens = 2).contains("лимит 2 токена (finish_reason"));
        assert!(t!("llm-cut-short", model = "m", max_tokens = 5).contains("лимит 5 токенов (finish_reason"));
        assert!(t!("llm-cut-short", model = "m", max_tokens = 21).contains("лимит 21 токен (finish_reason"));
        set_language("en").unwrap();
        assert!(t!("llm-cut-short", model = "m", max_tokens = 1).contains("limit of 1 token (finish_reason"));
        assert!(set_language("xx").is_err());
    }
}
