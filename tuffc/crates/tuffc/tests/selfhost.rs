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
