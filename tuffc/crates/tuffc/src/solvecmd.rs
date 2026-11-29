//! Text front end for the solver, used to compare the self-hosted solver with this one.
//!
//! A problem is lines of `fuel N`, `fact F`, `goal F` where a formula F is:
//!   true | false | (le C K:V K:V ...)   meaning  Σ K·var(V) + C <= 0
//!   (and F ...) | (or F ...)
//! The output is one word: proved, unproved, or exhausted.

use tuff_solver::{and, or, prove, Fuel, Formula, Lin, Verdict};

fn tokens(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for c in s.chars() {
        match c {
            '(' | ')' => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                out.push(c.to_string());
            }
            c if c.is_whitespace() => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn parse(t: &[String], i: &mut usize) -> Option<Formula> {
    let tok = t.get(*i)?.clone();
    *i += 1;
    match tok.as_str() {
        "true" => Some(Formula::True),
        "false" => Some(Formula::False),
        "(" => {
            let head = t.get(*i)?.clone();
            *i += 1;
            let f = match head.as_str() {
                "le" => {
                    let c: i128 = t.get(*i)?.parse().ok()?;
                    *i += 1;
                    let mut lin = Lin::constant(c);
                    while t.get(*i)? != ")" {
                        let (k, v) = t[*i].split_once(':')?;
                        lin = lin.add(&Lin::var(v.parse().ok()?).scale(k.parse().ok()?));
                        *i += 1;
                    }
                    Formula::Le(lin).simplify()
                }
                "and" | "or" => {
                    let mut parts = Vec::new();
                    while t.get(*i)? != ")" {
                        parts.push(parse(t, i)?);
                    }
                    if head == "and" {
                        and(parts)
                    } else {
                        or(parts)
                    }
                }
                _ => return None,
            };
            *i += 1; // ")"
            Some(f)
        }
        _ => None,
    }
}

pub fn solve_problem(text: &str) -> String {
    let mut fuel = 100_000u64;
    let mut facts = Vec::new();
    let mut goal = Formula::True;
    for line in text.lines() {
        let line = line.trim();
        if let Some(n) = line.strip_prefix("fuel ") {
            fuel = n.trim().parse().unwrap_or(fuel);
        } else if let Some(f) = line.strip_prefix("fact ") {
            let t = tokens(f);
            let mut i = 0;
            if let Some(x) = parse(&t, &mut i) {
                facts.push(x);
            }
        } else if let Some(f) = line.strip_prefix("goal ") {
            let t = tokens(f);
            let mut i = 0;
            if let Some(x) = parse(&t, &mut i) {
                goal = x;
            }
        }
    }
    match prove(&facts, &goal, &mut Fuel(fuel)) {
        Verdict::Proved => "proved\n",
        Verdict::Unproved => "unproved\n",
        Verdict::Exhausted => "exhausted\n",
    }
    .to_string()
}
