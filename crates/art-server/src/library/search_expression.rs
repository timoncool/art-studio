const MAX_BYTES: usize = 4096;
const MAX_TERMS: usize = 64;
const MAX_DEPTH: usize = 16;
pub(super) const MATCH_MEMBERSHIP: &str = "n IN (SELECT rowid FROM works_text WHERE works_text MATCH ?)";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct CompiledExpression {
    pub(super) predicate: String,
    pub(super) matches: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum SearchExpressionErrorKind {
    TooLong,
    TooManyTerms,
    TooDeep,
    ControlCharacter,
    EmptyTerm,
    UnclosedQuote,
    UnclosedGroup,
    UnexpectedClose,
    ExpectedTerm,
    ExpectedOperator,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct SearchExpressionError {
    pub(crate) kind: SearchExpressionErrorKind,
    pub(crate) start_utf16: usize,
    pub(crate) end_utf16: usize,
}

#[derive(Clone, Copy)]
struct Span {
    start: usize,
    end: usize,
}

impl Span {
    fn error(self, text: &str, kind: SearchExpressionErrorKind) -> SearchExpressionError {
        SearchExpressionError {
            kind,
            start_utf16: text[..self.start].encode_utf16().count(),
            end_utf16: text[..self.end].encode_utf16().count(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum TokenKind<'a> {
    Word(&'a str),
    Phrase(&'a str),
    And,
    Or,
    Minus,
    Left,
    Right,
}

impl TokenKind<'_> {
    fn starts_term(self) -> bool {
        matches!(self, Self::Word(_) | Self::Phrase(_) | Self::Left | Self::Minus)
    }
}

#[derive(Clone, Copy)]
struct Token<'a> {
    kind: TokenKind<'a>,
    span: Span,
}

enum Expression<'a> {
    Literal(&'a str),
    All(Vec<Expression<'a>>),
    Any(Vec<Expression<'a>>),
    Exclude(Box<Expression<'a>>),
}

impl Expression<'_> {
    fn has_exclusion(&self) -> bool {
        match self {
            Self::Literal(_) => false,
            Self::All(children) | Self::Any(children) => children.iter().any(Self::has_exclusion),
            Self::Exclude(_) => true,
        }
    }

    fn write_predicate(&self, out: &mut CompiledExpression) {
        // Positive subtrees can still use one index lookup and retain the same cursor scope.
        if !self.has_exclusion() {
            let mut matching = String::new();
            self.write_match(&mut matching);
            out.predicate.push_str(MATCH_MEMBERSHIP);
            out.matches.push(matching);
            return;
        }

        let (children, connector) = match self {
            Self::Exclude(operand) => {
                out.predicate.push_str("NOT (");
                operand.write_predicate(out);
                out.predicate.push(')');
                return;
            }
            Self::All(children) => (children, " AND "),
            Self::Any(children) => (children, " OR "),
            Self::Literal(_) => unreachable!("a literal has no exclusion"),
        };
        if children.len() == 1 {
            children[0].write_predicate(out);
            return;
        }
        out.predicate.push('(');
        for (index, child) in children.iter().enumerate() {
            if index != 0 {
                out.predicate.push_str(connector);
            }
            child.write_predicate(out);
        }
        out.predicate.push(')');
    }

    fn write_match(&self, out: &mut String) {
        let (children, connector) = match self {
            Self::Literal(value) => {
                out.push('"');
                for character in value.chars() {
                    if character == '"' {
                        out.push('"');
                    }
                    out.push(character);
                }
                out.push('"');
                return;
            }
            Self::All(children) => (children, " AND "),
            Self::Any(children) => (children, " OR "),
            Self::Exclude(_) => unreachable!("only positive subtrees compile to FTS MATCH"),
        };
        if children.len() == 1 {
            children[0].write_match(out);
            return;
        }
        out.push('(');
        for (index, child) in children.iter().enumerate() {
            if index != 0 {
                out.push_str(connector);
            }
            child.write_match(out);
        }
        out.push(')');
    }
}

fn is_separator(character: char) -> bool {
    character.is_whitespace() || matches!(character, ',' | '|' | '(' | ')' | '"')
}

fn lex(text: &str) -> Result<Vec<Token<'_>>, SearchExpressionError> {
    use SearchExpressionErrorKind as Error;

    let mut tokens = Vec::new();
    let mut characters = text.char_indices().peekable();
    let mut terms = 0;
    while let Some((start, character)) = characters.next() {
        if character.is_whitespace() {
            continue;
        }
        let single = start + character.len_utf8();
        let (kind, end) = match character {
            ',' => (TokenKind::And, single),
            '|' => (TokenKind::Or, single),
            '-' => (TokenKind::Minus, single),
            '(' => (TokenKind::Left, single),
            ')' => (TokenKind::Right, single),
            '"' => {
                let Some((right, _)) = characters.find(|(_, candidate)| *candidate == '"') else {
                    return Err(Span {
                        start,
                        end: text.len(),
                    }
                    .error(text, Error::UnclosedQuote));
                };
                (TokenKind::Phrase(&text[single..right]), right + 1)
            }
            _ => {
                let mut end = single;
                while let Some((index, next)) = characters.next_if(|(_, next)| !is_separator(*next))
                {
                    end = index + next.len_utf8();
                }
                (TokenKind::Word(&text[start..end]), end)
            }
        };
        let span = Span { start, end };
        if let TokenKind::Word(value) | TokenKind::Phrase(value) = kind {
            if !value.chars().any(char::is_alphanumeric) {
                return Err(span.error(text, Error::EmptyTerm));
            }
            terms += 1;
            if terms > MAX_TERMS {
                return Err(span.error(text, Error::TooManyTerms));
            }
        }
        tokens.push(Token { kind, span });
    }
    Ok(tokens)
}

struct Parser<'a> {
    text: &'a str,
    tokens: Vec<Token<'a>>,
    at: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<Token<'a>> {
        self.tokens.get(self.at).copied()
    }

    fn take(&mut self) -> Option<Token<'a>> {
        let token = self.peek()?;
        self.at += 1;
        Some(token)
    }

    fn require_operand_after(&self, operator: Token<'_>) -> Result<(), SearchExpressionError> {
        use SearchExpressionErrorKind::ExpectedTerm;

        match self.peek() {
            None
            | Some(Token {
                kind: TokenKind::Right,
                ..
            }) => Err(operator.span.error(self.text, ExpectedTerm)),
            _ => Ok(()),
        }
    }

    fn or(&mut self, depth: usize) -> Result<Expression<'a>, SearchExpressionError> {
        let mut operands = vec![self.and(depth)?];
        while let Some(operator) = self.peek().filter(|one| one.kind == TokenKind::Or) {
            self.at += 1;
            self.require_operand_after(operator)?;
            operands.push(self.and(depth)?);
        }
        Ok(Expression::Any(operands))
    }

    fn and(&mut self, depth: usize) -> Result<Expression<'a>, SearchExpressionError> {
        let mut operands = vec![self.term(depth)?];
        while let Some(token) = self.peek() {
            if token.kind == TokenKind::And {
                self.at += 1;
                self.require_operand_after(token)?;
            } else if token.kind.starts_term() {
                if self.tokens[self.at - 1].span.end == token.span.start {
                    return Err(token
                        .span
                        .error(self.text, SearchExpressionErrorKind::ExpectedOperator));
                }
            } else {
                break;
            }
            operands.push(self.term(depth)?);
        }
        Ok(Expression::All(operands))
    }

    fn term(&mut self, depth: usize) -> Result<Expression<'a>, SearchExpressionError> {
        use SearchExpressionErrorKind as Error;

        let token = self.take().ok_or_else(|| {
            let end = self.text.len();
            Span { start: end, end }.error(self.text, Error::ExpectedTerm)
        })?;
        match token.kind {
            TokenKind::Word(value) | TokenKind::Phrase(value) => Ok(Expression::Literal(value)),
            TokenKind::Minus => {
                if !self.peek().is_some_and(|next| next.kind.starts_term()) {
                    return Err(token.span.error(self.text, Error::ExpectedTerm));
                }
                if depth == MAX_DEPTH {
                    return Err(token.span.error(self.text, Error::TooDeep));
                }
                Ok(Expression::Exclude(Box::new(self.term(depth + 1)?)))
            }
            TokenKind::Left => {
                if depth == MAX_DEPTH {
                    return Err(token.span.error(self.text, Error::TooDeep));
                }
                match self.peek() {
                    None => return Err(token.span.error(self.text, Error::UnclosedGroup)),
                    Some(Token {
                        kind: TokenKind::Right,
                        span,
                    }) => {
                        return Err(Span {
                            start: token.span.start,
                            end: span.end,
                        }
                        .error(self.text, Error::ExpectedTerm));
                    }
                    _ => {}
                }
                let group = self.or(depth + 1)?;
                match self.take() {
                    Some(Token {
                        kind: TokenKind::Right,
                        ..
                    }) => Ok(group),
                    _ => Err(token.span.error(self.text, Error::UnclosedGroup)),
                }
            }
            TokenKind::Right => Err(token.span.error(self.text, Error::UnexpectedClose)),
            TokenKind::And | TokenKind::Or => Err(token.span.error(self.text, Error::ExpectedTerm)),
        }
    }
}

/// Compiles a SQL predicate with bound FTS5 MATCH parameters.
/// Whitespace and comma join terms with AND, which takes precedence over OR.
/// Errors name half-open UTF-16 offsets for the input field.
pub(super) fn parse_search_expression(text: &str) -> Result<Option<CompiledExpression>, SearchExpressionError> {
    use SearchExpressionErrorKind as Error;

    if text.len() > MAX_BYTES {
        let mut start = MAX_BYTES;
        while !text.is_char_boundary(start) {
            start -= 1;
        }
        let end = start + text[start..].chars().next().map_or(0, char::len_utf8);
        return Err(Span { start, end }.error(text, Error::TooLong));
    }
    if let Some((start, control)) = text
        .char_indices()
        .find(|(_, character)| character.is_control() && !matches!(character, '\t' | '\n' | '\r'))
    {
        return Err(Span {
            start,
            end: start + control.len_utf8(),
        }
        .error(text, Error::ControlCharacter));
    }
    let tokens = lex(text)?;
    if tokens.is_empty() {
        return Ok(None);
    }

    let mut parser = Parser {
        text,
        tokens,
        at: 0,
    };
    let expression = parser.or(0)?;
    if let Some(token) = parser.peek() {
        return Err(token.span.error(text, Error::UnexpectedClose));
    }
    let mut compiled = CompiledExpression { predicate: String::new(), matches: Vec::new() };
    expression.write_predicate(&mut compiled);
    Ok(Some(compiled))
}

#[cfg(test)]
mod tests {
    use super::*;
    use SearchExpressionErrorKind as Error;

    fn compiled(text: &str) -> String {
        let expression = parse_search_expression(text).unwrap().unwrap();
        assert_eq!(expression.predicate, MATCH_MEMBERSHIP);
        let [matching] = expression.matches.try_into().unwrap();
        matching
    }

    fn issue(text: &str, kind: Error, start_utf16: usize, end_utf16: usize) {
        assert_eq!(
            parse_search_expression(text),
            Err(SearchExpressionError {
                kind,
                start_utf16,
                end_utf16
            }),
            "{text:?}",
        );
    }

    #[test]
    fn search_expression_keeps_and_precedence_and_explicit_groups() {
        assert_eq!(
            compiled("fox | blue, lake"),
            r#"("fox" OR ("blue" AND "lake"))"#
        );
        assert_eq!(
            compiled("(fox | blue) lake"),
            r#"(("fox" OR "blue") AND "lake")"#
        );
        assert_eq!(
            compiled(r#""wide, quiet | lake" , верба"#),
            r#"("wide, quiet | lake" AND "верба")"#
        );
        assert_eq!(parse_search_expression("  \n\t ").unwrap(), None);
    }

    #[test]
    fn search_expression_reports_exact_utf16_spans() {
        issue("🦊red | ", Error::ExpectedTerm, 6, 7);
        issue("🦊red -", Error::ExpectedTerm, 6, 7);
        issue("(-)", Error::ExpectedTerm, 1, 2);
        issue("🦊red, \"blue", Error::UnclosedQuote, 7, 12);
        issue("fox | | lake", Error::ExpectedTerm, 6, 7);
        issue("fox (lake", Error::UnclosedGroup, 4, 5);
        issue("fox )", Error::UnexpectedClose, 4, 5);
        issue("fox (, lake)", Error::ExpectedTerm, 5, 6);
        issue("fox, ()", Error::ExpectedTerm, 5, 7);
        issue(r#""blue""lake""#, Error::ExpectedOperator, 6, 12);
        issue(r#""""#, Error::EmptyTerm, 0, 2);
        issue("red\0 lake", Error::ControlCharacter, 3, 4);
    }

    #[test]
    fn search_expression_bounds_input_terms_and_recursion() {
        let long = format!("{}é", "a".repeat(MAX_BYTES - 1));
        issue(&long, Error::TooLong, MAX_BYTES - 1, MAX_BYTES);
        let at_term_limit = "a ".repeat(MAX_TERMS);
        assert!(parse_search_expression(&at_term_limit).unwrap().is_some());
        issue(&(at_term_limit + "b"), Error::TooManyTerms, 128, 129);
        let at_term_limit = "-a ".repeat(MAX_TERMS);
        assert!(parse_search_expression(&at_term_limit).unwrap().is_some());
        issue(&(at_term_limit + "-b"), Error::TooManyTerms, 193, 194);
        issue(&format!("{}a", "-".repeat(MAX_DEPTH + 1)), Error::TooDeep, MAX_DEPTH, MAX_DEPTH + 1);
        let nested = |depth: usize| format!("{}x{}", "(".repeat(depth), ")".repeat(depth));
        assert_eq!(compiled(&nested(MAX_DEPTH)), r#""x""#);
        issue(
            &nested(MAX_DEPTH + 1),
            Error::TooDeep,
            MAX_DEPTH,
            MAX_DEPTH + 1,
        );
    }

    #[test]
    fn search_expression_matches_phrases_and_never_exposes_fts_operators() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE VIRTUAL TABLE sample USING fts5(prompt);
             INSERT INTO sample VALUES ('red fox'), ('red blue fox'), ('sky'),
               ('prompt needle'), ('needle'), ('alphabet'), ('alpha');",
        )
        .unwrap();
        let find = |text: &str| {
            let mut statement = db
                .prepare("SELECT rowid FROM sample WHERE sample MATCH ? ORDER BY rowid")
                .unwrap();
            statement
                .query_map([compiled(text)], |row| row.get::<_, i64>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(find(r#""red fox" | sky"#), [1, 3]);
        assert_eq!(find("red, fox | sky"), [1, 2, 3]);
        assert_eq!(find("prompt:needle"), [4]);
        assert_eq!(find("^alpha*"), [7]);
        assert!(find("needle NOT sky").is_empty());
        assert_eq!(
            compiled(r#""NEAR(red fox)" | prompt:needle"#),
            r#"("NEAR(red fox)" OR "prompt:needle")"#
        );
    }
}
