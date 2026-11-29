//! Lexer (spec LEX-1..LEX-11). Works on Unicode scalar values.

use tuff_diag::{Diagnostic, Span};

#[derive(Clone, Debug, PartialEq)]
pub enum Tok {
    Ident(String),
    Kw(&'static str),
    Int { val: u128, suffix: Option<String> },
    Float { val: f64, suffix: Option<String> },
    Char(u32),
    Str(String),
    CStr(String),
    P(&'static str),
    Eof,
}

#[derive(Clone, Debug)]
pub struct Token {
    pub tok: Tok,
    pub span: Span,
}

pub const KEYWORDS: &[&str] = &[
    "let", "mut", "fn", "struct", "type", "trait", "satisfies", "as", "if", "else", "while", "loop", "break", "continue", "return", "match", "case", "is", "in", "out", "extern", "expect",
    "actual", "unsafe", "then", "this", "This", "true", "false", "global", "Type", "Never", "Void", "Origin",
];

const PUNCT3: &[&str] = &[];
const PUNCT2: &[&str] = &["=>", "::", "<<", ">>", "<=", ">=", "==", "!=", "&&", "||"];
const PUNCT1: &[&str] = &["(", ")", "[", "]", "{", "}", ",", ";", ":", ".", "=", "+", "-", "*", "/", "%", "&", "|", "^", "!", "~", "<", ">"];

const INT_SUFFIXES: &[(&str, u32, bool)] = &[
    ("I8", 8, true),
    ("I16", 16, true),
    ("I32", 32, true),
    ("I64", 64, true),
    ("U8", 8, false),
    ("U16", 16, false),
    ("U32", 32, false),
    ("U64", 64, false),
    ("ISize", 64, true),
    ("USize", 64, false),
];

pub fn lex(file: u32, chars: &[char], diags: &mut Vec<Diagnostic>) -> Vec<Token> {
    let mut lx = Lexer { file, c: chars, i: 0, diags };
    let mut out = Vec::new();
    loop {
        lx.skip_trivia();
        let start = lx.i;
        if lx.i >= lx.c.len() {
            out.push(Token { tok: Tok::Eof, span: Span::new(file, start as u32, start as u32) });
            return out;
        }
        if let Some(tok) = lx.next_tok() {
            out.push(Token { tok, span: Span::new(file, start as u32, lx.i as u32) });
        }
    }
}

struct Lexer<'a> {
    file: u32,
    c: &'a [char],
    i: usize,
    diags: &'a mut Vec<Diagnostic>,
}

impl<'a> Lexer<'a> {
    fn peek(&self, k: usize) -> Option<char> {
        self.c.get(self.i + k).copied()
    }
    fn span(&self, a: usize, b: usize) -> Span {
        Span::new(self.file, a as u32, b as u32)
    }
    fn skip_trivia(&mut self) {
        loop {
            match self.peek(0) {
                Some(c) if c.is_whitespace() => self.i += 1,
                Some('/') if self.peek(1) == Some('/') => {
                    while let Some(c) = self.peek(0) {
                        if c == '\n' || c == '\r' {
                            break;
                        }
                        self.i += 1;
                    }
                }
                Some('/') if self.peek(1) == Some('*') => {
                    let start = self.i;
                    self.i += 2;
                    let mut depth = 1;
                    while depth > 0 {
                        match (self.peek(0), self.peek(1)) {
                            (Some('/'), Some('*')) => {
                                depth += 1;
                                self.i += 2;
                            }
                            (Some('*'), Some('/')) => {
                                depth -= 1;
                                self.i += 2;
                            }
                            (Some(_), _) => self.i += 1,
                            (None, _) => {
                                self.diags.push(Diagnostic::new("L0002", self.span(start, start + 2)).build());
                                return;
                            }
                        }
                    }
                }
                _ => return,
            }
        }
    }

    fn next_tok(&mut self) -> Option<Tok> {
        let start = self.i;
        let c = self.peek(0).unwrap();
        if c.is_ascii_alphabetic() || c == '_' {
            if c == 'c' && self.peek(1) == Some('"') {
                self.i += 1;
                return self.string(true, start);
            }
            let mut s = String::new();
            while let Some(ch) = self.peek(0) {
                if ch.is_ascii_alphanumeric() || ch == '_' {
                    s.push(ch);
                    self.i += 1;
                } else {
                    break;
                }
            }
            if let Some(k) = KEYWORDS.iter().find(|k| **k == s) {
                return Some(Tok::Kw(k));
            }
            return Some(Tok::Ident(s));
        }
        if c.is_ascii_digit() {
            return self.number();
        }
        match c {
            '"' => return self.string(false, start),
            '\'' => return self.char_lit(),
            _ => {}
        }
        for p in PUNCT3.iter().chain(PUNCT2.iter()).chain(PUNCT1.iter()) {
            let pc: Vec<char> = p.chars().collect();
            if (0..pc.len()).all(|k| self.peek(k) == Some(pc[k])) {
                self.i += pc.len();
                return Some(Tok::P(p));
            }
        }
        self.i += 1;
        self.diags.push(Diagnostic::new("L0007", self.span(start, self.i)).arg("char", c).build());
        None
    }

    fn number(&mut self) -> Option<Tok> {
        let start = self.i;
        let mut base = 10u32;
        if self.peek(0) == Some('0') {
            match self.peek(1) {
                Some('x') | Some('X') => {
                    base = 16;
                    self.i += 2;
                }
                Some('b') | Some('B') => {
                    base = 2;
                    self.i += 2;
                }
                Some('o') | Some('O') => {
                    base = 8;
                    self.i += 2;
                }
                _ => {}
            }
        }
        let mut digits = String::new();
        let mut bad = false;
        while let Some(ch) = self.peek(0) {
            if ch == '_' {
                self.i += 1;
            } else if ch.is_digit(16) && (base == 16 || ch.is_ascii_digit()) {
                if ch.to_digit(base).is_none() {
                    bad = true;
                }
                digits.push(ch);
                self.i += 1;
            } else {
                break;
            }
        }
        // float?
        if base == 10 && self.peek(0) == Some('.') && self.peek(1).map_or(false, |c| c.is_ascii_digit()) {
            digits.push('.');
            self.i += 1;
            while let Some(ch) = self.peek(0) {
                if ch.is_ascii_digit() || ch == '_' {
                    if ch != '_' {
                        digits.push(ch);
                    }
                    self.i += 1;
                } else {
                    break;
                }
            }
            if matches!(self.peek(0), Some('e') | Some('E')) {
                let save = self.i;
                let mut exp = String::from("e");
                self.i += 1;
                if matches!(self.peek(0), Some('+') | Some('-')) {
                    exp.push(self.peek(0).unwrap());
                    self.i += 1;
                }
                if self.peek(0).map_or(false, |c| c.is_ascii_digit()) {
                    while let Some(ch) = self.peek(0) {
                        if ch.is_ascii_digit() {
                            exp.push(ch);
                            self.i += 1;
                        } else {
                            break;
                        }
                    }
                    digits.push_str(&exp);
                } else {
                    self.i = save;
                }
            }
            let suffix = self.suffix();
            return self.finish_float(start, digits, suffix);
        }
        if base == 10 && matches!(self.peek(0), Some('e') | Some('E')) && (self.peek(1).map_or(false, |c| c.is_ascii_digit()) || matches!(self.peek(1), Some('+') | Some('-'))) {
            let mut exp = String::from("e");
            self.i += 1;
            if matches!(self.peek(0), Some('+') | Some('-')) {
                exp.push(self.peek(0).unwrap());
                self.i += 1;
            }
            while let Some(ch) = self.peek(0) {
                if ch.is_ascii_digit() {
                    exp.push(ch);
                    self.i += 1;
                } else {
                    break;
                }
            }
            digits.push_str(&exp);
            let suffix = self.suffix();
            return self.finish_float(start, digits, suffix);
        }
        let suffix = self.suffix();
        let text: String = self.c[start..self.i].iter().collect();
        if let Some(s) = &suffix {
            if s == "F32" || s == "F64" {
                if base == 10 {
                    return self.finish_float(start, digits, suffix);
                }
                self.diags.push(Diagnostic::new("L0005", self.span(start, self.i)).arg("text", &text).build());
                return Some(Tok::Int { val: 0, suffix: None });
            }
            if !INT_SUFFIXES.iter().any(|(n, _, _)| n == s) {
                self.diags.push(Diagnostic::new("L0005", self.span(start, self.i)).arg("text", &text).build());
                return Some(Tok::Int { val: 0, suffix: None });
            }
        }
        if bad || digits.is_empty() {
            self.diags.push(Diagnostic::new("L0005", self.span(start, self.i)).arg("text", &text).build());
            return Some(Tok::Int { val: 0, suffix: None });
        }
        let mut val: u128 = 0;
        for ch in digits.chars() {
            let d = ch.to_digit(base).unwrap() as u128;
            match val.checked_mul(base as u128).and_then(|v| v.checked_add(d)) {
                Some(v) => val = v,
                None => {
                    self.diags.push(Diagnostic::new("L0005", self.span(start, self.i)).arg("text", &text).build());
                    return Some(Tok::Int { val: 0, suffix: None });
                }
            }
        }
        if let Some(s) = &suffix {
            let (_, bits, signed) = INT_SUFFIXES.iter().find(|(n, _, _)| n == s).copied().unwrap();
            let max: u128 = if signed { (1u128 << (bits - 1)) - 1 } else { (1u128 << bits) - 1 };
            if val > max {
                self.diags.push(Diagnostic::new("L0006", self.span(start, self.i)).arg("text", &text).arg("type", s).build());
            }
        }
        Some(Tok::Int { val, suffix })
    }

    fn suffix(&mut self) -> Option<String> {
        if self.peek(0).map_or(false, |c| c.is_ascii_alphabetic()) {
            let mut s = String::new();
            while let Some(ch) = self.peek(0) {
                if ch.is_ascii_alphanumeric() {
                    s.push(ch);
                    self.i += 1;
                } else {
                    break;
                }
            }
            Some(s)
        } else {
            None
        }
    }

    fn finish_float(&mut self, start: usize, digits: String, suffix: Option<String>) -> Option<Tok> {
        let text: String = self.c[start..self.i].iter().collect();
        if let Some(s) = &suffix {
            if s != "F32" && s != "F64" {
                self.diags.push(Diagnostic::new("L0005", self.span(start, self.i)).arg("text", &text).build());
                return Some(Tok::Float { val: 0.0, suffix: None });
            }
        }
        match digits.parse::<f64>() {
            Ok(v) => Some(Tok::Float { val: v, suffix }),
            Err(_) => {
                self.diags.push(Diagnostic::new("L0005", self.span(start, self.i)).arg("text", &text).build());
                Some(Tok::Float { val: 0.0, suffix: None })
            }
        }
    }

    /// Parses one escape after the backslash has been consumed; returns the scalar value.
    fn escape(&mut self, is_c: bool) -> Option<u32> {
        let start = self.i - 1;
        let c = self.peek(0)?;
        self.i += 1;
        let v = match c {
            'n' => '\n' as u32,
            't' => '\t' as u32,
            'r' => '\r' as u32,
            '0' => {
                if is_c {
                    self.diags.push(Diagnostic::new("L0004", self.span(start, self.i)).arg("escape", "\\0").build());
                }
                0
            }
            '\\' => '\\' as u32,
            '"' => '"' as u32,
            '\'' => '\'' as u32,
            'x' => {
                let h: String = (0..2).filter_map(|k| self.peek(k)).collect();
                if h.len() == 2 && h.chars().all(|c| c.is_ascii_hexdigit()) {
                    let v = u32::from_str_radix(&h, 16).unwrap();
                    self.i += 2;
                    if v > 0x7f {
                        self.diags.push(Diagnostic::new("L0004", self.span(start, self.i)).arg("escape", format!("\\x{h}")).build());
                    }
                    v
                } else {
                    self.diags.push(Diagnostic::new("L0004", self.span(start, self.i)).arg("escape", "\\x").build());
                    0
                }
            }
            'u' => {
                if self.peek(0) == Some('{') {
                    let mut j = 1;
                    let mut h = String::new();
                    while let Some(ch) = self.peek(j) {
                        if ch == '}' {
                            break;
                        }
                        h.push(ch);
                        j += 1;
                    }
                    if self.peek(j) == Some('}') && !h.is_empty() && h.len() <= 6 && h.chars().all(|c| c.is_ascii_hexdigit()) {
                        let v = u32::from_str_radix(&h, 16).unwrap();
                        self.i += j + 1;
                        if char::from_u32(v).is_none() {
                            self.diags.push(Diagnostic::new("L0004", self.span(start, self.i)).arg("escape", format!("\\u{{{h}}}")).build());
                        }
                        v
                    } else {
                        self.diags.push(Diagnostic::new("L0004", self.span(start, self.i)).arg("escape", "\\u").build());
                        0
                    }
                } else {
                    self.diags.push(Diagnostic::new("L0004", self.span(start, self.i)).arg("escape", "\\u").build());
                    0
                }
            }
            other => {
                self.diags.push(Diagnostic::new("L0004", self.span(start, self.i)).arg("escape", format!("\\{other}")).build());
                0
            }
        };
        Some(v)
    }

    fn string(&mut self, is_c: bool, start: usize) -> Option<Tok> {
        self.i += 1; // opening quote
        let mut s = String::new();
        loop {
            match self.peek(0) {
                None | Some('\n') | Some('\r') => {
                    self.diags.push(Diagnostic::new("L0003", self.span(start, self.i)).arg("kind", "string").build());
                    break;
                }
                Some('"') => {
                    self.i += 1;
                    break;
                }
                Some('\\') => {
                    self.i += 1;
                    if let Some(v) = self.escape(is_c) {
                        s.push(char::from_u32(v).unwrap_or('\u{fffd}'));
                    }
                }
                Some(ch) => {
                    s.push(ch);
                    self.i += 1;
                }
            }
        }
        Some(if is_c { Tok::CStr(s) } else { Tok::Str(s) })
    }

    fn char_lit(&mut self) -> Option<Tok> {
        let start = self.i;
        self.i += 1;
        let v = match self.peek(0) {
            None | Some('\n') | Some('\r') => {
                self.diags.push(Diagnostic::new("L0003", self.span(start, self.i)).arg("kind", "char").build());
                return Some(Tok::Char(0));
            }
            Some('\\') => {
                self.i += 1;
                self.escape(false).unwrap_or(0)
            }
            Some(ch) => {
                self.i += 1;
                ch as u32
            }
        };
        if self.peek(0) == Some('\'') {
            self.i += 1;
        } else {
            self.diags.push(Diagnostic::new("L0003", self.span(start, self.i)).arg("kind", "char").build());
        }
        Some(Tok::Char(v))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lex_str(s: &str) -> (Vec<Tok>, Vec<Diagnostic>) {
        let chars: Vec<char> = s.chars().collect();
        let mut d = Vec::new();
        let t = lex(0, &chars, &mut d);
        (t.into_iter().map(|t| t.tok).collect(), d)
    }

    #[test]
    fn numbers_and_suffixes() {
        let (t, d) = lex_str("0xFF_FFU16 5I32 0b101 0o17 1_000 1.5 2e3 1.0F32");
        assert!(d.is_empty());
        assert_eq!(t[0], Tok::Int { val: 0xFFFF, suffix: Some("U16".into()) });
        assert_eq!(t[1], Tok::Int { val: 5, suffix: Some("I32".into()) });
        assert_eq!(t[2], Tok::Int { val: 5, suffix: None });
        assert_eq!(t[3], Tok::Int { val: 15, suffix: None });
        assert_eq!(t[4], Tok::Int { val: 1000, suffix: None });
        assert_eq!(t[5], Tok::Float { val: 1.5, suffix: None });
        assert_eq!(t[6], Tok::Float { val: 2000.0, suffix: None });
        assert_eq!(t[7], Tok::Float { val: 1.0, suffix: Some("F32".into()) });
    }

    #[test]
    fn out_of_range_suffix_is_l0006() {
        let (_, d) = lex_str("300U8");
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].code, "L0006");
    }

    #[test]
    fn nested_comments() {
        let (t, d) = lex_str("/* a /* nested */ b */ 0");
        assert!(d.is_empty());
        assert_eq!(t[0], Tok::Int { val: 0, suffix: None });
        let (_, d) = lex_str("/* a /* b */ 0");
        assert_eq!(d[0].code, "L0002");
    }

    #[test]
    fn strings_and_escapes() {
        let (t, d) = lex_str("\"a\\n\\u{1F600}\" c\"hi\" 'x' '\\n'");
        assert!(d.is_empty());
        assert_eq!(t[0], Tok::Str("a\n😀".into()));
        assert_eq!(t[1], Tok::CStr("hi".into()));
        assert_eq!(t[2], Tok::Char('x' as u32));
        assert_eq!(t[3], Tok::Char('\n' as u32));
        let (_, d) = lex_str("\"\\q\"");
        assert_eq!(d[0].code, "L0004");
        let (_, d) = lex_str("\"abc");
        assert_eq!(d[0].code, "L0003");
        let (_, d) = lex_str("c\"a\\0\"");
        assert_eq!(d[0].code, "L0004");
    }

    #[test]
    fn punctuation_and_keywords() {
        let (t, _) = lex_str("fn f() : I32 => a <= b && c;");
        assert_eq!(t[0], Tok::Kw("fn"));
        assert!(t.contains(&Tok::P("=>")));
        assert!(t.contains(&Tok::P("<=")));
        assert!(t.contains(&Tok::P("&&")));
        let (_, d) = lex_str("#");
        assert_eq!(d[0].code, "L0007");
    }
}
