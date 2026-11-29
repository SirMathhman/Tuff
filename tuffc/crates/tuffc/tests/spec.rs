//! Fixture suite. Every `tests/spec/**/*.tuff` file is a single-module program
//! (installed as `common/main.tuff`) whose lines carry expectations:
//!   // expect: exit N          build, run, and compare the exit code
//!   // expect-ok               must check without errors
//!   // expect-error: CODE      must produce this error code
//!   // expect-warning: CODE    must produce this warning (and no errors)
//! Directory fixtures (`name/` containing `expect.txt`) hold a full source root;
//! `expect.txt` has `entry: <module>` plus the same keys without the `// `.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn collect(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            if p.join("expect.txt").exists() {
                out.push(p);
            } else {
                collect(&p, out);
            }
        } else if p.extension().and_then(|e| e.to_str()) == Some("tuff") {
            out.push(p);
        }
    }
}

fn parse_expectations(text: &str, prefix: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|l| l.trim().strip_prefix(prefix))
        .filter(|rest| rest.starts_with("expect"))
        .map(|rest| {
            let (k, v) = rest.split_once(':').unwrap_or((rest, ""));
            (k.trim().to_string(), v.trim().to_string())
        })
        .collect()
}

fn run_fixture(path: &Path, scratch: &Path) -> Result<(), String> {
    let (root, entry, exps) = if path.is_dir() {
        let t = fs::read_to_string(path.join("expect.txt")).map_err(|e| e.to_string())?;
        let entry = t.lines().find_map(|l| l.strip_prefix("entry:")).unwrap_or("main").trim().to_string();
        (path.to_path_buf(), entry, parse_expectations(&t, ""))
    } else {
        let t = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let root = scratch.join(path.file_stem().unwrap());
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("common")).unwrap();
        fs::write(root.join("common/main.tuff"), &t).unwrap();
        (root, "main".to_string(), parse_expectations(&t, "// "))
    };
    if exps.is_empty() {
        return Err("no expectations".into());
    }
    let bin = env!("CARGO_BIN_EXE_tuffc");
    let want_exit = exps.iter().find(|(k, _)| k == "expect").map(|(_, v)| v.clone());
    let cmd = if want_exit.is_some() { "run" } else { "check" };
    let mut c = Command::new(bin);
    c.arg(cmd).arg(&root).arg("--entry").arg(&entry).arg("--format").arg("json");
    let link = root.join("link.c");
    if link.exists() {
        c.arg("--link").arg(&link);
    }
    let out = c.output().map_err(|e| e.to_string())?;
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    for (k, v) in &exps {
        match k.as_str() {
            "expect" => {
                let code = v.trim_start_matches("exit").trim().parse::<i32>().map_err(|e| e.to_string())?;
                if out.status.code() != Some(code) {
                    return Err(format!("expected exit {code}, got {:?}\n{stderr}", out.status.code()));
                }
            }
            "expect-ok" => {
                if !out.status.success() || stderr.contains("\"severity\":\"error\"") {
                    return Err(format!("expected ok\n{stderr}"));
                }
            }
            "expect-error" => {
                let has = stderr.lines().any(|l| l.contains(&format!("\"code\":\"{v}\"")) && l.contains("\"severity\":\"error\""));
                if !has {
                    return Err(format!("expected error {v}\n{stderr}"));
                }
            }
            "expect-warning" => {
                let has = stderr.lines().any(|l| l.contains(&format!("\"code\":\"{v}\"")) && l.contains("\"severity\":\"warning\""));
                if !has || stderr.contains("\"severity\":\"error\"") {
                    return Err(format!("expected warning {v}\n{stderr}"));
                }
            }
            other => return Err(format!("unknown expectation {other}")),
        }
    }
    Ok(())
}

#[test]
fn spec_fixtures() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/spec");
    let mut files = Vec::new();
    collect(&dir, &mut files);
    let scratch = std::env::temp_dir().join(format!("tuffc-spec-{}", std::process::id()));
    fs::create_dir_all(&scratch).unwrap();
    let mut failures = Vec::new();
    for f in &files {
        if let Err(e) = run_fixture(f, &scratch) {
            failures.push(format!("--- {}\n{e}", f.display()));
        }
    }
    eprintln!("ran {} fixtures", files.len());
    assert!(failures.is_empty(), "{} fixture(s) failed:\n{}", failures.len(), failures.join("\n"));
}
