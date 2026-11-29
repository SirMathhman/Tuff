//! Robustness: mutated programs must be rejected or accepted, never crash the compiler.

use std::fs;
use std::path::{Path, PathBuf};
use tuff_diag::LintLevels;
use tuffc::{compile, Options};

struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
}

fn fixtures(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            if !p.join("expect.txt").exists() {
                fixtures(&p, out);
            }
        } else if p.extension().and_then(|e| e.to_str()) == Some("tuff") {
            out.push(p);
        }
    }
}

fn mutate(src: &str, rng: &mut Lcg) -> String {
    let mut chars: Vec<char> = src.chars().collect();
    let alphabet: Vec<char> = "(){}[];:,.=<>!&|*+-/%\"'abcxyzI320 \n_".chars().collect();
    for _ in 0..(1 + rng.next() % 3) {
        if chars.is_empty() {
            break;
        }
        let i = (rng.next() as usize) % chars.len();
        match rng.next() % 4 {
            0 => {
                chars.remove(i);
            }
            1 => chars.insert(i, alphabet[(rng.next() as usize) % alphabet.len()]),
            2 => chars[i] = alphabet[(rng.next() as usize) % alphabet.len()],
            _ => {
                // swap two neighbouring tokens' worth of text
                let j = (rng.next() as usize) % chars.len();
                chars.swap(i, j);
            }
        }
    }
    chars.into_iter().collect()
}

#[test]
fn mutated_fixtures_never_crash_the_compiler() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/spec");
    let mut files = Vec::new();
    fixtures(&dir, &mut files);
    assert!(files.len() > 100);
    let scratch = std::env::temp_dir().join(format!("tuffc-fuzz-{}", std::process::id()));
    let _ = fs::remove_dir_all(&scratch);
    fs::create_dir_all(scratch.join("common")).unwrap();
    let handle = std::thread::Builder::new()
        .stack_size(1 << 28)
        .spawn(move || {
            let mut rng = Lcg(0xBADC0DE);
            let mut crashes = Vec::new();
            for (n, f) in files.iter().enumerate() {
                let src = fs::read_to_string(f).unwrap();
                let rounds: usize = std::env::var("TUFF_FUZZ_ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(3);
                for round in 0..rounds {
                    let m = mutate(&src, &mut rng);
                    fs::write(scratch.join("common/main.tuff"), &m).unwrap();
                    let opts = Options {
                        root: scratch.clone(),
                        platform: "linux".into(),
                        entry: "main".into(),
                        lints: LintLevels::default(),
                        c_compiler: "clang".into(),
                        extra_c: Vec::new(),
                    };
                    let r = std::panic::catch_unwind(|| compile(&opts));
                    if r.is_err() {
                        crashes.push(format!("fixture #{n} {} round {round}:\n{m}", f.display()));
                    }
                }
            }
            crashes
        })
        .unwrap();
    let crashes = handle.join().unwrap();
    assert!(crashes.is_empty(), "{} crashes, first:\n{}", crashes.len(), crashes.first().cloned().unwrap_or_default());
}
