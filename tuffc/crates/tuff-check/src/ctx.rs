//! Glue between the checker and the solver: interned symbolic keys, variable
//! ranges, key substitution, and range-aware proving.

use std::collections::{HashMap, HashSet};
use tuff_solver::{self as sv, Formula, Fuel, Lin, Var, Verdict};

/// Structured symbolic names. Equal keys are the same solver variable, which
/// gives congruence for pure calls and fields (spec SOL-1).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Key {
    Local(u32, u32),
    Param(String),
    Value,
    Global(usize),
    Call(String, Vec<Key>),
    Field(Box<Key>, String),
    Deref(Box<Key>),
    Len(Box<Key>),
    Term(Lin),
    Fresh(u32),
}

#[derive(Clone)]
pub struct Bind {
    pub key: Option<Key>,
    pub lin: Option<Lin>,
}

pub struct Ctx {
    keys: Vec<Key>,
    map: HashMap<Key, Var>,
    ranges: Vec<Option<(i128, i128)>>,
    fresh_n: u32,
    pub local_names: HashMap<u32, String>,
    pub global_names: HashMap<usize, String>,
    pub solver_fuel: u64,
    pub exhausted: bool,
}

impl Ctx {
    pub fn new(solver_fuel: u64) -> Ctx {
        let mut c = Ctx {
            keys: Vec::new(),
            map: HashMap::new(),
            ranges: Vec::new(),
            fresh_n: 0,
            local_names: HashMap::new(),
            global_names: HashMap::new(),
            solver_fuel,
            exhausted: false,
        };
        c.var(Key::Value, None);
        c
    }

    pub fn var(&mut self, k: Key, range: Option<(i128, i128)>) -> Var {
        if let Some(v) = self.map.get(&k) {
            if self.ranges[*v as usize].is_none() {
                self.ranges[*v as usize] = range;
            }
            return *v;
        }
        let v = self.keys.len() as Var;
        self.keys.push(k.clone());
        self.map.insert(k, v);
        self.ranges.push(range);
        v
    }

    pub fn lin(&mut self, k: Key, range: Option<(i128, i128)>) -> Lin {
        Lin::var(self.var(k, range))
    }

    pub fn fresh(&mut self, range: Option<(i128, i128)>) -> Lin {
        self.fresh_n += 1;
        let n = self.fresh_n;
        self.lin(Key::Fresh(n), range)
    }

    pub fn value_var(&mut self) -> Var {
        self.var(Key::Value, None)
    }

    pub fn range_of(&self, v: Var) -> Option<(i128, i128)> {
        self.ranges[v as usize]
    }

    pub fn key_of(&self, v: Var) -> &Key {
        &self.keys[v as usize]
    }

    pub fn name_key(&self, k: &Key) -> String {
        match k {
            Key::Local(id, _) => self.local_names.get(id).cloned().unwrap_or_else(|| format!("_{id}")),
            Key::Param(n) => n.clone(),
            Key::Value => "this".into(),
            Key::Global(g) => self.global_names.get(g).cloned().unwrap_or_else(|| format!("global{g}")),
            Key::Call(f, args) => format!("{}({})", f, args.iter().map(|a| self.name_key(a)).collect::<Vec<_>>().join(", ")),
            Key::Field(b, f) => format!("{}.{}", self.name_key(b), f),
            Key::Deref(b) => format!("*{}", self.name_key(b)),
            Key::Len(b) => format!("{}.length", self.name_key(b)),
            Key::Term(l) => l.render(&|v| self.name_var(v)),
            Key::Fresh(_) => "_".into(),
        }
    }

    pub fn name_var(&self, v: Var) -> String {
        self.name_key(&self.keys[v as usize])
    }

    pub fn render(&self, f: &Formula) -> String {
        f.render(&|v| self.name_var(v))
    }

    pub fn render_lin(&self, l: &Lin) -> String {
        l.render(&|v| self.name_var(v))
    }

    /// Rewrite a key, replacing `Param`/`Value` leaves according to `binds`.
    fn rewrite_key(&mut self, k: &Key, binds: &HashMap<String, Bind>, value: Option<&Lin>) -> Option<Lin> {
        // returns Some(lin) for the whole key if it is a bare substituted leaf
        match k {
            Key::Param(n) => match binds.get(n) {
                Some(b) => {
                    if let Some(l) = &b.lin {
                        Some(l.clone())
                    } else {
                        b.key.clone().map(|bk| self.lin(bk, None))
                    }
                }
                None => None,
            },
            Key::Value => value.cloned(),
            _ => None,
        }
    }

    fn rewrite_to_key(&mut self, k: &Key, binds: &HashMap<String, Bind>, value: Option<&Lin>) -> Key {
        match k {
            Key::Param(n) => match binds.get(n) {
                Some(b) => {
                    if let Some(bk) = &b.key {
                        bk.clone()
                    } else if let Some(l) = &b.lin {
                        Key::Term(l.clone())
                    } else {
                        k.clone()
                    }
                }
                None => k.clone(),
            },
            Key::Value => match value {
                Some(l) => match l.as_var() {
                    Some(v) => self.keys[v as usize].clone(),
                    None => Key::Term(l.clone()),
                },
                None => k.clone(),
            },
            Key::Call(f, args) => Key::Call(f.clone(), args.iter().map(|a| self.rewrite_to_key(a, binds, value)).collect()),
            Key::Field(b, f) => Key::Field(Box::new(self.rewrite_to_key(b, binds, value)), f.clone()),
            Key::Deref(b) => Key::Deref(Box::new(self.rewrite_to_key(b, binds, value))),
            Key::Len(b) => Key::Len(Box::new(self.rewrite_to_key(b, binds, value))),
            _ => k.clone(),
        }
    }

    pub fn subst_lin(&mut self, l: &Lin, binds: &HashMap<String, Bind>, value: Option<&Lin>) -> Lin {
        let mut acc = Lin::constant(l.c);
        for (v, k) in &l.terms {
            let key = self.keys[*v as usize].clone();
            let rep = if let Some(r) = self.rewrite_key(&key, binds, value) {
                r
            } else {
                let nk = self.rewrite_to_key(&key, binds, value);
                if nk == key {
                    Lin::var(*v)
                } else {
                    let range = self.ranges[*v as usize];
                    self.lin(nk, range)
                }
            };
            acc = acc.add(&rep.scale(*k));
        }
        acc
    }

    pub fn subst(&mut self, f: &Formula, binds: &HashMap<String, Bind>, value: Option<&Lin>) -> Formula {
        // Formula::map takes FnMut(Var)->Lin; do it by hand to allow &mut self.
        match f {
            Formula::True => Formula::True,
            Formula::False => Formula::False,
            Formula::Le(l) => Formula::Le(self.subst_lin(l, binds, value)).simplify(),
            Formula::And(v) => sv::and(v.iter().map(|x| self.subst(x, binds, value)).collect()),
            Formula::Or(v) => sv::or(v.iter().map(|x| self.subst(x, binds, value)).collect()),
        }
    }

    /// Instantiate a refinement predicate at a value.
    pub fn at_value(&mut self, pred: &Formula, value: &Lin) -> Formula {
        let none = HashMap::new();
        self.subst(pred, &none, Some(value))
    }

    /// Prove `facts ⇒ goal`, adding variable range facts and restricting to
    /// the facts connected to the goal (cone of influence).
    pub fn prove(&mut self, facts: &[Formula], goal: &Formula) -> Verdict {
        let mut gv = Vec::new();
        goal.vars(&mut gv);
        let mut relevant: HashSet<Var> = gv.iter().copied().collect();
        let fvars: Vec<HashSet<Var>> = facts
            .iter()
            .map(|f| {
                let mut v = Vec::new();
                f.vars(&mut v);
                v.into_iter().collect()
            })
            .collect();
        let mut taken = vec![false; facts.len()];
        loop {
            let mut changed = false;
            for (i, vs) in fvars.iter().enumerate() {
                if !taken[i] && vs.iter().any(|v| relevant.contains(v)) {
                    taken[i] = true;
                    for v in vs {
                        if relevant.insert(*v) {
                            changed = true;
                        }
                    }
                    changed = true;
                }
            }
            if !changed {
                break;
            }
        }
        let mut sel: Vec<Formula> = facts.iter().enumerate().filter(|(i, _)| taken[*i]).map(|(_, f)| f.clone()).collect();
        let mut vs: Vec<Var> = relevant.into_iter().collect();
        vs.sort();
        for v in vs {
            if let Some((lo, hi)) = self.ranges[v as usize] {
                sel.push(sv::ge(&Lin::var(v), &Lin::constant(lo)));
                sel.push(sv::le(&Lin::var(v), &Lin::constant(hi)));
            }
        }
        let mut fuel = Fuel(self.solver_fuel);
        let verdict = sv::prove(&sel, goal, &mut fuel);
        if verdict == Verdict::Exhausted {
            self.exhausted = true;
        }
        verdict
    }

    /// Is the set of facts (with ranges) contradictory? Used to detect dead code.
    pub fn inconsistent(&mut self, facts: &[Formula]) -> bool {
        let mut sel: Vec<Formula> = facts.to_vec();
        let mut vs = Vec::new();
        for f in facts {
            f.vars(&mut vs);
        }
        vs.sort();
        vs.dedup();
        for v in vs {
            if let Some((lo, hi)) = self.ranges[v as usize] {
                sel.push(sv::ge(&Lin::var(v), &Lin::constant(lo)));
                sel.push(sv::le(&Lin::var(v), &Lin::constant(hi)));
            }
        }
        let mut fuel = Fuel(self.solver_fuel);
        sv::inconsistent(&sel, &mut fuel)
    }
}
