//! Lambdas: closure types, capture by value, calls.

use crate::checker::*;
use crate::tir::*;
use crate::ty::*;
use tuff_diag::Span;
use tuff_solver as sv;
use tuff_syntax::ast::*;

pub struct ClosureDef {
    pub params: Vec<Ty>,
    pub ret: Ty,
    pub captures: Vec<(LocalId, Ty)>,
    pub tclosure: usize,
}

pub struct ClosureCtx {
    pub id: usize,
    /// Scopes at or below this depth belong to the enclosing function.
    pub base_scope: usize,
    pub captures: Vec<(LocalId, LocalId, Ty)>,
}

impl<'l> Checker<'l> {
    pub fn closure_sig(&self, id: usize) -> (Vec<Ty>, Ty) {
        let d = &self.closure_defs[id];
        (d.params.clone(), d.ret.clone())
    }

    /// Resolve a name to a local, capturing it when it belongs to an enclosing function.
    pub fn lookup_local(&mut self, name: &str) -> Option<LocalId> {
        let mut found: Option<(usize, LocalId)> = None;
        for (i, sc) in self.fx.scopes.iter().enumerate().rev() {
            if let Some(id) = sc.get(name) {
                found = Some((i, *id));
                break;
            }
        }
        let (depth, id) = found?;
        // innermost closure whose base scope is above the binding
        let Some(top) = self.fx.closure_stack.last() else { return Some(id) };
        if depth >= top.base_scope {
            return Some(id);
        }
        // already captured?
        for c in self.fx.closure_stack.iter().rev() {
            if let Some((_, inner, _)) = c.captures.iter().find(|(o, _, _)| *o == id) {
                return Some(*inner);
            }
        }
        // capture: declare an inner local in the closure's outermost scope
        let li = self.local_info(id);
        let top_base = self.fx.closure_stack.last().unwrap().base_scope;
        let inner = self.new_local_id();
        self.fx.locals.insert(inner, LocalInfo { id: inner, name: li.name.clone(), ty: li.ty.clone(), mutable: false, binder: li.binder, sig_param: false, depth: top_base, is_param: false, is_binding: false });
        if let Some(sc) = self.fx.scopes.get_mut(top_base) {
            sc.insert(format!("{}#capture", li.name), inner);
        }
        self.ctx.local_names.insert(inner, li.name.clone());
        self.fx.env.ver.insert(inner, 0);
        self.fx.env.inited.insert(inner);
        self.fx.capture_inner.insert(inner);
        // facts: the inner copy equals the outer value at capture time
        if li.ty.is_scalar() {
            if let (Some(a), Some(b)) = (self.local_term(inner), self.local_term(id)) {
                self.add_fact(sv::eq(&a, &b));
                let ty = li.ty.clone();
                self.add_type_facts(&ty, &a);
            }
        }
        if let Some(c) = self.fx.closure_stack.last_mut() {
            c.captures.push((id, inner, li.ty.clone()));
        }
        Some(inner)
    }

    pub fn local_exists(&self, name: &str) -> bool {
        self.fx.scopes.iter().any(|sc| sc.contains_key(name))
    }

    pub fn lambda_expr(&mut self, params: &[LParam], body: &Expr, span: Span, expect: Option<&Ty>) -> TExpr {
        let hint: Option<(Vec<Ty>, Ty)> = match expect.map(|t| t.base().clone()) {
            Some(Ty::FnPtr(p, r)) | Some(Ty::Callable(p, r)) => Some((p, *r)),
            Some(Ty::Ptr { inner, .. }) => match inner.base().clone() {
                Ty::Callable(p, r) => Some((p, *r)),
                _ => None,
            },
            Some(Ty::Closure(id)) => Some(self.closure_sig(id)),
            _ => None,
        };
        let mut ptys = Vec::new();
        for (i, p) in params.iter().enumerate() {
            let t = match (&p.ty, &p.name) {
                (Some(t), Some(_)) => self.eval_ty(t),
                (None, Some(_)) => match &hint {
                    Some((hp, _)) if hp.len() == params.len() => hp[i].clone(),
                    _ => {
                        self.err("T0004", p.span, &[("param", p.name.clone().unwrap_or_default()), ("fn", "lambda".into())]);
                        Ty::Err
                    }
                },
                (Some(t), None) => self.eval_ty(t),
                _ => Ty::Err,
            };
            ptys.push(t);
        }
        let id = self.closure_defs.len();
        let tc = self.out.closures.len();
        self.out.closures.push(TClosure { name: format!("clo{id}"), captures: Vec::new(), params: Vec::new(), ret: Ty::Void, body: None });
        self.closure_defs.push(ClosureDef { params: ptys.clone(), ret: Ty::Err, captures: Vec::new(), tclosure: tc });
        // swap in a closure context
        let saved_env = self.fx.env.clone();
        let saved_ret = std::mem::replace(&mut self.fx.ret, Ty::Err);
        let saved_loops = std::mem::take(&mut self.fx.loops);
        let saved_linear = std::mem::replace(&mut self.fx.linear_scopes, vec![Vec::new()]);
        let saved_unsafe = self.fx.unsafe_depth;
        self.fx.scopes.push(Default::default());
        let base_scope = self.fx.scopes.len() - 1;
        self.fx.closure_stack.push(ClosureCtx { id, base_scope, captures: Vec::new() });
        let mut tparams = Vec::new();
        for (p, t) in params.iter().zip(ptys.iter()) {
            let name = p.name.clone().unwrap_or_else(|| "_".into());
            let lid = self.declare_local(&name, t.clone(), false, p.span, false);
            if t.is_scalar() {
                if let Some(v) = self.local_term(lid) {
                    self.add_type_facts(t, &v);
                }
            }
            tparams.push(TLocal { id: lid, name, ty: t.clone() });
        }
        let ret_hint = hint.as_ref().map(|(_, r)| r.clone());
        let te = self.expr(body, ret_hint.as_ref());
        let te = match &ret_hint {
            Some(r) if !r.is_err() => self.coerce(te, r, body.span),
            _ => te,
        };
        self.consume(&te);
        let ret = match &ret_hint {
            Some(r) if !r.is_err() => r.clone(),
            _ => self.infer_binding_ty(&te).base().clone(),
        };
        self.pop_scope_quiet();
        let cc = self.fx.closure_stack.pop().unwrap();
        // restore the enclosing function
        self.fx.env = saved_env;
        self.fx.ret = saved_ret;
        self.fx.loops = saved_loops;
        self.fx.linear_scopes = saved_linear;
        self.fx.unsafe_depth = saved_unsafe;
        self.fx.scopes.pop();
        // captured values are copied (or moved) into the closure at creation
        let mut cap_exprs = Vec::new();
        let mut tcaps = Vec::new();
        let mut defcaps = Vec::new();
        for (outer, inner, ty) in &cc.captures {
            let oli = self.local_info(*outer);
            let mut oe = TExpr::new(TKind::Local(*outer), oli.ty.clone(), span);
            if oli.ty.is_scalar() {
                oe.term = self.local_term(*outer);
            }
            // an enclosing closure's own capture list needs this outer name as well
            self.consume(&oe);
            cap_exprs.push(oe);
            tcaps.push(TLocal { id: *inner, name: oli.name.clone(), ty: ty.clone() });
            defcaps.push((*outer, ty.clone()));
        }
        // propagate captures to an enclosing closure
        self.closure_defs[id].ret = ret.clone();
        self.closure_defs[id].captures = defcaps;
        let tcl = &mut self.out.closures[tc];
        tcl.captures = tcaps;
        tcl.params = tparams;
        tcl.ret = ret;
        tcl.body = Some(te);
        let mut r = TExpr::new(TKind::Closure { id: tc, captures: cap_exprs }, Ty::Closure(id), span);
        r.term = None;
        r
    }

    /// Leave a scope without reporting linear leftovers (closure bodies own their captures).
    pub fn pop_scope_quiet(&mut self) {
        // the closure body scope was pushed by lambda_expr; linear checks are skipped
        self.fx.linear_scopes = vec![Vec::new()];
    }
}
