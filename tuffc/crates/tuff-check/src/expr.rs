//! Expression checking: literals, names, operators, casts, control flow, statements.

use crate::checker::*;
use crate::ctx::Key;
use crate::tir::*;
use crate::ty::*;
use std::collections::HashSet;
use tuff_diag::{Diagnostic, Span};
use tuff_solver as sv;
use tuff_solver::{Formula, Lin};
use tuff_syntax::ast::*;

pub enum Access {
    Read,
    Write,
    MutBorrow,
    SharedBorrow,
    Move,
}

impl<'l> Checker<'l> {
    pub fn snippet(&self, span: Span) -> String {
        self.loader.snippet(span)
    }

    pub fn expr(&mut self, e: &Expr, expect: Option<&Ty>) -> TExpr {
        if let Some((sp, ty)) = self.fx.pred_value.clone() {
            if e.span == sp || matches!(e.kind, ExprKind::Hole) {
                if let Some(sub) = self.fx.pred_subst.clone() {
                    return sub;
                }
                let v = self.ctx.value_var();
                let mut t = TExpr::new(TKind::Unit, ty.clone(), e.span);
                t.term = Some(Lin::var(v));
                return t;
            }
        }
        self.depth += 1;
        if self.depth > 1500 {
            self.depth -= 1;
            self.err("T0017", e.span, &[("expr", self.snippet(e.span)), ("detail", "this expression is nested too deeply".into())]);
            return TExpr::err(e.span);
        }
        let r = self.expr_inner(e, expect);
        self.depth -= 1;
        r
    }

    fn expr_inner(&mut self, e: &Expr, expect: Option<&Ty>) -> TExpr {
        let span = e.span;
        match &e.kind {
            ExprKind::Int { val, suffix } => {
                if *val > i128::MAX as u128 {
                    self.err("L0005", span, &[("text", val.to_string())]);
                    return TExpr::err(span);
                }
                self.int_lit(*val as i128, suffix.as_deref(), expect, span)
            }
            ExprKind::Float { suffix, .. } => {
                let ty = match (suffix.as_deref(), expect.map(|t| t.base().clone())) {
                    (Some("F32"), _) => Ty::F32,
                    (Some(_), _) => Ty::F64,
                    (None, Some(Ty::F32)) => Ty::F32,
                    _ => Ty::F64,
                };
                let v = if let ExprKind::Float { val, .. } = &e.kind { *val } else { 0.0 };
                TExpr::new(TKind::Float(v), ty, span)
            }
            ExprKind::Bool(b) => {
                let mut t = TExpr::new(TKind::Bool(*b), Ty::Bool, span);
                t.term = Some(Lin::constant(*b as i128));
                t.form = Some(if *b { Formula::True } else { Formula::False });
                t
            }
            ExprKind::Char(c) => {
                let mut t = TExpr::new(TKind::Char(*c), Ty::Char, span);
                t.term = Some(Lin::constant(*c as i128));
                t
            }
            ExprKind::Str(s) => TExpr::new(TKind::Str(s.clone()), Ty::Ptr { mutable: false, origin: Origin::Global, inner: Box::new(Ty::Str) }, span),
            ExprKind::CStr(s) => TExpr::new(TKind::CStr(s.clone()), Ty::Ptr { mutable: false, origin: Origin::Global, inner: Box::new(Ty::CStr) }, span),
            ExprKind::Unit => TExpr::unit(span),
            ExprKind::Hole => {
                self.err("T0017", span, &[("expr", "_".into()), ("detail", "the implicit refinement operand is only valid inside a refinement".into())]);
                TExpr::err(span)
            }
            ExprKind::Path(segs) => self.path_value(e, segs, expect),
            ExprKind::Unary(UnOp::Neg, inner) => {
                if let ExprKind::Int { val, suffix } = &inner.kind {
                    return self.int_lit(-(*val as i128), suffix.as_deref(), expect, span);
                }
                let x = self.expr(inner, expect);
                self.neg(x, span)
            }
            ExprKind::Unary(UnOp::Not, inner) => {
                let x = self.expr(inner, expect);
                self.not(x, span)
            }
            ExprKind::Binary(op, l, r) => self.binary(*op, l, r, span, expect),
            ExprKind::As(v, t) => {
                let target = self.eval_ty(t);
                let x = self.expr(v, Some(&target));
                self.cast(x, &target, span)
            }
            ExprKind::Is(v, t) => self.is_expr(v, t, span),
            ExprKind::Block(b) => self.block(b, expect, span),
            ExprKind::Unsafe(b) => {
                self.fx.unsafe_depth += 1;
                let used_before = self.fx.used_unsafe;
                self.fx.used_unsafe = false;
                let r = self.block(b, expect, span);
                let used = self.fx.used_unsafe;
                self.fx.unsafe_depth -= 1;
                self.fx.used_unsafe = used_before || used;
                if !used && self.fx.unsafe_depth == 0 && !self.fx.sig_mode {
                    self.report(Diagnostic::new("W0005", span).build());
                }
                r
            }
            ExprKind::If { cond, then, els } => self.if_expr(cond, then, els.as_deref(), span, expect),
            ExprKind::While { cond, body } => self.while_expr(cond, body, span),
            ExprKind::Loop(body) => self.loop_expr(body, span, expect),
            ExprKind::Match { scrut, arms } => self.match_expr(scrut, arms, span, expect),
            ExprKind::Return(v) => self.return_expr(v.as_deref(), span),
            ExprKind::Break(v) => self.break_expr(v.as_deref(), span),
            ExprKind::Continue => self.continue_expr(span),
            _ => self.expr_data(e, expect),
        }
    }

    // ---- literals ----

    pub fn int_lit(&mut self, val: i128, suffix: Option<&str>, expect: Option<&Ty>, span: Span) -> TExpr {
        let ity = if let Some(s) = suffix {
            match IntTy::from_name(s) {
                Some(i) => i,
                None => IntTy::I32,
            }
        } else {
            self.expected_int(expect)
        };
        if val < ity.min() || val > ity.max() {
            let text = self.snippet(span);
            self.err(
                "R0001",
                span,
                &[("predicate", format!("{} fits in {}", text, ity.name())), ("target", "literal".into()), ("facts", format!("(none); {} ranges over {}..={}", ity.name(), ity.min(), ity.max()))],
            );
        }
        let mut t = TExpr::new(TKind::Int(val), Ty::Int(ity), span);
        t.term = Some(Lin::constant(val));
        t
    }

    fn expected_int(&self, expect: Option<&Ty>) -> IntTy {
        match expect.map(|t| t.base()) {
            Some(Ty::Int(i)) => *i,
            Some(Ty::Union(ms)) => {
                let ints: Vec<IntTy> = ms.iter().filter_map(|m| m.int()).collect();
                if !ints.is_empty() && ints.iter().all(|i| *i == ints[0]) {
                    ints[0]
                } else {
                    IntTy::I32
                }
            }
            _ => IntTy::I32,
        }
    }

    // ---- names ----

    pub fn path_value(&mut self, e: &Expr, segs: &[String], expect: Option<&Ty>) -> TExpr {
        let span = e.span;
        let name = segs[0].as_str();
        if segs.len() == 1 {
            if name == "this" || self.lookup_local(name).is_some() {
                if let Some(id) = self.lookup_local(name) {
                    return self.local_read(id, span);
                }
            }
            if let Some(g) = self.fx.generics.get(name).cloned() {
                match g {
                    GBind::Val(ty, lin) => {
                        let kind = match lin.as_const() {
                            Some(c) if ty.is_scalar() => TKind::Int(c),
                            _ => {
                                if self.fx.in_type == 0 && !self.fx.no_obligations && !self.fx.sig_mode {
                                    self.err("T0004", span, &[("param", name.to_string()), ("fn", self.fx.fn_name.clone())]);
                                }
                                TKind::Unit
                            }
                        };
                        let mut t = TExpr::new(kind, ty, span);
                        t.term = Some(lin);
                        return t;
                    }
                    GBind::Ty(t) => {
                        return TExpr::new(TKind::Unit, Ty::TypeVal(Box::new(t)), span);
                    }
                    GBind::Origin(_) => return TExpr::new(TKind::Unit, Ty::OriginT, span),
                }
            }
        }
        let item = if segs.len() == 1 {
            self.modules[self.fx.module].used_names.insert(name.to_string());
            self.lookup_item(name)
        } else {
            self.qualified_item(segs, span)
        };
        match item {
            Some(Item::Global(g)) if self.globals[g].type_val.is_some() => {
                let t = self.globals[g].type_val.clone().unwrap();
                TExpr::new(TKind::Unit, Ty::TypeVal(Box::new(t)), span)
            }
            Some(Item::Global(g)) => self.global_read(g, span),
            Some(Item::Fn(f)) => self.fn_item_value(f, span, expect),
            Some(Item::Adt(_)) | Some(Item::Alias(_)) | Some(Item::Trait(_)) => {
                let t = self.eval_ty(e);
                TExpr::new(TKind::Unit, Ty::TypeVal(Box::new(t)), span)
            }
            None => {
                if segs.len() == 1 && self.is_builtin_type_name(name) {
                    let t = self.eval_ty(e);
                    return TExpr::new(TKind::Unit, Ty::TypeVal(Box::new(t)), span);
                }
                if segs.len() == 1 {
                    self.err("N0001", span, &[("name", name.to_string())]);
                }
                TExpr::err(span)
            }
        }
    }

    pub fn is_builtin_type_name(&self, n: &str) -> bool {
        matches!(n, "Void" | "Never" | "Type" | "Origin" | "Bool" | "Char" | "F32" | "F64" | "Str" | "CStr" | "This") || IntTy::from_name(n).is_some()
    }

    pub fn local_read(&mut self, id: LocalId, span: Span) -> TExpr {
        let li = self.local_info(id);
        if !self.fx.sig_mode {
            if !self.fx.env.inited.contains(&id) {
                self.err("N0009", span, &[("name", li.name.clone())]);
            } else if let Some(&ms) = self.fx.env.moved.get(&id) {
                let site = self.site(ms);
                let b = Diagnostic::new("O0001", span).arg("name", &li.name).arg("moveSite", site).note("value moved here", ms).build();
                self.report(b);
            }
            self.check_access(Root::Local(id), Access::Read, span);
        }
        let mut t = TExpr::new(TKind::Local(id), li.ty.clone(), span);
        if li.ty.is_scalar() {
            t.term = self.local_term(id);
        }
        t
    }

    pub fn in_init(&self) -> bool {
        self.fx.fn_name == "<init>"
    }

    /// After a call that may write globals, forget what module-init code knew about them.
    pub fn havoc_globals(&mut self) {
        if !self.in_init() {
            return;
        }
        let ps: Vec<LocalId> = self.globals.iter().map(|g| g.pseudo).filter(|p| self.fx.locals.contains_key(p)).collect();
        self.havoc_locals(&ps);
    }

    pub fn site(&self, span: Span) -> String {
        self.loader.location(span)
    }

    pub fn global_read(&mut self, g: usize, span: Span) -> TExpr {
        let gd = &self.globals[g];
        let (ty, mutable, cv, tg) = (gd.ty.clone(), gd.mutable, gd.const_val, gd.tglobal);
        let mut t = TExpr::new(TKind::Global(tg), ty.clone(), span);
        if ty.is_scalar() {
            if !mutable {
                if let Some(c) = cv {
                    t.term = Some(Lin::constant(c));
                    return t;
                }
                let r = ty.range();
                t.term = Some(self.ctx.lin(Key::Global(g), r));
                let facts = self.globals[g].facts.clone();
                for f in facts {
                    self.add_fact(f);
                }
            } else if self.in_init() && self.fx.locals.contains_key(&self.globals[g].pseudo) {
                // module-init code tracks mutable globals like locals
                let p = self.globals[g].pseudo;
                t.term = self.local_term(p);
                return t;
            } else {
                // mutable globals read as fresh values; only the declared type is known
                let l = self.fresh_for(&ty);
                self.add_type_facts(&ty, &l);
                t.term = Some(l);
            }
        }
        t
    }

    // ---- unary ----

    fn neg(&mut self, x: TExpr, span: Span) -> TExpr {
        if x.ty.is_err() {
            return x;
        }
        if x.ty.is_float() {
            let ty = x.ty.base().clone();
            return TExpr::new(TKind::Unary(UnOp::Neg, Box::new(x)), ty, span);
        }
        let Some(ity) = x.ty.int() else {
            self.t0001(span, &Ty::i32(), &x.ty, "unary `-` needs an integer or float");
            return TExpr::err(span);
        };
        let term = x.term.as_ref().map(|t| t.neg());
        if let Some(t) = &term {
            let goal = sv::and(vec![sv::ge(t, &Lin::constant(ity.min())), sv::le(t, &Lin::constant(ity.max()))]);
            let text = self.snippet(span);
            self.oblige(goal, span, "R0002", vec![("expr", text), ("type", ity.name().into()), ("range", format!("{}..={}", ity.min(), ity.max()))]);
        } else if !self.waived() {
            let text = self.snippet(span);
            self.err("R0002", span, &[("expr", text), ("type", ity.name().into()), ("range", format!("{}..={}", ity.min(), ity.max()))]);
        }
        let mut r = TExpr::new(TKind::Unary(UnOp::Neg, Box::new(x)), Ty::Int(ity), span);
        r.term = Some(term.unwrap_or_else(|| self.ctx.fresh(Some((ity.min(), ity.max())))));
        r
    }

    fn not(&mut self, x: TExpr, span: Span) -> TExpr {
        if x.ty.is_err() {
            return x;
        }
        match x.ty.base().clone() {
            Ty::Bool => {
                let f = self.formula_of(&x);
                let mut r = TExpr::new(TKind::Unary(UnOp::Not, Box::new(x)), Ty::Bool, span);
                r.form = Some(sv::not(&f));
                r
            }
            Ty::Int(ity) => {
                let mut r = TExpr::new(TKind::Unary(UnOp::Not, Box::new(x.clone())), Ty::Int(ity), span);
                r.term = match &x.term {
                    Some(t) => Some(if ity.signed() { t.neg().add_const(-1) } else { Lin::constant(ity.max()).sub(t) }),
                    None => Some(self.ctx.fresh(Some((ity.min(), ity.max())))),
                };
                r
            }
            _ => {
                self.t0001(span, &Ty::Bool, &x.ty, "`!` needs a Bool or an integer");
                TExpr::err(span)
            }
        }
    }

    // ---- binary ----

    fn is_unsuffixed_lit(e: &Expr) -> bool {
        match &e.kind {
            ExprKind::Int { suffix: None, .. } => true,
            ExprKind::Unary(UnOp::Neg, i) => Self::is_unsuffixed_lit(i),
            _ => false,
        }
    }

    fn operands(&mut self, l: &Expr, r: &Expr, expect: Option<&Ty>) -> (TExpr, TExpr) {
        if Self::is_unsuffixed_lit(l) && !Self::is_unsuffixed_lit(r) {
            let rt = self.expr(r, expect);
            let lt = self.expr(l, Some(&rt.ty));
            (lt, rt)
        } else {
            let lt = self.expr(l, expect);
            let rt = self.expr(r, Some(&lt.ty));
            (lt, rt)
        }
    }

    fn binary(&mut self, op: BinOp, l: &Expr, r: &Expr, span: Span, expect: Option<&Ty>) -> TExpr {
        match op {
            BinOp::And | BinOp::Or => self.logical(op, l, r, span),
            _ if op.is_cmp() => self.compare(op, l, r, span),
            _ => {
                let hint = if matches!(op, BinOp::Shl | BinOp::Shr) { expect } else { expect };
                let (lt, rt) = self.operands(l, r, hint);
                self.arith(op, lt, rt, span)
            }
        }
    }

    fn logical(&mut self, op: BinOp, l: &Expr, r: &Expr, span: Span) -> TExpr {
        let lt = self.expr(l, Some(&Ty::Bool));
        if !lt.ty.is_err() && !matches!(lt.ty.base(), Ty::Bool) {
            self.t0001(l.span, &Ty::Bool, &lt.ty, "`&&` and `||` need Bool operands");
        }
        let lf = self.formula_of(&lt);
        let mark = self.fx.env.facts.len();
        let used = if op == BinOp::And { lf.clone() } else { sv::not(&lf) };
        self.add_fact(used);
        let rt = self.expr(r, Some(&Ty::Bool));
        if !rt.ty.is_err() && !matches!(rt.ty.base(), Ty::Bool) {
            self.t0001(r.span, &Ty::Bool, &rt.ty, "`&&` and `||` need Bool operands");
        }
        self.fx.env.facts.truncate(mark);
        let rf = self.formula_of(&rt);
        let (kind, form) = if op == BinOp::And {
            (TKind::And(Box::new(lt), Box::new(rt)), sv::and(vec![lf, rf]))
        } else {
            (TKind::Or(Box::new(lt), Box::new(rt)), sv::or(vec![lf, rf]))
        };
        let mut t = TExpr::new(kind, Ty::Bool, span);
        t.form = Some(form);
        t
    }

    fn compare(&mut self, op: BinOp, l: &Expr, r: &Expr, span: Span) -> TExpr {
        let lt0 = self.expr(l, None);
        // union == singleton member
        if let Ty::Union(_) = lt0.ty.base() {
            if matches!(op, BinOp::Eq | BinOp::Ne) {
                return self.union_eq(op, lt0, r, span);
            }
        }
        let rt = if Self::is_unsuffixed_lit(l) && !Self::is_unsuffixed_lit(r) {
            let rt = self.expr(r, None);
            let lt = self.expr(l, Some(&rt.ty));
            return self.compare_done(op, lt, rt, span);
        } else {
            self.expr(r, Some(&lt0.ty))
        };
        if let Ty::Union(_) = rt.ty.base() {
            if matches!(op, BinOp::Eq | BinOp::Ne) {
                return self.union_eq_rev(op, lt0, rt, span);
            }
        }
        self.compare_done(op, lt0, rt, span)
    }

    fn compare_done(&mut self, op: BinOp, lt: TExpr, rt: TExpr, span: Span) -> TExpr {
        if lt.ty.is_err() || rt.ty.is_err() {
            return TExpr::err(span);
        }
        let lt = if let Ty::Union(_) = lt.ty.base() { self.narrow_union(lt, span) } else { lt };
        let rt = if let Ty::Union(_) = rt.ty.base() { self.narrow_union(rt, span) } else { rt };
        if lt.ty.is_err() || rt.ty.is_err() {
            return TExpr::err(span);
        }
        if !self.ty_eq_base(&lt.ty, &rt.ty) {
            self.t0001(rt.span, &lt.ty, &rt.ty, "operands of a comparison must have the same type");
            return TExpr::err(span);
        }
        // structs and other values compare through a user `Eq` satisfaction
        if !lt.ty.is_scalar() && !lt.ty.is_float() && !matches!(lt.ty.base(), Ty::Ptr { .. } | Ty::FnPtr(..) | Ty::Void) {
            if matches!(op, BinOp::Eq | BinOp::Ne) {
                return self.eq_call(lt, rt, op == BinOp::Ne, span);
            }
            let t = self.show_ty(&lt.ty);
            self.err("T0003", span, &[("type", t), ("trait", "Ord".into()), ("context", "comparison".into())]);
            return TExpr::err(span);
        }
        let mut form = None;
        if lt.ty.is_scalar() {
            let (a, b) = if matches!(lt.ty.base(), Ty::Bool) { (Some(self.bool_term(&lt)), Some(self.bool_term(&rt))) } else { (lt.term.clone(), rt.term.clone()) };
            if let (Some(a), Some(b)) = (a, b) {
                form = Some(match op {
                    BinOp::Eq => sv::eq(&a, &b),
                    BinOp::Ne => sv::ne(&a, &b),
                    BinOp::Lt => sv::lt(&a, &b),
                    BinOp::Le => sv::le(&a, &b),
                    BinOp::Gt => sv::gt(&a, &b),
                    _ => sv::ge(&a, &b),
                });
            }
        } else if lt.ty.is_float() {
            // exact IEEE reasoning is not implemented; comparisons yield no facts
        } else if matches!(lt.ty.base(), Ty::Ptr { .. } | Ty::FnPtr(..)) {
            if !matches!(op, BinOp::Eq | BinOp::Ne) {
                self.t0001(span, &Ty::usize(), &lt.ty, "pointers support only `==` and `!=`");
            }
        } else if !self.eq_trait_ok(&lt.ty) {
            let t = self.show_ty(&lt.ty);
            self.err("T0003", span, &[("type", t), ("trait", "Eq".into()), ("context", "comparison".into())]);
            return TExpr::err(span);
        }
        let mut t = TExpr::new(TKind::Bin(op, Box::new(lt), Box::new(rt)), Ty::Bool, span);
        t.form = form;
        t
    }

    fn eq_trait_ok(&mut self, ty: &Ty) -> bool {
        matches!(ty.base(), Ty::Void) || self.satisfies_trait_named(ty, "Eq")
    }

    pub fn arith(&mut self, op: BinOp, lt: TExpr, rt: TExpr, span: Span) -> TExpr {
        if lt.ty.is_err() || rt.ty.is_err() {
            return TExpr::err(span);
        }
        let lt = if let Ty::Union(_) = lt.ty.base() { self.narrow_union(lt, span) } else { lt };
        let rt = if let Ty::Union(_) = rt.ty.base() { self.narrow_union(rt, span) } else { rt };
        if lt.ty.is_err() || rt.ty.is_err() {
            return TExpr::err(span);
        }
        // an owning pointer (a `then` wrapper around a pointer) is used like the pointer
        let lt = if self.wrapper_is_ptr(&lt.ty) && matches!(op, BinOp::Add | BinOp::Sub) { self.unwrap_wrapper(lt) } else { lt };
        // pointer arithmetic
        if matches!(lt.ty.base(), Ty::Ptr { .. }) && matches!(op, BinOp::Add | BinOp::Sub) {
            return self.ptr_add(op, lt, rt, span);
        }
        // user operator traits
        if !lt.ty.is_scalar() && !lt.ty.is_float() {
            return self.operator_trait(op, lt, rt, span);
        }
        if !self.ty_eq_base(&lt.ty, &rt.ty) && !(matches!(op, BinOp::Shl | BinOp::Shr) && lt.ty.int().is_some() && rt.ty.int().is_some()) {
            self.t0001(rt.span, &lt.ty, &rt.ty, "operands must have the same type");
            return TExpr::err(span);
        }
        if lt.ty.is_float() {
            if matches!(op, BinOp::Add | BinOp::Sub | BinOp::Mul | BinOp::Div | BinOp::Rem) {
                let ty = lt.ty.base().clone();
                return TExpr::new(TKind::Bin(op, Box::new(lt), Box::new(rt)), ty, span);
            }
            self.t0001(span, &Ty::i32(), &lt.ty, "this operator needs integers");
            return TExpr::err(span);
        }
        let Some(ity) = lt.ty.int() else {
            if matches!(lt.ty.base(), Ty::Bool) && matches!(op, BinOp::BitAnd | BinOp::BitOr | BinOp::BitXor) {
                let f = {
                    let (a, b) = (self.formula_of(&lt), self.formula_of(&rt));
                    match op {
                        BinOp::BitAnd => sv::and(vec![a, b]),
                        BinOp::BitOr => sv::or(vec![a, b]),
                        _ => sv::or(vec![sv::and(vec![a.clone(), sv::not(&b)]), sv::and(vec![sv::not(&a), b])]),
                    }
                };
                let mut t = TExpr::new(TKind::Bin(op, Box::new(lt), Box::new(rt)), Ty::Bool, span);
                t.form = Some(f);
                return t;
            }
            self.t0001(span, &Ty::i32(), &lt.ty, "arithmetic needs integer operands");
            return TExpr::err(span);
        };
        let term = self.arith_term(op, &lt, &rt, ity, span);
        let mut t = TExpr::new(TKind::Bin(op, Box::new(lt), Box::new(rt)), Ty::Int(ity), span);
        t.term = Some(term);
        t
    }

    fn range_text(ity: IntTy) -> String {
        format!("{}..={}", ity.min(), ity.max())
    }

    fn arith_term(&mut self, op: BinOp, lt: &TExpr, rt: &TExpr, ity: IntTy, span: Span) -> Lin {
        let (min, max) = (ity.min(), ity.max());
        let a = lt.term.as_ref().map(|t| self.fold_lin(t));
        let b = rt.term.as_ref().map(|t| self.fold_lin(t));
        let text = self.snippet(span);
        let in_range = |t: &Lin| sv::and(vec![sv::ge(t, &Lin::constant(min)), sv::le(t, &Lin::constant(max))]);
        match op {
            BinOp::Add | BinOp::Sub | BinOp::Mul => {
                let exact = match (&a, &b) {
                    (Some(a), Some(b)) => Some(match op {
                        BinOp::Add => a.add(b),
                        BinOp::Sub => a.sub(b),
                        _ => {
                            if let Some(c) = a.as_const() {
                                b.scale(c)
                            } else if let Some(c) = b.as_const() {
                                a.scale(c)
                            } else {
                                let ka = self.key_for_lin(a);
                                let kb = self.key_for_lin(b);
                                let r = self.ctx.lin(Key::Call("#mul".into(), vec![ka, kb]), None);
                                self.mul_bounds(a, b, &r);
                                r
                            }
                        }
                    }),
                    _ => None,
                };
                match exact {
                    Some(t) => {
                        self.oblige(in_range(&t), span, "R0002", vec![("expr", text), ("type", ity.name().into()), ("range", Self::range_text(ity))]);
                        t
                    }
                    None => {
                        if !self.waived() {
                            self.err("R0002", span, &[("expr", text), ("type", ity.name().into()), ("range", Self::range_text(ity))]);
                        }
                        self.ctx.fresh(Some((min, max)))
                    }
                }
            }
            BinOp::Div | BinOp::Rem => {
                // divisor must be non-zero
                match &b {
                    Some(bt) => {
                        let dtext = self.snippet(rt.span);
                        self.oblige(sv::ne(bt, &Lin::constant(0)), rt.span, "R0004", vec![("divisor", dtext)]);
                    }
                    None => {
                        if !self.waived() {
                            let dtext = self.snippet(rt.span);
                            self.err("R0004", rt.span, &[("divisor", dtext)]);
                        }
                    }
                }
                if ity.signed() {
                    if let (Some(at), Some(bt)) = (&a, &b) {
                        let goal = sv::or(vec![sv::ne(at, &Lin::constant(min)), sv::ne(bt, &Lin::constant(-1))]);
                        let (lhs, rhs) = (self.snippet(lt.span), self.snippet(rt.span));
                        self.oblige(goal, span, "R0005", vec![("expr", text.clone()), ("lhs", lhs), ("rhs", rhs)]);
                    }
                }
                match (&a, &b) {
                    (Some(at), Some(bt)) => {
                        if let (Some(x), Some(y)) = (at.as_const(), bt.as_const()) {
                            if y != 0 {
                                let v = if op == BinOp::Div { x / y } else { x % y };
                                return Lin::constant(v);
                            }
                        }
                        if let Some(c) = bt.as_const() {
                            if c > 0 {
                                let ka = self.key_for_lin(at);
                                let q = self.ctx.lin(Key::Call("#div".into(), vec![ka, Key::Term(Lin::constant(c))]), Some((min, max)));
                                let cq = q.scale(c);
                                let nonneg = sv::ge(at, &Lin::constant(0));
                                let pos = sv::and(vec![sv::le(&cq, at), sv::le(at, &cq.add_const(c - 1))]);
                                let neg = sv::and(vec![sv::ge(&cq, at), sv::ge(at, &cq.add_const(-(c - 1)))]);
                                self.add_fact(sv::or(vec![sv::not(&nonneg), pos]));
                                self.add_fact(sv::or(vec![nonneg, neg]));
                                return if op == BinOp::Div { q } else { at.sub(&cq) };
                            }
                        }
                        let r = self.fresh_for(&Ty::Int(ity));
                        let zero = Lin::constant(0);
                        let pos_b = sv::gt(bt, &zero);
                        let nonneg_a = sv::ge(at, &zero);
                        let neg_a = sv::lt(at, &zero);
                        let pos_nonneg = sv::and(vec![pos_b.clone(), nonneg_a]);
                        let pos_neg = sv::and(vec![pos_b.clone(), neg_a]);
                        // truncating division by a positive divisor shrinks the dividend
                        self.add_fact(sv::or(vec![sv::not(&pos_nonneg), sv::and(vec![sv::ge(&r, &zero), sv::le(&r, at)])]));
                        self.add_fact(sv::or(vec![sv::not(&pos_neg), sv::and(vec![sv::le(&r, &zero), sv::ge(&r, at)])]));
                        if op == BinOp::Rem {
                            // the remainder is smaller than the divisor
                            self.add_fact(sv::or(vec![sv::not(&pos_b), sv::lt(&r, bt)]));
                        }
                        r
                    }
                    _ => self.fresh_for(&Ty::Int(ity)),
                }
            }
            BinOp::Shl | BinOp::Shr => {
                let bits = ity.bits() as i128;
                match &b {
                    Some(bt) => {
                        let goal = sv::and(vec![sv::ge(bt, &Lin::constant(0)), sv::lt(bt, &Lin::constant(bits))]);
                        let amt = self.snippet(rt.span);
                        self.oblige(goal, rt.span, "R0006", vec![("amount", amt), ("bits", bits.to_string())]);
                    }
                    None => {
                        if !self.waived() {
                            let amt = self.snippet(rt.span);
                            self.err("R0006", rt.span, &[("amount", amt), ("bits", bits.to_string())]);
                        }
                    }
                }
                let cshift = b.as_ref().and_then(|t| t.as_const()).filter(|n| *n >= 0 && *n < bits);
                match (&a, cshift) {
                    (Some(at), Some(n)) if op == BinOp::Shl => {
                        let t = at.scale(1i128 << n);
                        self.oblige(in_range(&t), span, "R0002", vec![("expr", text), ("type", ity.name().into()), ("range", Self::range_text(ity))]);
                        t
                    }
                    (Some(at), Some(n)) if op == BinOp::Shr => {
                        let c = 1i128 << n.min(100);
                        if let Some(x) = at.as_const() {
                            return Lin::constant(x >> n);
                        }
                        let ka = self.key_for_lin(at);
                        let q = self.ctx.lin(Key::Call("#div".into(), vec![ka, Key::Term(Lin::constant(c))]), Some((min, max)));
                        let cq = q.scale(c);
                        self.add_fact(sv::and(vec![sv::le(&cq, at), sv::le(at, &cq.add_const(c - 1))]));
                        q
                    }
                    _ => {
                        // variable shift: model the result as a case split over the shift amount
                        if let (Some(at), Some(bt)) = (&a, &b) {
                            let r = self.ctx.fresh(None);
                            let in_bounds = sv::and(vec![sv::ge(bt, &Lin::constant(0)), sv::lt(bt, &Lin::constant(bits))]);
                            let mut cases = Vec::new();
                            for k in 0..bits {
                                let c = 1i128 << k;
                                let body = if op == BinOp::Shl {
                                    sv::eq(&r, &at.scale(c))
                                } else {
                                    let cr = r.scale(c);
                                    sv::and(vec![sv::le(&cr, at), sv::le(at, &cr.add_const(c - 1))])
                                };
                                cases.push(sv::and(vec![sv::eq(bt, &Lin::constant(k)), body]));
                            }
                            self.add_fact(sv::or(vec![sv::not(&in_bounds), sv::or(cases)]));
                            if op == BinOp::Shl {
                                self.oblige(in_range(&r), span, "R0002", vec![("expr", text), ("type", ity.name().into()), ("range", Self::range_text(ity))]);
                            }
                            return r;
                        }
                        if op == BinOp::Shl && !self.waived() {
                            self.err("R0002", span, &[("expr", text), ("type", ity.name().into()), ("range", Self::range_text(ity))]);
                        }
                        self.fresh_for(&Ty::Int(ity))
                    }
                }
            }
            BinOp::BitAnd | BinOp::BitOr | BinOp::BitXor => {
                if let (Some(at), Some(bt)) = (&a, &b) {
                    if let (Some(x), Some(y)) = (at.as_const(), bt.as_const()) {
                        return Lin::constant(match op {
                            BinOp::BitAnd => x & y,
                            BinOp::BitOr => x | y,
                            _ => x ^ y,
                        });
                    }
                }
                let r = self.fresh_for(&Ty::Int(ity));
                if let (Some(at), Some(bt)) = (&a, &b) {
                    if op == BinOp::BitAnd {
                        // x & y <= y when x >= 0 (and symmetrically)
                        let a_nn = sv::ge(at, &Lin::constant(0));
                        let b_nn = sv::ge(bt, &Lin::constant(0));
                        self.add_fact(sv::or(vec![sv::not(&a_nn), sv::and(vec![sv::ge(&r, &Lin::constant(0)), sv::le(&r, at)])]));
                        self.add_fact(sv::or(vec![sv::not(&b_nn), sv::and(vec![sv::ge(&r, &Lin::constant(0)), sv::le(&r, bt)])]));
                    }
                }
                r
            }
            _ => self.fresh_for(&Ty::Int(ity)),
        }
    }

    /// Bounds on a linear form implied by the facts and variable ranges (interval arithmetic).
    pub fn lin_bounds(&self, l: &Lin) -> Option<(i128, i128)> {
        let (mut lo, mut hi) = (l.c, l.c);
        for (v, k) in &l.terms {
            let (vl, vh) = self.var_bounds(*v)?;
            let (a, b) = (k.checked_mul(vl)?, k.checked_mul(vh)?);
            lo = lo.checked_add(a.min(b))?;
            hi = hi.checked_add(a.max(b))?;
        }
        Some((lo, hi))
    }

    fn var_bounds(&self, v: u32) -> Option<(i128, i128)> {
        let (mut lo, mut hi) = self.ctx.range_of(v).map(|(a, b)| (Some(a), Some(b))).unwrap_or((None, None));
        fn walk(f: &Formula, v: u32, lo: &mut Option<i128>, hi: &mut Option<i128>) {
            match f {
                Formula::And(parts) => parts.iter().for_each(|p| walk(p, v, lo, hi)),
                Formula::Le(l) if l.terms.len() == 1 && l.terms[0].0 == v => {
                    let (k, c) = (l.terms[0].1, l.c);
                    if k > 0 {
                        let b = (-c).div_euclid(k);
                        *hi = Some(hi.map_or(b, |h| h.min(b)));
                    } else if k < 0 {
                        let m = -k;
                        let b = (c + m - 1).div_euclid(m);
                        *lo = Some(lo.map_or(b, |l0| l0.max(b)));
                    }
                }
                _ => {}
            }
        }
        for f in &self.fx.env.facts {
            walk(f, v, &mut lo, &mut hi);
        }
        Some((lo?, hi?))
    }

    /// McCormick envelope for `r = a * b` when both factors are bounded.
    fn mul_bounds(&mut self, a: &Lin, b: &Lin, r: &Lin) {
        let (Some((al, ah)), Some((bl, bh))) = (self.lin_bounds(a), self.lin_bounds(b)) else { return };
        let big = 1i128 << 60;
        if [al, ah, bl, bh].iter().any(|x| x.abs() > big) {
            return;
        }
        // (a - al)(b - bl) >= 0 etc., each linear in a, b and r
        let mk = |ca: i128, cb: i128, k: i128| -> Lin { b.scale(ca).add(&a.scale(cb)).add_const(-k) };
        let lower1 = mk(al, bl, al * bl); // r >= al*b + bl*a - al*bl
        let lower2 = mk(ah, bh, ah * bh); // r >= ah*b + bh*a - ah*bh
        let upper1 = mk(ah, bl, ah * bl); // r <= ah*b + bl*a - ah*bl
        let upper2 = mk(al, bh, al * bh); // r <= al*b + bh*a - al*bh
        self.add_fact(sv::ge(r, &lower1));
        self.add_fact(sv::ge(r, &lower2));
        self.add_fact(sv::le(r, &upper1));
        self.add_fact(sv::le(r, &upper2));
    }

    pub fn key_for_lin(&self, l: &Lin) -> Key {
        match l.as_var() {
            Some(v) => self.ctx.key_of(v).clone(),
            None => Key::Term(l.clone()),
        }
    }

    // ---- casts ----

    pub fn cast(&mut self, x: TExpr, target: &Ty, span: Span) -> TExpr {
        if x.ty.is_err() || target.is_err() {
            return TExpr::err(span);
        }
        if x.ty.is_never() {
            return x;
        }
        // refinement / singleton / union cast: same underlying type
        if matches!(target, Ty::Refined(..) | Ty::Union(_)) || matches!(x.ty.base(), Ty::Union(_)) {
            if self.ty_eq_base(&x.ty, target) || matches!(target, Ty::Union(_)) || matches!(x.ty.base(), Ty::Union(_)) {
                return self.coerce(x, target, span);
            }
        }
        let from = x.ty.base().clone();
        let to = target.base().clone();
        if from == to && !matches!(from, Ty::Adt(..)) {
            return TExpr { ty: target.clone(), ..x };
        }
        let text = self.snippet(span);
        match (&from, &to) {
            (Ty::Int(f), Ty::Int(t)) => {
                let term = x.term.clone();
                let fits = f.min() >= t.min() && f.max() <= t.max();
                if !fits {
                    match &term {
                        Some(tm) => {
                            let goal = sv::and(vec![sv::ge(tm, &Lin::constant(t.min())), sv::le(tm, &Lin::constant(t.max()))]);
                            self.oblige(goal, span, "R0007", vec![("expr", self.snippet(x.span)), ("type", t.name().into())]);
                        }
                        None => {
                            if !self.waived() {
                                self.err("R0007", span, &[("expr", self.snippet(x.span)), ("type", t.name().into())]);
                            }
                        }
                    }
                }
                let mut r = TExpr::new(TKind::Cast(Box::new(x)), Ty::Int(*t), span);
                r.term = term.or_else(|| Some(self.ctx.fresh(Some((t.min(), t.max())))));
                r
            }
            (Ty::Bool, Ty::Int(t)) => {
                let term = self.bool_term(&x);
                let mut r = TExpr::new(TKind::Cast(Box::new(x)), Ty::Int(*t), span);
                r.term = Some(term);
                r
            }
            (Ty::Char, Ty::Int(t)) => {
                let term = x.term.clone();
                let fits = *t == IntTy::U32 || *t == IntTy::I64 || *t == IntTy::U64 || *t == IntTy::USize || *t == IntTy::ISize;
                if !fits {
                    match &term {
                        Some(tm) => {
                            let goal = sv::and(vec![sv::ge(tm, &Lin::constant(t.min())), sv::le(tm, &Lin::constant(t.max()))]);
                            self.oblige(goal, span, "R0007", vec![("expr", text), ("type", t.name().into())]);
                        }
                        None => {
                            if !self.waived() {
                                self.err("R0007", span, &[("expr", text), ("type", t.name().into())]);
                            }
                        }
                    }
                }
                let mut r = TExpr::new(TKind::Cast(Box::new(x)), Ty::Int(*t), span);
                r.term = term;
                r
            }
            (Ty::Int(_), Ty::F32) | (Ty::Int(_), Ty::F64) | (Ty::F32, Ty::F64) | (Ty::F64, Ty::F32) | (Ty::F32, Ty::F32) | (Ty::F64, Ty::F64) => {
                TExpr::new(TKind::Cast(Box::new(x)), to, span)
            }
            (Ty::Ptr { mutable: m1, inner: i1, .. }, Ty::Ptr { mutable: m2, inner: i2, .. })
                if (!*m2 || *m1) && matches!(i1.base(), Ty::Str) && matches!(i2.base(), Ty::Slice(e) if matches!(e.base(), Ty::Int(IntTy::U8))) =>
            {
                let mut r = TExpr::new(TKind::Cast(Box::new(x.clone())), target.clone(), span);
                r.borrows = x.borrows.clone();
                r
            }
            (Ty::F32, Ty::Int(t)) | (Ty::F64, Ty::Int(t)) => {
                // exact float reasoning is not implemented, so the value can never be proven to fit
                if !self.waived() {
                    self.err("R0007", span, &[("expr", self.snippet(x.span)), ("type", t.name().into())]);
                }
                let mut r = TExpr::new(TKind::Cast(Box::new(x)), Ty::Int(*t), span);
                r.term = Some(self.ctx.fresh(Some((t.min(), t.max()))));
                r
            }
            _ => {
                // unsafe same-size reinterpretation
                if self.fx.unsafe_depth > 0 {
                    self.fx.used_unsafe = true;
                    let (sa, sb) = (self.layout(&from), self.layout(&to));
                    if sa.is_some() && sa.map(|l| l.0) == sb.map(|l| l.0) {
                        return TExpr::new(TKind::Cast(Box::new(x)), target.clone(), span);
                    }
                }
                let (f, t) = (self.show_ty(&x.ty), self.show_ty(target));
                if self.fx.unsafe_depth == 0 && self.layout(&from).is_some() && self.layout(&from).map(|l| l.0) == self.layout(&to).map(|l| l.0) {
                    self.err("U0001", span, &[("operation", "a reinterpret cast".into())]);
                } else {
                    self.err("T0012", span, &[("from", f), ("to", t)]);
                }
                TExpr::err(span)
            }
        }
    }

    // ---- control flow ----

    pub fn block(&mut self, b: &Block, expect: Option<&Ty>, span: Span) -> TExpr {
        self.push_scope();
        let mut stmts = Vec::new();
        let mut warned_dead = false;
        let loan_mark = self.fx.temp_loans.len();
        for s in &b.stmts {
            if self.fx.env.dead && !warned_dead {
                warned_dead = true;
                self.report(Diagnostic::new("W0003", stmt_span(s)).build());
            }
            let mut ts = self.stmt(s);
            stmts.append(&mut ts);
            // borrows created by a statement's temporaries end with the statement
            self.fx.temp_loans.truncate(loan_mark);
        }
        let tail = b.tail.as_ref().map(|t| {
            if self.fx.env.dead && !warned_dead {
                self.report(Diagnostic::new("W0003", t.span).build());
            }
            let te = self.expr(t, expect);
            let mut te = te;
            self.consume(&te);
            te.span = t.span;
            Box::new(te)
        });
        let ty = match &tail {
            Some(t) => t.ty.clone(),
            None => {
                if self.fx.env.dead {
                    Ty::Never
                } else {
                    Ty::Void
                }
            }
        };
        let mut term = None;
        let mut form = None;
        let mut borrows = Vec::new();
        if let Some(t) = &tail {
            term = t.term.clone();
            form = t.form.clone();
            borrows = t.borrows.clone();
        }
        // a value carried out of a scope must not depend on facts about locals declared inside
        self.pop_scope();
        let mut r = TExpr::new(TKind::Block(stmts, tail), ty, span);
        r.term = term;
        r.form = form;
        r.borrows = borrows;
        r
    }

    pub fn stmt(&mut self, s: &Stmt) -> Vec<TStmt> {
        match s {
            Stmt::Let(l) => self.let_stmt(l),
            Stmt::Assign { place, value, span } => self.assign_stmt(place, value, *span).into_iter().collect(),
            Stmt::Expr { expr, semi } => {
                let te = self.expr(expr, None);
                if self.is_linear(&te.ty) && !te.ty.is_err() && !matches!(te.kind, TKind::Block(..)) {
                    let consumer = self.linear_consumer(&te.ty);
                    let ty = self.show_ty(&te.ty);
                    let name = self.snippet(te.span);
                    self.err("O0002", te.span, &[("name", name), ("type", ty), ("consumer", consumer)]);
                }
                let _ = semi;
                vec![TStmt::Expr(te)]
            }
            _ => {
                self.err("P0003", Span::DUMMY, &[("form", "declaration".into()), ("context", "a block".into())]);
                Vec::new()
            }
        }
    }

    fn let_stmt(&mut self, l: &LetStmt) -> Vec<TStmt> {
        let declared = l.ty.as_ref().map(|t| self.eval_ty(t));
        // simple binding
        if let PatKind::Name { path, fields: None } = &l.pat.kind {
            if let ExprKind::Path(segs) = &path.kind {
                if segs.len() == 1 && !self.path_is_type_name(&segs[0]) {
                    return self.let_simple(&segs[0], path.span, l, declared);
                }
            }
        }
        if let PatKind::Wild = &l.pat.kind {
            if let Some(init) = &l.init {
                let te = self.expr(init, declared.as_ref());
                let te = match &declared {
                    Some(d) => self.coerce(te, d, init.span),
                    None => te,
                };
                self.consume(&te);
                return vec![TStmt::Expr(te)];
            }
            return Vec::new();
        }
        // destructuring
        let Some(init) = &l.init else {
            self.err("P0003", l.span, &[("form", "let pattern".into()), ("context", "a declaration without an initializer".into())]);
            return Vec::new();
        };
        let te = self.expr(init, declared.as_ref());
        let te = match &declared {
            Some(d) => self.coerce(te, d, init.span),
            None => te,
        };
        let mut out = Vec::new();
        // taking a value apart consumes it
        self.consume(&te);
        let (place, mut pre) = self.spill_place(te, "destructure");
        out.append(&mut pre);
        let mut binds = Vec::new();
        let _test = self.pattern(&l.pat, &place, &mut binds, l.mutable, true);
        out.extend(binds);
        out
    }

    pub fn path_is_type_name(&mut self, name: &str) -> bool {
        if self.local_exists(name) {
            return false;
        }
        if self.fx.generics.contains_key(name) {
            return matches!(self.fx.generics.get(name), Some(GBind::Ty(_)));
        }
        matches!(self.lookup_item(name), Some(Item::Adt(_)) | Some(Item::Alias(_)) | Some(Item::Trait(_))) || self.is_builtin_type_name(name)
    }

    fn let_simple(&mut self, name: &str, name_span: Span, l: &LetStmt, declared: Option<Ty>) -> Vec<TStmt> {
        let mut init = None;
        if let (Some(d), Some(t)) = (&declared, &l.ty) {
            self.require_sized(d, t.span);
        }
        let mut ty = declared.clone().unwrap_or(Ty::Err);
        if let Some(i) = &l.init {
            let te = self.expr(i, declared.as_ref());
            let te = match &declared {
                Some(d) => self.coerce(te, d, i.span),
                None => te,
            };
            if declared.is_none() {
                ty = self.infer_binding_ty(&te);
            }
            self.consume(&te);
            init = Some(te);
        } else if declared.is_none() {
            self.err("T0004", name_span, &[("param", name.to_string()), ("fn", "let".into())]);
        }
        let id = self.declare_local(name, ty.clone(), l.mutable, name_span, true);
        self.warn_unused(id);
        match init {
            Some(te) => {
                // initial facts about the new local
                self.fx.env.inited.insert(id);
                if ty.is_scalar() {
                    if let Some(var) = self.local_term(id) {
                        let t = if matches!(ty.base(), Ty::Bool) { Some(self.bool_term(&te)) } else { te.term.clone() };
                        if let Some(t) = t {
                            self.add_fact(sv::eq(&var, &t));
                        }
                        self.add_type_facts(&ty, &var);
                    }
                } else if let Ty::Union(ms) = ty.base().clone() {
                    self.union_init_facts(id, &te, ms.len());
                } else {
                    let k = self.local_key(id);
                    self.aggregate_facts(&k, &te, 0);
                }
                self.record_loans(id, &te);
                vec![TStmt::Let { local: id, ty, init: Some(te) }]
            }
            None => {
                self.fx.env.inited.remove(&id);
                vec![TStmt::Let { local: id, ty, init: None }]
            }
        }
    }

    /// Type of an unannotated binding: refined/singleton types of scalars keep only
    /// their base, so `let x = 5;` is `I32` (facts are kept through equalities).
    pub fn infer_binding_ty(&mut self, te: &TExpr) -> Ty {
        match &te.ty {
            Ty::Refined(b, _) if matches!(te.kind, TKind::Int(_) | TKind::Bool(_)) => (**b).clone(),
            t => t.clone(),
        }
    }

    pub fn warn_unused(&mut self, id: LocalId) {
        let li = self.local_info(id);
        if !li.is_binding || li.name.starts_with('_') || self.fx.sig_mode || self.fx.no_obligations {
            return;
        }
        let m = self.fx.module;
        let used = self.modules[m].uses.get(&li.binder.file).map(|u| u.used.contains(&li.binder.start)).unwrap_or(true);
        if !used {
            self.report(Diagnostic::new("W0001", li.binder).arg("name", &li.name).build());
        }
    }

    fn union_init_facts(&mut self, id: LocalId, init: &TExpr, n: usize) {
        if let TKind::MkUnion { variant, .. } = &init.kind {
            let k = self.local_key(id);
            let tag = self.ctx.lin(Key::Call("#tag".into(), vec![k]), Some((0, n as i128 - 1)));
            self.add_fact(sv::eq(&tag, &Lin::constant(*variant as i128)));
        } else if let Some(ik) = self.place_key(init) {
            // copying a union copies its tag
            let k = self.local_key(id);
            let a = self.ctx.lin(Key::Call("#tag".into(), vec![k]), Some((0, n as i128 - 1)));
            let b = self.ctx.lin(Key::Call("#tag".into(), vec![ik]), Some((0, n as i128 - 1)));
            self.add_fact(sv::eq(&a, &b));
        }
    }

    fn assign_stmt(&mut self, place: &Expr, value: &Expr, span: Span) -> Option<TStmt> {
        // check the value first (it may read the place)
        let pe = self.place_expr(place);
        if pe.ty.is_err() {
            let _ = self.expr(value, None);
            return None;
        }
        let v = self.expr(value, Some(&pe.ty));
        let v = self.coerce(v, &pe.ty, value.span);
        self.consume(&v);
        // mutability and borrows
        let root = self.place_root(&pe);
        match &pe.kind {
            TKind::Local(id) => {
                let li = self.local_info(*id);
                let uninit = !self.fx.env.inited.contains(id);
                if !li.mutable && !uninit {
                    self.err("O0005", place.span, &[("place", li.name.clone()), ("why", "an immutable binding".into())]);
                }
                if self.is_linear(&li.ty) && !uninit && !self.fx.env.moved.contains_key(id) {
                    let consumer = self.linear_consumer(&li.ty);
                    let ty = self.show_ty(&li.ty);
                    self.err("O0002", place.span, &[("name", li.name.clone()), ("type", ty), ("consumer", consumer)]);
                }
            }
            _ => self.check_assignable(&pe, place.span),
        }
        if let Some(r) = root {
            let path = self.place_path(&pe);
            self.check_access_path(r, path, Access::Write, place.span);
        }
        // new facts
        match &pe.kind {
            TKind::Local(id) => {
                let id = *id;
                let ty = self.local_info(id).ty.clone();
                self.bump(id);
                self.fx.env.moved.remove(&id);
                self.fx.env.inited.insert(id);
                // loans held by this local are replaced
                self.fx.env.loans.retain(|l| l.holder != Some(id));
                if ty.is_scalar() {
                    if let Some(var) = self.local_term(id) {
                        let t = if matches!(ty.base(), Ty::Bool) { Some(self.bool_term(&v)) } else { v.term.clone() };
                        if let Some(t) = t {
                            self.add_fact(sv::eq(&var, &t));
                        }
                        self.add_type_facts(&ty, &var);
                    }
                } else if let Ty::Union(ms) = ty.base().clone() {
                    self.union_init_facts(id, &v, ms.len());
                } else {
                    let k = self.local_key(id);
                    self.aggregate_facts(&k, &v, 0);
                }
                self.record_loans(id, &v);
            }
            TKind::Global(tg) if self.in_init() && pe.ty.is_scalar() => {
                let gi = self.global_index(*tg);
                let ty = pe.ty.clone();
                if let Some(gi) = gi {
                    let p = self.globals[gi].pseudo;
                    if self.fx.locals.contains_key(&p) {
                        self.bump(p);
                        if let Some(var) = self.local_term(p) {
                            let t = if matches!(ty.base(), Ty::Bool) { Some(self.bool_term(&v)) } else { v.term.clone() };
                            if let Some(t) = t {
                                self.add_fact(sv::eq(&var, &t));
                            }
                            self.add_type_facts(&ty, &var);
                        }
                    }
                }
            }
            _ => {
                if let Some(rid) = self.root_local(&pe) {
                    // a write into a part of a local invalidates facts about the whole local
                    self.bump(rid);
                    if pe.ty.is_scalar() {
                        if let (Some(k), Some(t)) = (self.place_key_after(&pe), v.term.clone()) {
                            let var = self.ctx.lin(k, pe.ty.range());
                            self.add_fact(sv::eq(&var, &t));
                            let ty = pe.ty.clone();
                            self.add_type_facts(&ty, &var);
                        }
                    }
                }
            }
        }
        Some(TStmt::Assign { place: pe, value: v })
    }

    /// Place key of an assigned place, computed after its root's version was bumped.
    fn place_key_after(&self, pe: &TExpr) -> Option<Key> {
        self.place_key(pe).or_else(|| {
            // places through a deref of a mutable pointer have no stable key
            None
        })
    }

    // ---- conditions and joins ----

    pub fn cond_expr(&mut self, c: &Expr) -> (TExpr, Formula) {
        let te = self.expr(c, Some(&Ty::Bool));
        if !te.ty.is_err() && !matches!(te.ty.base(), Ty::Bool) {
            self.t0001(c.span, &Ty::Bool, &te.ty, "a condition must be a Bool");
        }
        let f = self.formula_of(&te);
        (te, f)
    }

    fn redundant_guard(&mut self, f: &Formula, span: Span, check: bool) {
        if !check || self.waived() || self.fx.sig_mode {
            return;
        }
        let always_true = self.holds(f);
        let always_false = !always_true && self.holds(&sv::not(f));
        if always_true || always_false {
            let cond = self.snippet(span);
            self.report(Diagnostic::new("W0004", span).arg("cond", cond).arg("value", if always_true { "true" } else { "false" }).build());
        }
    }

    /// Merge the environments of several branches (spec: facts at joins).
    /// Returns the merged result term when every live branch yields one.
    pub fn join(&mut self, base: &Env, branches: Vec<(Env, Option<Lin>)>, result_scalar: Option<&Ty>) -> Option<Lin> {
        let live: Vec<(Env, Option<Lin>)> = branches.into_iter().filter(|(e, _)| !e.dead).collect();
        if live.is_empty() {
            let mut e = base.clone();
            e.dead = true;
            self.fx.env = e;
            return None;
        }
        if live.len() == 1 {
            let (e, t) = live.into_iter().next().unwrap();
            self.fx.env = e;
            return t;
        }
        let nbase = base.facts.len();
        // locals whose version differs in some branch
        let mut changed: Vec<LocalId> = Vec::new();
        for (id, bv) in &base.ver {
            if live.iter().any(|(e, _)| e.ver.get(id).copied().unwrap_or(0) != *bv) {
                changed.push(*id);
            }
        }
        changed.sort();
        let mut merged = base.clone();
        let mut max_ver: HashMapVer = Default::default();
        for id in &changed {
            let mv = live.iter().map(|(e, _)| e.ver.get(id).copied().unwrap_or(0)).max().unwrap_or(0);
            max_ver.insert(*id, mv + 1);
            merged.ver.insert(*id, mv + 1);
        }
        let result_var = match result_scalar {
            Some(t) if t.is_scalar() && live.iter().all(|(_, r)| r.is_some()) => Some(self.fresh_for(t)),
            _ => None,
        };
        let mut disj = Vec::new();
        for (e, rt) in &live {
            let mut parts: Vec<Formula> = e.facts[nbase.min(e.facts.len())..].to_vec();
            for id in &changed {
                let ty = self.local_info(*id).ty.clone();
                if let Some(range) = ty.range() {
                    let nv = max_ver[id];
                    let a = self.ctx.lin(Key::Local(*id, nv), Some(range));
                    let b = self.ctx.lin(Key::Local(*id, e.ver.get(id).copied().unwrap_or(0)), Some(range));
                    parts.push(sv::eq(&a, &b));
                }
            }
            if let (Some(rv), Some(t)) = (&result_var, rt) {
                parts.push(sv::eq(rv, t));
            }
            disj.push(sv::and(parts));
        }
        merged.facts.truncate(nbase);
        let j = sv::or(disj);
        if j != Formula::True {
            merged.facts.push(j);
        }
        merged.moved = HashMapMoved::default();
        for (e, _) in &live {
            for (k, v) in &e.moved {
                // a linear value counts as consumed only when every branch consumed it
                let linear = self.fx.locals.get(k).map(|l| self.is_linear(&l.ty)).unwrap_or(false);
                let mut consumed_everywhere = live.iter().all(|(o, _)| o.moved.contains_key(k));
                if linear && !consumed_everywhere {
                    // branches that did not consume it are fine when the facts rule out its linear members
                    let mut all_ok = true;
                    for (o, _) in &live {
                        if !o.moved.contains_key(k) && !self.nonlinear_in_env(o, *k) {
                            all_ok = false;
                            break;
                        }
                    }
                    consumed_everywhere = all_ok;
                }
                if !linear || consumed_everywhere {
                    merged.moved.insert(*k, *v);
                }
            }
        }
        merged.loans = live.iter().flat_map(|(e, _)| e.loans.iter().cloned()).collect();
        merged.inited = live.iter().skip(1).fold(live[0].0.inited.clone(), |acc, (e, _)| acc.intersection(&e.inited).copied().collect());
        merged.dead = false;
        self.fx.env = merged;
        result_var
    }

    fn if_expr(&mut self, cond: &Expr, then: &Expr, els: Option<&Expr>, span: Span, expect: Option<&Ty>) -> TExpr {
        let (ct, cf) = self.cond_expr(cond);
        let tracked = ct.form.is_some() || ct.term.is_some();
        self.redundant_guard(&cf, cond.span, tracked);
        let base = self.fx.env.clone();
        let nbase = base.facts.len();
        let _ = nbase;
        // then
        self.add_fact(cf.clone());
        let tt = self.branch(then, expect);
        let then_env = std::mem::replace(&mut self.fx.env, base.clone());
        // else
        self.add_fact(sv::not(&cf));
        let et = match els {
            Some(e) => Some(self.branch(e, expect)),
            None => None,
        };
        let else_env = std::mem::replace(&mut self.fx.env, base.clone());
        // result type
        let union_expect = expect.filter(|t| matches!(t.base(), Ty::Union(_))).cloned();
        let (tt, et, ty) = match et {
            Some(et) => {
                if let Some(u) = union_expect {
                    let a = self.coerce_in_env(tt, &u, then.span, &then_env);
                    let b = self.coerce_in_env(et, &u, els.map(|e| e.span).unwrap_or(span), &else_env);
                    (a, Some(b), u)
                } else {
                    let ty = self.join_ty(&tt.ty, &et.ty, span);
                    (tt, Some(et), ty)
                }
            }
            None => {
                if !tt.ty.is_err() && !matches!(tt.ty.base(), Ty::Void | Ty::Never) {
                    self.t0001(then.span, &Ty::Void, &tt.ty, "an `if` without `else` must have type Void");
                }
                (tt, None, Ty::Void)
            }
        };
        let tterm = tt.term.clone();
        let eterm = et.as_ref().and_then(|e| e.term.clone());
        let scalar_result = if ty.is_scalar() { Some(&ty) } else { None };
        let branches = vec![(then_env, tterm), (else_env, if et.is_some() { eterm } else { Some(Lin::constant(0)) })];
        let result = self.join(&base, branches, scalar_result);
        let mut r = TExpr::new(TKind::If(Box::new(ct), Box::new(tt), et.map(Box::new)), if self.fx.env.dead { Ty::Never } else { ty }, span);
        if let Ty::Never = r.ty {
            // keep Never
        } else if r.ty.is_scalar() {
            r.term = result;
        }
        r
    }

    /// Check a branch body with its own scope.
    fn branch(&mut self, e: &Expr, expect: Option<&Ty>) -> TExpr {
        self.push_scope();
        let te = self.expr(e, expect);
        self.consume(&te);
        self.pop_scope();
        te
    }

    fn coerce_in_env(&mut self, te: TExpr, target: &Ty, span: Span, env: &Env) -> TExpr {
        let saved = std::mem::replace(&mut self.fx.env, env.clone());
        let r = self.coerce(te, target, span);
        let _ = std::mem::replace(&mut self.fx.env, saved);
        r
    }

    pub fn join_ty(&mut self, a: &Ty, b: &Ty, span: Span) -> Ty {
        if a.is_never() || a.is_err() {
            return b.clone();
        }
        if b.is_never() || b.is_err() {
            return a.clone();
        }
        if a == b {
            return a.clone();
        }
        if self.ty_eq_base(a, b) {
            return a.base().clone();
        }
        self.t0001(span, a, b, "the branches of this expression have different types");
        Ty::Err
    }

    // ---- loops ----

    fn assigned_locals(&mut self, exprs: &[&Expr]) -> Vec<LocalId> {
        let mut names = HashSet::new();
        for e in exprs {
            walk_assigned(e, &mut names);
        }
        let mut ids = Vec::new();
        for n in names {
            if let Some(id) = self.lookup_local(&n) {
                ids.push(id);
            } else if self.in_init() {
                if let Some(Item::Global(g)) = self.lookup_item(&n) {
                    let p = self.globals[g].pseudo;
                    if self.fx.locals.contains_key(&p) {
                        ids.push(p);
                    }
                }
            }
        }
        ids.sort();
        ids
    }

    /// Havoc loop-mutated locals at a loop head: fresh versions that keep only their declared type.
    fn havoc_locals(&mut self, ids: &[LocalId]) {
        for id in ids {
            let ty = self.local_info(*id).ty.clone();
            self.bump(*id);
            if let Some(var) = self.local_term(*id) {
                self.add_type_facts(&ty, &var);
            }
            // loans held by the local are re-established by assignments in the loop
        }
    }

    fn while_expr(&mut self, cond: &Expr, body: &Expr, span: Span) -> TExpr {
        let assigned = self.assigned_locals(&[cond, body]);
        let moved_before = self.fx.env.moved.clone();
        self.havoc_locals(&assigned);
        let head = self.fx.env.clone();
        let (ct, cf) = self.cond_expr(cond);
        let literal_true = matches!(cond.kind, ExprKind::Bool(true));
        let tracked = ct.form.is_some() || ct.term.is_some();
        self.redundant_guard(&cf, cond.span, tracked && !matches!(cond.kind, ExprKind::Bool(_)));
        let after_cond = self.fx.env.clone();
        self.add_fact(cf.clone());
        let depth = self.fx.linear_scopes.len();
        self.fx.loops.push(LoopInfo { depth, break_envs: Vec::new(), break_ty: None, is_while: true, has_break: false, locals_at_entry: self.fx.locals.len() });
        let tb = self.branch(body, None);
        // second pass when the body moved an outer local: re-check so uses in later iterations are caught
        let moved_in_body: Vec<LocalId> = self.fx.env.moved.keys().filter(|k| !moved_before.contains_key(k) && self.fx.locals.get(k).map(|l| l.depth <= self.fx.scopes.len()).unwrap_or(false)).copied().collect();
        let back_dead = self.fx.env.dead;
        let mut tb = tb;
        if !moved_in_body.is_empty() && !back_dead {
            let mut env2 = after_cond.clone();
            for id in &moved_in_body {
                if let Some(sp) = self.fx.env.moved.get(id) {
                    env2.moved.insert(*id, *sp);
                }
            }
            env2.facts.push(cf.clone());
            self.fx.env = env2;
            tb = self.branch(body, None);
        }
        let info = self.fx.loops.pop().unwrap();
        let _ = ct.span;
        // exit state
        let mut exit = if info.has_break {
            let mut e = head.clone();
            e.moved = self.fx.env.moved.clone();
            e
        } else {
            let mut e = after_cond.clone();
            e.facts.push(sv::not(&cf));
            e.moved = self.fx.env.moved.clone();
            e
        };
        for be in &info.break_envs {
            for (k, v) in &be.moved {
                exit.moved.insert(*k, *v);
            }
        }
        if info.has_break {
            // versions at break points are unknown: take fresh ones that keep declared types
            self.fx.env = exit;
            self.havoc_locals(&assigned);
        } else {
            self.fx.env = exit;
        }
        if literal_true && !info.has_break {
            self.fx.env.dead = true;
        }
        let ty = if self.fx.env.dead { Ty::Never } else { Ty::Void };
        TExpr::new(TKind::While(Box::new(ct), Box::new(tb)), ty, span)
    }

    fn loop_expr(&mut self, body: &Expr, span: Span, expect: Option<&Ty>) -> TExpr {
        let assigned = self.assigned_locals(&[body]);
        let moved_before = self.fx.env.moved.clone();
        self.havoc_locals(&assigned);
        let head = self.fx.env.clone();
        let depth = self.fx.linear_scopes.len();
        self.fx.loops.push(LoopInfo { depth, break_envs: Vec::new(), break_ty: expect.cloned(), is_while: false, has_break: false, locals_at_entry: self.fx.locals.len() });
        let mut tb = self.branch(body, None);
        let moved_in_body: Vec<LocalId> = self.fx.env.moved.keys().filter(|k| !moved_before.contains_key(k)).copied().collect();
        if !moved_in_body.is_empty() && !self.fx.env.dead {
            let mut env2 = head.clone();
            for id in &moved_in_body {
                if let Some(sp) = self.fx.env.moved.get(id) {
                    env2.moved.insert(*id, *sp);
                }
            }
            self.fx.env = env2;
            tb = self.branch(body, None);
        }
        let info = self.fx.loops.pop().unwrap();
        if !info.has_break {
            let mut e = head.clone();
            e.dead = true;
            self.fx.env = e;
            return TExpr::new(TKind::Loop(Box::new(tb)), Ty::Never, span);
        }
        let mut exit = head.clone();
        for be in &info.break_envs {
            for (k, v) in &be.moved {
                exit.moved.insert(*k, *v);
            }
        }
        exit.dead = false;
        self.fx.env = exit;
        self.havoc_locals(&assigned);
        let ty = info.break_ty.unwrap_or(Ty::Void);
        TExpr::new(TKind::Loop(Box::new(tb)), ty, span)
    }

    fn break_expr(&mut self, v: Option<&Expr>, span: Span) -> TExpr {
        if self.fx.loops.is_empty() {
            self.err("P0003", span, &[("form", "break".into()), ("context", "code outside a loop".into())]);
            return TExpr::new(TKind::Break(None), Ty::Never, span);
        }
        let (is_while, depth, expect) = {
            let l = self.fx.loops.last().unwrap();
            (l.is_while, l.depth, l.break_ty.clone())
        };
        let mut val = None;
        if let Some(v) = v {
            if is_while {
                let te = self.expr(v, None);
                self.t0001(v.span, &Ty::Void, &te.ty, "`break` with a value is only allowed in `loop`");
            } else {
                let te = self.expr(v, expect.as_ref());
                self.consume(&te);
                let l = self.fx.loops.last_mut().unwrap();
                match &l.break_ty {
                    None => l.break_ty = Some(te.ty.base().clone()),
                    Some(t) => {
                        let t = t.clone();
                        let te2 = self.coerce(te.clone(), &t, v.span);
                        val = Some(Box::new(te2));
                    }
                }
                if val.is_none() {
                    val = Some(Box::new(te));
                }
            }
        } else if !is_while {
            let l = self.fx.loops.last_mut().unwrap();
            if l.break_ty.is_none() {
                l.break_ty = Some(Ty::Void);
            }
        }
        self.check_linear_from(depth);
        let env = self.fx.env.clone();
        let l = self.fx.loops.last_mut().unwrap();
        l.has_break = true;
        l.break_envs.push(env);
        self.fx.env.dead = true;
        TExpr::new(TKind::Break(val), Ty::Never, span)
    }

    fn continue_expr(&mut self, span: Span) -> TExpr {
        if self.fx.loops.is_empty() {
            self.err("P0003", span, &[("form", "continue".into()), ("context", "code outside a loop".into())]);
        } else {
            let depth = self.fx.loops.last().unwrap().depth;
            self.check_linear_from(depth);
        }
        self.fx.env.dead = true;
        TExpr::new(TKind::Continue, Ty::Never, span)
    }

    fn return_expr(&mut self, v: Option<&Expr>, span: Span) -> TExpr {
        let ret = self.fx.ret.clone();
        let val = match v {
            Some(v) => {
                let te = self.expr(v, Some(&ret));
                let te = self.coerce_ret(te, &ret, v.span);
                self.consume(&te);
                self.check_escapes(&te, v.span);
                Some(Box::new(te))
            }
            None => {
                if !matches!(ret.base(), Ty::Void | Ty::Err | Ty::Never) {
                    self.t0001(span, &ret, &Ty::Void, "this function must return a value");
                }
                None
            }
        };
        self.check_linear_from(0);
        self.fx.env.dead = true;
        TExpr::new(TKind::Return(val), Ty::Never, span)
    }
}

type HashMapVer = std::collections::HashMap<LocalId, u32>;
type HashMapMoved = std::collections::HashMap<LocalId, Span>;

pub fn stmt_span(s: &Stmt) -> Span {
    match s {
        Stmt::Let(l) => l.span,
        Stmt::Assign { span, .. } => *span,
        Stmt::Expr { expr, .. } => expr.span,
        Stmt::Fn(f) => f.span,
        Stmt::Struct(s) => s.span,
        Stmt::TypeAlias(t) => t.span,
        Stmt::Trait(t) => t.span,
        Stmt::Satisfies(s) => s.span,
        Stmt::Import(i) => i.span,
        Stmt::ExternImport(e) => e.span,
    }
}

/// Names of locals that may be mutated by an expression (assignment roots, `&mut` roots,
/// method receivers).
pub fn walk_assigned(e: &Expr, out: &mut HashSet<String>) {
    fn root(e: &Expr, out: &mut HashSet<String>) {
        match &e.kind {
            ExprKind::Path(s) if s.len() == 1 => {
                out.insert(s[0].clone());
            }
            ExprKind::Field(b, _) | ExprKind::TupleField(b, _) | ExprKind::Deref(b) | ExprKind::GArgs(b, _) | ExprKind::Unary(_, b) => root(b, out),
            ExprKind::Ref { inner, .. } => root(inner, out),
            ExprKind::Binary(_, a, _) => root(a, out),
            _ => {}
        }
    }
    // the variable an assignment changes: fields of locals, but not what a pointer points to
    fn assign_root(e: &Expr, out: &mut HashSet<String>) {
        match &e.kind {
            ExprKind::Path(s) if s.len() == 1 => {
                out.insert(s[0].clone());
            }
            ExprKind::Field(b, _) | ExprKind::TupleField(b, _) => assign_root(b, out),
            _ => {}
        }
    }
    fn stmt(s: &Stmt, out: &mut HashSet<String>) {
        match s {
            Stmt::Assign { place, value, .. } => {
                assign_root(place, out);
                walk_assigned(place, out);
                walk_assigned(value, out);
            }
            Stmt::Let(l) => {
                if let Some(i) = &l.init {
                    walk_assigned(i, out);
                }
            }
            Stmt::Expr { expr, .. } => walk_assigned(expr, out),
            _ => {}
        }
    }
    match &e.kind {
        ExprKind::Ref { mutable, inner } => {
            if *mutable {
                root(inner, out);
            }
            walk_assigned(inner, out);
        }
        ExprKind::Call(f, args) => {
            if let ExprKind::Field(recv, _) = &f.kind {
                root(recv, out);
            }
            walk_assigned(f, out);
            args.iter().for_each(|a| walk_assigned(a, out));
        }
        ExprKind::Block(b) | ExprKind::Unsafe(b) => {
            b.stmts.iter().for_each(|s| stmt(s, out));
            if let Some(t) = &b.tail {
                walk_assigned(t, out);
            }
        }
        ExprKind::If { cond, then, els } => {
            walk_assigned(cond, out);
            walk_assigned(then, out);
            if let Some(e) = els {
                walk_assigned(e, out);
            }
        }
        ExprKind::While { cond, body } => {
            walk_assigned(cond, out);
            walk_assigned(body, out);
        }
        ExprKind::Loop(b) => walk_assigned(b, out),
        ExprKind::Match { scrut, arms } => {
            walk_assigned(scrut, out);
            for a in arms {
                if let Some(g) = &a.guard {
                    walk_assigned(g, out);
                }
                walk_assigned(&a.body, out);
            }
        }
        ExprKind::Unary(_, a) | ExprKind::Deref(a) | ExprKind::Field(a, _) | ExprKind::TupleField(a, _) => walk_assigned(a, out),
        ExprKind::Binary(_, a, b) | ExprKind::Repeat(a, b) | ExprKind::As(a, b) | ExprKind::Is(a, b) => {
            walk_assigned(a, out);
            walk_assigned(b, out);
        }
        ExprKind::GArgs(a, args) => {
            walk_assigned(a, out);
            args.iter().for_each(|x| walk_assigned(x, out));
        }
        ExprKind::Tuple(v) | ExprKind::Array(v) => v.iter().for_each(|x| walk_assigned(x, out)),
        ExprKind::StructLit { fields, .. } => fields.iter().for_each(|f| {
            if let Some(v) = &f.value {
                walk_assigned(v, out)
            }
        }),
        ExprKind::Lambda { body, .. } => walk_assigned(body, out),
        ExprKind::Return(v) | ExprKind::Break(v) => {
            if let Some(v) = v {
                walk_assigned(v, out);
            }
        }
        _ => {}
    }
}
