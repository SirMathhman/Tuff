use std::path::PathBuf;
use std::process::{Command, ExitCode};
use tuff_diag::{has_errors, Level, LintLevels};
use tuffc::{compile, exe_path, render, Options};

fn usage() -> ExitCode {
    eprintln!(
        "usage: tuffc <check|build|run> <root-dir> [--entry main] [--platform linux] [--format json|text]\n\
         \t[--cc clang] [--link file.c]... [--allow|--warn|--deny W0001]... [-o out]"
    );
    ExitCode::from(2)
}

fn main() -> ExitCode {
    // compile-time evaluation recurses; give it a generous stack
    let child = std::thread::Builder::new().stack_size(1 << 29).spawn(real_main).expect("spawn");
    child.join().unwrap_or(ExitCode::from(3))
}

fn real_main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() == 2 && args[0] == "solve" {
        return match std::fs::read_to_string(&args[1]) {
            Ok(t) => {
                print!("{}", tuffc::solve_problem(&t));
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("tuffc: {e}");
                ExitCode::from(2)
            }
        };
    }
    if args.len() == 2 && (args[0] == "dump-tokens" || args[0] == "dump-ast" || args[0] == "dump-uses") {
        let ast = args[0] == "dump-ast";
        return match std::fs::read_to_string(&args[1]) {
            Ok(t) => {
                if args[0] == "dump-uses" {
                    print!("{}", tuffc::dump_uses(&t));
                } else if ast {
                    print!("{}", tuffc::dump_ast(&t));
                } else {
                    print!("{}", tuffc::dump_tokens(&t));
                }
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("tuffc: {e}");
                ExitCode::from(2)
            }
        };
    }
    if args.len() < 2 {
        return usage();
    }
    let cmd = args[0].clone();
    let mut opts = Options {
        root: PathBuf::from(&args[1]),
        platform: "linux".into(),
        entry: "main".into(),
        lints: LintLevels::default(),
        c_compiler: "clang".into(),
        extra_c: Vec::new(),
    };
    let mut json = false;
    let mut out_path: Option<PathBuf> = None;
    let mut i = 2;
    while i < args.len() {
        let a = args[i].clone();
        let mut next = || {
            i += 1;
            args.get(i).cloned().unwrap_or_default()
        };
        match a.as_str() {
            "--entry" => opts.entry = next(),
            "--platform" => opts.platform = next(),
            "--cc" => opts.c_compiler = next(),
            "--link" => opts.extra_c.push(PathBuf::from(next())),
            "-o" => out_path = Some(PathBuf::from(next())),
            "--format" => json = next() == "json",
            "--allow" => opts.lints.set(&next(), Level::Allow),
            "--warn" => opts.lints.set(&next(), Level::Warn),
            "--deny" => opts.lints.set(&next(), Level::Deny),
            _ => return usage(),
        }
        i += 1;
    }
    let out = compile(&opts);
    eprint!("{}", render(&out, json));
    if has_errors(&out.diags) {
        return ExitCode::from(1);
    }
    if cmd == "check" {
        return ExitCode::SUCCESS;
    }
    let Some(c) = out.c_source else {
        eprintln!("tuffc: no output produced");
        return ExitCode::from(3);
    };
    let dir = std::env::temp_dir().join(format!("tuffc-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let c_file = dir.join("out.c");
    std::fs::write(&c_file, c).unwrap();
    let exe = out_path.unwrap_or_else(|| exe_path(&dir, "out"));
    let mut cc = Command::new(&opts.c_compiler);
    cc.args(["-w", "-O1", "-fwrapv", "-fno-strict-aliasing", "-o"]).arg(&exe).arg(&c_file);
    for f in &opts.extra_c {
        cc.arg(f);
    }
    match cc.status() {
        Ok(s) if s.success() => {}
        _ => {
            eprintln!("tuffc: C compiler failed");
            return ExitCode::from(3);
        }
    }
    if cmd == "build" {
        return ExitCode::SUCCESS;
    }
    match Command::new(&exe).status() {
        Ok(s) => ExitCode::from(s.code().unwrap_or(1) as u8),
        Err(_) => ExitCode::from(3),
    }
}
