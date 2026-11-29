//! A small decision procedure for quantifier-free linear integer arithmetic
//! with disjunction. Uninterpreted terms are modelled by the caller as
//! ordinary variables (see SOL-1: congruence comes from interning).
//!
//! `prove(facts, goal)` refutes `facts ∧ ¬goal`: disjunctions are split, and
//! each conjunction of atoms is decided by Fourier–Motzkin elimination with
//! integer tightening. Elimination is sound for proving (rational
//! unsatisfiability implies integer unsatisfiability) and tightening makes it
//! stronger; it is not complete, so some true facts may stay unproven.

use std::collections::BTreeMap;

pub type Var = u32;

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct Lin {
    /// Sorted by variable, no zero coefficients.
    pub terms: Vec<(Var, i128)>,
    pub c: i128,
}

impl Lin {
    pub fn constant(c: i128) -> Lin {
        Lin { terms: Vec::new(), c }
    }
    pub fn var(v: Var) -> Lin {
        Lin { terms: vec![(v, 1)], c: 0 }
    }
    pub fn is_const(&self) -> bool {
        self.terms.is_empty()
    }
    pub fn as_const(&self) -> Option<i128> {
        if self.terms.is_empty() {
            Some(self.c)
        } else {
            None
        }
    }
    pub fn as_var(&self) -> Option<Var> {
        if self.c == 0 && self.terms.len() == 1 && self.terms[0].1 == 1 {
            Some(self.terms[0].0)
        } else {
            None
        }
    }
    fn from_map(m: BTreeMap<Var, i128>, c: i128) -> Lin {
        Lin { terms: m.into_iter().filter(|(_, k)| *k != 0).collect(), c }
    }
    pub fn add(&self, o: &Lin) -> Lin {
        let mut m: BTreeMap<Var, i128> = self.terms.iter().cloned().collect();
        for (v, k) in &o.terms {
            *m.entry(*v).or_insert(0) += k;
        }
        Lin::from_map(m, self.c + o.c)
    }
    pub fn neg(&self) -> Lin {
        self.scale(-1)
    }
    pub fn sub(&self, o: &Lin) -> Lin {
        self.add(&o.neg())
    }
    pub fn scale(&self, k: i128) -> Lin {
        Lin::from_map(self.terms.iter().map(|(v, a)| (*v, a * k)).collect(), self.c * k)
    }
    pub fn add_const(&self, k: i128) -> Lin {
        Lin { terms: self.terms.clone(), c: self.c + k }
    }
    /// Replace each variable with a linear expression.
    pub fn map(&self, f: &mut dyn FnMut(Var) -> Lin) -> Lin {
        let mut acc = Lin::constant(self.c);
        for (v, k) in &self.terms {
            acc = acc.add(&f(*v).scale(*k));
        }
        acc
    }
    pub fn render(&self, name: &dyn Fn(Var) -> String) -> String {
        if self.terms.is_empty() {
            return self.c.to_string();
        }
        let mut s = String::new();
        for (i, (v, k)) in self.terms.iter().enumerate() {
            let n = name(*v);
            let (sign, mag) = if *k < 0 { ("-", -*k) } else { ("+", *k) };
            if i == 0 {
                if *k < 0 {
                    s.push('-');
                }
            } else {
                s.push_str(&format!(" {sign} "));
            }
            if mag == 1 {
                s.push_str(&n);
            } else {
                s.push_str(&format!("{mag}*{n}"));
            }
        }
        if self.c > 0 {
            s.push_str(&format!(" + {}", self.c));
        } else if self.c < 0 {
            s.push_str(&format!(" - {}", -self.c));
        }
        s
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Formula {
    True,
    False,
    /// `lin <= 0`
    Le(Lin),
    And(Vec<Formula>),
    Or(Vec<Formula>),
}

pub fn le(a: &Lin, b: &Lin) -> Formula {
    Formula::Le(a.sub(b)).simplify()
}
pub fn lt(a: &Lin, b: &Lin) -> Formula {
    Formula::Le(a.sub(b).add_const(1)).simplify()
}
pub fn ge(a: &Lin, b: &Lin) -> Formula {
    le(b, a)
}
pub fn gt(a: &Lin, b: &Lin) -> Formula {
    lt(b, a)
}
pub fn eq(a: &Lin, b: &Lin) -> Formula {
    and(vec![le(a, b), le(b, a)])
}
pub fn ne(a: &Lin, b: &Lin) -> Formula {
    or(vec![lt(a, b), gt(a, b)])
}
pub fn and(fs: Vec<Formula>) -> Formula {
    let mut out = Vec::new();
    for f in fs {
        match f.simplify() {
            Formula::True => {}
            Formula::False => return Formula::False,
            Formula::And(v) => out.extend(v),
            g => out.push(g),
        }
    }
    match out.len() {
        0 => Formula::True,
        1 => out.pop().unwrap(),
        _ => Formula::And(out),
    }
}
pub fn or(fs: Vec<Formula>) -> Formula {
    let mut out = Vec::new();
    for f in fs {
        match f.simplify() {
            Formula::False => {}
            Formula::True => return Formula::True,
            Formula::Or(v) => out.extend(v),
            g => out.push(g),
        }
    }
    match out.len() {
        0 => Formula::False,
        1 => out.pop().unwrap(),
        _ => Formula::Or(out),
    }
}
pub fn not(f: &Formula) -> Formula {
    match f {
        Formula::True => Formula::False,
        Formula::False => Formula::True,
        Formula::Le(l) => Formula::Le(l.neg().add_const(1)).simplify(),
        Formula::And(v) => or(v.iter().map(not).collect()),
        Formula::Or(v) => and(v.iter().map(not).collect()),
    }
}
pub fn implies(a: &Formula, b: &Formula) -> Formula {
    or(vec![not(a), b.clone()])
}

impl Formula {
    pub fn simplify(self) -> Formula {
        match self {
            Formula::Le(l) => match l.as_const() {
                Some(c) if c <= 0 => Formula::True,
                Some(_) => Formula::False,
                None => Formula::Le(l),
            },
            f => f,
        }
    }
    pub fn vars(&self, out: &mut Vec<Var>) {
        match self {
            Formula::Le(l) => out.extend(l.terms.iter().map(|(v, _)| *v)),
            Formula::And(v) | Formula::Or(v) => v.iter().for_each(|f| f.vars(out)),
            _ => {}
        }
    }
    pub fn map(&self, f: &mut dyn FnMut(Var) -> Lin) -> Formula {
        match self {
            Formula::True => Formula::True,
            Formula::False => Formula::False,
            Formula::Le(l) => Formula::Le(l.map(f)).simplify(),
            Formula::And(v) => and(v.iter().map(|x| x.map(f)).collect()),
            Formula::Or(v) => or(v.iter().map(|x| x.map(f)).collect()),
        }
    }
    pub fn eval(&self, asg: &dyn Fn(Var) -> i128) -> bool {
        match self {
            Formula::True => true,
            Formula::False => false,
            Formula::Le(l) => l.terms.iter().map(|(v, k)| k * asg(*v)).sum::<i128>() + l.c <= 0,
            Formula::And(v) => v.iter().all(|f| f.eval(asg)),
            Formula::Or(v) => v.iter().any(|f| f.eval(asg)),
        }
    }
    pub fn render(&self, name: &dyn Fn(Var) -> String) -> String {
        match self {
            Formula::True => "true".into(),
            Formula::False => "false".into(),
            Formula::Le(l) => {
                // render as `lhs <= rhs` with the constant moved right
                let lhs = Lin { terms: l.terms.clone(), c: 0 };
                format!("{} <= {}", lhs.render(name), -l.c)
            }
            Formula::And(v) => v.iter().map(|f| f.render(name)).collect::<Vec<_>>().join(" && "),
            Formula::Or(v) => format!("({})", v.iter().map(|f| f.render(name)).collect::<Vec<_>>().join(" || ")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Proved,
    Unproved,
    Exhausted,
}

/// Step budget; exhausting it yields `Verdict::Exhausted` (spec R0008).
#[derive(Clone, Copy, Debug)]
pub struct Fuel(pub u64);

impl Fuel {
    fn spend(&mut self, n: u64) -> Result<(), Stop> {
        if self.0 < n {
            self.0 = 0;
            Err(Stop::Exhausted)
        } else {
            self.0 -= n;
            Ok(())
        }
    }
}

#[derive(Debug)]
enum Stop {
    Exhausted,
    GaveUp,
}

pub const DEFAULT_SOLVER_FUEL: u64 = 100_000;

/// Does `facts ⇒ goal` hold for all integer assignments?
pub fn prove(facts: &[Formula], goal: &Formula, fuel: &mut Fuel) -> Verdict {
    let mut pending: Vec<Formula> = facts.to_vec();
    pending.push(not(goal));
    match unsat(pending, Vec::new(), fuel) {
        Ok(true) => Verdict::Proved,
        Ok(false) => Verdict::Unproved,
        Err(Stop::Exhausted) => Verdict::Exhausted,
        Err(Stop::GaveUp) => Verdict::Unproved,
    }
}

/// Are the facts jointly unsatisfiable?
pub fn inconsistent(facts: &[Formula], fuel: &mut Fuel) -> bool {
    matches!(unsat(facts.to_vec(), Vec::new(), fuel), Ok(true))
}

fn unsat(mut pending: Vec<Formula>, mut atoms: Vec<Lin>, fuel: &mut Fuel) -> Result<bool, Stop> {
    let mut ors: Vec<Vec<Formula>> = Vec::new();
    while let Some(f) = pending.pop() {
        match f {
            Formula::True => {}
            Formula::False => return Ok(true),
            Formula::And(v) => pending.extend(v),
            Formula::Or(v) => ors.push(v),
            Formula::Le(l) => match l.as_const() {
                Some(c) => {
                    if c > 0 {
                        return Ok(true);
                    }
                }
                None => atoms.push(l),
            },
        }
    }
    fuel.spend(1)?;
    if fm_unsat(atoms.clone(), fuel)? {
        return Ok(true);
    }
    if ors.is_empty() {
        return Ok(false);
    }
    ors.sort_by_key(|o| o.len());
    let first = ors.remove(0);
    for branch in first {
        let mut next: Vec<Formula> = ors.iter().map(|o| Formula::Or(o.clone())).collect();
        next.push(branch);
        if !unsat(next, atoms.clone(), fuel)? {
            return Ok(false);
        }
    }
    Ok(true)
}

fn gcd(a: i128, b: i128) -> i128 {
    let (mut a, mut b) = (a.abs(), b.abs());
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a
}

fn ceil_div(a: i128, b: i128) -> i128 {
    // b > 0
    let q = a / b;
    if a % b != 0 && a > 0 {
        q + 1
    } else {
        q
    }
}

/// Normalize `Σ a_i x_i + c <= 0` by the gcd of coefficients, tightening the constant.
fn normalize(l: &Lin) -> Lin {
    let g = l.terms.iter().fold(0i128, |g, (_, k)| gcd(g, *k));
    if g <= 1 {
        return l.clone();
    }
    Lin { terms: l.terms.iter().map(|(v, k)| (*v, k / g)).collect(), c: ceil_div(l.c, g) }
}

fn fm_unsat(atoms: Vec<Lin>, fuel: &mut Fuel) -> Result<bool, Stop> {
    let mut cs: Vec<Lin> = Vec::new();
    for a in atoms {
        let n = normalize(&a);
        match n.as_const() {
            Some(c) if c > 0 => return Ok(true),
            Some(_) => {}
            None => cs.push(n),
        }
    }
    cs.sort();
    cs.dedup();
    loop {
        // collect variables
        let mut counts: BTreeMap<Var, (usize, usize)> = BTreeMap::new();
        for c in &cs {
            for (v, k) in &c.terms {
                let e = counts.entry(*v).or_insert((0, 0));
                if *k > 0 {
                    e.0 += 1;
                } else {
                    e.1 += 1;
                }
            }
        }
        if counts.is_empty() {
            return Ok(false);
        }
        // pick the variable with the cheapest elimination
        let (&var, _) = counts.iter().min_by_key(|(_, (p, n))| if *p == 0 || *n == 0 { 0 } else { p * n }).unwrap();
        let mut pos = Vec::new();
        let mut neg = Vec::new();
        let mut rest = Vec::new();
        for c in cs {
            match c.terms.iter().find(|(v, _)| *v == var) {
                Some((_, k)) if *k > 0 => pos.push(c),
                Some(_) => neg.push(c),
                None => rest.push(c),
            }
        }
        for p in &pos {
            for n in &neg {
                fuel.spend(1)?;
                let a = p.terms.iter().find(|(v, _)| *v == var).unwrap().1;
                let b = -n.terms.iter().find(|(v, _)| *v == var).unwrap().1;
                let (Some(pa), Some(nb)) = (scale_checked(p, b), scale_checked(n, a)) else { return Err(Stop::GaveUp) };
                let comb = pa.add(&nb);
                let comb = normalize(&comb);
                match comb.as_const() {
                    Some(c) if c > 0 => return Ok(true),
                    Some(_) => {}
                    None => {
                        if comb.terms.iter().any(|(_, k)| k.abs() > (1i128 << 100)) || comb.c.abs() > (1i128 << 100) {
                            return Err(Stop::GaveUp);
                        }
                        rest.push(comb);
                    }
                }
            }
        }
        rest.sort();
        rest.dedup();
        if rest.len() > 4000 {
            return Err(Stop::GaveUp);
        }
        cs = rest;
    }
}

fn scale_checked(l: &Lin, k: i128) -> Option<Lin> {
    let mut terms = Vec::with_capacity(l.terms.len());
    for (v, a) in &l.terms {
        terms.push((*v, a.checked_mul(k)?));
    }
    Some(Lin { terms, c: l.c.checked_mul(k)? })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(i: u32) -> Lin {
        Lin::var(i)
    }
    fn k(c: i128) -> Lin {
        Lin::constant(c)
    }
    fn proves(facts: &[Formula], goal: &Formula) -> bool {
        prove(facts, goal, &mut Fuel(DEFAULT_SOLVER_FUEL)) == Verdict::Proved
    }

    #[test]
    fn basic_implications() {
        // i < n  ⊢  i + 1 <= n
        assert!(proves(&[lt(&v(0), &v(1))], &le(&v(0).add_const(1), &v(1))));
        // i < n, n <= 8  ⊢  i < 8
        assert!(proves(&[lt(&v(0), &v(1)), le(&v(1), &k(8))], &lt(&v(0), &k(8))));
        // but not the converse
        assert!(!proves(&[lt(&v(0), &k(8))], &lt(&v(0), &k(7))));
    }

    #[test]
    fn integer_tightening() {
        // 2x >= 1 ∧ 2x <= 1 is unsatisfiable over the integers
        let two_x = v(0).scale(2);
        assert!(inconsistent(&[ge(&two_x, &k(1)), le(&two_x, &k(1))], &mut Fuel(1000)));
        // x > 0 ⊢ x >= 1
        assert!(proves(&[gt(&v(0), &k(0))], &ge(&v(0), &k(1))));
    }

    #[test]
    fn disjunction_and_early_exit_shape() {
        // (i >= n) ∨ (i < n), i >= 0 ⊢ true-ish: from ¬(i >= n) derive i < n
        let facts = [or(vec![ge(&v(0), &v(1)), lt(&v(0), &v(1))]), not(&ge(&v(0), &v(1)))];
        assert!(proves(&facts, &lt(&v(0), &v(1))));
        // join of two branches: x == 1 or x == 2  ⊢  1 <= x <= 2
        let facts = [or(vec![eq(&v(0), &k(1)), eq(&v(0), &k(2))])];
        assert!(proves(&facts, &and(vec![ge(&v(0), &k(1)), le(&v(0), &k(2))])));
        assert!(!proves(&facts, &eq(&v(0), &k(1))));
    }

    #[test]
    fn overflow_goal_with_ranges() {
        // x: U8 (0..=255), x < 255 ⊢ x + 1 <= 255
        let facts = [ge(&v(0), &k(0)), le(&v(0), &k(255)), lt(&v(0), &k(255))];
        assert!(proves(&facts, &le(&v(0).add_const(1), &k(255))));
        // without the guard it must not prove
        let facts = [ge(&v(0), &k(0)), le(&v(0), &k(255))];
        assert!(!proves(&facts, &le(&v(0).add_const(1), &k(255))));
    }

    #[test]
    fn fuel_exhaustion() {
        let facts: Vec<Formula> = (0..30).map(|i| or(vec![le(&v(i), &k(0)), ge(&v(i), &k(5))])).collect();
        let goal = lt(&v(0), &k(-100));
        assert_eq!(prove(&facts, &goal, &mut Fuel(10)), Verdict::Exhausted);
    }

    /// Tiny deterministic generator so the property test needs no dependencies.
    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            self.0 >> 33
        }
        fn range(&mut self, lo: i128, hi: i128) -> i128 {
            lo + (self.next() as i128) % (hi - lo + 1)
        }
    }

    fn rand_atom(r: &mut Lcg) -> Formula {
        let mut l = k(r.range(-4, 4));
        for var in 0..3 {
            if r.range(0, 2) != 0 {
                l = l.add(&v(var).scale(r.range(-3, 3)));
            }
        }
        Formula::Le(l).simplify()
    }

    fn rand_formula(r: &mut Lcg, depth: u32) -> Formula {
        if depth == 0 || r.range(0, 3) == 0 {
            return rand_atom(r);
        }
        let n = r.range(2, 3) as usize;
        let parts: Vec<Formula> = (0..n).map(|_| rand_formula(r, depth - 1)).collect();
        if r.range(0, 1) == 0 {
            and(parts)
        } else {
            or(parts)
        }
    }

    /// Soundness: whenever the solver proves `facts ⇒ goal`, no assignment in a
    /// small box falsifies it.
    #[test]
    fn proved_implies_valid_on_a_box() {
        let mut r = Lcg(0xC0FFEE);
        let mut proved = 0;
        for _ in 0..600 {
            let facts: Vec<Formula> = (0..r.range(1, 3)).map(|_| rand_formula(&mut r, 2)).collect();
            let goal = rand_formula(&mut r, 2);
            let mut with_box = facts.clone();
            for var in 0..3 {
                with_box.push(ge(&v(var), &k(-5)));
                with_box.push(le(&v(var), &k(5)));
            }
            let verdict = prove(&with_box, &goal, &mut Fuel(50_000));
            if verdict == Verdict::Proved {
                proved += 1;
                for a in -5..=5i128 {
                    for b in -5..=5i128 {
                        for c in -5..=5i128 {
                            let asg = |x: Var| [a, b, c][x as usize];
                            if facts.iter().all(|f| f.eval(&asg)) {
                                assert!(goal.eval(&asg), "unsound: facts={facts:?} goal={goal:?} at {a},{b},{c}");
                            }
                        }
                    }
                }
            }
        }
        assert!(proved > 30, "generator too weak: only {proved} proofs");
    }

    /// Completeness on the box for single-variable problems: the solver should
    /// prove every valid single-variable bound implication.
    #[test]
    fn single_variable_bounds_are_complete() {
        for lo in -4..=4i128 {
            for hi in lo..=4 {
                for bound in -5..=5i128 {
                    let facts = [ge(&v(0), &k(lo)), le(&v(0), &k(hi))];
                    let goal = le(&v(0), &k(bound));
                    let valid = hi <= bound;
                    assert_eq!(proves(&facts, &goal), valid, "lo={lo} hi={hi} bound={bound}");
                }
            }
        }
    }
}
