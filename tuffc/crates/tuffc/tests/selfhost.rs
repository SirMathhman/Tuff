//! The self-hosting sources (`selfhost/`): every `selfhost/common/tests/*.tuff` program is
//! built with the Rust compiler against the C runtime and must exit with the code in its
//! first line (`// expect: exit N`).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn selfhost_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../selfhost")
}

#[test]
fn selfhost_std_programs_run() {
    let root = selfhost_root();
    let runtime = root.join("runtime/tuffrt.c");
    let tests = root.join("common/tests");
    let mut names: Vec<String> = fs::read_dir(&tests)
        .unwrap()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            (p.extension().and_then(|x| x.to_str()) == Some("tuff")).then(|| p.file_stem().unwrap().to_string_lossy().to_string())
        })
        .collect();
    names.sort();
    assert!(!names.is_empty());
    let mut failures = Vec::new();
    for name in names {
        let src = fs::read_to_string(tests.join(format!("{name}.tuff"))).unwrap();
        let expect: i32 = src
            .lines()
            .find_map(|l| l.strip_prefix("// expect: exit "))
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or_else(|| panic!("{name}: missing `// expect: exit N`"));
        let out = Command::new(env!("CARGO_BIN_EXE_tuffc"))
            .args(["run", root.to_str().unwrap(), "--entry", &format!("tests::{name}"), "--link", runtime.to_str().unwrap()])
            .output()
            .unwrap();
        if out.status.code() != Some(expect) {
            failures.push(format!("{name}: expected exit {expect}, got {:?}\n{}", out.status.code(), String::from_utf8_lossy(&out.stderr)));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Stage 1: the Tuff lexer must produce the same token dump as the Rust lexer on every
/// fixture and on mutated variants of each (selfhost/tools/diff_lexer.py).
#[test]
fn tuff_lexer_matches_the_rust_lexer() {
    let root = selfhost_root();
    let python = ["python", "python3"].iter().find(|p| Command::new(p).arg("--version").output().is_ok()).copied();
    let Some(python) = python else {
        eprintln!("python not found; skipping the differential lexer test");
        return;
    };
    let exe = std::env::temp_dir().join(format!("tuff-lexdump-{}{}", std::process::id(), if cfg!(windows) { ".exe" } else { "" }));
    let build = Command::new(env!("CARGO_BIN_EXE_tuffc"))
        .args(["build", root.to_str().unwrap(), "--entry", "lex_main", "--link", root.join("runtime/tuffrt.c").to_str().unwrap(), "-o", exe.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(build.status.success(), "{}", String::from_utf8_lossy(&build.stderr));
    let out = Command::new(python)
        .args([root.join("tools/diff_lexer.py").to_str().unwrap(), env!("CARGO_BIN_EXE_tuffc"), exe.to_str().unwrap(), "--fuzz", "3"])
        .output()
        .unwrap();
    assert!(out.status.success(), "{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}

/// Stage 2: the Tuff parser must print the same AST (and diagnostics) as the Rust parser
/// on every fixture and on mutated variants of each.
#[test]
fn tuff_parser_matches_the_rust_parser() {
    let root = selfhost_root();
    let python = ["python", "python3"].iter().find(|p| Command::new(p).arg("--version").output().is_ok()).copied();
    let Some(python) = python else {
        eprintln!("python not found; skipping the differential parser test");
        return;
    };
    let exe = std::env::temp_dir().join(format!("tuff-parsedump-{}{}", std::process::id(), if cfg!(windows) { ".exe" } else { "" }));
    let build = Command::new(env!("CARGO_BIN_EXE_tuffc"))
        .args(["build", root.to_str().unwrap(), "--entry", "parse_main", "--link", root.join("runtime/tuffrt.c").to_str().unwrap(), "-o", exe.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(build.status.success(), "{}", String::from_utf8_lossy(&build.stderr));
    let out = Command::new(python)
        .env("DIFF_CMD", "dump-ast")
        .args([root.join("tools/diff_lexer.py").to_str().unwrap(), env!("CARGO_BIN_EXE_tuffc"), exe.to_str().unwrap(), "--fuzz", "3"])
        .output()
        .unwrap();
    assert!(out.status.success(), "{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}

/// Stage 3: the Tuff solver must give the same verdict as the Rust solver, including when
/// it runs out of fuel (selfhost/tools/diff_solver.py).
#[test]
fn tuff_solver_matches_the_rust_solver() {
    let root = selfhost_root();
    let python = ["python", "python3"].iter().find(|p| Command::new(p).arg("--version").output().is_ok()).copied();
    let Some(python) = python else {
        eprintln!("python not found; skipping the differential solver test");
        return;
    };
    let exe = std::env::temp_dir().join(format!("tuff-solvemain-{}{}", std::process::id(), if cfg!(windows) { ".exe" } else { "" }));
    let build = Command::new(env!("CARGO_BIN_EXE_tuffc"))
        .args(["build", root.to_str().unwrap(), "--entry", "solve_main", "--link", root.join("runtime/tuffrt.c").to_str().unwrap(), "-o", exe.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(build.status.success(), "{}", String::from_utf8_lossy(&build.stderr));
    let out = Command::new(python)
        .args([root.join("tools/diff_solver.py").to_str().unwrap(), env!("CARGO_BIN_EXE_tuffc"), exe.to_str().unwrap(), "300"])
        .output()
        .unwrap();
    assert!(out.status.success(), "{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}

/// Stage 4a: the Tuff use analysis (last uses, loop extension, free item names) must match
/// the Rust one (`dump-uses`) on every fixture and on mutated variants of each.
#[test]
fn tuff_use_analysis_matches_the_rust_one() {
    let root = selfhost_root();
    let python = ["python", "python3"].iter().find(|p| Command::new(p).arg("--version").output().is_ok()).copied();
    let Some(python) = python else {
        eprintln!("python not found; skipping the differential use-analysis test");
        return;
    };
    let exe = std::env::temp_dir().join(format!("tuff-usesdump-{}{}", std::process::id(), if cfg!(windows) { ".exe" } else { "" }));
    let build = Command::new(env!("CARGO_BIN_EXE_tuffc"))
        .args(["build", root.to_str().unwrap(), "--entry", "uses_main", "--link", root.join("runtime/tuffrt.c").to_str().unwrap(), "-o", exe.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(build.status.success(), "{}", String::from_utf8_lossy(&build.stderr));
    let out = Command::new(python)
        .env("DIFF_CMD", "dump-uses")
        .env("DIFF_SORT", "1")
        .args([root.join("tools/diff_lexer.py").to_str().unwrap(), env!("CARGO_BIN_EXE_tuffc"), exe.to_str().unwrap(), "--fuzz", "3"])
        .output()
        .unwrap();
    assert!(out.status.success(), "{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}
