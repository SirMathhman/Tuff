//! Driver: loads a project, runs the pipeline, and invokes the C compiler.

use std::path::{Path, PathBuf};
use tuff_check::{check_program, Config, LoadedPart, Loader};
use tuff_diag::{has_errors, sort_diagnostics, Diagnostic, LintLevels, SourceMap, Span};
use tuff_syntax::parse_module;

pub mod astdump;
pub mod solvecmd;
pub use solvecmd::solve_problem;
pub use astdump::{dump_ast, dump_uses};

#[derive(Clone, Debug)]
pub struct Options {
    /// Directory containing `common/` and platform source sets.
    pub root: PathBuf,
    pub platform: String,
    pub entry: String,
    pub lints: LintLevels,
    pub c_compiler: String,
    pub extra_c: Vec<PathBuf>,
}

pub struct Output {
    pub map: SourceMap,
    pub diags: Vec<Diagnostic>,
    pub c_source: Option<String>,
}

struct DirLoader {
    root: PathBuf,
    platform: String,
    map: SourceMap,
    syntax_diags: Vec<Diagnostic>,
}

impl DirLoader {
    fn read_part(&mut self, set: &str, path: &[String], common: bool) -> Option<LoadedPart> {
        let mut file = self.root.join(set);
        for seg in path {
            file.push(seg);
        }
        file.set_extension("tuff");
        let bytes = std::fs::read(&file).ok()?;
        let display = format!("{}/{}.tuff", set, path.join("/"));
        let text = match String::from_utf8(bytes) {
            Ok(t) => t,
            Err(e) => {
                let id = self.map.add(&display, "");
                self.syntax_diags.push(Diagnostic::new("L0001", Span::new(id, 0, 0)).build());
                String::from_utf8_lossy(e.as_bytes()).into_owned()
            }
        };
        let id = self.map.add(&display, &text);
        let chars: Vec<char> = text.chars().collect();
        let module = parse_module(id, &chars, &mut self.syntax_diags);
        Some(LoadedPart { file: id, module, common })
    }
}

impl Loader for DirLoader {
    fn load(&mut self, path: &[String]) -> Vec<LoadedPart> {
        let mut parts = Vec::new();
        if let Some(p) = self.read_part("common", path, true) {
            parts.push(p);
        }
        let platform = self.platform.clone();
        if let Some(p) = self.read_part(&platform, path, false) {
            parts.push(p);
        }
        parts
    }
    fn snippet(&self, span: Span) -> String {
        if (span.file as usize) < self.map.files.len() && span.end > span.start {
            self.map.text(span)
        } else {
            "<expression>".into()
        }
    }
    fn location(&self, span: Span) -> String {
        if (span.file as usize) < self.map.files.len() {
            let (l, c) = self.map.line_col(span.file, span.start);
            format!("{}:{}:{}", self.map.path(span.file), l, c)
        } else {
            "an earlier point".into()
        }
    }
}

pub fn compile(opts: &Options) -> Output {
    let mut map = SourceMap::new();
    map.add("<project>", "");
    let mut loader = DirLoader { root: opts.root.clone(), platform: opts.platform.clone(), map, syntax_diags: Vec::new() };
    let cfg = Config { platform: opts.platform.clone(), entry: opts.entry.clone(), ..Config::default() };
    let out = check_program(&mut loader, cfg);
    let mut diags = loader.syntax_diags;
    diags.extend(out.diags);
    let mut diags = opts.lints.apply(diags);
    let map = loader.map;
    sort_diagnostics(&map, &mut diags);
    let c_source = if has_errors(&diags) { None } else { Some(tuff_cgen::generate(&out.program)) };
    Output { map, diags, c_source }
}

/// Canonical token dump used to check the self-hosted lexer against this one.
/// One line per token: `<kind> <start> <end> <payload>`, then `D <code> <start> <end>` per diagnostic.
pub fn dump_tokens(text: &str) -> String {
    use tuff_syntax::lexer::{lex, Tok};
    let chars: Vec<char> = text.chars().collect();
    let mut diags = Vec::new();
    let toks = lex(0, &chars, &mut diags);
    let mut out = String::new();
    let hex = |s: &str| -> String {
        if s.is_empty() {
            "-".to_string()
        } else {
            s.chars().map(|c| format!("{:x}", c as u32)).collect::<Vec<_>>().join(".")
        }
    };
    for t in &toks {
        let (k, payload) = match &t.tok {
            Tok::Ident(s) => ("I", s.clone()),
            Tok::Kw(s) => ("K", s.to_string()),
            Tok::Int { val, suffix } => ("N", format!("{} {}", if *val >= (1u128 << 56) { "big".to_string() } else { val.to_string() }, suffix.clone().unwrap_or("-".into()))),
            Tok::Float { .. } => ("F", chars[t.span.start as usize..t.span.end as usize].iter().collect::<String>()),
            Tok::Char(c) => ("C", format!("{:x}", c)),
            Tok::Str(s) => ("S", hex(s)),
            Tok::CStr(s) => ("Z", hex(s)),
            Tok::P(p) => ("P", p.to_string()),
            Tok::Eof => ("E", "-".to_string()),
        };
        out.push_str(&format!("{k} {} {} {payload}\n", t.span.start, t.span.end));
    }
    for d in &diags {
        out.push_str(&format!("D {} {} {}\n", d.code, d.span.start, d.span.end));
    }
    out
}

pub fn render(out: &Output, json: bool) -> String {
    let mut s = String::new();
    for d in &out.diags {
        if json {
            s.push_str(&tuff_diag::render_json(&out.map, d));
            s.push('\n');
        } else {
            s.push_str(&tuff_diag::render_text(&out.map, d));
        }
    }
    s
}

pub fn exe_path(dir: &Path, name: &str) -> PathBuf {
    if cfg!(windows) {
        dir.join(format!("{name}.exe"))
    } else {
        dir.join(name)
    }
}
