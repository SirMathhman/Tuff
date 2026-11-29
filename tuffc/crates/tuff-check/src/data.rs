//! Data: coercion, places, borrows, pointers, aggregates, unions, patterns, match.

use crate::checker::*;
use crate::ctx::{Bind, Key};
use crate::expr::Access;
use crate::tir::*;
use crate::ty::*;
use std::collections::HashMap;
use tuff_diag::{Diagnostic, Span};
use tuff_solver as sv;
use tuff_solver::{Formula, Lin};
use tuff_syntax::ast::*;

pub struct PatInfo {
    pub test: Option<TExpr>,
    pub form: Formula,
}

impl<'l> Checker<'l> {
    // ---- coercion ----

    pub fn coerce(&mut self, te: TExpr, to: &Ty, span: Span) -> TExpr {
        self.coerce_with(te, to, span, None)
    }

    pub fn coerce_ret(&mut self, te: TExpr, to: &Ty, span: Span) -> TExpr {
        let binds = self.fx.ret_binds.clone();
        self.coerce_with(te, to, span, Some(&binds))
    }

    fn with_ty(mut te: TExpr, ty: Ty) -> TExpr {
        te.ty = ty;
        te
    }

    pub fn coerce_with(&mut self, te: TExpr, to: &Ty, span: Span, binds: Option<&HashMap<String, Bind>>) -> TExpr {
        if te.ty.is_err() || to.is_err() {
            return Self::with_ty(te, to.clone());
        }
        if te.ty.is_never() {
            return te;
        }
        if matches!(to.base(), Ty::Void) && matches!(te.ty.base(), Ty::Void) {
            return te;
        }
        // union source -> narrower target
        if let Ty::Union(ms) = te.ty.base().clone() {
            if !matches!(to.base(), Ty::Union(_)) {
                for (i, m) in ms.iter().enumerate() {
                    if self.ty_eq_base(m, to) {
                        let (place, pre) = self.spill_place(te.clone(), "narrow");
                        let tag = self.tag_term(&place, ms.len());
                        let ok = match &tag {
                            Some(t) => {
                                let g = sv::eq(t, &Lin::constant(i as i128));
                                self.waived() || self.holds(&g)
                            }
                            None => self.waived(),
                        };
                        if ok {
                            let mem = self.union_get(place, i, &ms);
                            let mem = self.wrap_pre(pre, mem);
                            return self.coerce_with(mem, to, span, binds);
                        }
                        break;
                    }
                }
                let (e, f) = (self.show_ty(to), self.show_ty(&te.ty));
                self.err("T0001", span, &[("expected", e), ("found", f), ("detail", "the value may be another member of the union; narrow it with `is`, `==`, or `match` first".into())]);
                return TExpr::err(span);
            }
        }
        // union target
        if let Ty::Union(ms) = to.base().clone() {
            if let Ty::Union(src) = te.ty.base().clone() {
                if self.ty_eq_base(&te.ty, to) {
                    return Self::with_ty(te, to.clone());
                }
                // re-tag a union whose members are a subset
                let ok = src.iter().all(|s| ms.iter().any(|m| self.ty_eq_base(s, m)));
                if ok {
                    return TExpr { ty: to.clone(), ..TExpr::new(TKind::Cast(Box::new(te)), to.clone(), span) };
                }
                let (e, f) = (self.show_ty(to), self.show_ty(&te.ty));
                self.err("T0001", span, &[("expected", e), ("found", f), ("detail", "the union has members that the target does not".into())]);
                return TExpr::err(span);
            }
            return self.to_union_member(te, to, &ms, span, binds);
        }
        // nominal wrapper conversions inside the defining module
        if let Some(r) = self.wrapper_convert(&te, to, span) {
            return r;
        }
        if self.ty_eq_base(&te.ty, to) {
            return self.refine_to(te, to, span, binds);
        }
        // pointer coercions
        if let (Ty::Ptr { mutable: m1, inner: i1, origin, .. }, Ty::Ptr { mutable: m2, inner: i2, .. }) = (te.ty.base().clone(), to.base().clone()) {
            if (!m2 || m1) && self.ty_eq_base(&i1, &i2) {
                let mut r = TExpr::new(TKind::Cast(Box::new(te.clone())), to.clone(), span);
                r.borrows = te.borrows.clone();
                return r;
            }
            if (!m2 || m1) {
                if let (Ty::Array(e1, _), Ty::Slice(e2)) = (i1.base(), i2.base()) {
                    if self.ty_eq_base(e1, e2) {
                        let mut r = TExpr::new(TKind::Cast(Box::new(te.clone())), to.clone(), span);
                        r.borrows = te.borrows.clone();
                        return r;
                    }
                }
                if let Ty::Dyn(tid, targs) = i2.base().clone() {
                    if let Some(r) = self.make_dyn(&te, &i1, tid, &targs, to, m2, span) {
                        return r;
                    }
                }
            }
            let _ = origin;
        }
        // a closure without captures is a function pointer
        if let (Ty::Closure(id), Ty::FnPtr(tp, tr)) = (te.ty.base().clone(), to.base().clone()) {
            let (cp, cr) = self.closure_sig(id);
            let compatible = cp.len() == tp.len() && cp.iter().zip(tp.iter()).all(|(a, b)| self.ty_eq_base(a, b)) && self.ty_eq_base(&cr, &tr);
            if compatible && self.closure_defs[id].captures.is_empty() {
                return TExpr::new(TKind::Cast(Box::new(te)), to.clone(), span);
            }
        }
        let (e, f) = (self.show_ty(to), self.show_ty(&te.ty));
        self.err("T0001", span, &[("expected", e), ("found", f), ("detail", "the types are not compatible".into())]);
        TExpr::err(span)
    }

    fn wrapper_convert(&mut self, te: &TExpr, to: &Ty, span: Span) -> Option<TExpr> {
        let cur_mod = self.fx.module;
        // value -> wrapper
        if let Ty::Adt(i, _) = to.base() {
            if let TAdtKind::Wrapper(inner) = self.out.adts[*i].kind.clone() {
                let def_mod = self.adts[self.adt_info[*i].def].module;
                if def_mod == cur_mod && !matches!(te.ty.base(), Ty::Adt(j, _) if j == i) && self.ty_eq_base(&te.ty, &inner) {
                    let mut r = TExpr::new(TKind::Wrap(Box::new(te.clone())), to.clone(), span);
                    r.borrows = te.borrows.clone();
                    return Some(r);
                }
            }
        }
        // wrapper -> value
        if let Ty::Adt(i, _) = te.ty.base() {
            if let TAdtKind::Wrapper(inner) = self.out.adts[*i].kind.clone() {
                let def_mod = self.adts[self.adt_info[*i].def].module;
                if def_mod == cur_mod && !matches!(to.base(), Ty::Adt(j, _) if j == i) && self.ty_eq_base(&inner, to) {
                    let mut r = TExpr::new(TKind::Wrap(Box::new(te.clone())), inner.clone(), span);
                    r.borrows = te.borrows.clone();
                    return Some(r);
                }
            }
        }
        None
    }

    /// Prove the refinement layers of `to` for a value of the same base type.
    fn refine_to(&mut self, te: TExpr, to: &Ty, span: Span, binds: Option<&HashMap<String, Bind>>) -> TExpr {
        let mut layers: Vec<Formula> = Vec::new();
        let mut t = to;
        while let Ty::Refined(b, f) = t {
            layers.push((**f).clone());
            t = b;
        }
        if layers.is_empty() {
            return Self::with_ty(te, to.clone());
        }
        let term = if matches!(te.ty.base(), Ty::Bool) { Some(self.bool_term(&te)) } else { te.term.clone() };
        for f in layers {
            let empty = HashMap::new();
            let b = binds.unwrap_or(&empty);
            match &term {
                Some(tm) => {
                    let goal = self.ctx.subst(&f, b, Some(tm));
                    if goal == Formula::True {
                        continue;
                    }
                    let target = self.snippet(te.span);
                    let pred = self.ctx.render(&goal);
                    self.oblige(goal, span, "R0001", vec![("predicate", pred), ("target", target)]);
                }
                None => {
                    if !self.waived() && !matches!(te.ty.base(), Ty::Err) {
                        let target = self.snippet(te.span);
                        let pred = self.ctx.render(&f);
                        self.err("R0001", span, &[("predicate", pred), ("target", target), ("facts", "(the value has no known term)".into())]);
                    }
                }
            }
        }
        let mut r = Self::with_ty(te, to.clone());
        if r.term.is_none() && to.is_scalar() {
            r.term = term;
        }
        r
    }

    fn to_union_member(&mut self, te: TExpr, to: &Ty, ms: &[Ty], span: Span, binds: Option<&HashMap<String, Bind>>) -> TExpr {
        let mut first_base_eq: Option<usize> = None;
        for (i, m) in ms.iter().enumerate() {
            if !self.ty_eq_base(&te.ty, m) {
                continue;
            }
            if first_base_eq.is_none() {
                first_base_eq = Some(i);
            }
            // is the member's refinement provable? (quietly)
            let ok = if let Ty::Refined(..) = m {
                let saved = self.diags.len();
                let saved_dd = self.dedup.clone();
                let r = self.refine_to(te.clone(), m, span, binds);
                let failed = self.diags.len() > saved || r.ty.is_err();
                self.diags.truncate(saved);
                self.dedup = saved_dd;
                !failed
            } else {
                true
            };
            if ok {
                let mut r = TExpr::new(TKind::MkUnion { variant: i, value: Box::new(te.clone()) }, to.clone(), span);
                r.borrows = te.borrows.clone();
                return r;
            }
        }
        if let Some(i) = first_base_eq {
            // report the failed refinement of the first matching member
            let _ = self.refine_to(te, &ms[i], span, binds);
            return TExpr::err(span);
        }
        let (e, f) = (self.show_ty(to), self.show_ty(&te.ty));
        self.err("T0001", span, &[("expected", e), ("found", f), ("detail", "the value is not a member of the union".into())]);
        TExpr::err(span)
    }

    // ---- unions ----

    pub fn union_get(&mut self, place: TExpr, variant: usize, ms: &[Ty]) -> TExpr {
        let ty = ms[variant].clone();
        let span = place.span;
        let mut r = TExpr::new(TKind::UnionGet { value: Box::new(place), variant }, ty.clone(), span);
        if ty.is_scalar() {
            let l = self.fresh_for(&ty);
            self.add_type_facts(&ty, &l);
            r.term = Some(l);
        }
        r
    }

    pub fn wrap_pre(&mut self, pre: Vec<TStmt>, e: TExpr) -> TExpr {
        if pre.is_empty() {
            return e;
        }
        let (ty, span, term, form, borrows) = (e.ty.clone(), e.span, e.term.clone(), e.form.clone(), e.borrows.clone());
        let mut r = TExpr::new(TKind::Block(pre, Some(Box::new(e))), ty, span);
        r.term = term;
        r.form = form;
        r.borrows = borrows;
        r
    }

    /// Give a value a place (hidden local) so it has a symbolic key and an address.
    pub fn spill_place(&mut self, te: TExpr, hint: &str) -> (TExpr, Vec<TStmt>) {
        self.spill_place_ex(te, hint, true)
    }

    pub fn spill_place_ex(&mut self, te: TExpr, hint: &str, record_value: bool) -> (TExpr, Vec<TStmt>) {
        if self.is_place_expr(&te) || te.ty.is_err() {
            return (te, Vec::new());
        }
        let ty = te.ty.clone();
        let span = te.span;
        let id = self.declare_local(&format!("${hint}"), ty.clone(), true, span, false);
        self.fx.env.inited.insert(id);
        if ty.is_scalar() {
            if let Some(var) = self.local_term(id) {
                let t = if matches!(ty.base(), Ty::Bool) { Some(self.bool_term(&te)) } else { te.term.clone() };
                if let (Some(t), true) = (t, record_value) {
                    self.add_fact(sv::eq(&var, &t));
                }
                self.add_type_facts(&ty, &var);
            }
        } else if let Ty::Union(ms) = ty.base().clone() {
            if let TKind::MkUnion { variant, .. } = &te.kind {
                let k = self.local_key(id);
                let tag = self.ctx.lin(Key::Call("#tag".into(), vec![k]), Some((0, ms.len() as i128 - 1)));
                self.add_fact(sv::eq(&tag, &Lin::constant(*variant as i128)));
            }
        } else {
            let k = self.local_key(id);
            self.aggregate_facts(&k, &te, 0);
        }
        self.record_loans(id, &te);
        let stmt = TStmt::Let { local: id, ty: ty.clone(), init: Some(te) };
        let mut place = TExpr::new(TKind::Local(id), ty.clone(), span);
        if ty.is_scalar() {
            place.term = self.local_term(id);
        }
        (place, vec![stmt])
    }

    /// Narrow a union to the member the facts prove, if any.
    pub fn try_narrow_union(&mut self, te: TExpr) -> Result<TExpr, TExpr> {
        let Ty::Union(ms) = te.ty.base().clone() else { return Err(te) };
        let (place, pre) = self.spill_place(te.clone(), "narrow");
        if let Some(tag) = self.tag_term(&place, ms.len()) {
            for i in 0..ms.len() {
                let g = sv::eq(&tag, &Lin::constant(i as i128));
                if self.holds(&g) {
                    let m = self.union_get(place, i, &ms);
                    return Ok(self.wrap_pre(pre, m));
                }
            }
        }
        Err(te)
    }

    pub fn narrow_union(&mut self, te: TExpr, span: Span) -> TExpr {
        let Ty::Union(ms) = te.ty.base().clone() else { return te };
        let (place, pre) = self.spill_place(te, "narrow");
        if let Some(tag) = self.tag_term(&place, ms.len()) {
            for i in 0..ms.len() {
                let g = sv::eq(&tag, &Lin::constant(i as i128));
                if self.holds(&g) {
                    let m = self.union_get(place, i, &ms);
                    return self.wrap_pre(pre, m);
                }
            }
        }
        if self.waived() {
            // outside proofs, select the sole pointer-like member
            if let Some(i) = ms.iter().position(|m| matches!(m, Ty::Ptr { .. } | Ty::Adt(..))) {
                let m = self.union_get(place, i, &ms);
                return self.wrap_pre(pre, m);
            }
        }
        let t = self.show_ty(&place.ty);
        self.err("T0014", span, &[("name", "member".into()), ("type", t), ("detail", "the value may be any member of the union".into())]);
        TExpr::err(span)
    }

    pub fn union_eq(&mut self, op: BinOp, lt: TExpr, r: &Expr, span: Span) -> TExpr {
        let rt = self.expr(r, None);
        self.union_eq_done(op, lt, rt, span)
    }

    pub fn union_eq_rev(&mut self, op: BinOp, lt: TExpr, rt: TExpr, span: Span) -> TExpr {
        self.union_eq_done(op, rt, lt, span)
    }

    fn union_eq_done(&mut self, op: BinOp, u: TExpr, lit: TExpr, span: Span) -> TExpr {
        let Ty::Union(ms) = u.ty.base().clone() else { return TExpr::err(span) };
        let Some(c) = lit.term.as_ref().and_then(|t| t.as_const()) else {
            self.t0001(span, &u.ty, &lit.ty, "a union can only be compared with a literal member");
            return TExpr::err(span);
        };
        let mut idx = None;
        for (i, m) in ms.iter().enumerate() {
            if let Ty::Refined(b, f) = m {
                if b.int().is_some() && lit.ty.int().is_some() {
                    let g = self.ctx.at_value(f, &Lin::constant(c));
                    if g == Formula::True || self.ctx.prove(&[], &g) == sv::Verdict::Proved {
                        idx = Some(i);
                        break;
                    }
                }
            }
        }
        let Some(i) = idx else {
            let (t, l) = (self.show_ty(&u.ty), self.show_ty(&lit.ty));
            self.t0001(span, &u.ty, &lit.ty, &format!("`{l}` is not a literal member of `{t}`"));
            return TExpr::err(span);
        };
        let (place, pre) = self.spill_place(u, "cmp");
        let form = match self.tag_term(&place, ms.len()) {
            Some(tag) => {
                let eq = sv::eq(&tag, &Lin::constant(i as i128));
                if op == BinOp::Eq {
                    Some(eq)
                } else {
                    Some(sv::not(&eq))
                }
            }
            None => None,
        };
        let test = TExpr::new(TKind::UnionIs { value: Box::new(place), test: UnionTest::Member(i) }, Ty::Bool, span);
        let mut t = if op == BinOp::Eq { test } else { TExpr::new(TKind::Unary(UnOp::Not, Box::new(test)), Ty::Bool, span) };
        t.form = form;
        self.wrap_pre(pre, t)
    }

    /// `x is T`
    pub fn is_expr(&mut self, v: &Expr, t: &Expr, span: Span) -> TExpr {
        let x = self.expr(v, None);
        if x.ty.is_err() {
            return TExpr::err(span);
        }
        let (place, pre) = self.spill_place(x, "is");
        match self.type_test(&place, t, span) {
            Some((test, _)) => self.wrap_pre(pre, test),
            None => TExpr::err(span),
        }
    }

    /// Runtime test that `place` is of type `t` (union member, or refinement predicate).
    pub fn type_test(&mut self, place: &TExpr, t: &Expr, span: Span) -> Option<(TExpr, Formula)> {
        let target = self.eval_ty(t);
        if target.is_err() {
            return None;
        }
        if let Ty::Union(ms) = place.ty.base().clone() {
            for (i, m) in ms.iter().enumerate() {
                if self.ty_eq_base(m, &target) && (!matches!(target, Ty::Refined(..)) || *m == target) && !matches!(target, Ty::Union(_)) {
                    let form = self.tag_term(place, ms.len()).map(|tag| sv::eq(&tag, &Lin::constant(i as i128)));
                    let mut r = TExpr::new(TKind::UnionIs { value: Box::new(place.clone()), test: UnionTest::Member(i) }, Ty::Bool, span);
                    r.form = form.clone();
                    return Some((r, form.unwrap_or(Formula::True)));
                }
            }
            // a refinement of a member's base
            if let Ty::Refined(..) = &target {
                for (i, m) in ms.iter().enumerate() {
                    if self.ty_eq_base(m, &target) && !matches!(m, Ty::Refined(..)) {
                        let member = self.union_get(place.clone(), i, &ms);
                        let form_tag = self.tag_term(place, ms.len()).map(|tag| sv::eq(&tag, &Lin::constant(i as i128))).unwrap_or(Formula::True);
                        let pred = self.pred_test(t, &member)?;
                        let pf = self.formula_of(&pred);
                        let form = sv::and(vec![form_tag, pf]);
                        let mut r = TExpr::new(TKind::And(Box::new(TExpr::new(TKind::UnionIs { value: Box::new(place.clone()), test: UnionTest::Member(i) }, Ty::Bool, span)), Box::new(pred)), Ty::Bool, span);
                        r.form = Some(form.clone());
                        return Some((r, form));
                    }
                }
            }
            let (f, tt) = (self.show_ty(&place.ty), self.show_ty(&target));
            self.t0001(span, &place.ty, &target, &format!("`{tt}` is not a member of `{f}`"));
            return None;
        }
        // scalar value with a refinement target
        if self.ty_eq_base(&place.ty, &target) {
            if let Ty::Refined(..) = &target {
                let pred = self.pred_test(t, place)?;
                let f = self.formula_of(&pred);
                let mut pred = pred;
                pred.form = Some(f.clone());
                return Some((pred, f));
            }
            let mut r = TExpr::new(TKind::Bool(true), Ty::Bool, span);
            r.form = Some(Formula::True);
            return Some((r, Formula::True));
        }
        let (f, tt) = (self.show_ty(&place.ty), self.show_ty(&target));
        self.t0001(span, &place.ty, &target, &format!("a value of type `{f}` can never be `{tt}`"));
        None
    }

    /// Evaluate a refinement type expression as a Boolean over a concrete value.
    fn pred_test(&mut self, t: &Expr, value: &TExpr) -> Option<TExpr> {
        let lm = Self::leftmost(t);
        let saved = self.fx.pred_value.take();
        let saved_no = self.fx.no_obligations;
        self.fx.no_obligations = true;
        self.fx.pred_value = Some((lm.span, value.ty.clone()));
        self.fx.pred_subst = Some(value.clone());
        let r = self.expr(t, Some(&Ty::Bool));
        self.fx.pred_value = saved;
        self.fx.pred_subst = None;
        self.fx.no_obligations = saved_no;
        if r.ty.is_err() {
            None
        } else {
            Some(r)
        }
    }

    // ---- patterns ----

    pub fn pattern(&mut self, pat: &Pat, place: &TExpr, binds: &mut Vec<TStmt>, mutable: bool, irrefutable: bool) -> PatInfo {
        let span = pat.span;
        let mut info = PatInfo { test: None, form: Formula::True };
        match &pat.kind {
            PatKind::Wild => {}
            PatKind::Lit(e) => {
                let lit = self.expr(e, Some(&place.ty));
                if lit.ty.is_err() {
                    return info;
                }
                if !self.ty_eq_base(&lit.ty, &place.ty) {
                    self.t0001(e.span, &place.ty, &lit.ty, "a literal pattern must have the scrutinee's type");
                    return info;
                }
                if place.ty.is_scalar() {
                    let pt = if matches!(place.ty.base(), Ty::Bool) { Some(self.bool_term(place)) } else { place.term.clone() };
                    let lt = if matches!(lit.ty.base(), Ty::Bool) { Some(self.bool_term(&lit)) } else { lit.term.clone() };
                    if let (Some(a), Some(b)) = (pt, lt) {
                        info.form = sv::eq(&a, &b);
                    }
                }
                let mut test = TExpr::new(TKind::Bin(BinOp::Eq, Box::new(place.clone()), Box::new(lit)), Ty::Bool, span);
                test.form = Some(info.form.clone());
                info.test = Some(test);
            }
            PatKind::Name { path, fields } => {
                let single = if let ExprKind::Path(s) = &path.kind { if s.len() == 1 { Some(s[0].clone()) } else { None } } else { None };
                let is_type = match &single {
                    Some(n) => self.path_is_type_name(n),
                    None => true,
                } || fields.is_some();
                if !is_type {
                    // binding
                    let name = single.unwrap();
                    let ty = place.ty.clone();
                    self.consume(place);
                    let id = self.declare_local(&name, ty.clone(), mutable, path.span, true);
                    self.warn_unused(id);
                    if ty.is_scalar() {
                        if let Some(var) = self.local_term(id) {
                            let t = if matches!(ty.base(), Ty::Bool) { Some(self.bool_term(place)) } else { place.term.clone() };
                            if let Some(t) = t {
                                self.add_fact(sv::eq(&var, &t));
                            }
                            self.add_type_facts(&ty, &var);
                        }
                    }
                    self.record_loans(id, place);
                    binds.push(TStmt::Let { local: id, ty, init: Some(place.clone()) });
                    return info;
                }
                // type pattern, possibly destructuring
                let (member_place, test_form, test) = match self.type_pattern_place(place, path, span) {
                    Some(x) => x,
                    None => return info,
                };
                info.form = test_form;
                info.test = test;
                if let Some(fs) = fields {
                    self.destructure_fields(&member_place, fs, binds, mutable, irrefutable, &mut info, span);
                }
            }
            PatKind::Tuple(ps) => {
                if let Ty::Tuple(ts) = place.ty.base().clone() {
                    if ts.len() != ps.len() {
                        self.t0001(span, &place.ty, &Ty::Tuple(vec![Ty::Err; ps.len()]), "the tuple pattern has the wrong number of elements");
                        return info;
                    }
                    for (i, p) in ps.iter().enumerate() {
                        let fp = self.field_place(place, i, &ts[i], p.span);
                        let sub = self.pattern(p, &fp, binds, mutable, irrefutable);
                        self.merge_pat(&mut info, sub);
                    }
                } else if !place.ty.is_err() {
                    let t = self.show_ty(&place.ty);
                    self.t0001(span, &place.ty, &Ty::Tuple(vec![]), &format!("`{t}` is not a tuple"));
                }
            }
            PatKind::Type(t) => {
                if let Some((test, f)) = self.type_test(place, t, span) {
                    info.form = f;
                    info.test = Some(test);
                }
            }
        }
        info
    }

    fn merge_pat(&mut self, info: &mut PatInfo, sub: PatInfo) {
        info.form = sv::and(vec![info.form.clone(), sub.form]);
        if let Some(t) = sub.test {
            info.test = Some(match info.test.take() {
                None => t,
                Some(a) => {
                    let mut r = TExpr::new(TKind::And(Box::new(a), Box::new(t.clone())), Ty::Bool, t.span);
                    r.form = Some(info.form.clone());
                    r
                }
            });
        }
    }

    fn type_pattern_place(&mut self, place: &TExpr, path: &Expr, span: Span) -> Option<(TExpr, Formula, Option<TExpr>)> {
        let target = self.eval_ty(path);
        if target.is_err() {
            return None;
        }
        if let Ty::Union(ms) = place.ty.base().clone() {
            for (i, m) in ms.iter().enumerate() {
                if self.ty_eq_base(m, &target) && !matches!(target, Ty::Union(_)) {
                    let form = self.tag_term(place, ms.len()).map(|tag| sv::eq(&tag, &Lin::constant(i as i128))).unwrap_or(Formula::True);
                    let mut test = TExpr::new(TKind::UnionIs { value: Box::new(place.clone()), test: UnionTest::Member(i) }, Ty::Bool, span);
                    test.form = Some(form.clone());
                    // member access is valid inside the arm because the tag fact holds there
                    let mem = self.union_get(place.clone(), i, &ms);
                    return Some((mem, form, Some(test)));
                }
            }
            let (f, t) = (self.show_ty(&place.ty), self.show_ty(&target));
            self.t0001(span, &place.ty, &target, &format!("`{t}` is not a member of `{f}`"));
            return None;
        }
        if self.ty_eq_base(&place.ty, &target) {
            return Some((place.clone(), Formula::True, None));
        }
        let (f, t) = (self.show_ty(&place.ty), self.show_ty(&target));
        self.t0001(span, &place.ty, &target, &format!("a value of type `{f}` can never be `{t}`"));
        None
    }

    fn destructure_fields(&mut self, place: &TExpr, fs: &[(String, Option<Pat>, Span)], binds: &mut Vec<TStmt>, mutable: bool, irrefutable: bool, info: &mut PatInfo, span: Span) {
        let Ty::Adt(i, _) = place.ty.base().clone() else {
            let t = self.show_ty(&place.ty);
            self.t0001(span, &place.ty, &place.ty, &format!("`{t}` is not a struct"));
            return;
        };
        let fields = match &self.out.adts[i].kind {
            TAdtKind::Struct { fields, .. } => fields.clone(),
            _ => Vec::new(),
        };
        // a linear struct may only be taken apart by its own consumer
        if let Some(consumer) = self.adt_info[i].then.clone() {
            if self.fx.unsafe_depth == 0 && self.fx.fn_name != consumer {
                let p = self.snippet(span);
                self.err("O0006", span, &[("place", p), ("why", format!("it is linear and may only be taken apart by `{consumer}`"))]);
            }
        }
        for (name, sub, fsp) in fs {
            let Some(idx) = fields.iter().position(|f| &f.0 == name) else {
                let t = self.show_ty(&place.ty);
                self.err("T0014", *fsp, &[("name", name.clone()), ("type", t), ("detail", "the struct has no such field".into())]);
                continue;
            };
            let fp = self.field_place(place, idx, &fields[idx].1, *fsp);
            match sub {
                Some(p) => {
                    let s = self.pattern(p, &fp, binds, mutable, irrefutable);
                    self.merge_pat(info, s);
                }
                None => {
                    self.consume(&fp);
                    let ty = fp.ty.clone();
                    let id = self.declare_local(name, ty.clone(), mutable, *fsp, true);
                    self.warn_unused(id);
                    if ty.is_scalar() {
                        if let (Some(var), Some(t)) = (self.local_term(id), fp.term.clone()) {
                            self.add_fact(sv::eq(&var, &t));
                            self.add_type_facts(&ty, &var);
                        }
                    }
                    binds.push(TStmt::Let { local: id, ty, init: Some(fp) });
                }
            }
        }
    }

    /// Facts about the scalar parts of an aggregate value bound to `key`.
    pub fn aggregate_facts(&mut self, key: &Key, te: &TExpr, depth: u32) {
        if depth > 3 || self.fx.sig_mode {
            return;
        }
        match &te.kind {
            TKind::Str(s) => {
                let len = self.ctx.lin(Key::Len(Box::new(key.clone())), Some((0, IntTy::USize.max())));
                self.add_fact(sv::eq(&len, &Lin::constant(s.len() as i128)));
            }
            TKind::Alloc { n, .. } => {
                if let Some(t) = &n.term {
                    let len = self.ctx.lin(Key::Len(Box::new(key.clone())), Some((0, IntTy::USize.max())));
                    self.add_fact(sv::eq(&len, t));
                }
            }
            TKind::Wrap(a) => self.aggregate_facts(key, a, depth),
            TKind::Block(_, Some(tail)) => self.aggregate_facts(key, tail, depth),
            TKind::Ref { mutable: false, place } => {
                // a shared borrow of a scalar sees the place's current value
                if let Ty::Ptr { inner, .. } = te.ty.base() {
                    if inner.is_scalar() {
                        let t = if matches!(inner.base(), Ty::Bool) { Some(self.bool_term(place)) } else { place.term.clone() };
                        if let (Some(t), Some(r)) = (t, inner.range()) {
                            let var = self.ctx.lin(Key::Deref(Box::new(key.clone())), Some(r));
                            self.add_fact(sv::eq(&var, &t));
                        }
                    }
                }
            }
            TKind::Tuple(vs) | TKind::Struct(vs) => {
                for (i, v) in vs.iter().enumerate() {
                    let name = self.field_name(&te.ty, i);
                    let fk = Key::Field(Box::new(key.clone()), name);
                    self.field_fact(&fk, v, depth);
                }
            }
            _ => {
                // copying an aggregate place copies its scalar fields
                if let Some(sk) = self.place_key(te) {
                    if sk == *key {
                        return;
                    }
                    let fields: Vec<(String, Ty)> = match te.ty.base() {
                        Ty::Adt(i, _) => match &self.out.adts[*i].kind {
                            TAdtKind::Struct { fields, .. } => fields.clone(),
                            _ => Vec::new(),
                        },
                        Ty::Tuple(ts) => ts.iter().enumerate().map(|(i, t)| (i.to_string(), t.clone())).collect(),
                        _ => Vec::new(),
                    };
                    for (name, fty) in fields {
                        if let Some(r) = fty.range() {
                            let a = self.ctx.lin(Key::Field(Box::new(key.clone()), name.clone()), Some(r));
                            let b = self.ctx.lin(Key::Field(Box::new(sk.clone()), name), Some(r));
                            self.add_fact(sv::eq(&a, &b));
                        }
                    }
                }
            }
        }
    }

    fn field_fact(&mut self, fk: &Key, v: &TExpr, depth: u32) {
        if v.ty.is_scalar() {
            let t = if matches!(v.ty.base(), Ty::Bool) { Some(self.bool_term(v)) } else { v.term.clone() };
            if let (Some(t), Some(r)) = (t, v.ty.range()) {
                let var = self.ctx.lin(fk.clone(), Some(r));
                self.add_fact(sv::eq(&var, &t));
            }
        } else {
            self.aggregate_facts(fk, v, depth + 1);
        }
    }

    pub fn field_place(&mut self, base: &TExpr, idx: usize, fty: &Ty, span: Span) -> TExpr {
        let mut f = TExpr::new(TKind::Field(Box::new(base.clone()), idx), fty.clone(), span);
        f.borrows = base.borrows.clone();
        if fty.is_scalar() {
            let r = fty.range();
            let t = match self.place_key(&f) {
                Some(k) => self.ctx.lin(k, r),
                None => self.fresh_for(fty),
            };
            self.add_type_facts(fty, &t);
            f.term = Some(t);
        }
        f
    }

    // ---- match ----

    pub fn match_expr(&mut self, scrut: &Expr, arms: &[Arm], span: Span, expect: Option<&Ty>) -> TExpr {
        let sc = self.expr(scrut, None);
        if sc.ty.is_err() {
            for a in arms {
                let _ = self.expr(&a.body, expect);
            }
            return TExpr::err(span);
        }
        // a constant scrutinee is treated as an unknown value of its type (exhaustiveness is type-driven)
        let constant = sc.term.as_ref().map(|t| t.is_const()).unwrap_or(false);
        let (place, pre) = self.spill_place_ex(sc, "match", !constant);
        let base = self.fx.env.clone();
        struct ArmOut {
            test: Option<TExpr>,
            binds: Vec<TStmt>,
            guard: Option<TExpr>,
            body: TExpr,
            env: Env,
        }
        let mut outs: Vec<ArmOut> = Vec::new();
        let mut prior_neg: Vec<Formula> = Vec::new();
        let mut unguarded: Vec<Formula> = Vec::new();
        for a in arms {
            self.fx.env = base.clone();
            for f in &prior_neg {
                self.add_fact(f.clone());
            }
            self.push_scope();
            let mut binds = Vec::new();
            let info = self.pattern(&a.pat, &place, &mut binds, false, false);
            self.add_fact(info.form.clone());
            let mut guard = None;
            let mut gform = Formula::True;
            if let Some(g) = &a.guard {
                let (gt, gf) = self.cond_expr(g);
                self.add_fact(gf.clone());
                gform = gf;
                guard = Some(gt);
            }
            let body = self.expr(&a.body, expect);
            self.consume(&body);
            self.pop_scope();
            let env = self.fx.env.clone();
            if guard.is_none() {
                prior_neg.push(sv::not(&info.form));
                unguarded.push(info.form.clone());
            }
            let _ = gform;
            outs.push(ArmOut { test: info.test, binds, guard, body, env });
        }
        self.fx.env = base.clone();
        // exhaustiveness
        let cover = sv::or(unguarded.clone());
        if !self.waived() && !self.holds(&cover) {
            let t = self.show_ty(&place.ty);
            self.err("T0002", span, &[("missing", "some values".into()), ("type", t)]);
        }
        // result type
        let union_expect = expect.filter(|t| matches!(t.base(), Ty::Union(_))).cloned();
        let mut ty = Ty::Never;
        for o in &outs {
            ty = if let Some(u) = &union_expect {
                u.clone()
            } else {
                self.join_ty(&ty, &o.body.ty, span)
            };
        }
        let mut branches = Vec::new();
        for o in outs.iter_mut() {
            if let Some(u) = &union_expect {
                let b = std::mem::replace(&mut o.body, TExpr::unit(span));
                o.body = self.coerce_in_env_pub(b, u, span, &o.env.clone());
            }
            branches.push((o.env.clone(), o.body.term.clone()));
        }
        let scalar = if ty.is_scalar() { Some(ty.clone()) } else { None };
        let result = self.join(&base, branches, scalar.as_ref());
        // lower to TIR
        let any_guard = outs.iter().any(|o| o.guard.is_some());
        let n = outs.len();
        let lowered = if !any_guard {
            let mut acc: Option<TExpr> = None;
            for (i, o) in outs.into_iter().enumerate().rev() {
                let body = self.wrap_pre(o.binds, o.body);
                let is_last = i == n - 1;
                acc = Some(match (o.test, acc) {
                    (Some(t), Some(rest)) => {
                        let mut e = TExpr::new(TKind::If(Box::new(t), Box::new(body), Some(Box::new(rest))), ty.clone(), span);
                        e.span = span;
                        e
                    }
                    (Some(t), None) => {
                        let _ = is_last;
                        TExpr::new(TKind::If(Box::new(t), Box::new(body), None), ty.clone(), span)
                    }
                    (None, _) => body,
                });
            }
            acc.unwrap_or_else(|| TExpr::unit(span))
        } else {
            // flag-based lowering supports guards that fall through
            let flag = self.new_local_id();
            self.ctx.local_names.insert(flag, "$matched".into());
            self.fx.locals.insert(flag, LocalInfo { id: flag, name: "$matched".into(), ty: Ty::Bool, mutable: true, binder: span, sig_param: false, depth: 0, is_param: false, is_binding: false });
            let res = self.new_local_id();
            self.ctx.local_names.insert(res, "$result".into());
            self.fx.locals.insert(res, LocalInfo { id: res, name: "$result".into(), ty: ty.clone(), mutable: true, binder: span, sig_param: false, depth: 0, is_param: false, is_binding: false });
            let mut stmts = vec![
                TStmt::Let { local: flag, ty: Ty::Bool, init: Some(TExpr::new(TKind::Bool(false), Ty::Bool, span)) },
                TStmt::Let { local: res, ty: ty.clone(), init: None },
            ];
            let local = |id: LocalId, t: &Ty| TExpr::new(TKind::Local(id), t.clone(), span);
            for o in outs {
                let not_matched = TExpr::new(TKind::Unary(UnOp::Not, Box::new(local(flag, &Ty::Bool))), Ty::Bool, span);
                let cond = match o.test {
                    Some(t) => TExpr::new(TKind::And(Box::new(not_matched), Box::new(t)), Ty::Bool, span),
                    None => not_matched,
                };
                let set_flag = TStmt::Assign { place: local(flag, &Ty::Bool), value: TExpr::new(TKind::Bool(true), Ty::Bool, span) };
                let set_res = if matches!(o.body.ty.base(), Ty::Void | Ty::Never) { TStmt::Expr(o.body.clone()) } else { TStmt::Assign { place: local(res, &ty), value: o.body.clone() } };
                let inner_run = TExpr::new(TKind::Block(vec![set_flag, set_res], None), Ty::Void, span);
                let inner = match o.guard {
                    Some(g) => TExpr::new(TKind::If(Box::new(g), Box::new(inner_run), None), Ty::Void, span),
                    None => inner_run,
                };
                let mut body_stmts = o.binds;
                body_stmts.push(TStmt::Expr(inner));
                let guarded = TExpr::new(TKind::Block(body_stmts, None), Ty::Void, span);
                stmts.push(TStmt::Expr(TExpr::new(TKind::If(Box::new(cond), Box::new(guarded), None), Ty::Void, span)));
            }
            let tail = if matches!(ty.base(), Ty::Void | Ty::Never) { None } else { Some(Box::new(local(res, &ty))) };
            TExpr::new(TKind::Block(stmts, tail), ty.clone(), span)
        };
        let mut r = self.wrap_pre(pre, lowered);
        r.ty = if self.fx.env.dead { Ty::Never } else { ty };
        if r.ty.is_scalar() {
            r.term = result;
        }
        r
    }

    pub fn coerce_in_env_pub(&mut self, te: TExpr, target: &Ty, span: Span, env: &Env) -> TExpr {
        let saved = std::mem::replace(&mut self.fx.env, env.clone());
        let r = self.coerce(te, target, span);
        let _ = std::mem::replace(&mut self.fx.env, saved);
        r
    }

    // ---- places ----

    pub fn place_expr(&mut self, e: &Expr) -> TExpr {
        if let ExprKind::Path(segs) = &e.kind {
            if segs.len() == 1 {
                if let Some(id) = self.lookup_local(&segs[0]) {
                    let li = self.local_info(id);
                    let mut t = TExpr::new(TKind::Local(id), li.ty.clone(), e.span);
                    if li.ty.is_scalar() {
                        t.term = self.local_term(id);
                    }
                    return t;
                }
            }
        }
        self.expr(e, None)
    }

    pub fn expr_data(&mut self, e: &Expr, expect: Option<&Ty>) -> TExpr {
        let span = e.span;
        match &e.kind {
            ExprKind::Field(b, name) => self.field_access(b, name, span),
            ExprKind::TupleField(b, i) => self.tuple_field(b, *i as usize, span),
            ExprKind::Deref(inner) => {
                let p = self.expr(inner, None);
                self.deref_value(p, span)
            }
            ExprKind::Ref { mutable, inner } => self.ref_expr(*mutable, inner, span),
            ExprKind::Call(f, args) => self.call_expr(f, args, span, expect),
            ExprKind::GArgs(base, args) => self.garg_value(e, base, args, span, expect),
            ExprKind::Tuple(items) => {
                let hints: Vec<Option<Ty>> = match expect.map(|t| t.base()) {
                    Some(Ty::Tuple(ts)) if ts.len() == items.len() => ts.iter().map(|t| Some(t.clone())).collect(),
                    _ => vec![None; items.len()],
                };
                let mut vs = Vec::new();
                for (i, h) in items.iter().zip(hints.iter()) {
                    let te = self.expr(i, h.as_ref());
                    self.consume(&te);
                    vs.push(te);
                }
                let ty = Ty::Tuple(vs.iter().map(|v| self.infer_binding_ty(v)).collect());
                let borrows = vs.iter().flat_map(|v| v.borrows.clone()).collect();
                let mut t = TExpr::new(TKind::Tuple(vs), ty, span);
                t.borrows = borrows;
                t
            }
            ExprKind::Array(items) => {
                let hint = match expect.map(|t| t.base()) {
                    Some(Ty::Array(e, _)) => Some((**e).clone()),
                    _ => None,
                };
                let mut vs: Vec<TExpr> = Vec::new();
                for i in items {
                    let h = hint.clone().or_else(|| vs.first().map(|v| v.ty.clone()));
                    let te = self.expr(i, h.as_ref());
                    let te = match &h {
                        Some(h) if !vs.is_empty() || hint.is_some() => self.coerce(te, h, i.span),
                        _ => te,
                    };
                    self.consume(&te);
                    vs.push(te);
                }
                let elem = match vs.first() {
                    Some(f) => hint.unwrap_or_else(|| self.infer_binding_ty(f)),
                    None => hint.unwrap_or(Ty::Err),
                };
                if vs.is_empty() && elem.is_err() {
                    self.err("T0004", span, &[("param", "element type".into()), ("fn", "array literal".into())]);
                }
                let n = vs.len() as u128;
                TExpr::new(TKind::Array(vs), Ty::Array(Box::new(elem), Len::Const(n)), span)
            }
            ExprKind::Repeat(v, n) => {
                let hint = match expect.map(|t| t.base()) {
                    Some(Ty::Array(e, _)) => Some((**e).clone()),
                    _ => None,
                };
                let te = self.expr(v, hint.as_ref());
                let te = match &hint {
                    Some(h) => self.coerce(te, h, v.span),
                    None => te,
                };
                let ety = self.infer_binding_ty(&te);
                let cnt = self.eval_len(n);
                if !self.is_copy(&ety) && !ety.is_err() {
                    let t = self.show_ty(&ety);
                    self.err("T0003", v.span, &[("type", t), ("trait", "Copy".into()), ("context", "a repeated array element".into())]);
                }
                match cnt {
                    Len::Const(c) => TExpr::new(TKind::Repeat(Box::new(te), c), Ty::Array(Box::new(ety), Len::Const(c)), span),
                    Len::Term(_) => {
                        let t = self.show_ty(&Ty::Array(Box::new(ety), Len::Const(0)));
                        self.err("T0009", n.span, &[("type", t)]);
                        TExpr::err(span)
                    }
                }
            }
            ExprKind::StructLit { path, fields } => self.struct_lit(path, fields, span, expect),
            ExprKind::Lambda { params, body, .. } => self.lambda_expr(params, body, span, expect),
            ExprKind::PtrTy { .. } => {
                let t = self.eval_ty(e);
                TExpr::new(TKind::Unit, Ty::TypeVal(Box::new(t)), span)
            }
            _ => {
                self.err("T0017", span, &[("expr", self.snippet(span)), ("detail", "this expression is not valid here".into())]);
                TExpr::err(span)
            }
        }
    }

    pub fn unwrap_wrapper(&mut self, te: TExpr) -> TExpr {
        if let Ty::Adt(i, _) = te.ty.base() {
            if let TAdtKind::Wrapper(inner) = self.out.adts[*i].kind.clone() {
                let span = te.span;
                let mut r = TExpr::new(TKind::Wrap(Box::new(te.clone())), inner, span);
                r.borrows = te.borrows.clone();
                return r;
            }
        }
        te
    }

    pub fn deref_value(&mut self, p: TExpr, span: Span) -> TExpr {
        if p.ty.is_err() {
            return p;
        }
        let p = self.unwrap_wrapper(p);
        let p = if let Ty::Union(_) = p.ty.base() { self.narrow_union(p, span) } else { p };
        match p.ty.base().clone() {
            Ty::Ptr { mutable, inner, .. } => {
                if inner.is_unsized() {
                    let t = self.show_ty(&inner);
                    self.err("T0009", span, &[("type", t)]);
                    return TExpr::err(span);
                }
                let mut d = TExpr::new(TKind::Deref(Box::new(p.clone())), (*inner).clone(), span);
                d.borrows = p.borrows.clone();
                if inner.is_scalar() {
                    let r = inner.range();
                    let t = match (mutable, self.place_key(&p)) {
                        (false, Some(k)) => self.ctx.lin(Key::Deref(Box::new(k)), r),
                        _ => self.fresh_for(&inner),
                    };
                    self.add_type_facts(&inner, &t);
                    d.term = Some(t);
                }
                d
            }
            _ => {
                let t = self.show_ty(&p.ty);
                self.t0001(span, &Ty::ptr(false, Ty::Err), &p.ty, &format!("cannot dereference `{t}`"));
                TExpr::err(span)
            }
        }
    }

    fn length_of(&mut self, p: &TExpr) -> Option<Lin> {
        match p.ty.base().clone() {
            Ty::Array(_, Len::Const(n)) => Some(Lin::constant(n as i128)),
            Ty::Array(_, Len::Term(l)) => Some(l),
            Ty::Ptr { inner, .. } => match inner.base().clone() {
                Ty::Array(_, Len::Const(n)) => Some(Lin::constant(n as i128)),
                Ty::Array(_, Len::Term(l)) => Some(l),
                Ty::Slice(_) | Ty::Str => {
                    let key = self.place_key(p).or_else(|| self.arg_key(p));
                    Some(match key {
                        Some(k) => self.ctx.lin(Key::Len(Box::new(k)), Some((0, IntTy::USize.max()))),
                        None => self.ctx.fresh(Some((0, IntTy::USize.max()))),
                    })
                }
                _ => None,
            },
            _ => None,
        }
    }

    fn field_access(&mut self, base: &Expr, name: &str, span: Span) -> TExpr {
        let mut b = self.expr(base, None);
        if b.ty.is_err() {
            return b;
        }
        // `.length` of arrays, slices and strings
        if name == "length" {
            let is_len_ty = |t: &Ty| matches!(t.base(), Ty::Array(..)) || matches!(t.base(), Ty::Ptr { inner, .. } if matches!(inner.base(), Ty::Slice(_) | Ty::Str | Ty::Array(..)));
            if is_len_ty(&b.ty) {
                // a symbolic length has no run-time representation
                let symbolic = match b.ty.base() {
                    Ty::Array(_, Len::Term(_)) => true,
                    Ty::Ptr { inner, .. } => matches!(inner.base(), Ty::Array(_, Len::Term(_))),
                    _ => false,
                };
                if symbolic {
                    let t = self.show_ty(&b.ty);
                    self.err("T0017", span, &[("expr", self.snippet(span)), ("detail", format!("the length of `{t}` is only known to the type checker; use a slice to read it at run time"))]);
                    return TExpr::err(span);
                }
                let l = self.length_of(&b);
                let mut r = TExpr::new(TKind::Unit, Ty::usize(), span);
                r.kind = TKind::Field(Box::new(b), usize::MAX);
                r.term = l;
                return r;
            }
        }
        loop {
            b = self.unwrap_wrapper(b);
            match b.ty.base().clone() {
                Ty::Ptr { inner, .. } if !inner.is_unsized() => {
                    b = self.deref_value(b, span);
                }
                Ty::Union(ms) => {
                    // find the unique member declaring this field
                    let cands: Vec<usize> = ms.iter().enumerate().filter(|(_, m)| self.struct_field(m, name).is_some()).map(|(i, _)| i).collect();
                    if cands.len() == 1 {
                        let (place, pre) = self.spill_place(b.clone(), "union");
                        let tag = self.tag_term(&place, ms.len());
                        let ok = match &tag {
                            Some(t) => self.waived() || self.holds(&sv::eq(t, &Lin::constant(cands[0] as i128))),
                            None => self.waived(),
                        };
                        if !ok {
                            let t = self.show_ty(&b.ty);
                            self.err("T0014", span, &[("name", name.to_string()), ("type", t), ("detail", "the value may be another member of the union".into())]);
                            return TExpr::err(span);
                        }
                        let m = self.union_get(place, cands[0], &ms);
                        let m = self.wrap_pre(pre, m);
                        b = m;
                        continue;
                    }
                    let t = self.show_ty(&b.ty);
                    self.err("T0014", span, &[("name", name.to_string()), ("type", t), ("detail", "no unique member of the union has this field".into())]);
                    return TExpr::err(span);
                }
                Ty::Adt(i, _) => {
                    let fields = match &self.out.adts[i].kind {
                        TAdtKind::Struct { fields, .. } => fields.clone(),
                        _ => Vec::new(),
                    };
                    return match fields.iter().position(|f| f.0 == name) {
                        Some(idx) => {
                            let fty = fields[idx].1.clone();
                            self.field_place(&b, idx, &fty, span)
                        }
                        None => {
                            let t = self.show_ty(&b.ty);
                            self.err("T0014", span, &[("name", name.to_string()), ("type", t), ("detail", "the struct has no such field".into())]);
                            TExpr::err(span)
                        }
                    };
                }
                _ => {
                    let t = self.show_ty(&b.ty);
                    self.err("T0014", span, &[("name", name.to_string()), ("type", t), ("detail", "this type has no fields".into())]);
                    return TExpr::err(span);
                }
            }
        }
    }

    fn struct_field(&self, m: &Ty, name: &str) -> Option<usize> {
        if let Ty::Adt(i, _) = m.base() {
            if let TAdtKind::Struct { fields, .. } = &self.out.adts[*i].kind {
                return fields.iter().position(|f| f.0 == name);
            }
        }
        None
    }

    fn tuple_field(&mut self, base: &Expr, idx: usize, span: Span) -> TExpr {
        let mut b = self.expr(base, None);
        if b.ty.is_err() {
            return b;
        }
        loop {
            match b.ty.base().clone() {
                Ty::Ptr { inner, .. } if !inner.is_unsized() => b = self.deref_value(b, span),
                Ty::Tuple(ts) => {
                    return match ts.get(idx) {
                        Some(t) => {
                            let t = t.clone();
                            self.field_place(&b, idx, &t, span)
                        }
                        None => {
                            let ty = self.show_ty(&b.ty);
                            self.err("T0014", span, &[("name", idx.to_string()), ("type", ty), ("detail", "the tuple has fewer elements".into())]);
                            TExpr::err(span)
                        }
                    };
                }
                _ => {
                    let ty = self.show_ty(&b.ty);
                    self.err("T0014", span, &[("name", idx.to_string()), ("type", ty), ("detail", "this type is not a tuple".into())]);
                    return TExpr::err(span);
                }
            }
        }
    }

    fn ref_expr(&mut self, mutable: bool, inner: &Expr, span: Span) -> TExpr {
        let place = self.expr(inner, None);
        if place.ty.is_err() {
            return place;
        }
        self.borrow_place(place, mutable, span)
    }

    pub fn borrow_place(&mut self, place: TExpr, mutable: bool, span: Span) -> TExpr {
        if place.ty.is_err() {
            return place;
        }
        let (place, pre) = if self.is_place_expr(&place) { (place, Vec::new()) } else { self.spill_place(place, "tmp") };
        if mutable {
            self.check_assignable(&place, span);
        }
        let root = self.place_root(&place);
        if let Some(r) = root {
            let path = self.place_path(&place);
            self.check_access_path(r, path, if mutable { Access::MutBorrow } else { Access::SharedBorrow }, span);
        }
        let origin = match root {
            // module-level bindings live for the whole program
            Some(Root::Local(id)) if self.in_init() && self.local_info(id).depth <= 1 => Origin::Global,
            Some(Root::Local(id)) => Origin::Named(self.local_info(id).name),
            Some(Root::Global(_)) => Origin::Global,
            None => match &place.kind {
                TKind::Deref(p) => match p.ty.base() {
                    Ty::Ptr { origin, .. } => origin.clone(),
                    _ => Origin::Inferred,
                },
                _ => Origin::Inferred,
            },
        };
        let borrows = self.place_borrows(&place, mutable);
        for (r, m, path) in &borrows {
            self.fx.temp_loans.push(Loan { holder: None, root: Some(*r), mutable: *m, span, path: path.clone() });
        }
        // a mutable borrow may change the place: facts about it no longer hold
        if mutable {
            if let Some(Root::Local(id)) = root {
                self.bump(id);
            }
        }
        let ty = Ty::Ptr { mutable, origin, inner: Box::new(place.ty.clone()) };
        let mut r = TExpr::new(TKind::Ref { mutable, place: Box::new(place) }, ty, span);
        r.borrows = borrows;
        self.wrap_pre(pre, r)
    }

    pub fn ptr_add(&mut self, op: BinOp, lt: TExpr, rt: TExpr, span: Span) -> TExpr {
        let lt = if let Ty::Union(_) = lt.ty.base() { self.narrow_union(lt, span) } else { lt };
        let lt = self.unwrap_wrapper(lt);
        let Ty::Ptr { mutable, origin, inner } = lt.ty.base().clone() else {
            return TExpr::err(span);
        };
        if rt.ty.int().is_none() {
            self.t0001(rt.span, &Ty::usize(), &rt.ty, "pointer arithmetic needs an integer offset");
            return TExpr::err(span);
        }
        let elem = match inner.base().clone() {
            Ty::Array(e, _) | Ty::Slice(e) => Some(*e),
            _ => None,
        };
        let Some(elem) = elem else {
            // element-pointer arithmetic is unchecked
            if self.fx.unsafe_depth == 0 {
                self.err("U0001", span, &[("operation", "pointer arithmetic on an element pointer".into())]);
            } else {
                self.fx.used_unsafe = true;
            }
            let mut r = TExpr::new(TKind::PtrAdd(Box::new(lt.clone()), Box::new(if op == BinOp::Sub { self.neg_expr(rt) } else { rt })), lt.ty.clone(), span);
            r.borrows = lt.borrows.clone();
            return r;
        };
        if op == BinOp::Sub {
            if self.fx.unsafe_depth == 0 {
                self.err("U0001", span, &[("operation", "pointer subtraction".into())]);
            }
        }
        let len = self.length_of(&lt);
        match (&rt.term, &len) {
            (Some(i), Some(l)) => {
                let goal = sv::and(vec![sv::ge(i, &Lin::constant(0)), sv::lt(i, l)]);
                let (idx, length) = (self.snippet(rt.span), self.ctx.render_lin(l));
                self.oblige(goal, span, "R0003", vec![("index", idx), ("length", length)]);
            }
            _ => {
                if !self.waived() {
                    let idx = self.snippet(rt.span);
                    self.err("R0003", span, &[("index", idx), ("length", "its length".into())]);
                }
            }
        }
        let ty = Ty::Ptr { mutable, origin, inner: Box::new(elem) };
        let mut r = TExpr::new(TKind::PtrAdd(Box::new(lt.clone()), Box::new(rt)), ty, span);
        r.borrows = lt.borrows.clone();
        r
    }

    fn neg_expr(&mut self, x: TExpr) -> TExpr {
        let span = x.span;
        let ty = x.ty.clone();
        let mut r = TExpr::new(TKind::Unary(UnOp::Neg, Box::new(x.clone())), ty, span);
        r.term = x.term.map(|t| t.neg());
        r
    }

    // ---- struct literals ----

    fn struct_lit(&mut self, path: &Expr, fields: &[FieldInit], span: Span, expect: Option<&Ty>) -> TExpr {
        let (base, gargs): (&Expr, &[Expr]) = match &path.kind {
            ExprKind::GArgs(b, a) => (b, a),
            _ => (path, &[]),
        };
        let ExprKind::Path(segs) = &base.kind else {
            self.err("T0017", span, &[("expr", "struct".into()), ("detail", "expected a struct name".into())]);
            return TExpr::err(span);
        };
        let item = if segs.len() == 1 {
            self.modules[self.fx.module].used_names.insert(segs[0].clone());
            self.lookup_item(&segs[0])
        } else {
            self.qualified_item(segs, span)
        };
        let def = match item {
            Some(Item::Adt(d)) => d,
            Some(_) => {
                self.err("T0017", span, &[("expr", segs.join("::")), ("detail", "not a struct".into())]);
                return TExpr::err(span);
            }
            None => {
                if segs.len() == 1 && self.fx.generics.contains_key(&segs[0]) {
                    // a generic parameter bound to a struct type
                    if let Some(GBind::Ty(t)) = self.fx.generics.get(&segs[0]).cloned() {
                        return self.struct_lit_of(&t, fields, span);
                    }
                }
                self.err("N0001", base.span, &[("name", segs.join("::"))]);
                return TExpr::err(span);
            }
        };
        let gps = self.adts[def].gparams.clone();
        let ty = if gps.is_empty() {
            self.adt_inst(def, Vec::new(), span)
        } else if !gargs.is_empty() {
            match self.eval_targs(&gps, gargs, span, &self.adts[def].name.clone()) {
                Some(t) => self.adt_inst(def, t, span),
                None => return TExpr::err(span),
            }
        } else if let Some(t) = self.adt_from_expect(def, expect) {
            t
        } else {
            // infer from fields whose declared type is exactly a generic parameter
            let decl_fields = self.adts[def].fields.clone();
            let mut bound: Vec<Option<Ty>> = vec![None; gps.len()];
            for f in fields {
                let Some(df) = decl_fields.iter().find(|d| d.name == f.name) else { continue };
                if let ExprKind::Path(p) = &df.ty.kind {
                    if p.len() == 1 {
                        if let Some(gi) = gps.iter().position(|g| g.name == p[0]) {
                            if bound[gi].is_none() {
                                let te = match &f.value {
                                    Some(v) => self.expr(v, None),
                                    None => self.path_value(&Expr::new(ExprKind::Path(vec![f.name.clone()]), f.span), &[f.name.clone()], None),
                                };
                                bound[gi] = Some(self.infer_binding_ty(&te));
                            }
                        }
                    }
                }
            }
            if bound.iter().any(|b| b.is_none()) {
                let missing = gps.iter().zip(bound.iter()).find(|(_, b)| b.is_none()).map(|(g, _)| g.name.clone()).unwrap_or_default();
                self.err("T0004", span, &[("param", missing), ("fn", segs.join("::"))]);
                return TExpr::err(span);
            }
            self.adt_inst(def, bound.into_iter().map(|b| b.unwrap()).collect(), span)
        };
        self.struct_lit_of(&ty, fields, span)
    }

    fn adt_from_expect(&mut self, def: usize, expect: Option<&Ty>) -> Option<Ty> {
        let e = expect?;
        let cands: Vec<Ty> = match e.base() {
            Ty::Union(ms) => ms.clone(),
            t => vec![t.clone()],
        };
        for c in cands {
            if let Ty::Adt(i, args) = c.base() {
                if self.adt_info[*i].def == def {
                    return Some(Ty::Adt(*i, args.clone()));
                }
            }
        }
        None
    }

    fn struct_lit_of(&mut self, ty: &Ty, fields: &[FieldInit], span: Span) -> TExpr {
        if ty.is_err() {
            return TExpr::err(span);
        }
        let Ty::Adt(i, _) = ty else {
            self.err("T0017", span, &[("expr", self.show_ty(ty)), ("detail", "not a struct".into())]);
            return TExpr::err(span);
        };
        let decl = match &self.out.adts[*i].kind {
            TAdtKind::Struct { fields, .. } => fields.clone(),
            TAdtKind::Wrapper(_) => {
                self.err("T0017", span, &[("expr", self.show_ty(ty)), ("detail", "a `then` type has no fields".into())]);
                return TExpr::err(span);
            }
        };
        let mut vals: Vec<Option<TExpr>> = vec![None; decl.len()];
        let mut order: Vec<usize> = Vec::new();
        for f in fields {
            let Some(idx) = decl.iter().position(|d| d.0 == f.name) else {
                let t = self.show_ty(ty);
                self.err("T0014", f.span, &[("name", f.name.clone()), ("type", t), ("detail", "the struct has no such field".into())]);
                if let Some(v) = &f.value {
                    let _ = self.expr(v, None);
                }
                continue;
            };
            if vals[idx].is_some() {
                self.err("N0002", f.span, &[("name", f.name.clone())]);
                continue;
            }
            let fty = decl[idx].1.clone();
            let te = match &f.value {
                Some(v) => self.expr(v, Some(&fty)),
                None => self.path_value(&Expr::new(ExprKind::Path(vec![f.name.clone()]), f.span), &[f.name.clone()], Some(&fty)),
            };
            let sp = f.value.as_ref().map(|v| v.span).unwrap_or(f.span);
            let te = self.coerce(te, &fty, sp);
            self.consume(&te);
            vals[idx] = Some(te);
            order.push(idx);
        }
        for (k, d) in decl.iter().enumerate() {
            if vals[k].is_none() && !fields.is_empty() || (vals[k].is_none() && fields.is_empty()) {
                let t = self.show_ty(ty);
                self.err("T0016", span, &[("name", d.0.clone()), ("type", t)]);
            }
        }
        if vals.iter().any(|v| v.is_none()) {
            return TExpr::err(span);
        }
        let borrows = vals.iter().flatten().flat_map(|v| v.borrows.clone()).collect();
        // keep source evaluation order when it differs from declaration order
        let in_decl_order = order.windows(2).all(|w| w[0] < w[1]);
        let mut r;
        if in_decl_order || order.len() < 2 {
            r = TExpr::new(TKind::Struct(vals.into_iter().map(|v| v.unwrap()).collect()), ty.clone(), span);
        } else {
            let mut pre = Vec::new();
            let mut spilled: Vec<Option<TExpr>> = vec![None; vals.len()];
            for idx in &order {
                let v = vals[*idx].take().unwrap();
                let id = self.new_local_id();
                self.ctx.local_names.insert(id, "$field".into());
                self.fx.locals.insert(id, LocalInfo { id, name: "$field".into(), ty: v.ty.clone(), mutable: false, binder: span, sig_param: false, depth: 0, is_param: false, is_binding: false });
                let lty = v.ty.clone();
                let mut loc = TExpr::new(TKind::Local(id), lty.clone(), span);
                loc.term = v.term.clone();
                loc.form = v.form.clone();
                pre.push(TStmt::Let { local: id, ty: lty, init: Some(v) });
                spilled[*idx] = Some(loc);
            }
            let s = TExpr::new(TKind::Struct(spilled.into_iter().map(|v| v.unwrap()).collect()), ty.clone(), span);
            r = TExpr::new(TKind::Block(pre, Some(Box::new(s))), ty.clone(), span);
        }
        r.borrows = borrows;
        r
    }

    fn garg_value(&mut self, e: &Expr, base: &Expr, args: &[Expr], span: Span, expect: Option<&Ty>) -> TExpr {
        if let ExprKind::Path(segs) = &base.kind {
            if segs.len() == 1 && matches!(segs[0].as_str(), "SizeOf" | "AlignOf") && self.lookup_item(&segs[0]).is_none() {
                if args.len() != 1 {
                    self.err("T0013", span, &[("fn", segs[0].clone()), ("expected", "1".into()), ("found", args.len().to_string())]);
                    return TExpr::err(span);
                }
                let t = self.eval_ty(&args[0]);
                if t.is_err() {
                    return TExpr::err(span);
                }
                return match self.layout(&t) {
                    Some((s, a)) => {
                        let v = if segs[0] == "SizeOf" { s } else { a } as i128;
                        let mut r = TExpr::new(TKind::Int(v), Ty::usize(), span);
                        r.term = Some(Lin::constant(v));
                        r
                    }
                    None => {
                        let ts = self.show_ty(&t);
                        self.err("T0009", args[0].span, &[("type", ts)]);
                        TExpr::err(span)
                    }
                };
            }
            // generic function or type used as a value
            return self.generic_item_value(e, segs, args, span, expect);
        }
        self.err("T0017", span, &[("expr", self.snippet(span)), ("detail", "this expression cannot take generic arguments".into())]);
        TExpr::err(span)
    }
}

pub fn diag_dummy() -> Diagnostic {
    Diagnostic::new("W0003", Span::DUMMY).build()
}
