//! Driver: loads a project, runs the pipeline, and invokes the C compiler.

use std::path::{Path, PathBuf};
use tuff_diag::{Diagnostic, LintLevels, SourceMap};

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

pub fn compile(_opts: &Options) -> Output {
    Output { map: SourceMap::new(), diags: Vec::new(), c_source: None }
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
