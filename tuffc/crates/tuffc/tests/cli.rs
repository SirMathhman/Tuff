//! Command-line behaviour: diagnostic formats, warning levels, platforms, determinism,
//! and the scheduler example.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_tuffc")
}

fn project(name: &str, files: &[(&str, &str)]) -> PathBuf {
    let root = std::env::temp_dir().join(format!("tuffc-cli-{}-{}", std::process::id(), name));
    let _ = fs::remove_dir_all(&root);
    for (p, body) in files {
        let fp = root.join(p);
        fs::create_dir_all(fp.parent().unwrap()).unwrap();
        fs::write(fp, body).unwrap();
    }
    root
}

fn run(args: &[&str]) -> Output {
    Command::new(bin()).args(args).output().unwrap()
}

fn stderr(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).to_string()
}

#[test]
fn text_diagnostic_format_matches_the_spec() {
    let root = project("text", &[("common/main.tuff", "let _x = 300U8;\n0\n")]);
    let o = run(&["check", root.to_str().unwrap()]);
    let e = stderr(&o);
    assert!(!o.status.success());
    assert!(e.starts_with("common/main.tuff:1:10: error[L0006]: literal `300U8` out of range for `U8`\n"), "{e}");
    assert!(e.contains("\n  why: "));
    assert!(e.contains("\n  fix: "));
}

#[test]
fn json_diagnostic_has_all_keys_and_spans() {
    let root = project("json", &[("common/main.tuff", "let _x = 300U8;\n0\n")]);
    let o = run(&["check", root.to_str().unwrap(), "--format", "json"]);
    let e = stderr(&o);
    let line = e.lines().next().unwrap();
    for k in ["code", "severity", "message", "file", "line", "column", "endLine", "endColumn", "reason", "fix", "notes"] {
        assert!(line.contains(&format!("\"{k}\":")), "missing {k} in {line}");
    }
    assert!(line.contains("\"line\":1,\"column\":10,\"endLine\":1,\"endColumn\":15"), "{line}");
}

#[test]
fn diagnostics_are_sorted_and_deterministic() {
    let src = "fn f() : I32 => { let unused = 1; 2 };\nlet a = 300U8;\nlet b = zzz;\n0\n";
    let root = project("det", &[("common/main.tuff", src)]);
    let a = stderr(&run(&["check", root.to_str().unwrap(), "--format", "json"]));
    let b = stderr(&run(&["check", root.to_str().unwrap(), "--format", "json"]));
    assert_eq!(a, b);
    let lines: Vec<u32> = a.lines().filter_map(|l| l.split("\"line\":").nth(1)).filter_map(|r| r.split(',').next()?.parse().ok()).collect();
    let mut sorted = lines.clone();
    sorted.sort();
    assert_eq!(lines, sorted, "diagnostics must be ordered by position");
    assert!(lines.len() >= 3);
}

#[test]
fn all_errors_are_reported() {
    let root = project("all", &[("common/main.tuff", "let a = nope1;\nlet b = nope2;\nlet c = nope3;\n0\n")]);
    let e = stderr(&run(&["check", root.to_str().unwrap()]));
    assert_eq!(e.matches("error[N0001]").count(), 3, "{e}");
}

#[test]
fn warning_levels_are_configurable() {
    let root = project("warn", &[("common/main.tuff", "fn f() : I32 => { let x = 1; 2 };\n0\n")]);
    let r = root.to_str().unwrap();
    let o = run(&["check", r]);
    assert!(o.status.success(), "warnings are not fatal by default");
    assert!(stderr(&o).contains("warning[W0001]"));
    let o = run(&["check", r, "--deny", "W0001"]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("error[W0001]"));
    let o = run(&["check", r, "--allow", "W0001"]);
    assert!(o.status.success());
    assert!(!stderr(&o).contains("W0001"));
}

#[test]
fn platform_selects_the_actual() {
    let root = project(
        "plat",
        &[
            ("common/main.tuff", "let { id } = plat;\nid() as I32\n"),
            ("common/plat.tuff", "out expect fn id() : U64 < 100;\n"),
            ("linux/plat.tuff", "actual fn id() : U64 < 100 => 1;\n"),
            ("windows/plat.tuff", "actual fn id() : U64 < 100 => 2;\n"),
            ("baremetal/plat.tuff", "actual fn id() : U64 < 100 => 3;\n"),
        ],
    );
    let r = root.to_str().unwrap();
    for (plat, code) in [("linux", 1), ("windows", 2), ("baremetal", 3)] {
        let o = run(&["run", r, "--platform", plat]);
        assert_eq!(o.status.code(), Some(code), "{plat}: {}", stderr(&o));
    }
}

#[test]
fn missing_entry_module_is_reported() {
    let root = project("noentry", &[("common/other.tuff", "0\n")]);
    let o = run(&["check", root.to_str().unwrap(), "--entry", "main"]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("N0004"));
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

#[test]
fn scheduler_example_builds_and_exits_with_five() {
    let example = repo_root().join("examples/scheduler");
    let ctx = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../runtime/tuffctx.c");
    let o = run(&["run", example.to_str().unwrap(), "--entry", "app", "--link", ctx.to_str().unwrap()]);
    assert_eq!(o.status.code(), Some(5), "{}", stderr(&o));
}

#[test]
fn build_writes_an_executable() {
    let root = project("build", &[("common/main.tuff", "7\n")]);
    let out = root.join("prog");
    let exe = if cfg!(windows) { root.join("prog.exe") } else { out.clone() };
    let o = run(&["build", root.to_str().unwrap(), "-o", exe.to_str().unwrap()]);
    assert!(o.status.success(), "{}", stderr(&o));
    assert_eq!(Command::new(&exe).status().unwrap().code(), Some(7));
}
