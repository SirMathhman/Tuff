//! Locals, versions, symbolic terms, facts, and obligations.

use crate::checker::*;
use crate::ctx::Key;
use crate::tir::*;
use crate::ty::*;
use std::collections::HashSet;
use tuff_diag::Span;
use tuff_solver as sv;
use tuff_solver::{Formula, Lin, Verdict};

impl<'l> Checker<'l> {
    // ---- locals ----

    pub fn declare_local(&mut self, name: &str, ty: Ty, mutable: bool, binder: Span, is_binding: bool) -> LocalId {
        let id = self.new_local_id();
        let depth = self.fx.scopes.len();
        let sig_param = self.fx.sig_mode;
        self.fx.locals.insert(id, LocalInfo { id, name: name.to_string(), ty: ty.clone(), mutable, binder, sig_param, depth, is_param: false, is_binding });
        self.fx.scopes.last_mut().unwrap().insert(name.to_string(), id);
        self.fx.env.ver.insert(id, 0);
        self.fx.env.inited.insert(id);
        self.ctx.local_names.insert(id, name.to_string());
        if self.is_linear(&ty) && !self.fx.sig_mode {
            if let Some(s) = self.fx.linear_scopes.last_mut() {
                s.push(id);
            }
        }
        id
    }

    pub fn local_info(&self, id: LocalId) -> LocalInfo {
        self.fx.locals.get(&id).cloned().expect("unknown local")
    }

    pub fn cur_ver(&self, id: LocalId) -> u32 {
        self.fx.env.ver.get(&id).copied().unwrap_or(0)
    }

    pub fn bump(&mut self, id: LocalId) -> u32 {
        let v = self.cur_ver(id) + 1;
        self.fx.env.ver.insert(id, v);
        v
    }

    pub fn local_key(&self, id: LocalId) -> Key {
        match self.fx.locals.get(&id) {
            Some(li) if li.sig_param => Key::Param(li.name.clone()),
            _ => Key::Local(id, self.cur_ver(id)),
        }
    }

    /// The solver term of a scalar local at its current version.
    pub fn local_term(&mut self, id: LocalId) -> Option<Lin> {
        let ty = self.fx.locals.get(&id)?.ty.clone();
        let range = ty.range()?;
        let k = self.local_key(id);
        Some(self.ctx.lin(k, Some(range)))
    }

    pub fn mark_init(&mut self, id: LocalId) {
        self.fx.env.inited.insert(id);
    }

    // ---- facts ----

    /// The constant a variable is known to equal (from equality facts, following chains).
    pub fn const_of_var(&self, v: u32) -> Option<i128> {
        self.const_of_var_depth(v, 0)
    }

    fn const_of_var_depth(&self, v: u32, depth: u32) -> Option<i128> {
        if depth > 4 {
            return None;
        }
        for f in &self.fx.env.facts {
            let Formula::And(parts) = f else { continue };
            let [Formula::Le(a), Formula::Le(b)] = parts.as_slice() else { continue };
            // an equality is a pair of opposite inequalities
            if a.neg().terms != b.terms || a.c != -b.c {
                continue;
            }
            let Some((_, coef)) = a.terms.iter().find(|(x, _)| *x == v) else { continue };
            if coef.abs() != 1 {
                continue;
            }
            // coef*v + rest == 0  =>  v = -rest/coef
            let mut acc: i128 = a.c;
            let mut ok = true;
            for (x, k) in &a.terms {
                if *x == v {
                    continue;
                }
                match self.const_of_var_depth(*x, depth + 1) {
                    Some(c) => acc += c * k,
                    None => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                return Some(-acc / coef);
            }
        }
        None
    }

    /// Replace variables known to be constants by those constants.
    pub fn fold_lin(&self, l: &Lin) -> Lin {
        let mut acc = Lin::constant(l.c);
        for (v, k) in &l.terms {
            match self.const_of_var(*v) {
                Some(c) => acc = acc.add_const(c * k),
                None => acc = acc.add(&Lin { terms: vec![(*v, *k)], c: 0 }),
            }
        }
        acc
    }

    pub fn add_fact(&mut self, f: Formula) {
        if f != Formula::True {
            self.fx.env.facts.push(f);
        }
    }

    pub fn type_facts(&mut self, ty: &Ty, term: &Lin) -> Vec<Formula> {
        let mut out = Vec::new();
        let mut t = ty;
        while let Ty::Refined(b, f) = t {
            let g = self.ctx.at_value(f, term);
            out.push(g);
            t = b;
        }
        out
    }

    pub fn add_type_facts(&mut self, ty: &Ty, term: &Lin) {
        for f in self.type_facts(ty, term) {
            self.add_fact(f);
        }
    }

    pub fn fresh_for(&mut self, ty: &Ty) -> Lin {
        let r = ty.range();
        self.ctx.fresh(r)
    }

    /// A Boolean value as a 0/1 term, introducing a fresh variable when it only has a formula.
    pub fn bool_term(&mut self, te: &TExpr) -> Lin {
        if let Some(t) = &te.term {
            return t.clone();
        }
        let b = self.ctx.fresh(Some((0, 1)));
        if let Some(f) = &te.form {
            let one = sv::eq(&b, &Lin::constant(1));
            let zero = sv::eq(&b, &Lin::constant(0));
            let both = sv::or(vec![sv::and(vec![one, f.clone()]), sv::and(vec![zero, sv::not(f)])]);
            self.add_fact(both);
        }
        b
    }

    // ---- keys ----

    pub fn field_name(&self, ty: &Ty, idx: usize) -> String {
        match ty.base() {
            Ty::Adt(i, _) => match &self.out.adts[*i].kind {
                TAdtKind::Struct { fields, .. } => fields.get(idx).map(|f| f.0.clone()).unwrap_or_default(),
                _ => idx.to_string(),
            },
            _ => idx.to_string(),
        }
    }

    pub fn place_key(&self, te: &TExpr) -> Option<Key> {
        match &te.kind {
            TKind::Local(id) => Some(self.local_key(*id)),
            TKind::Global(g) => {
                let gi = self.globals.iter().position(|d| d.tglobal == *g)?;
                if self.globals[gi].mutable {
                    None
                } else {
                    Some(Key::Global(gi))
                }
            }
            TKind::Field(b, i) => {
                let k = self.place_key(b)?;
                Some(Key::Field(Box::new(k), self.field_name(&b.ty, *i)))
            }
            TKind::Deref(b) => match b.ty.base() {
                Ty::Ptr { mutable: false, .. } => self.place_key(b).map(|k| Key::Deref(Box::new(k))),
                _ => None,
            },
            TKind::UnionGet { value, .. } => self.place_key(value),
            TKind::Wrap(b) => self.place_key(b),
            _ => None,
        }
    }

    /// Key used as a call argument: the place if there is one, else the scalar term.
    pub fn arg_key(&self, te: &TExpr) -> Option<Key> {
        if let Some(k) = self.place_key(te) {
            return Some(k);
        }
        te.term.as_ref().map(|t| match t.as_var() {
            Some(v) => self.ctx.key_of(v).clone(),
            None => Key::Term(t.clone()),
        })
    }

    pub fn tag_term(&mut self, te: &TExpr, nmembers: usize) -> Option<Lin> {
        let k = self.place_key(te)?;
        Some(self.ctx.lin(Key::Call("#tag".into(), vec![k]), Some((0, nmembers as i128 - 1))))
    }

    // ---- obligations ----

    pub fn waived(&self) -> bool {
        self.fx.no_obligations || self.fx.unsafe_depth > 0 || self.fx.env.dead
    }

    pub fn describe_facts(&self, goal: &Formula) -> String {
        let mut gv = Vec::new();
        goal.vars(&mut gv);
        let gs: HashSet<u32> = gv.into_iter().collect();
        let mut out = Vec::new();
        for f in &self.fx.env.facts {
            let mut fv = Vec::new();
            f.vars(&mut fv);
            if fv.iter().any(|v| gs.contains(v)) {
                let s = self.ctx.render(f);
                if !out.contains(&s) {
                    out.push(s);
                }
            }
            if out.len() >= 4 {
                break;
            }
        }
        if out.is_empty() {
            "(none)".to_string()
        } else {
            format!("({})", out.join(", "))
        }
    }

    pub fn prove_now(&mut self, goal: &Formula) -> Verdict {
        let facts = self.fx.env.facts.clone();
        self.ctx.prove(&facts, goal)
    }

    pub fn holds(&mut self, goal: &Formula) -> bool {
        self.prove_now(goal) == Verdict::Proved
    }

    /// Prove `goal`; on failure report `code`. Returns true when the obligation holds
    /// (or is waived in unsafe / type-building contexts).
    pub fn oblige(&mut self, goal: Formula, span: Span, code: &'static str, args: Vec<(&str, String)>) -> bool {
        if self.waived() {
            return true;
        }
        match self.prove_now(&goal) {
            Verdict::Proved => true,
            Verdict::Unproved => {
                let mut a: Vec<(&str, String)> = args;
                if code == "R0001" && !a.iter().any(|(k, _)| *k == "facts") {
                    let f = self.describe_facts(&goal);
                    a.push(("facts", f));
                }
                self.err(code, span, &a);
                false
            }
            Verdict::Exhausted => {
                let limit = self.cfg.solver_fuel.to_string();
                self.err("R0008", span, &[("budget", "solver".into()), ("subject", "this obligation".into()), ("limit", limit)]);
                false
            }
        }
    }

    // ---- scopes ----

    pub fn push_scope(&mut self) {
        self.fx.scopes.push(Default::default());
        self.fx.linear_scopes.push(Vec::new());
    }

    /// Pop a scope, reporting linear values that were never consumed.
    pub fn pop_scope(&mut self) {
        let lin = self.fx.linear_scopes.pop().unwrap_or_default();
        if !self.fx.env.dead && !self.fx.sig_mode {
            for id in lin {
                self.check_consumed(id);
            }
        }
        self.fx.scopes.pop();
    }

    /// A union-typed local whose facts rule out every linear member holds nothing that must be consumed.
    pub fn nonlinear_in_env(&mut self, env: &Env, id: LocalId) -> bool {
        let Some(li) = self.fx.locals.get(&id).cloned() else { return false };
        let Ty::Union(ms) = li.ty.base().clone() else { return false };
        let ver = env.ver.get(&id).copied().unwrap_or(0);
        let key = Key::Local(id, ver);
        let tag = self.ctx.lin(Key::Call("#tag".into(), vec![key]), Some((0, ms.len() as i128 - 1)));
        for (i, m) in ms.iter().enumerate() {
            if self.is_linear(m) {
                let goal = sv::ne(&tag, &Lin::constant(i as i128));
                if self.ctx.prove(&env.facts, &goal) != Verdict::Proved {
                    return false;
                }
            }
        }
        true
    }

    pub fn check_consumed(&mut self, id: LocalId) {
        let li = self.local_info(id);
        if self.fx.env.moved.contains_key(&id) || !self.fx.env.inited.contains(&id) {
            return;
        }
        let env = self.fx.env.clone();
        if self.nonlinear_in_env(&env, id) {
            return;
        }
        let consumer = self.linear_consumer(&li.ty);
        let ty = self.show_ty(&li.ty);
        self.err("O0002", li.binder, &[("name", li.name.clone()), ("type", ty), ("consumer", consumer)]);
    }

    /// Linear locals still live in scopes at or above `depth` (for return/break/continue).
    pub fn check_linear_from(&mut self, from_scope: usize) {
        if self.fx.sig_mode {
            return;
        }
        let ids: Vec<LocalId> = self.fx.linear_scopes.iter().skip(from_scope).flat_map(|s| s.iter().copied()).collect();
        for id in ids {
            self.check_consumed(id);
        }
    }
}
