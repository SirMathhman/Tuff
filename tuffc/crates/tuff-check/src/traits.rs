//! Traits: satisfactions, bounds, language traits, trait objects, operators.

use crate::calls::GKind;
use crate::checker::*;
use crate::ctx::Bind;
use crate::tir::*;
use crate::ty::*;
use std::collections::HashMap;
use tuff_diag::Span;
use tuff_syntax::ast::*;

pub fn is_lang_trait(n: &str) -> bool {
    matches!(n, "Copy" | "Eq" | "Ord" | "Add" | "Sub" | "Mul" | "Div" | "Rem" | "BitAnd" | "BitOr" | "BitXor" | "Shl" | "Shr" | "Neg" | "Not")
}

fn op_trait(op: BinOp) -> Option<(&'static str, &'static str)> {
    Some(match op {
        BinOp::Add => ("Add", "add"),
        BinOp::Sub => ("Sub", "sub"),
        BinOp::Mul => ("Mul", "mul"),
        BinOp::Div => ("Div", "div"),
        BinOp::Rem => ("Rem", "rem"),
        BinOp::BitAnd => ("BitAnd", "bitand"),
        BinOp::BitOr => ("BitOr", "bitor"),
        BinOp::BitXor => ("BitXor", "bitxor"),
        BinOp::Shl => ("Shl", "shl"),
        BinOp::Shr => ("Shr", "shr"),
        _ => return None,
    })
}

fn lang_methods(trait_name: &str) -> &'static [&'static str] {
    match trait_name {
        "Eq" => &["eq"],
        "Ord" => &["cmp"],
        "Add" => &["add"],
        "Sub" => &["sub"],
        "Mul" => &["mul"],
        "Div" => &["div"],
        "Rem" => &["rem"],
        "BitAnd" => &["bitand"],
        "BitOr" => &["bitor"],
        "BitXor" => &["bitxor"],
        "Shl" => &["shl"],
        "Shr" => &["shr"],
        "Neg" => &["neg"],
        "Not" => &["not"],
        _ => &[],
    }
}

impl<'l> Checker<'l> {
    /// Process every `trait X satisfies T;` of a module.
    pub fn process_satisfies(&mut self, m: usize) {
        let stmts = self.modules[m].stmts.clone();
        let mut fx = Fx::new(m);
        fx.no_obligations = true;
        let saved = std::mem::replace(&mut self.fx, fx);
        // Copy first (other satisfactions may depend on it), iterated for field dependencies
        let sats: Vec<&SatisfiesDecl> = stmts.iter().filter_map(|s| if let Stmt::Satisfies(x) = s { Some(x) } else { None }).collect();
        for pass in 0..2 {
            for s in &sats {
                if Self::trait_head(&s.trait_ref).0 == "Copy" && self.lookup_item("Copy").is_none() {
                    self.process_one_satisfies(s, pass == 1);
                }
            }
        }
        for s in &sats {
            if !(Self::trait_head(&s.trait_ref).0 == "Copy" && self.lookup_item("Copy").is_none()) {
                self.process_one_satisfies(s, true);
            }
        }
        self.fx = saved;
    }

    fn trait_head(e: &Expr) -> (String, &[Expr]) {
        match &e.kind {
            ExprKind::Path(p) => (p.join("::"), &[]),
            ExprKind::GArgs(b, a) => match &b.kind {
                ExprKind::Path(p) => (p.join("::"), a.as_slice()),
                _ => ("?".into(), &[]),
            },
            _ => ("?".into(), &[]),
        }
    }

    fn process_one_satisfies(&mut self, s: &SatisfiesDecl, report: bool) {
        let (tname, targs_e) = Self::trait_head(&s.trait_ref);
        let trait_id = match self.lookup_item(&tname) {
            Some(Item::Trait(t)) => Some(t),
            Some(_) => {
                if report {
                    self.err("T0017", s.trait_ref.span, &[("expr", tname.clone()), ("detail", "not a trait".into())]);
                }
                return;
            }
            None => None,
        };
        if trait_id.is_none() && !is_lang_trait(&tname) {
            if report {
                self.err("N0001", s.trait_ref.span, &[("name", tname)]);
            }
            return;
        }
        let ty = self.eval_ty(&s.ty);
        if ty.is_err() {
            return;
        }
        let mut targs = Vec::new();
        for a in targs_e {
            targs.push(self.eval_ty(a));
        }
        // duplicates
        for i in 0..self.sats.len() {
            let same_trait = self.sats[i].trait_id == trait_id && self.sats[i].trait_name == tname;
            if same_trait {
                let st = self.sats[i].ty.clone();
                if self.ty_eq_base(&st, &ty) {
                    if report && !self.sats[i].methods.is_empty() || trait_id.is_some() || tname != "Copy" {
                        let (t, tr) = (self.show_ty(&ty), tname.clone());
                        self.err("T0010", s.span, &[("trait", tr), ("type", t)]);
                    }
                    return;
                }
            }
        }
        if tname == "Copy" && trait_id.is_none() {
            if let Ty::Adt(i, _) = &ty {
                let def = self.adt_info[*i].def;
                if self.adt_info[*i].then.is_some() || self.is_linear(&ty) {
                    if report {
                        let t = self.show_ty(&ty);
                        self.err("T0003", s.span, &[("type", t), ("trait", "Copy".into()), ("context", "a linear type".into())]);
                    }
                    return;
                }
                let fields: Vec<Ty> = match &self.out.adts[*i].kind {
                    TAdtKind::Struct { fields, .. } => fields.iter().map(|f| f.1.clone()).collect(),
                    TAdtKind::Wrapper(t) => vec![t.clone()],
                };
                self.copy_adts.insert(def);
                let all = fields.iter().all(|f| self.is_copy(f));
                if !all {
                    self.copy_adts.remove(&def);
                    if report {
                        let t = self.show_ty(&ty);
                        self.err("T0003", s.span, &[("type", t), ("trait", "Copy".into()), ("context", "a field that is not Copy".into())]);
                    }
                    return;
                }
            } else if report {
                let t = self.show_ty(&ty);
                self.err("T0003", s.span, &[("type", t), ("trait", "Copy".into()), ("context", "only structs can be declared Copy".into())]);
                return;
            }
            self.sats.push(SatDef { trait_name: tname, trait_id: None, trait_args: targs, ty, methods: Vec::new(), vtable: None });
            return;
        }
        if !report {
            return;
        }
        // method mapping
        let method_names: Vec<String> = match trait_id {
            Some(t) => self.traits[t].methods.iter().map(|m| m.name.clone()).collect(),
            None => lang_methods(&tname).iter().map(|s| s.to_string()).collect(),
        };
        let mut methods = Vec::new();
        for mname in &method_names {
            let fid = match &s.vtable {
                Some(vt) => match vt.iter().find(|(n, _)| n == mname) {
                    Some((_, e)) => self.resolve_fn_expr(e),
                    None => {
                        let (t, tr) = (self.show_ty(&ty), tname.clone());
                        self.err("T0011", s.span, &[("type", t), ("trait", tr), ("method", mname.clone()), ("problem", "is missing from the explicit vtable".into()), ("signature", "(see the trait)".into())]);
                        continue;
                    }
                },
                None => self.find_method_impl(mname, &ty),
            };
            match fid {
                Some(f) => methods.push((mname.clone(), f)),
                None => {
                    let (t, tr) = (self.show_ty(&ty), tname.clone());
                    self.err("T0011", s.span, &[("type", t), ("trait", tr), ("method", mname.clone()), ("problem", "has no matching function".into()), ("signature", format!("fn {mname}(this : ...)"))]);
                }
            }
        }
        if methods.len() != method_names.len() {
            return;
        }
        // signature check for user traits
        if let Some(t) = trait_id {
            let decls = self.traits[t].methods.clone();
            let tmod = self.traits[t].module;
            for (md, (_, f)) in decls.iter().zip(methods.iter()) {
                let expected = self.trait_method_sig(t, md, tmod, &targs, &ty);
                let actual = self.compute_sig(*f, &[], None);
                let ok = expected.params.len() == actual.params.len()
                    && expected.params.iter().zip(actual.params.iter()).all(|(a, b)| self.ty_eq_base(&a.1, &b.1))
                    && self.ty_eq_base(&expected.ret, &actual.ret);
                if !ok {
                    let (t, tr) = (self.show_ty(&ty), tname.clone());
                    let sig = format!("fn {}({}) : {}", md.name, expected.params.iter().map(|p| self.show_ty(&p.1)).collect::<Vec<_>>().join(", "), self.show_ty(&expected.ret));
                    self.err("T0011", s.span, &[("type", t), ("trait", tr), ("method", md.name.clone()), ("problem", "has a different signature".into()), ("signature", sig)]);
                    return;
                }
            }
        }
        self.sats.push(SatDef { trait_name: tname, trait_id, trait_args: targs, ty, methods, vtable: None });
    }

    pub fn resolve_fn_expr(&mut self, e: &Expr) -> Option<usize> {
        if let ExprKind::Path(p) = &e.kind {
            let item = if p.len() == 1 { self.lookup_item(&p[0]) } else { self.qualified_item(p, e.span) };
            if let Some(Item::Fn(f)) = item {
                return Some(f);
            }
            self.err("N0001", e.span, &[("name", p.join("::"))]);
        }
        None
    }

    fn find_method_impl(&mut self, name: &str, ty: &Ty) -> Option<usize> {
        let cands: Vec<usize> = self.modules[self.fx.module].names.iter().filter_map(|(n, it)| if let (Item::Fn(f), true) = (it, n == name) { Some(*f) } else { None }).collect();
        for f in cands {
            let d = self.fns[f].decl.clone();
            if !d.gparams.is_empty() {
                continue;
            }
            let sig = self.compute_sig(f, &[], None);
            if let Some((_, p0)) = sig.params.first() {
                let base = match p0.base() {
                    Ty::Ptr { inner, .. } => (**inner).clone(),
                    t => t.clone(),
                };
                if self.ty_eq_base(&base, ty) {
                    return Some(f);
                }
            }
        }
        None
    }

    fn trait_method_sig(&mut self, t: usize, md: &FnDecl, tmod: usize, targs: &[Ty], this: &Ty) -> Sig {
        let mut fx = Fx::new(tmod);
        fx.sig_mode = true;
        fx.no_obligations = true;
        fx.this_ty = Some(this.clone());
        let gps = self.traits[t].gparams.clone();
        for (gp, ta) in gps.iter().zip(targs.iter()) {
            fx.generics.insert(gp.name.clone(), GBind::Ty(ta.clone()));
        }
        let saved = std::mem::replace(&mut self.fx, fx);
        let mut params = Vec::new();
        for p in &md.params {
            let ty = self.eval_ty(&p.ty);
            self.declare_local(&p.name, ty.clone(), false, p.span, false);
            params.push((p.name.clone(), ty));
        }
        let ret = self.eval_ty(&md.ret);
        self.fx = saved;
        Sig { params, ret }
    }

    pub fn find_sat(&mut self, trait_name: &str, ty: &Ty) -> Option<usize> {
        for i in 0..self.sats.len() {
            if self.sats[i].trait_name == trait_name {
                let st = self.sats[i].ty.clone();
                if self.ty_eq_base(&st, ty) {
                    return Some(i);
                }
            }
        }
        None
    }

    pub fn satisfies_trait_named(&mut self, ty: &Ty, name: &str) -> bool {
        match name {
            "Copy" => return self.is_copy(ty),
            "Eq" => {
                if matches!(ty.base(), Ty::Int(_) | Ty::Bool | Ty::Char | Ty::F32 | Ty::F64 | Ty::Void | Ty::Ptr { .. } | Ty::FnPtr(..)) {
                    return true;
                }
            }
            "Ord" => {
                if matches!(ty.base(), Ty::Int(_) | Ty::Bool | Ty::Char) {
                    return true;
                }
            }
            _ => {}
        }
        // unions are Eq/Copy when all members are
        if let Ty::Union(ms) = ty.base().clone() {
            if name == "Eq" {
                return ms.iter().all(|m| self.satisfies_trait_named(m, "Eq"));
            }
        }
        self.find_sat(name, ty).is_some()
    }

    /// Verify generic bounds at an instantiation.
    pub fn check_bounds(&mut self, fid: usize, binds: &[(String, GBind)], span: Span) -> bool {
        let decl = self.fns[fid].decl.clone();
        let mut ok = true;
        let saved = std::mem::replace(&mut self.fx, {
            let mut f = Fx::new(self.fns[fid].module);
            f.no_obligations = true;
            f
        });
        let mut checks: Vec<(Ty, Vec<Expr>)> = Vec::new();
        for gp in &decl.gparams {
            if let GKind::Type(bounds) = self.gparam_kind(gp) {
                if bounds.is_empty() {
                    continue;
                }
                if let Some((_, GBind::Ty(t))) = binds.iter().find(|(n, _)| *n == gp.name) {
                    checks.push((t.clone(), bounds));
                }
            }
        }
        self.fx = saved;
        for (t, bounds) in checks {
            for b in bounds {
                if !self.bound_holds(&t, &b, fid) {
                    let ts = self.show_ty(&t);
                    let tr = self.snippet(b.span);
                    let tr = if tr.is_empty() { Self::trait_head(&b).0 } else { tr };
                    self.err("T0003", span, &[("type", ts), ("trait", tr), ("context", format!("calling `{}`", decl.name))]);
                    ok = false;
                }
            }
        }
        ok
    }

    fn bound_holds(&mut self, t: &Ty, b: &Expr, fid: usize) -> bool {
        if let ExprKind::Lambda { .. } = &b.kind {
            let saved = std::mem::replace(&mut self.fx, {
                let mut f = Fx::new(self.fns[fid].module);
                f.no_obligations = true;
                f
            });
            let want = self.eval_ty(b);
            self.fx = saved;
            let have = match t.base() {
                Ty::Closure(id) => {
                    let (p, r) = self.closure_sig(*id);
                    Ty::Callable(p, Box::new(r))
                }
                Ty::FnPtr(p, r) => Ty::Callable(p.clone(), r.clone()),
                other => other.clone(),
            };
            return self.ty_eq_base(&have, &want);
        }
        let (name, _) = Self::trait_head(b);
        match self.lookup_item_in(self.fns[fid].module, &name) {
            Some(Item::Trait(tid)) => {
                let tn = self.traits[tid].name.clone();
                match self.find_sat_for_trait(tid, t) {
                    Some(_) => true,
                    None => {
                        let _ = tn;
                        false
                    }
                }
            }
            _ => self.satisfies_trait_named(t, &name),
        }
    }

    pub fn lookup_item_in(&self, module: usize, name: &str) -> Option<Item> {
        self.modules[module].names.get(name).copied()
    }

    pub fn find_sat_for_trait(&mut self, tid: usize, ty: &Ty) -> Option<usize> {
        for i in 0..self.sats.len() {
            if self.sats[i].trait_id == Some(tid) {
                let st = self.sats[i].ty.clone();
                if self.ty_eq_base(&st, ty) {
                    return Some(i);
                }
            }
        }
        None
    }

    // ---- operators through language traits ----

    pub fn operator_trait(&mut self, op: BinOp, lt: TExpr, rt: TExpr, span: Span) -> TExpr {
        let Some((trait_name, mname)) = op_trait(op) else {
            self.t0001(span, &Ty::i32(), &lt.ty, "this operator is not defined for this type");
            return TExpr::err(span);
        };
        let Some(si) = self.find_sat(trait_name, &lt.ty) else {
            let t = self.show_ty(&lt.ty);
            self.err("T0003", span, &[("type", t), ("trait", trait_name.to_string()), ("context", "this operator".into())]);
            return TExpr::err(span);
        };
        let fid = self.sats[si].methods.iter().find(|(n, _)| n == mname).map(|m| m.1);
        let Some(fid) = fid else { return TExpr::err(span) };
        self.call_with_texprs(fid, vec![lt, rt], span)
    }

    /// `a == b` / `a != b` through a user `Eq` satisfaction.
    pub fn eq_call(&mut self, lt: TExpr, rt: TExpr, negate: bool, span: Span) -> TExpr {
        let Some(si) = self.find_sat("Eq", &lt.ty) else {
            let t = self.show_ty(&lt.ty);
            self.err("T0003", span, &[("type", t), ("trait", "Eq".into()), ("context", "comparison".into())]);
            return TExpr::err(span);
        };
        let Some(fid) = self.sats[si].methods.first().map(|m| m.1) else { return TExpr::err(span) };
        let (a, pa) = self.spill_place(lt, "eq");
        let (b, pb) = self.spill_place(rt, "eq");
        let ra = self.borrow_place_pub(a, false, span);
        let rb = self.borrow_place_pub(b, false, span);
        let call = self.call_with_texprs(fid, vec![ra, rb], span);
        let call = self.wrap_pre(pa, call);
        let call = self.wrap_pre(pb, call);
        if negate && !call.ty.is_err() {
            let mut n = TExpr::new(TKind::Unary(UnOp::Not, Box::new(call.clone())), Ty::Bool, span);
            n.form = call.form.clone().map(|f| tuff_solver::not(&f));
            return n;
        }
        call
    }

    /// Call a non-generic function with already evaluated arguments.
    pub fn call_with_texprs(&mut self, fid: usize, args: Vec<TExpr>, span: Span) -> TExpr {
        let sig = self.sig_of(fid, &[]);
        if sig.params.len() != args.len() {
            self.err("T0013", span, &[("fn", self.fns[fid].decl.name.clone()), ("expected", sig.params.len().to_string()), ("found", args.len().to_string())]);
            return TExpr::err(span);
        }
        let inst = self.instance(fid, &[], span);
        let mut pbinds: HashMap<String, Bind> = HashMap::new();
        let mut final_args = Vec::new();
        for (a, (pn, pt)) in args.into_iter().zip(sig.params.iter()) {
            let c = self.coerce_with(a, pt, span, Some(&pbinds));
            self.consume_arg(&c);
            pbinds.insert(pn.clone(), Bind { key: self.arg_key(&c), lin: c.term.clone() });
            final_args.push(c);
        }
        let ret = self.subst_ty(&sig.ret, &pbinds);
        let mut r = TExpr::new(TKind::Call { callee: inst, args: final_args }, ret.clone(), span);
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

    // ---- trait objects ----

    fn object_safe(&mut self, tid: usize) -> Option<String> {
        let decls = self.traits[tid].methods.clone();
        for m in decls {
            for (i, p) in m.params.iter().enumerate() {
                if i > 0 && expr_mentions_this(&p.ty) {
                    return Some(m.name.clone());
                }
            }
            if expr_mentions_this(&m.ret) {
                return Some(m.name.clone());
            }
        }
        None
    }

    pub fn make_dyn(&mut self, te: &TExpr, pointee: &Ty, tid: usize, targs: &[Ty], to: &Ty, _mutable: bool, span: Span) -> Option<TExpr> {
        if let Some(m) = self.object_safe(tid) {
            let tr = self.traits[tid].name.clone();
            self.err("T0018", span, &[("trait", tr), ("method", m)]);
            return Some(TExpr::err(span));
        }
        let _ = targs;
        let si = self.find_sat_for_trait(tid, pointee)?;
        let vt = match self.sats[si].vtable {
            Some(v) => v,
            None => {
                let methods: Vec<usize> = {
                    let ms = self.sats[si].methods.clone();
                    let mut v = Vec::new();
                    for (_, f) in ms {
                        v.push(self.instance(f, &[], span));
                    }
                    v
                };
                let idx = self.out.vtables.len();
                self.out.vtables.push(TVtable { trait_name: self.traits[tid].name.clone(), methods, self_ty: pointee.clone() });
                self.sats[si].vtable = Some(idx);
                idx
            }
        };
        self.ensure_dyn_trait(tid);
        let mut r = TExpr::new(TKind::MkDyn { ptr: Box::new(te.clone()), vtable: vt }, to.clone(), span);
        r.borrows = te.borrows.clone();
        Some(r)
    }

    pub fn ensure_dyn_trait(&mut self, tid: usize) {
        if self.out.dyn_traits.len() <= tid {
            self.out.dyn_traits.resize(tid + 1, Vec::new());
        }
        if !self.out.dyn_traits[tid].is_empty() {
            return;
        }
        let decls = self.traits[tid].methods.clone();
        let tmod = self.traits[tid].module;
        let mut table = Vec::new();
        for m in decls {
            let mut fx = Fx::new(tmod);
            fx.sig_mode = true;
            fx.no_obligations = true;
            fx.this_ty = Some(Ty::Err);
            let saved = std::mem::replace(&mut self.fx, fx);
            let mut ps = Vec::new();
            for (i, p) in m.params.iter().enumerate() {
                let ty = self.eval_ty(&p.ty);
                self.declare_local(&p.name, ty.clone(), false, p.span, false);
                if i > 0 {
                    ps.push(ty);
                }
            }
            let ret = self.eval_ty(&m.ret);
            self.fx = saved;
            table.push((m.name.clone(), ps, ret));
        }
        self.out.dyn_traits[tid] = table;
    }

    pub fn dyn_call(&mut self, obj: TExpr, tid: usize, _targs: Vec<Ty>, name: &str, args: &[Expr], span: Span) -> TExpr {
        self.ensure_dyn_trait(tid);
        let table = self.out.dyn_traits[tid].clone();
        let Some(k) = table.iter().position(|m| m.0 == name) else {
            let t = self.show_ty(&obj.ty);
            self.err("T0014", span, &[("name", name.to_string()), ("type", t), ("detail", "the trait has no such method".into())]);
            return TExpr::err(span);
        };
        let (_, ptys, ret) = table[k].clone();
        if ptys.len() != args.len() {
            self.err("T0013", span, &[("fn", name.to_string()), ("expected", ptys.len().to_string()), ("found", args.len().to_string())]);
            return TExpr::err(span);
        }
        let mut targs = Vec::new();
        for (a, pt) in args.iter().zip(ptys.iter()) {
            let te = self.expr(a, Some(pt));
            let te = self.coerce(te, pt, a.span);
            self.consume(&te);
            targs.push(te);
        }
        if self.in_init() {
            self.havoc_globals();
        }
        let mut r = TExpr::new(TKind::CallDyn { obj: Box::new(obj), method: k, args: targs }, ret.clone(), span);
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
}

fn expr_mentions_this(e: &Expr) -> bool {
    match &e.kind {
        ExprKind::Path(p) => p.len() == 1 && p[0] == "This",
        ExprKind::PtrTy { inner, .. } | ExprKind::Deref(inner) => expr_mentions_this(inner),
        ExprKind::GArgs(b, a) => expr_mentions_this(b) || a.iter().any(expr_mentions_this),
        ExprKind::Binary(_, a, b) | ExprKind::Repeat(a, b) => expr_mentions_this(a) || expr_mentions_this(b),
        ExprKind::Array(v) | ExprKind::Tuple(v) => v.iter().any(expr_mentions_this),
        ExprKind::Lambda { params, body, .. } => params.iter().any(|p| p.ty.as_ref().map(expr_mentions_this).unwrap_or(false)) || expr_mentions_this(body),
        _ => false,
    }
}
