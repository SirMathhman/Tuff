//! Calls: signatures, generic inference, instances, methods, purity.

use crate::checker::*;
use crate::ctx::{Bind, Key};
use crate::tir::*;
use crate::ty::*;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use tuff_diag::Span;
use tuff_solver as sv;
use tuff_solver::{Formula, Lin};
use tuff_syntax::ast::*;

#[derive(Clone)]
pub enum GKind {
    Type(Vec<Expr>),
    Value(Expr),
    Origin,
}

impl<'l> Checker<'l> {
    // ---- generic parameter kinds ----

    pub fn gparam_kind(&mut self, gp: &GParam) -> GKind {
        let Some(b) = &gp.bound else { return GKind::Type(Vec::new()) };
        if let ExprKind::Path(p) = &b.kind {
            if p.len() == 1 {
                match p[0].as_str() {
                    "Type" => return GKind::Type(Vec::new()),
                    "Origin" => return GKind::Origin,
                    _ => {}
                }
            }
        }
        if self.is_trait_bound(b) {
            let mut bounds = Vec::new();
            Self::split_bounds(b, &mut bounds);
            return GKind::Type(bounds);
        }
        GKind::Value(b.clone())
    }

    fn split_bounds(e: &Expr, out: &mut Vec<Expr>) {
        match &e.kind {
            ExprKind::Binary(BinOp::BitAnd, a, b) => {
                Self::split_bounds(a, out);
                Self::split_bounds(b, out);
            }
            _ => out.push(e.clone()),
        }
    }

    fn is_trait_bound(&mut self, e: &Expr) -> bool {
        match &e.kind {
            ExprKind::Binary(BinOp::BitAnd, a, b) => self.is_trait_bound(a) || self.is_trait_bound(b),
            ExprKind::Path(p) => self.is_trait_name(&p[0]),
            ExprKind::GArgs(b, _) => self.is_trait_bound(b),
            ExprKind::Lambda { .. } => true,
            _ => false,
        }
    }

    pub fn is_trait_name(&mut self, n: &str) -> bool {
        matches!(self.lookup_item(n), Some(Item::Trait(_))) || crate::traits::is_lang_trait(n)
    }

    // ---- signatures ----

    fn gbind_key(&self, binds: &[(String, GBind)]) -> String {
        binds
            .iter()
            .map(|(n, b)| match b {
                GBind::Ty(t) => format!("{n}={}", self.ty_key(t)),
                GBind::Val(_, l) => match l.as_const() {
                    Some(c) => format!("{n}={c}"),
                    None => format!("{n}=?"),
                },
                GBind::Origin(_) => format!("{n}=origin"),
            })
            .collect::<Vec<_>>()
            .join(";")
    }

    pub fn sig_of(&mut self, fid: usize, binds: &[(String, GBind)]) -> Rc<Sig> {
        let key = (fid, self.gbind_key(binds));
        if let Some(s) = self.fn_sigs.get(&key) {
            return s.clone();
        }
        let s = Rc::new(self.compute_sig(fid, binds, None));
        self.fn_sigs.insert(key, s.clone());
        s
    }

    pub fn compute_sig(&mut self, fid: usize, binds: &[(String, GBind)], this_ty: Option<Ty>) -> Sig {
        let decl = self.fns[fid].decl.clone();
        let module = self.fns[fid].module;
        let mut fx = Fx::new(module);
        fx.sig_mode = true;
        fx.no_obligations = true;
        fx.this_ty = this_ty;
        for (n, b) in binds {
            fx.generics.insert(n.clone(), b.clone());
        }
        let saved = std::mem::replace(&mut self.fx, fx);
        let mut params = Vec::new();
        for p in &decl.params {
            let ty = self.eval_ty(&p.ty);
            if !decl.mods.is_extern {
                self.require_sized(&ty, p.ty.span);
            }
            self.declare_local(&p.name, ty.clone(), false, p.span, false);
            params.push((p.name.clone(), ty));
        }
        let ret = self.eval_ty(&decl.ret);
        self.require_sized(&ret, decl.ret.span);
        if self.has_inferred_origin(&ret) {
            let ts = self.show_ty(&ret);
            let pointee = ts.trim_start_matches('*').trim_start_matches("mut ").to_string();
            self.err("O0008", decl.ret.span, &[("type", ts), ("pointee", pointee)]);
        }
        self.fx = saved;
        Sig { params, ret }
    }

    /// Generic bindings with fresh inference variables; returns (kinds, bindings, infer slots).
    fn infer_binds(&mut self, fid: usize, explicit: Option<Vec<GBind>>) -> Option<(Vec<(String, GKind)>, Vec<(String, GBind)>, usize)> {
        let decl = self.fns[fid].decl.clone();
        let module = self.fns[fid].module;
        let mut kinds = Vec::new();
        let mut binds: Vec<(String, GBind)> = Vec::new();
        let mut n = 0usize;
        let saved = std::mem::replace(&mut self.fx, {
            let mut f = Fx::new(module);
            f.no_obligations = true;
            f
        });
        for (i, gp) in decl.gparams.iter().enumerate() {
            let k = self.gparam_kind(gp);
            let b = match (&k, explicit.as_ref().and_then(|e| e.get(i))) {
                (_, Some(b)) => b.clone(),
                (GKind::Type(_), None) => {
                    n += 1;
                    GBind::Ty(Ty::Infer((n - 1) as u32))
                }
                (GKind::Value(te), None) => {
                    let ty = self.eval_ty(te);
                    let l = self.ctx.lin(Key::Param(gp.name.clone()), ty.range());
                    GBind::Val(ty, l)
                }
                (GKind::Origin, None) => GBind::Origin(Origin::Inferred),
            };
            self.fx.generics.insert(gp.name.clone(), b.clone());
            binds.push((gp.name.clone(), b));
            kinds.push((gp.name.clone(), k));
        }
        self.fx = saved;
        Some((kinds, binds, n))
    }

    pub fn unify(&mut self, pat: &Ty, act: &Ty, infer: &mut Vec<Option<Ty>>) -> bool {
        match pat {
            Ty::Infer(k) => {
                let k = *k as usize;
                if infer.len() <= k {
                    infer.resize(k + 1, None);
                }
                match infer[k].clone() {
                    Some(t) => self.ty_eq_base(&t, act),
                    None => {
                        let stripped = match act {
                            Ty::Refined(b, _) => (**b).clone(),
                            t => t.clone(),
                        };
                        infer[k] = Some(stripped);
                        true
                    }
                }
            }
            Ty::Refined(b, _) => self.unify(b, act, infer),
            Ty::Adt(i, a1) => match act.base() {
                Ty::Adt(j, a2) if self.adt_info[*i].def == self.adt_info[*j].def && a1.len() == a2.len() => {
                    let (a1, a2) = (a1.clone(), a2.clone());
                    a1.iter().zip(a2.iter()).all(|(p, q)| self.unify(p, q, infer))
                }
                _ => false,
            },
            Ty::Ptr { inner: i1, .. } => match act.base() {
                Ty::Ptr { inner: i2, .. } => {
                    let i2 = i2.clone();
                    // an array pointer unifies with a slice pattern
                    if let (Ty::Slice(e1), Ty::Array(e2, _)) = (i1.base(), i2.base()) {
                        return self.unify(&e1.clone(), &e2.clone(), infer);
                    }
                    self.unify(i1, &i2, infer)
                }
                _ => false,
            },
            Ty::Array(e1, _) => match act.base() {
                Ty::Array(e2, _) => {
                    let e2 = e2.clone();
                    self.unify(e1, &e2, infer)
                }
                _ => false,
            },
            Ty::Slice(e1) => match act.base() {
                Ty::Slice(e2) => {
                    let e2 = e2.clone();
                    self.unify(e1, &e2, infer)
                }
                _ => false,
            },
            Ty::Tuple(a) => match act.base() {
                Ty::Tuple(b) if a.len() == b.len() => {
                    let b = b.clone();
                    a.iter().zip(b.iter()).all(|(p, q)| self.unify(p, q, infer))
                }
                _ => false,
            },
            Ty::FnPtr(p1, r1) | Ty::Callable(p1, r1) => match act.base() {
                Ty::FnPtr(p2, r2) | Ty::Callable(p2, r2) if p1.len() == p2.len() => {
                    let (p2, r2) = (p2.clone(), r2.clone());
                    p1.iter().zip(p2.iter()).all(|(p, q)| self.unify(p, q, infer)) && self.unify(r1, &r2, infer)
                }
                _ => false,
            },
            Ty::Union(ms) => {
                if let Ty::Union(os) = act.base() {
                    let os = os.clone();
                    return ms.iter().all(|m| os.iter().any(|o| self.unify(m, o, infer))) || self.ty_eq_base(pat, act);
                }
                ms.clone().iter().any(|m| {
                    let mut trial = infer.clone();
                    if self.unify(m, act, &mut trial) {
                        *infer = trial;
                        true
                    } else {
                        false
                    }
                })
            }
            _ => self.ty_eq_base(pat, act),
        }
    }

    pub fn resolve_infer(&self, t: &Ty, infer: &[Option<Ty>]) -> Ty {
        match t {
            Ty::Infer(k) => infer.get(*k as usize).cloned().flatten().unwrap_or(Ty::Infer(*k)),
            Ty::Adt(i, args) => Ty::Adt(*i, args.iter().map(|a| self.resolve_infer(a, infer)).collect()),
            Ty::Ptr { mutable, origin, inner } => Ty::Ptr { mutable: *mutable, origin: origin.clone(), inner: Box::new(self.resolve_infer(inner, infer)) },
            Ty::Array(e, l) => Ty::Array(Box::new(self.resolve_infer(e, infer)), l.clone()),
            Ty::Slice(e) => Ty::Slice(Box::new(self.resolve_infer(e, infer))),
            Ty::Tuple(v) => Ty::Tuple(v.iter().map(|a| self.resolve_infer(a, infer)).collect()),
            Ty::Union(v) => Ty::Union(v.iter().map(|a| self.resolve_infer(a, infer)).collect()),
            Ty::Refined(b, f) => Ty::Refined(Box::new(self.resolve_infer(b, infer)), f.clone()),
            other => other.clone(),
        }
    }

    /// Solve `E == target` for a value generic whose placeholder is `Key::Param(name)`.
    fn solve_shape(&mut self, pat: &Ty, arg_term: &Lin, binds: &mut [(String, GBind)]) {
        let Ty::Refined(_, f) = pat else { return };
        // decode `v == E` as And[Le(v - E), Le(E - v)]
        let Formula::And(parts) = &**f else { return };
        let Some(Formula::Le(l1)) = parts.first() else { return };
        let v = self.ctx.value_var();
        let coef = l1.terms.iter().find(|(x, _)| *x == v).map(|(_, k)| *k).unwrap_or(0);
        if coef != 1 {
            return;
        }
        let rest = Lin { terms: l1.terms.iter().filter(|(x, _)| *x != v).cloned().collect(), c: l1.c };
        let e = rest.neg();
        self.solve_lin(&e, arg_term, binds);
    }

    /// Solve `E == target` for a value generic whose placeholder appears alone in E.
    fn solve_lin(&mut self, e: &Lin, arg_term: &Lin, binds: &mut [(String, GBind)]) {
        // find the unresolved value generics in E
        let params: Vec<(usize, String, Option<Ty>)> = binds
            .iter()
            .enumerate()
            .filter_map(|(i, (n, b))| match b {
                GBind::Val(t, l) if l.as_const().is_none() => Some((i, n.clone(), Some(t.clone()))),
                _ => None,
            })
            .collect();
        for (i, name, ty) in params {
            let var = self.ctx.var(Key::Param(name.clone()), None);
            let Some(c) = e.terms.iter().find(|(x, _)| *x == var).map(|(_, k)| *k) else { continue };
            if e.terms.len() != 1 || c == 0 {
                continue;
            }
            let diff = arg_term.sub(&Lin::constant(e.c));
            let divisible = diff.c % c == 0 && diff.terms.iter().all(|(_, k)| k % c == 0);
            if !divisible {
                continue;
            }
            let sol = Lin { terms: diff.terms.iter().map(|(x, k)| (*x, k / c)).collect(), c: diff.c / c };
            binds[i].1 = GBind::Val(ty.unwrap_or(Ty::usize()), sol);
        }
    }

    /// Solve value generics from array lengths: `[T; L]` against `[T; 3]`.
    pub fn solve_len(&mut self, pat: &Ty, act: &Ty, binds: &mut [(String, GBind)]) {
        match (pat.base(), act.base()) {
            (Ty::Array(e1, l1), Ty::Array(e2, l2)) => {
                if let Len::Term(lin) = l1 {
                    let target = match l2 {
                        Len::Const(n) => Lin::constant(*n as i128),
                        Len::Term(t) => t.clone(),
                    };
                    let lin = lin.clone();
                    self.solve_lin(&lin, &target, binds);
                }
                self.solve_len(&e1.clone(), &e2.clone(), binds);
            }
            (Ty::Ptr { inner: a, .. }, Ty::Ptr { inner: b, .. }) => self.solve_len(&a.clone(), &b.clone(), binds),
            (Ty::Slice(a), Ty::Slice(b)) => self.solve_len(&a.clone(), &b.clone(), binds),
            (Ty::Tuple(a), Ty::Tuple(b)) if a.len() == b.len() => {
                for (x, y) in a.clone().iter().zip(b.clone().iter()) {
                    self.solve_len(x, y, binds);
                }
            }
            _ => {}
        }
    }

    // ---- instances ----

    pub fn concrete_binds(&self, binds: &[(String, GBind)]) -> Vec<(String, GBind)> {
        binds.to_vec()
    }

    pub fn instance(&mut self, fid: usize, binds: &[(String, GBind)], span: Span) -> usize {
        let key = {
            // instances are keyed by types and constant values only
            let parts: Vec<String> = binds
                .iter()
                .map(|(n, b)| match b {
                    GBind::Ty(t) => format!("{n}={}", self.ty_key(t)),
                    GBind::Val(_, l) => match l.as_const() {
                        Some(c) => format!("{n}={c}"),
                        None => format!("{n}=?"),
                    },
                    GBind::Origin(_) => String::new(),
                })
                .collect();
            parts.join(";")
        };
        if let Some(&i) = self.fns[fid].insts.get(&key) {
            return i;
        }
        // type arguments that keep growing mean an infinite instantiation (T0006)
        let too_big = binds.iter().any(|(_, b)| matches!(b, GBind::Ty(t) if ty_nodes(t, 400) > 300));
        if too_big {
            let n = self.fns[fid].decl.name.clone();
            self.err("T0006", span, &[("fn", n)]);
            let idx = self.out.fns.len();
            let name = format!("f{}_{}", idx, self.fns[fid].decl.name);
            self.out.fns.push(TFn { name, params: Vec::new(), ret: Ty::Void, body: None, extern_sym: None });
            return idx;
        }
        let idx = self.out.fns.len();
        let name = format!("f{}_{}", idx, self.fns[fid].name);
        let decl = self.fns[fid].decl.clone();
        let module = self.fns[fid].module;
        let is_extern = decl.mods.is_extern;
        let extern_sym = if is_extern {
            Some(self.modules[module].extern_syms.get(&decl.name).map(|_| decl.name.clone()).unwrap_or_else(|| decl.name.clone()))
        } else {
            None
        };
        if is_extern && !self.modules[module].extern_syms.contains_key(&decl.name) {
            self.err("N0010", decl.name_span, &[("name", decl.name.clone())]);
        }
        self.out.fns.push(TFn { name, params: Vec::new(), ret: Ty::Void, body: None, extern_sym });
        self.fns[fid].insts.insert(key, idx);
        // recursion guard for instantiation depth (T0006)
        if self.fns[fid].insts.len() > 64 {
            let n = decl.name.clone();
            self.err("T0006", span, &[("fn", n)]);
            return idx;
        }
        if decl.body.is_some() {
            let generics: HashMap<String, GBind> = binds.iter().cloned().collect();
            self.pending.push(PendingBody { inst: idx, fid, generics, this_ty: None });
        } else if !is_extern && !decl.mods.expect {
            // a body-less declaration outside extern/expect/trait
            self.err("P0003", decl.span, &[("form", "fn without a body".into()), ("context", "a plain function".into())]);
        }
        // compute the signature now so TFn knows its return type and parameter types
        let sig = self.sig_of(fid, binds);
        let ret = sig.ret.clone();
        if matches!(ret.base(), Ty::TypeT) {
            // type-level functions exist only at compile time
            self.pending.retain(|p| p.inst != idx);
        }
        self.out.fns[idx].ret = ret.base().clone();
        if is_extern {
            let mut ps = Vec::new();
            for (n, t) in &sig.params {
                let id = self.new_local_id();
                ps.push(TLocal { id, name: n.clone(), ty: t.clone() });
            }
            self.out.fns[idx].params = ps;
        }
        idx
    }

    // ---- bodies ----

    pub fn check_pending(&mut self) {
        while let Some(job) = self.pending.pop() {
            self.check_fn_body(job);
        }
    }

    pub fn subst_ty(&mut self, t: &Ty, binds: &HashMap<String, Bind>) -> Ty {
        match t {
            Ty::Refined(b, f) => {
                let nb = self.subst_ty(b, binds);
                let nf = self.ctx.subst(f, binds, None);
                if nf == Formula::True {
                    nb
                } else {
                    Ty::Refined(Box::new(nb), Rc::new(nf))
                }
            }
            Ty::Ptr { mutable, origin, inner } => Ty::Ptr { mutable: *mutable, origin: origin.clone(), inner: Box::new(self.subst_ty(inner, binds)) },
            Ty::Array(e, l) => {
                let nl = match l {
                    Len::Term(lin) => Len::Term(self.ctx.subst_lin(lin, binds, None)),
                    c => c.clone(),
                };
                let nl = match &nl {
                    Len::Term(lin) => match lin.as_const() {
                        Some(c) if c >= 0 => Len::Const(c as u128),
                        _ => nl.clone(),
                    },
                    _ => nl,
                };
                Ty::Array(Box::new(self.subst_ty(e, binds)), nl)
            }
            Ty::Slice(e) => Ty::Slice(Box::new(self.subst_ty(e, binds))),
            Ty::Tuple(v) => Ty::Tuple(v.iter().map(|x| self.subst_ty(x, binds)).collect()),
            Ty::Union(v) => Ty::Union(v.iter().map(|x| self.subst_ty(x, binds)).collect()),
            Ty::FnPtr(p, r) => Ty::FnPtr(p.iter().map(|x| self.subst_ty(x, binds)).collect(), Box::new(self.subst_ty(r, binds))),
            other => other.clone(),
        }
    }

    pub fn check_fn_body(&mut self, job: PendingBody) {
        let binds: Vec<(String, GBind)> = {
            let mut v: Vec<_> = job.generics.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
            v.sort_by(|a, b| a.0.cmp(&b.0));
            v
        };
        let decl = self.fns[job.fid].decl.clone();
        let module = self.fns[job.fid].module;
        let sig = self.sig_of(job.fid, &binds_ordered(&decl, &binds));
        let mut fx = Fx::new(module);
        fx.fn_name = decl.name.clone();
        fx.this_ty = job.this_ty.clone();
        fx.unsafe_depth = if decl.mods.is_unsafe { 1 } else { 0 };
        fx.used_unsafe = true;
        for (n, b) in &binds {
            // symbolic value generics get facts from their declared range
            fx.generics.insert(n.clone(), b.clone());
        }
        let saved = std::mem::replace(&mut self.fx, fx);
        self.push_scope();
        let mut pbinds: HashMap<String, Bind> = HashMap::new();
        let mut tparams = Vec::new();
        for (i, p) in decl.params.iter().enumerate() {
            let ty = self.subst_ty(&sig.params[i].1, &pbinds);
            let id = self.declare_local(&p.name, ty.clone(), false, p.span, false);
            if let Some(li) = self.fx.locals.get_mut(&id) {
                li.is_param = true;
            }
            self.fx.param_ids.push(id);
            let key = Key::Local(id, 0);
            let lin = if ty.is_scalar() { self.local_term(id) } else { None };
            pbinds.insert(p.name.clone(), Bind { key: Some(key), lin: lin.clone() });
            if let Some(l) = &lin {
                self.add_type_facts(&ty, l);
            }
            tparams.push(TLocal { id, name: p.name.clone(), ty });
        }
        self.fx.ret = sig.ret.clone();
        self.fx.ret_binds = pbinds;
        // value generics: range facts
        let gens: Vec<(String, GBind)> = binds.clone();
        for (_, b) in gens {
            if let GBind::Val(ty, l) = b {
                if l.as_const().is_none() {
                    self.add_type_facts(&ty, &l);
                }
            }
        }
        // facts about immutable globals are attached when read
        let body = decl.body.clone().unwrap();
        let ret_ty = sig.ret.clone();
        let te = self.expr(&body, Some(&ret_ty));
        let te = self.coerce_ret(te, &ret_ty, body.span);
        self.consume(&te);
        self.check_escapes(&te, body.span);
        self.pop_scope();
        if self.ctx.exhausted {
            self.ctx.exhausted = false;
        }
        self.fx = saved;
        let f = &mut self.out.fns[job.inst];
        f.params = tparams;
        f.ret = ret_ty.base().clone();
        f.body = Some(te);
    }

    // ---- calls ----

    pub fn fn_item_value(&mut self, fid: usize, span: Span, expect: Option<&Ty>) -> TExpr {
        let decl = self.fns[fid].decl.clone();
        if !decl.gparams.is_empty() {
            // try to take the generic arguments from the expected function pointer type
            if let Some(Ty::FnPtr(eps, er)) = expect.map(|t| t.base().clone()) {
                if let Some((_, mut binds, n)) = self.infer_binds(fid, None) {
                    let mut infer = vec![None; n];
                    let sig = self.compute_sig(fid, &binds, None);
                    let mut ok = sig.params.len() == eps.len();
                    if ok {
                        for ((_, pt), ep) in sig.params.iter().zip(eps.iter()) {
                            ok &= self.unify(pt, ep, &mut infer);
                        }
                        ok &= self.unify(&sig.ret, &er, &mut infer);
                    }
                    if ok && infer.iter().all(|x| x.is_some()) || (ok && n == 0) {
                        for (_, b) in binds.iter_mut() {
                            if let GBind::Ty(t) = b {
                                *t = self.resolve_infer(t, &infer);
                            }
                        }
                        return self.fn_value_with(fid, &binds, span);
                    }
                }
            }
            self.err("T0004", span, &[("param", decl.gparams[0].name.clone()), ("fn", decl.name.clone())]);
            return TExpr::err(span);
        }
        self.fn_value_with(fid, &[], span)
    }

    pub fn fn_value_with(&mut self, fid: usize, binds: &[(String, GBind)], span: Span) -> TExpr {
        let inst = self.instance(fid, binds, span);
        let sig = self.sig_of(fid, binds);
        let ty = Ty::FnPtr(sig.params.iter().map(|(_, t)| t.base().clone()).collect(), Box::new(sig.ret.base().clone()));
        TExpr::new(TKind::FnRef(inst), ty, span)
    }

    pub fn generic_item_value(&mut self, e: &Expr, segs: &[String], args: &[Expr], span: Span, expect: Option<&Ty>) -> TExpr {
        let _ = expect;
        let item = if segs.len() == 1 { self.lookup_item(&segs[0]) } else { self.qualified_item(segs, span) };
        match item {
            Some(Item::Fn(fid)) => {
                if let Some(binds) = self.explicit_binds(fid, args, span) {
                    return self.fn_value_with(fid, &binds, span);
                }
                TExpr::err(span)
            }
            Some(Item::Adt(_)) | Some(Item::Alias(_)) | Some(Item::Trait(_)) => {
                let t = self.eval_ty(e);
                TExpr::new(TKind::Unit, Ty::TypeVal(Box::new(t)), span)
            }
            _ => {
                if segs.len() == 1 {
                    self.err("N0001", span, &[("name", segs[0].clone())]);
                }
                TExpr::err(span)
            }
        }
    }

    pub fn explicit_binds(&mut self, fid: usize, args: &[Expr], span: Span) -> Option<Vec<(String, GBind)>> {
        let decl = self.fns[fid].decl.clone();
        if args.len() != decl.gparams.len() {
            self.err("T0013", span, &[("fn", decl.name.clone()), ("expected", decl.gparams.len().to_string()), ("found", args.len().to_string())]);
            return None;
        }
        let mut explicit = Vec::new();
        let mut kinds = Vec::new();
        for gp in decl.gparams.iter() {
            kinds.push(self.gparam_kind(gp));
        }
        for (a, k) in args.iter().zip(kinds.iter()) {
            match k {
                GKind::Type(_) => explicit.push(GBind::Ty(self.eval_ty(a))),
                GKind::Value(bound) => {
                    let declared = {
                        let mut f = Fx::new(self.fns[fid].module);
                        f.no_obligations = true;
                        let saved = std::mem::replace(&mut self.fx, f);
                        let t = self.eval_ty(bound);
                        self.fx = saved;
                        t
                    };
                    let saved = self.fx.no_obligations;
                    self.fx.no_obligations = true;
                    let te = self.expr(a, Some(&declared));
                    self.fx.no_obligations = saved;
                    match te.term {
                        Some(l) => explicit.push(GBind::Val(declared.base().clone(), l)),
                        None => {
                            self.err("T0017", a.span, &[("expr", self.snippet(a.span)), ("detail", "expected a value argument".into())]);
                            return None;
                        }
                    }
                }
                GKind::Origin => {
                    let name = if let ExprKind::Path(p) = &a.kind { p[0].clone() } else { String::new() };
                    explicit.push(GBind::Origin(Origin::Named(name)));
                }
            }
        }
        let (_, binds, _) = self.infer_binds(fid, Some(explicit))?;
        Some(binds)
    }

    pub fn call_expr(&mut self, f: &Expr, args: &[Expr], span: Span, expect: Option<&Ty>) -> TExpr {
        match &f.kind {
            ExprKind::Path(segs) => {
                if segs.len() == 1 {
                    if let Some(id) = self.lookup_local(&segs[0]) {
                        let fe = self.local_read(id, f.span);
                        return self.call_value(fe, args, span);
                    }
                    if self.fx.generics.contains_key(&segs[0]) {
                        let fe = self.path_value(f, segs, None);
                        return self.call_value(fe, args, span);
                    }
                }
                let item = if segs.len() == 1 {
                    self.modules[self.fx.module].used_names.insert(segs[0].clone());
                    self.lookup_item(&segs[0])
                } else {
                    self.qualified_item(segs, f.span)
                };
                match item {
                    Some(Item::Fn(fid)) => self.call_fn(fid, None, args, None, span, expect),
                    Some(Item::Global(g)) => {
                        let fe = self.global_read(g, f.span);
                        self.call_value(fe, args, span)
                    }
                    Some(_) => {
                        self.err("T0017", f.span, &[("expr", segs.join("::")), ("detail", "this is a type, not a function".into())]);
                        TExpr::err(span)
                    }
                    None => {
                        if segs.len() == 1 {
                            self.err("N0001", f.span, &[("name", segs[0].clone())]);
                        }
                        for a in args {
                            let _ = self.expr(a, None);
                        }
                        TExpr::err(span)
                    }
                }
            }
            ExprKind::GArgs(base, gargs) => {
                if let ExprKind::Path(segs) = &base.kind {
                    if segs.len() == 1 && segs[0] == "alloc" && self.lookup_item("alloc").is_none() && !self.local_exists("alloc") {
                        return self.alloc_call(gargs, args, span);
                    }
                    let item = if segs.len() == 1 {
                        if self.lookup_local(&segs[0]).is_some() {
                            None
                        } else {
                            self.modules[self.fx.module].used_names.insert(segs[0].clone());
                            self.lookup_item(&segs[0])
                        }
                    } else {
                        self.qualified_item(segs, f.span)
                    };
                    if let Some(Item::Fn(fid)) = item {
                        let Some(binds) = self.explicit_binds(fid, gargs, span) else { return TExpr::err(span) };
                        return self.call_fn(fid, Some(binds), args, None, span, expect);
                    }
                }
                let fe = self.expr(f, None);
                self.call_value(fe, args, span)
            }
            ExprKind::Field(recv, name) => self.method_call(recv, name, args, span, expect),
            _ => {
                let fe = self.expr(f, None);
                self.call_value(fe, args, span)
            }
        }
    }

    /// The `alloc[T](n)` intrinsic (a documented extension): program-lifetime, zeroed storage.
    fn alloc_call(&mut self, gargs: &[Expr], args: &[Expr], span: Span) -> TExpr {
        if gargs.len() != 1 || args.len() != 1 {
            self.err("T0013", span, &[("fn", "alloc".into()), ("expected", "1".into()), ("found", args.len().to_string())]);
            return TExpr::err(span);
        }
        let elem = self.eval_ty(&gargs[0]);
        if elem.is_err() {
            return TExpr::err(span);
        }
        self.require_sized(&elem, gargs[0].span);
        let n = self.expr(&args[0], Some(&Ty::usize()));
        let n = self.coerce(n, &Ty::usize(), args[0].span);
        let ty = Ty::Ptr { mutable: true, origin: Origin::Global, inner: Box::new(Ty::Slice(Box::new(elem.clone()))) };
        TExpr::new(TKind::Alloc { elem, n: Box::new(n) }, ty, span)
    }

    /// Call a value of function-pointer or closure type.
    pub fn call_value(&mut self, fe: TExpr, args: &[Expr], span: Span) -> TExpr {
        if fe.ty.is_err() {
            for a in args {
                let _ = self.expr(a, None);
            }
            return TExpr::err(span);
        }
        let fe = self.unwrap_wrapper(fe);
        let (ptys, ret) = match fe.ty.base().clone() {
            Ty::FnPtr(p, r) => (p, *r),
            Ty::Closure(id) => self.closure_sig(id),
            Ty::Ptr { inner, .. } => match inner.base().clone() {
                Ty::Callable(p, r) => (p, *r),
                _ => {
                    let t = self.show_ty(&fe.ty);
                    self.t0001(span, &Ty::FnPtr(vec![], Box::new(Ty::Void)), &fe.ty, &format!("`{t}` is not callable"));
                    return TExpr::err(span);
                }
            },
            _ => {
                let t = self.show_ty(&fe.ty);
                self.t0001(span, &Ty::FnPtr(vec![], Box::new(Ty::Void)), &fe.ty, &format!("`{t}` is not callable"));
                for a in args {
                    let _ = self.expr(a, None);
                }
                return TExpr::err(span);
            }
        };
        if ptys.len() != args.len() {
            self.err("T0013", span, &[("fn", self.snippet(fe.span)), ("expected", ptys.len().to_string()), ("found", args.len().to_string())]);
            return TExpr::err(span);
        }
        let mark = self.fx.temp_loans.len();
        let mut targs = Vec::new();
        for (a, pt) in args.iter().zip(ptys.iter()) {
            let te = self.expr(a, Some(pt));
            let te = self.coerce(te, pt, a.span);
            self.consume_arg(&te);
            targs.push(te);
        }
        self.fx.temp_loans.truncate(mark);
        if self.in_init() {
            self.havoc_globals();
        }
        // calling a linear closure consumes it
        if let Ty::Closure(_) = fe.ty.base() {
            if self.is_linear(&fe.ty) {
                self.consume_linear(&fe);
            }
        }
        let mut r = TExpr::new(TKind::CallPtr { f: Box::new(fe), args: targs }, ret.clone(), span);
        if ret.is_scalar() {
            let l = self.fresh_for(&ret);
            self.add_type_facts(&ret, &l);
            r.term = Some(l);
        }
        if ret.is_never() {
            self.fx.env.dead = true;
        }
        r
    }

    pub fn consume_linear(&mut self, te: &TExpr) {
        if let Some(Root::Local(id)) = self.place_root(te) {
            self.fx.env.moved.insert(id, te.span);
        }
    }

    pub fn method_call(&mut self, recv: &Expr, name: &str, args: &[Expr], span: Span, expect: Option<&Ty>) -> TExpr {
        let r = self.expr(recv, None);
        if r.ty.is_err() {
            for a in args {
                let _ = self.expr(a, None);
            }
            return TExpr::err(span);
        }
        // dyn receivers
        {
            let mut probe = r.clone();
            let mut guard = 0;
            loop {
                guard += 1;
                if guard > 4 {
                    break;
                }
                probe = self.unwrap_wrapper(probe);
                match probe.ty.base().clone() {
                    Ty::Ptr { inner, .. } => match inner.base().clone() {
                        Ty::Dyn(tid, targs) => return self.dyn_call(probe, tid, targs, name, args, span),
                        _ if !inner.is_unsized() => {
                            let (m, ty) = (false, ());
                            let _ = (m, ty);
                            probe = self.deref_value_quiet(probe, span);
                            if probe.ty.is_err() {
                                break;
                            }
                        }
                        _ => break,
                    },
                    _ => break,
                }
            }
        }
        // candidates named `name` whose first parameter is `this`
        let mut cands: Vec<usize> = Vec::new();
        let mut names: Vec<(String, Item)> = self.modules[self.fx.module].names.iter().map(|(k, v)| (k.clone(), *v)).collect();
        names.extend(self.modules[self.fx.module].extras.iter().cloned());
        for (n, it) in names {
            if let Item::Fn(fid) = it {
                let d = &self.fns[fid].decl;
                if n == name && d.params.first().map(|p| p.name == "this").unwrap_or(false) && !cands.contains(&fid) {
                    cands.push(fid);
                }
            }
        }
        if cands.is_empty() {
            let t = self.show_ty(&r.ty);
            self.err("T0014", span, &[("name", name.to_string()), ("type", t), ("detail", "no method with this name applies to the receiver".into())]);
            for a in args {
                let _ = self.expr(a, None);
            }
            return TExpr::err(span);
        }
        // receiver adjustments: by value, &, &mut, then deref
        let mut adjusted: Vec<(TExpr, u8)> = Vec::new();
        let mut cur = r.clone();
        for _ in 0..4 {
            adjusted.push((cur.clone(), 0));
            if !matches!(cur.ty.base(), Ty::Ptr { .. }) {
                adjusted.push((cur.clone(), 1));
                adjusted.push((cur.clone(), 2));
            }
            let c2 = self.unwrap_wrapper(cur.clone());
            if let Ty::Ptr { inner, .. } = c2.ty.base().clone() {
                if inner.is_unsized() {
                    break;
                }
                cur = self.deref_value_quiet(c2, span);
                if cur.ty.is_err() {
                    break;
                }
            } else {
                break;
            }
        }
        for (adj, mode) in adjusted {
            let mut matching: Vec<(usize, Vec<(String, GBind)>)> = Vec::new();
            let probe_ty = match mode {
                0 => adj.ty.clone(),
                1 => Ty::ptr(false, adj.ty.clone()),
                _ => Ty::ptr(true, adj.ty.clone()),
            };
            for &fid in &cands {
                if let Some(binds) = self.method_matches(fid, &probe_ty) {
                    matching.push((fid, binds));
                }
            }
            if matching.len() > 1 {
                let t = self.show_ty(&adj.ty);
                self.err("N0003", span, &[("name", name.to_string()), ("type", t), ("count", matching.len().to_string())]);
                return TExpr::err(span);
            }
            if let Some((fid, binds)) = matching.into_iter().next() {
                let recv_te = match mode {
                    0 => adj,
                    1 => self.borrow_place_pub(adj, false, recv.span),
                    _ => self.borrow_place_pub(adj, true, recv.span),
                };
                return self.call_fn(fid, Some(binds_to_explicit(&binds)), args, Some(recv_te), span, expect);
            }
        }
        let t = self.show_ty(&r.ty);
        self.err("T0014", span, &[("name", name.to_string()), ("type", t), ("detail", "no method with this name applies to the receiver".into())]);
        for a in args {
            let _ = self.expr(a, None);
        }
        TExpr::err(span)
    }

    fn deref_value_quiet(&mut self, p: TExpr, span: Span) -> TExpr {
        self.deref_value(p, span)
    }

    /// Does `fid`'s first parameter accept a receiver of type `ty`? Returns inferred generics.
    fn method_matches(&mut self, fid: usize, ty: &Ty) -> Option<Vec<(String, GBind)>> {
        let (kinds, binds, n) = self.infer_binds(fid, None)?;
        let _ = kinds;
        let sig = self.compute_sig(fid, &binds, None);
        let p0 = sig.params.first()?.1.clone();
        let mut infer: Vec<Option<Ty>> = vec![None; n];
        // pointer mutability must agree exactly for adjusted receivers
        let ok = match (p0.base(), ty.base()) {
            (Ty::Ptr { mutable: m1, .. }, Ty::Ptr { mutable: m2, .. }) => (!*m1 || *m2) && self.unify(&p0, ty, &mut infer),
            (Ty::Ptr { .. }, _) | (_, Ty::Ptr { .. }) => false,
            _ => self.unify(&p0, ty, &mut infer),
        };
        if !ok {
            return None;
        }
        let mut out = binds;
        for (_, b) in out.iter_mut() {
            if let GBind::Ty(t) = b {
                *t = self.resolve_infer(t, &infer);
            }
        }
        Some(out)
    }

    /// Core call to a known function. `recv` is an already-evaluated, adjusted receiver.
    pub fn call_fn(&mut self, fid: usize, explicit: Option<Vec<(String, GBind)>>, args: &[Expr], recv: Option<TExpr>, span: Span, expect: Option<&Ty>) -> TExpr {
        let decl = self.fns[fid].decl.clone();
        let nparams = decl.params.len();
        let given = args.len() + if recv.is_some() { 1 } else { 0 };
        if given != nparams {
            self.err("T0013", span, &[("fn", decl.name.clone()), ("expected", nparams.to_string()), ("found", given.to_string())]);
            for a in args {
                let _ = self.expr(a, None);
            }
            return TExpr::err(span);
        }
        let generic = !decl.gparams.is_empty();
        let mark = self.fx.temp_loans.len();
        // 1. determine bindings and evaluate arguments
        let mut targs: Vec<TExpr> = Vec::new();
        let (binds, sig_for_args) = if !generic {
            (Vec::new(), self.sig_of(fid, &[]))
        } else {
            let (_, mut binds, n) = match self.infer_binds_with(fid, explicit.clone()) {
                Some(x) => x,
                None => return TExpr::err(span),
            };
            let sig_inf = self.compute_sig(fid, &binds, None);
            let mut infer: Vec<Option<Ty>> = vec![None; n];
            let mut recv_opt = recv.clone();
            // evaluate arguments, unifying parameter types
            for (i, (_, pty)) in sig_inf.params.iter().enumerate() {
                let te = if i == 0 && recv_opt.is_some() {
                    recv_opt.take().unwrap()
                } else {
                    let a = &args[i - if recv.is_some() { 1 } else { 0 }];
                    let resolved = self.resolve_infer(pty, &infer);
                    let hint = if resolved.has_infer() { None } else { Some(resolved) };
                    let t = self.expr(a, hint.as_ref());
                    t
                };
                let te = if matches!(te.ty.base(), Ty::Union(_)) && !matches!(pty.base(), Ty::Union(_)) {
                    match self.try_narrow_union(te) {
                        Ok(n) => n,
                        Err(orig) => orig,
                    }
                } else {
                    te
                };
                if !te.ty.is_err() && !te.ty.is_never() {
                    if !self.unify(pty, &te.ty, &mut infer) {
                        // leave the mismatch to the coercion below
                    }
                    if let Some(term) = te.term.clone() {
                        self.solve_shape(pty, &term, &mut binds);
                    }
                    self.solve_len(pty, &te.ty, &mut binds);
                }
                targs.push(te);
            }
            if let Some(ex) = expect {
                let r = sig_inf.ret.clone();
                if r.has_infer() {
                    let mut trial = infer.clone();
                    if self.unify(&r, ex, &mut trial) {
                        infer = trial;
                    }
                }
            }
            for (nm, b) in binds.iter_mut() {
                match b {
                    GBind::Ty(t) => {
                        let r = self.resolve_infer(t, &infer);
                        if r.has_infer() {
                            self.err("T0004", span, &[("param", nm.clone()), ("fn", decl.name.clone())]);
                            self.fx.temp_loans.truncate(mark);
                            return TExpr::err(span);
                        }
                        *t = r;
                    }
                    GBind::Val(_, l) => {
                        let is_param = l.terms.len() == 1 && matches!(self.ctx.key_of(l.terms[0].0), Key::Param(n) if n == nm);
                        if is_param && explicit.is_none() {
                            // not solved from any argument shape
                            self.err("T0004", span, &[("param", nm.clone()), ("fn", decl.name.clone())]);
                            self.fx.temp_loans.truncate(mark);
                            return TExpr::err(span);
                        }
                    }
                    _ => {}
                }
            }
            // bounds
            if !self.check_bounds(fid, &binds, span) {
                self.fx.temp_loans.truncate(mark);
                return TExpr::err(span);
            }
            let sig = self.sig_of(fid, &binds);
            (binds, sig)
        };
        // 2. evaluate remaining arguments (non-generic path)
        if !generic {
            let mut recv_opt = recv.clone();
            for (i, (_, pty)) in sig_for_args.params.iter().enumerate() {
                let te = if i == 0 && recv_opt.is_some() {
                    recv_opt.take().unwrap()
                } else {
                    let a = &args[i - if recv.is_some() { 1 } else { 0 }];
                    let hint = self.strip_value_refs(pty);
                    self.expr(a, Some(&hint))
                };
                targs.push(te);
            }
        }
        // 3. unsafe fn
        if decl.mods.is_unsafe {
            if self.fx.unsafe_depth == 0 {
                self.err("U0001", span, &[("operation", format!("calling `unsafe fn {}`", decl.name))]);
            } else {
                self.fx.used_unsafe = true;
            }
        }
        if !self.fn_is_pure(fid) {
            // a call that writes (or reads) a global conflicts with live borrows of it
            let (ws, rs) = self.fn_global_effects(fid);
            let mut ws: Vec<usize> = ws.into_iter().collect();
            ws.sort();
            for g in ws {
                self.check_access(Root::Global(g), crate::expr::Access::Write, span);
            }
            let mut rs: Vec<usize> = rs.into_iter().collect();
            rs.sort();
            for g in rs {
                self.check_access(Root::Global(g), crate::expr::Access::Read, span);
            }
        }
        if self.in_init() && !self.fn_is_pure(fid) {
            self.havoc_globals();
        }
        // 4. purity in types
        if self.fx.in_type > 0 {
            if !self.fn_is_pure(fid) {
                let callee = decl.name.clone();
                let call = self.snippet(span);
                self.err("T0007", span, &[("call", call), ("callee", callee), ("impurity", "is not pure".into())]);
            } else if !self.fn_is_total(fid) {
                let why = self.total_reason.clone().unwrap_or_else(|| "it may not terminate".into());
                self.err("T0008", span, &[("fn", decl.name.clone()), ("why", why)]);
            }
        }
        // 5. coerce arguments with dependent parameter types
        let inst = self.instance(fid, &binds, span);
        let sig = sig_for_args;
        let mut pbinds: HashMap<String, Bind> = HashMap::new();
        // value generics are visible to refinements
        for (n, b) in &binds {
            if let GBind::Val(_, l) = b {
                pbinds.insert(n.clone(), Bind { key: None, lin: Some(l.clone()) });
            }
        }
        let mut final_args: Vec<TExpr> = Vec::new();
        for (i, te) in targs.into_iter().enumerate() {
            let (pname, pty) = &sig.params[i];
            let aspan = if i == 0 && recv.is_some() { span } else { args[i - if recv.is_some() { 1 } else { 0 }].span };
            let c = self.coerce_with(te, pty, aspan, Some(&pbinds));
            self.consume_arg(&c);
            pbinds.insert(pname.clone(), Bind { key: self.arg_key(&c), lin: c.term.clone() });
            final_args.push(c);
        }
        self.fx.temp_loans.truncate(mark);
        // 6. result
        let ret = self.subst_ty(&sig.ret, &pbinds);
        let mut r = TExpr::new(TKind::Call { callee: inst, args: final_args.clone() }, ret.clone(), span);
        if ret.is_scalar() {
            let pure = self.fn_is_pure(fid);
            let keys: Option<Vec<Key>> = final_args.iter().map(|a| self.arg_key(a)).collect();
            let range = ret.range();
            let term = match (pure, keys) {
                (true, Some(ks)) => self.ctx.lin(Key::Call(format!("{}#{}", decl.name, inst), ks), range),
                _ => self.fresh_for(&ret),
            };
            self.add_type_facts(&ret, &term);
            r.term = Some(term);
        }
        // loans flowing out through origins
        if let Ty::Ptr { origin: Origin::Named(n), .. } = ret.base() {
            if let Some(pi) = decl.params.iter().position(|p| &p.name == n) {
                r.borrows = self.arg_borrows(&final_args[pi]);
            }
        }
        if ret.is_never() {
            self.fx.env.dead = true;
        }
        r
    }

    fn infer_binds_with(&mut self, fid: usize, explicit: Option<Vec<(String, GBind)>>) -> Option<(Vec<(String, GKind)>, Vec<(String, GBind)>, usize)> {
        match explicit {
            Some(b) => {
                // explicit bindings from a method match or turbofish; remaining type params stay inferred
                let (kinds, mut binds, n) = self.infer_binds(fid, None)?;
                let mut count = n;
                for (i, (name, nb)) in b.iter().enumerate() {
                    if i < binds.len() && &binds[i].0 == name {
                        let keep = matches!(nb, GBind::Ty(t) if t.has_infer());
                        if !keep {
                            binds[i].1 = nb.clone();
                        }
                    }
                }
                // re-number inference variables compactly: variables that were replaced are unused
                let _ = &mut count;
                Some((kinds, binds, n))
            }
            None => self.infer_binds(fid, None),
        }
    }

    fn strip_value_refs(&mut self, t: &Ty) -> Ty {
        t.base().clone()
    }

    pub fn arg_borrows(&self, a: &TExpr) -> Vec<(Root, bool, Vec<usize>)> {
        let mut v = a.borrows.clone();
        if let TKind::Local(id) = &a.kind {
            for l in self.fx.env.loans.iter().filter(|l| l.holder == Some(*id)) {
                if let Some(r) = l.root {
                    v.push((r, l.mutable, l.path.clone()));
                }
            }
        }
        v
    }

    pub fn borrow_place_pub(&mut self, place: TExpr, mutable: bool, span: Span) -> TExpr {
        self.borrow_place(place, mutable, span)
    }

    // ---- purity and totality ----

    pub fn fn_is_pure(&mut self, fid: usize) -> bool {
        if let Some(p) = self.fns[fid].pure {
            return p;
        }
        // assume pure while analysing (greatest fixed point for recursion)
        self.fns[fid].pure = Some(true);
        let decl = self.fns[fid].decl.clone();
        let pure = if decl.mods.is_extern || decl.mods.is_unsafe || decl.body.is_none() {
            false
        } else {
            let mut locals: HashSet<String> = decl.params.iter().map(|p| p.name.clone()).collect();
            let module = self.fns[fid].module;
            self.expr_pure(decl.body.as_ref().unwrap(), &mut locals, module)
        };
        self.fns[fid].pure = Some(pure);
        pure
    }

    fn expr_pure(&mut self, e: &Expr, locals: &mut HashSet<String>, module: usize) -> bool {
        match &e.kind {
            ExprKind::Unsafe(_) => false,
            ExprKind::Block(b) => {
                let mut ok = true;
                let before = locals.clone();
                for s in &b.stmts {
                    ok &= self.stmt_pure(s, locals, module);
                }
                if let Some(t) = &b.tail {
                    ok &= self.expr_pure(t, locals, module);
                }
                *locals = before;
                ok
            }
            ExprKind::Ref { mutable, inner } => {
                if *mutable {
                    // `&mut` of a non-local place is impure
                    let root = root_ident(inner);
                    if !matches!(root, Some(r) if locals.contains(&r)) {
                        return false;
                    }
                }
                self.expr_pure(inner, locals, module)
            }
            ExprKind::Call(f, args) => {
                let mut ok = args.iter().all(|a| self.expr_pure(a, locals, module));
                match &f.kind {
                    ExprKind::Path(p) if p.len() == 1 && !locals.contains(&p[0]) => {
                        if let Some(Item::Fn(g)) = self.modules[module].names.get(&p[0]).copied() {
                            ok &= self.fn_is_pure(g);
                        } else {
                            ok = false;
                        }
                    }
                    ExprKind::Field(recv, name) => {
                        ok &= self.expr_pure(recv, locals, module);
                        let cands: Vec<usize> = self.modules[module].names.values().filter_map(|it| if let Item::Fn(g) = it { Some(*g) } else { None }).filter(|g| &self.fns[*g].decl.name == name).collect();
                        if cands.is_empty() {
                            ok = false;
                        }
                        for g in cands {
                            ok &= self.fn_is_pure(g);
                        }
                    }
                    ExprKind::GArgs(b, _) => {
                        if let ExprKind::Path(p) = &b.kind {
                            if let Some(Item::Fn(g)) = self.modules[module].names.get(&p[0]).copied() {
                                ok &= self.fn_is_pure(g);
                            } else {
                                ok = false;
                            }
                        }
                    }
                    _ => ok = false,
                }
                ok
            }
            ExprKind::Path(p) => {
                if p.len() == 1 && !locals.contains(&p[0]) {
                    if let Some(Item::Global(g)) = self.modules[module].names.get(&p[0]).copied() {
                        return !self.globals[g].mutable;
                    }
                }
                true
            }
            ExprKind::If { cond, then, els } => {
                self.expr_pure(cond, locals, module) && self.expr_pure(then, locals, module) && els.as_ref().map(|e| self.expr_pure(e, locals, module)).unwrap_or(true)
            }
            ExprKind::While { cond, body } => self.expr_pure(cond, locals, module) && self.expr_pure(body, locals, module),
            ExprKind::Loop(b) => self.expr_pure(b, locals, module),
            ExprKind::Match { scrut, arms } => {
                let mut ok = self.expr_pure(scrut, locals, module);
                for a in arms {
                    let before = locals.clone();
                    bind_pat_names(&a.pat, locals);
                    if let Some(g) = &a.guard {
                        ok &= self.expr_pure(g, locals, module);
                    }
                    ok &= self.expr_pure(&a.body, locals, module);
                    *locals = before;
                }
                ok
            }
            ExprKind::Unary(_, a) | ExprKind::Deref(a) | ExprKind::Field(a, _) | ExprKind::TupleField(a, _) | ExprKind::As(a, _) | ExprKind::Is(a, _) => self.expr_pure(a, locals, module),
            ExprKind::Binary(_, a, b) | ExprKind::Repeat(a, b) => self.expr_pure(a, locals, module) && self.expr_pure(b, locals, module),
            ExprKind::Tuple(v) | ExprKind::Array(v) => v.iter().all(|x| self.expr_pure(x, locals, module)),
            ExprKind::StructLit { fields, .. } => fields.iter().all(|f| f.value.as_ref().map(|v| self.expr_pure(v, locals, module)).unwrap_or(true)),
            ExprKind::Lambda { .. } => true,
            ExprKind::Return(v) | ExprKind::Break(v) => v.as_ref().map(|x| self.expr_pure(x, locals, module)).unwrap_or(true),
            _ => true,
        }
    }

    fn stmt_pure(&mut self, s: &Stmt, locals: &mut HashSet<String>, module: usize) -> bool {
        match s {
            Stmt::Let(l) => {
                let ok = l.init.as_ref().map(|i| self.expr_pure(i, locals, module)).unwrap_or(true);
                bind_pat_names(&l.pat, locals);
                ok
            }
            Stmt::Assign { place, value, .. } => {
                let ok = self.expr_pure(value, locals, module);
                // only plain locals (and fields of locals) may be written
                let direct = is_local_place(place, locals);
                ok && direct
            }
            Stmt::Expr { expr, .. } => self.expr_pure(expr, locals, module),
            _ => true,
        }
    }

    /// Totality for type-level evaluation (spec TOT-1), approximated structurally.
    pub fn fn_is_total(&mut self, fid: usize) -> bool {
        crate::dependent::total(self, fid)
    }
}

fn binds_ordered(decl: &FnDecl, binds: &[(String, GBind)]) -> Vec<(String, GBind)> {
    let mut out = Vec::new();
    for gp in &decl.gparams {
        if let Some(b) = binds.iter().find(|(n, _)| *n == gp.name) {
            out.push(b.clone());
        }
    }
    out
}

fn binds_to_explicit(b: &[(String, GBind)]) -> Vec<(String, GBind)> {
    b.to_vec()
}

fn root_ident(e: &Expr) -> Option<String> {
    match &e.kind {
        ExprKind::Path(p) if p.len() == 1 => Some(p[0].clone()),
        ExprKind::Field(b, _) | ExprKind::TupleField(b, _) | ExprKind::GArgs(b, _) => root_ident(b),
        _ => None,
    }
}

fn is_local_place(e: &Expr, locals: &HashSet<String>) -> bool {
    match &e.kind {
        ExprKind::Path(p) if p.len() == 1 => locals.contains(&p[0]),
        ExprKind::Field(b, _) | ExprKind::TupleField(b, _) => is_local_place(b, locals),
        _ => false,
    }
}

pub fn bind_pat_names(p: &Pat, locals: &mut HashSet<String>) {
    match &p.kind {
        PatKind::Name { path, fields } => match fields {
            None => {
                if let ExprKind::Path(s) = &path.kind {
                    if s.len() == 1 {
                        locals.insert(s[0].clone());
                    }
                }
            }
            Some(fs) => {
                for (n, sub, _) in fs {
                    match sub {
                        Some(s) => bind_pat_names(s, locals),
                        None => {
                            locals.insert(n.clone());
                        }
                    }
                }
            }
        },
        PatKind::Tuple(ps) => ps.iter().for_each(|x| bind_pat_names(x, locals)),
        _ => {}
    }
}

/// All direct sub-expressions of an expression (including those inside statements and arms).
pub fn sub_exprs<'a>(e: &'a Expr, out: &mut Vec<&'a Expr>) {
    fn stmt<'a>(s: &'a Stmt, out: &mut Vec<&'a Expr>) {
        match s {
            Stmt::Let(l) => {
                if let Some(i) = &l.init {
                    out.push(i);
                }
            }
            Stmt::Assign { place, value, .. } => {
                out.push(place);
                out.push(value);
            }
            Stmt::Expr { expr, .. } => out.push(expr),
            _ => {}
        }
    }
    match &e.kind {
        ExprKind::Unary(_, a) | ExprKind::Deref(a) | ExprKind::Field(a, _) | ExprKind::TupleField(a, _) | ExprKind::As(a, _) | ExprKind::Is(a, _) => out.push(a),
        ExprKind::Ref { inner, .. } | ExprKind::PtrTy { inner, .. } => out.push(inner),
        ExprKind::Binary(_, a, b) | ExprKind::Repeat(a, b) => {
            out.push(a);
            out.push(b);
        }
        ExprKind::Call(f, args) | ExprKind::GArgs(f, args) => {
            out.push(f);
            args.iter().for_each(|a| out.push(a));
        }
        ExprKind::Tuple(v) | ExprKind::Array(v) => v.iter().for_each(|a| out.push(a)),
        ExprKind::StructLit { fields, .. } => fields.iter().for_each(|f| {
            if let Some(v) = &f.value {
                out.push(v)
            }
        }),
        ExprKind::Block(b) | ExprKind::Unsafe(b) => {
            b.stmts.iter().for_each(|s| stmt(s, out));
            if let Some(t) = &b.tail {
                out.push(t);
            }
        }
        ExprKind::If { cond, then, els } => {
            out.push(cond);
            out.push(then);
            if let Some(x) = els {
                out.push(x);
            }
        }
        ExprKind::While { cond, body } => {
            out.push(cond);
            out.push(body);
        }
        ExprKind::Loop(b) => out.push(b),
        ExprKind::Match { scrut, arms } => {
            out.push(scrut);
            for a in arms {
                if let Some(g) = &a.guard {
                    out.push(g);
                }
                out.push(&a.body);
            }
        }
        ExprKind::Lambda { body, .. } => out.push(body),
        ExprKind::Return(v) | ExprKind::Break(v) => {
            if let Some(v) = v {
                out.push(v);
            }
        }
        _ => {}
    }
}

impl<'l> Checker<'l> {
    /// Mutable globals a function may write / read (transitively through calls) — spec BOR-6.
    pub fn fn_global_effects(&mut self, fid: usize) -> (HashSet<usize>, HashSet<usize>) {
        if let Some(e) = self.fn_effects.get(&fid) {
            return e.clone();
        }
        self.fn_effects.insert(fid, (HashSet::new(), HashSet::new()));
        let decl = self.fns[fid].decl.clone();
        let module = self.fns[fid].module;
        let mut writes = HashSet::new();
        let mut reads = HashSet::new();
        if let Some(body) = &decl.body {
            // names bound anywhere in the function are treated as locals
            let mut locals: HashSet<String> = decl.params.iter().map(|p| p.name.clone()).collect();
            collect_bound(body, &mut locals);
            self.effects_walk(body, module, &locals, &mut writes, &mut reads);
        }
        self.fn_effects.insert(fid, (writes.clone(), reads.clone()));
        (writes, reads)
    }

    fn effects_walk(&mut self, e: &Expr, module: usize, locals: &HashSet<String>, w: &mut HashSet<usize>, r: &mut HashSet<usize>) {
        let global_of = |ck: &Self, name: &str| -> Option<usize> {
            if locals.contains(name) {
                return None;
            }
            match ck.modules[module].names.get(name) {
                Some(Item::Global(g)) if ck.globals[*g].mutable => Some(*g),
                _ => None,
            }
        };
        match &e.kind {
            ExprKind::Path(p) if p.len() == 1 => {
                if let Some(g) = global_of(self, &p[0]) {
                    r.insert(g);
                }
            }
            ExprKind::Ref { mutable: true, inner } => {
                if let Some(n) = root_ident(inner) {
                    if let Some(g) = global_of(self, &n) {
                        w.insert(g);
                    }
                }
            }
            ExprKind::Call(f, _) => {
                let callee = match &f.kind {
                    ExprKind::Path(p) if p.len() == 1 && !locals.contains(&p[0]) => self.modules[module].names.get(&p[0]).copied(),
                    ExprKind::GArgs(b, _) => match &b.kind {
                        ExprKind::Path(p) if p.len() == 1 => self.modules[module].names.get(&p[0]).copied(),
                        _ => None,
                    },
                    _ => None,
                };
                if let Some(Item::Fn(g)) = callee {
                    let (cw, cr) = self.fn_global_effects(g);
                    w.extend(cw);
                    r.extend(cr);
                }
            }
            _ => {}
        }
        // assignments inside blocks
        if let ExprKind::Block(b) | ExprKind::Unsafe(b) = &e.kind {
            for s in &b.stmts {
                if let Stmt::Assign { place, .. } = s {
                    if let Some(n) = root_ident(place) {
                        if let Some(g) = global_of(self, &n) {
                            w.insert(g);
                        }
                    }
                }
            }
        }
        let mut subs = Vec::new();
        sub_exprs(e, &mut subs);
        for s in subs {
            self.effects_walk(s, module, locals, w, r);
        }
    }
}

fn collect_bound(e: &Expr, out: &mut HashSet<String>) {
    match &e.kind {
        ExprKind::Block(b) | ExprKind::Unsafe(b) => {
            for s in &b.stmts {
                if let Stmt::Let(l) = s {
                    bind_pat_names(&l.pat, out);
                }
            }
        }
        ExprKind::Match { arms, .. } => {
            for a in arms {
                bind_pat_names(&a.pat, out);
            }
        }
        ExprKind::Lambda { params, .. } => {
            for p in params {
                if let Some(n) = &p.name {
                    out.insert(n.clone());
                }
            }
        }
        _ => {}
    }
    let mut subs = Vec::new();
    sub_exprs(e, &mut subs);
    for s in subs {
        collect_bound(s, out);
    }
}

/// Number of nodes in a type, counting stops once `limit` is exceeded.
pub fn ty_nodes(t: &Ty, limit: usize) -> usize {
    fn go(t: &Ty, n: &mut usize, limit: usize) {
        *n += 1;
        if *n > limit {
            return;
        }
        match t {
            Ty::Adt(_, a) | Ty::Tuple(a) | Ty::Union(a) | Ty::Dyn(_, a) => a.iter().for_each(|x| go(x, n, limit)),
            Ty::Array(e, _) | Ty::Slice(e) | Ty::Refined(e, _) | Ty::TypeVal(e) => go(e, n, limit),
            Ty::Ptr { inner, .. } => go(inner, n, limit),
            Ty::FnPtr(p, r) | Ty::Callable(p, r) => {
                p.iter().for_each(|x| go(x, n, limit));
                go(r, n, limit);
            }
            _ => {}
        }
    }
    let mut n = 0;
    go(t, &mut n, limit);
    n
}
