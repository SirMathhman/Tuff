//! Diagnostics for tuffc: spans, source map, the code catalog of spec §4.2,
//! text and JSON renderers, ordering, and warning levels.

use std::collections::HashMap;

/// A half-open range of Unicode scalar values (not bytes) in one source file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub struct Span {
    pub file: u32,
    pub start: u32,
    pub end: u32,
}

impl Span {
    pub const DUMMY: Span = Span { file: 0, start: 0, end: 0 };
    pub fn new(file: u32, start: u32, end: u32) -> Span {
        Span { file, start, end }
    }
    pub fn to(self, other: Span) -> Span {
        Span { file: self.file, start: self.start.min(other.start), end: self.end.max(other.end) }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Note {
    pub message: String,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct Diagnostic {
    pub code: &'static str,
    pub severity: Severity,
    pub message: String,
    pub reason: String,
    pub fix: String,
    pub span: Span,
    pub notes: Vec<Note>,
}

/// (code, message, reason, fix) templates; `{name}` placeholders are substituted.
const CATALOG: &[(&str, &str, &str, &str)] = &[
    ("L0001", "invalid UTF-8 in source file", "Tuff source files must be valid UTF-8", "re-encode the file as UTF-8"),
    ("L0002", "unterminated block comment", "a `/*` was opened but its matching `*/` was never found (block comments nest)", "add the missing `*/`"),
    ("L0003", "unterminated {kind} literal", "the literal reaches the end of the line or file without its closing quote", "add the closing quote"),
    ("L0004", "invalid escape `{escape}`", "only `\\n \\t \\r \\0 \\\\ \\\" \\' \\xHH \\u{...}` are valid, and `\\0` is not allowed in `c\"...\"`", "use a valid escape or remove it"),
    ("L0005", "invalid numeric literal `{text}`", "the literal contains a digit invalid for its base or an unknown suffix", "correct the digits or use a valid suffix"),
    ("L0006", "literal `{text}` out of range for `{type}`", "the value cannot be represented in the suffix type", "use a wider type suffix or a smaller value"),
    ("L0007", "unexpected character `{char}`", "this character cannot begin any Tuff token", "remove the character"),
    ("P0001", "expected {expected}, found `{found}`", "the grammar does not allow `{found}` here", "insert {expected} or remove `{found}`"),
    ("P0002", "missing parentheses around {construct} condition", "`if`, `while`, and `match` require a parenthesized condition", "write `{construct} ({cond})`"),
    ("P0003", "`{form}` is not allowed here", "{context} does not permit `{form}`", "remove `{form}` or move it to a permitted position"),
    ("P0004", "tail expression in non-entry module `{module}`", "only the entry module's final expression is used as the exit code", "add `;` after the expression"),
    ("N0001", "undefined name `{name}`", "no declaration, binding, or import named `{name}` is in scope", "declare or import `{name}`, or fix the spelling"),
    ("N0002", "duplicate definition of `{name}`", "`{name}` is already defined in this module (or in both source sets)", "rename or remove one definition"),
    ("N0003", "ambiguous method `{name}` for receiver type `{type}`", "{count} functions named `{name}` apply to this receiver", "rename one import with `as` and call that name"),
    ("N0004", "module `{path}` not found", "no file `{file}` exists in the platform or common source set", "create the module or fix the path"),
    ("N0005", "import cycle: {cycle}", "modules execute their imports first, so a cycle has no valid execution order", "break the cycle by moving shared declarations to another module"),
    ("N0006", "`{name}` is not exported by `{module}`", "only `out` declarations can be imported", "mark the declaration `out` or import another name"),
    ("N0007", "missing module input `{name}` for `{module}`", "every `in let` of an imported module must be supplied", "add `{name} : value` to the import arguments"),
    ("N0008", "unknown module input `{name}` for `{module}`", "`{module}` declares no `in let {name}`", "remove the argument or fix its name"),
    ("N0009", "`{name}` used before initialization", "`{name}` has not been assigned on every path reaching this use", "initialize `{name}` before this use"),
    ("N0010", "extern function `{name}` has no extern binding", "every `extern fn` must be named in an `extern let { ... } = extern lib;`", "add `{name}` to an `extern let`"),
    ("T0001", "expected type `{expected}`, found `{found}`", "{detail}", "change the expression or the annotation so the types agree"),
    ("T0002", "non-exhaustive match: {missing} not covered", "every value of `{type}` must match an unguarded arm", "add an arm for {missing} or a `case _`"),
    ("T0003", "`{type}` does not satisfy `{trait}`", "{context} requires `{trait}`", "add `trait {trait} satisfies {type};` or use another type"),
    ("T0004", "cannot infer `{param}`", "neither the arguments, their shape, nor the expected type determine `{param}`", "supply it explicitly, as in `{fn}[...]`"),
    ("T0005", "union has {count} members; the maximum is 256", "the union tag is a single `U8`", "split the union into nested types"),
    ("T0006", "infinite instantiation of `{fn}`", "monomorphizing `{fn}` requires instantiating it with ever-larger types", "make the recursion use a fixed type argument"),
    ("T0007", "impure call `{call}` in a type", "types may only contain pure functions; `{callee}` {impurity}", "remove the impure operation from `{callee}` or the call from the type"),
    ("T0008", "`{fn}` is not provably total", "`{fn}` is evaluated at compile time and {why}", "add a decreasing measure (a parameter or loop bound that strictly decreases)"),
    ("T0009", "unsized type `{type}` used by value", "`{type}` has no compile-time size", "place it behind a pointer, for example `*{type}`"),
    ("T0010", "duplicate satisfaction of `{trait}` for `{type}`", "a type may satisfy a trait instantiation only once", "remove one `satisfies` declaration"),
    ("T0011", "`{type}` cannot satisfy `{trait}`: method `{method}` {problem}", "each trait method needs exactly one function with the signature `{signature}`", "define the function or map it with `as { {method} : f }`"),
    ("T0012", "invalid cast from `{from}` to `{to}`", "this conversion is not a permitted safe cast", "use a permitted cast, or `unsafe` for a same-size reinterpretation"),
    ("T0013", "`{fn}` takes {expected} arguments but {found} were given", "argument count must match the parameter count", "pass exactly {expected} arguments"),
    ("T0014", "no field or member `{name}` on `{type}`", "{detail}", "use an existing field, or narrow the union with `is` first"),
    ("T0015", "exit expression has type `{type}`", "the entry module's tail expression must be `I32` or `Void`", "convert it to `I32` or end it with `;`"),
    ("T0016", "missing field `{name}` in `{type}` literal", "every field must be initialized", "add `{name} : value`"),
    ("T0017", "expected a type, found value `{expr}` (or the reverse)", "{detail}", "use a type here, or a value"),
    ("T0018", "trait `{trait}` is not object-safe", "method `{method}` uses `This` outside the receiver", "use a generic bound instead of a trait object"),
    ("R0001", "cannot prove `{predicate}`", "`{target}` requires `{predicate}`, but the known facts {facts} do not imply it", "guard the use with `if ({predicate})` or refine the source's type"),
    ("R0002", "`{expr}` may overflow `{type}`", "the exact result may lie outside {range}", "guard the operands' ranges or use a wider type"),
    ("R0003", "index `{index}` may be out of bounds", "element access requires `0 <= {index} < {length}`", "guard with `if ({index} < {length})`"),
    ("R0004", "divisor `{divisor}` may be zero", "division and remainder require a non-zero divisor", "guard with `if ({divisor} != 0)`"),
    ("R0005", "`{expr}` may overflow (MIN / -1)", "signed division of the minimum value by -1 is not representable", "guard against `{lhs} == MIN && {rhs} == -1`"),
    ("R0006", "shift amount `{amount}` may be out of range", "the shift amount must satisfy `0 <= {amount} < {bits}`", "guard the shift amount"),
    ("R0007", "`{expr}` may not fit in `{type}`", "the cast requires the value to be representable in `{type}`", "guard the value's range before casting"),
    ("R0008", "{budget} budget exhausted", "proving or evaluating `{subject}` exceeded {limit} steps", "simplify the expression or raise the {budget} budget"),
    ("O0001", "use of moved value `{name}`", "`{name}` was moved at {moveSite}", "use it before the move, borrow instead of moving, or make the type `Copy`"),
    ("O0002", "linear value `{name}` not consumed", "`{type}` is declared with `then {consumer}`; it must be consumed on every path", "call `{consumer}({name})` or move it before this point"),
    ("O0003", "cannot {access} `{place}` while it is borrowed", "a {kind} borrow created at {borrowSite} is still in use at {useSite}", "end the borrow before this access, or restructure the code"),
    ("O0004", "borrow may outlive its origin `{origin}`", "`{origin}` {event} while the borrow is still live", "keep `{origin}` alive and unchanged while the borrow is used"),
    ("O0005", "cannot assign to `{place}`", "`{place}` is {why}", "declare it `let mut` or assign through a `*mut` borrow"),
    ("O0006", "cannot move out of `{place}`", "{why}", "copy, clone, or borrow the value instead"),
    ("O0007", "module input `{name}` must be a global borrow", "borrows passed as module inputs must have origin `global`", "pass a borrow of top-level data"),
    ("O0008", "missing origin in `{type}`", "borrows in return types and struct fields must name their origin", "write `*origin {pointee}`"),
    ("U0001", "{operation} requires `unsafe`", "{operation} can violate memory safety", "wrap it in `unsafe { ... }`"),
    ("X0001", "missing `actual` for `{name}` on platform `{platform}`", "every `expect` needs exactly one `actual` per platform", "add `actual {decl}` in `{platform}/{file}`"),
    ("X0002", "duplicate `actual` for `{name}`", "only one `actual` per `expect` is allowed", "remove the extra `actual`"),
    ("X0003", "`actual {name}` does not match its `expect`", "expected `{expected}`, found `{found}`", "make the signatures identical"),
    ("X0004", "`actual {name}` has no `expect`", "an `actual` implements an `expect` declared in `common/`", "add `expect {decl}` in common or remove `actual`"),
    ("X0005", "`expect` outside `common/`", "expectations are declared in common code", "move the declaration to `common/`"),
    ("W0001", "unused binding `{name}`", "`{name}` is never read", "remove it or rename it to `_{name}`"),
    ("W0002", "unused import `{name}`", "`{name}` is imported but never used", "remove it from the import list"),
    ("W0003", "unreachable code", "the preceding expression has type `Never`", "remove the unreachable code"),
    ("W0004", "condition `{cond}` is always {value}", "the known facts prove the condition {value}", "remove the redundant check"),
    ("W0005", "unnecessary `unsafe` block", "the block contains no operation that requires `unsafe`", "remove `unsafe`"),
];

pub fn template(code: &str) -> Option<(&'static str, &'static str, &'static str)> {
    CATALOG.iter().find(|t| t.0 == code).map(|t| (t.1, t.2, t.3))
}

pub fn all_codes() -> impl Iterator<Item = &'static str> {
    CATALOG.iter().map(|t| t.0)
}

fn fill(template: &str, args: &[(String, String)]) -> String {
    let mut out = String::new();
    let chars: Vec<char> = template.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '{' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '}') {
                let key: String = chars[i + 1..i + 1 + end].iter().collect();
                if !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    if let Some((_, v)) = args.iter().find(|(k, _)| *k == key) {
                        out.push_str(v);
                        i += end + 2;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub struct DiagBuilder {
    code: &'static str,
    span: Span,
    args: Vec<(String, String)>,
    notes: Vec<Note>,
}

impl DiagBuilder {
    pub fn arg(mut self, key: &str, value: impl ToString) -> Self {
        self.args.push((key.to_string(), value.to_string()));
        self
    }
    pub fn note(mut self, message: impl Into<String>, span: Span) -> Self {
        self.notes.push(Note { message: message.into(), span });
        self
    }
    pub fn build(self) -> Diagnostic {
        let (m, r, f) = template(self.code).unwrap_or_else(|| panic!("unknown diagnostic code {}", self.code));
        Diagnostic {
            code: self.code,
            severity: if self.code.starts_with('W') { Severity::Warning } else { Severity::Error },
            message: fill(m, &self.args),
            reason: fill(r, &self.args),
            fix: fill(f, &self.args),
            span: self.span,
            notes: self.notes,
        }
    }
}

impl Diagnostic {
    pub fn new(code: &'static str, span: Span) -> DiagBuilder {
        DiagBuilder { code, span, args: Vec::new(), notes: Vec::new() }
    }
}

pub struct SourceFile {
    pub path: String,
    pub chars: Vec<char>,
    line_starts: Vec<usize>,
}

#[derive(Default)]
pub struct SourceMap {
    pub files: Vec<SourceFile>,
}

impl SourceMap {
    pub fn new() -> SourceMap {
        SourceMap { files: Vec::new() }
    }
    pub fn add(&mut self, path: &str, text: &str) -> u32 {
        let chars: Vec<char> = text.chars().collect();
        let mut line_starts = vec![0usize];
        let mut i = 0;
        while i < chars.len() {
            match chars[i] {
                '\n' => line_starts.push(i + 1),
                '\r' => {
                    if i + 1 < chars.len() && chars[i + 1] == '\n' {
                        i += 1;
                    }
                    line_starts.push(i + 1);
                }
                _ => {}
            }
            i += 1;
        }
        self.files.push(SourceFile { path: path.replace('\\', "/"), chars, line_starts });
        (self.files.len() - 1) as u32
    }
    /// 1-based (line, column) with columns counted in code points.
    pub fn line_col(&self, file: u32, pos: u32) -> (u32, u32) {
        let f = &self.files[file as usize];
        let pos = pos as usize;
        let line = match f.line_starts.binary_search(&pos) {
            Ok(i) => i,
            Err(i) => i - 1,
        };
        (line as u32 + 1, (pos - f.line_starts[line]) as u32 + 1)
    }
    pub fn path(&self, file: u32) -> &str {
        self.files.get(file as usize).map(|f| f.path.as_str()).unwrap_or("<unknown>")
    }
    pub fn text(&self, span: Span) -> String {
        let f = &self.files[span.file as usize];
        let e = (span.end as usize).min(f.chars.len());
        let s = (span.start as usize).min(e);
        f.chars[s..e].iter().collect()
    }
}

/// Sort by file path, line, column, code (spec DGN-5) and drop exact duplicates.
pub fn sort_diagnostics(map: &SourceMap, diags: &mut Vec<Diagnostic>) {
    diags.sort_by(|a, b| {
        let ka = (map.path(a.span.file).to_string(), map.line_col(a.span.file, a.span.start), a.code);
        let kb = (map.path(b.span.file).to_string(), map.line_col(b.span.file, b.span.start), b.code);
        ka.cmp(&kb)
    });
    diags.dedup_by(|a, b| a.code == b.code && a.span == b.span && a.message == b.message);
}

pub fn render_text(map: &SourceMap, d: &Diagnostic) -> String {
    let (l, c) = map.line_col(d.span.file, d.span.start);
    let mut s = format!(
        "{}:{}:{}: {}[{}]: {}\n  why: {}\n  fix: {}\n",
        map.path(d.span.file),
        l,
        c,
        d.severity.as_str(),
        d.code,
        d.message,
        d.reason,
        d.fix
    );
    for n in &d.notes {
        let (nl, nc) = map.line_col(n.span.file, n.span.start);
        s.push_str(&format!("  note: {}:{}:{}: {}\n", map.path(n.span.file), nl, nc, n.message));
    }
    s
}

pub fn json_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    for ch in s.chars() {
        match ch {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o
}

pub fn render_json(map: &SourceMap, d: &Diagnostic) -> String {
    let (l, c) = map.line_col(d.span.file, d.span.start);
    let (el, ec) = map.line_col(d.span.file, d.span.end);
    let notes: Vec<String> = d
        .notes
        .iter()
        .map(|n| {
            let (nl, nc) = map.line_col(n.span.file, n.span.start);
            format!(
                "{{\"message\":\"{}\",\"file\":\"{}\",\"line\":{},\"column\":{}}}",
                json_escape(&n.message),
                json_escape(map.path(n.span.file)),
                nl,
                nc
            )
        })
        .collect();
    format!(
        "{{\"code\":\"{}\",\"severity\":\"{}\",\"message\":\"{}\",\"file\":\"{}\",\"line\":{},\"column\":{},\"endLine\":{},\"endColumn\":{},\"reason\":\"{}\",\"fix\":\"{}\",\"notes\":[{}]}}",
        d.code,
        d.severity.as_str(),
        json_escape(&d.message),
        json_escape(map.path(d.span.file)),
        l,
        c,
        el,
        ec,
        json_escape(&d.reason),
        json_escape(&d.fix),
        notes.join(",")
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Allow,
    Warn,
    Deny,
}

/// Per-code warning levels (spec WRN-1).
#[derive(Clone, Debug, Default)]
pub struct LintLevels {
    pub levels: HashMap<String, Level>,
}

impl LintLevels {
    pub fn set(&mut self, code: &str, level: Level) {
        self.levels.insert(code.to_string(), level);
    }
    pub fn apply(&self, diags: Vec<Diagnostic>) -> Vec<Diagnostic> {
        diags
            .into_iter()
            .filter_map(|mut d| {
                if d.severity == Severity::Warning {
                    match self.levels.get(d.code).copied().unwrap_or(Level::Warn) {
                        Level::Allow => return None,
                        Level::Deny => d.severity = Severity::Error,
                        Level::Warn => {}
                    }
                }
                Some(d)
            })
            .collect()
    }
}

pub fn has_errors(diags: &[Diagnostic]) -> bool {
    diags.iter().any(|d| d.severity == Severity::Error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_every_family() {
        for fam in ['L', 'P', 'N', 'T', 'R', 'O', 'U', 'X', 'W'] {
            assert!(all_codes().any(|c| c.starts_with(fam)), "missing family {fam}");
        }
        assert_eq!(all_codes().count(), 66);
    }

    #[test]
    fn fills_placeholders() {
        let d = Diagnostic::new("L0006", Span::new(0, 8, 13)).arg("text", "300U8").arg("type", "U8").build();
        assert_eq!(d.message, "literal `300U8` out of range for `U8`");
        assert_eq!(d.severity, Severity::Error);
    }

    #[test]
    fn text_format_and_columns_count_code_points() {
        let mut m = SourceMap::new();
        let f = m.add("common/a.tuff", "let s = \"é😀\"; let x = 300U8;\nsecond");
        assert_eq!(m.line_col(f, 0), (1, 1));
        assert_eq!(m.line_col(f, 20), (1, 21));
        let (l2, c2) = m.line_col(f, 29);
        assert_eq!((l2, c2), (2, 1));
        let d = Diagnostic::new("L0006", Span::new(f, 22, 27)).arg("text", "300U8").arg("type", "U8").build();
        let t = render_text(&m, &d);
        assert!(t.starts_with("common/a.tuff:1:23: error[L0006]: literal `300U8` out of range for `U8`\n  why: "));
        assert!(t.contains("\n  fix: "));
    }

    #[test]
    fn json_is_one_line_with_all_keys() {
        let mut m = SourceMap::new();
        let f = m.add("a.tuff", "x\n");
        let d = Diagnostic::new("N0001", Span::new(f, 0, 1)).arg("name", "q\"uote").build();
        let j = render_json(&m, &d);
        assert!(!j.contains('\n'));
        for k in ["code", "severity", "message", "file", "line", "column", "endLine", "endColumn", "reason", "fix", "notes"] {
            assert!(j.contains(&format!("\"{k}\":")), "missing {k}");
        }
        assert!(j.contains("q\\\"uote"));
    }

    #[test]
    fn sorting_is_by_position_then_code() {
        let mut m = SourceMap::new();
        let f = m.add("a.tuff", "abc\ndef\n");
        let mut v = vec![
            Diagnostic::new("N0001", Span::new(f, 4, 5)).arg("name", "b").build(),
            Diagnostic::new("T0001", Span::new(f, 0, 1)).build(),
            Diagnostic::new("N0001", Span::new(f, 0, 1)).arg("name", "a").build(),
        ];
        sort_diagnostics(&m, &mut v);
        assert_eq!(v.iter().map(|d| d.code).collect::<Vec<_>>(), vec!["N0001", "T0001", "N0001"]);
    }

    #[test]
    fn lint_levels() {
        let d = Diagnostic::new("W0001", Span::DUMMY).arg("name", "x").build();
        let mut lv = LintLevels::default();
        assert_eq!(lv.apply(vec![d.clone()]).len(), 1);
        lv.set("W0001", Level::Deny);
        assert_eq!(lv.apply(vec![d.clone()])[0].severity, Severity::Error);
        lv.set("W0001", Level::Allow);
        assert!(lv.apply(vec![d]).is_empty());
    }
}
