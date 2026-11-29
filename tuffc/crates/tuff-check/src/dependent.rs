//! Dependent types: compile-time evaluation of type-level functions (with fuel and
//! a depth limit) and the totality check for functions used in types (spec TOT-1).

use crate::calls::sub_exprs;
use crate::checker::*;
use crate::ty::*;
use std::collections::{HashMap, HashSet};
use tuff_diag::Span;
use tuff_syntax::ast::*;

#[derive(Clone, Debug)]
pub enum CtVal {
    Int(i128),
    Bool(bool),
    Ty(Ty),
    Unit,
}

struct CtEnv {
    frames: Vec<HashMap<String, CtVal>>,
    steps: u64,
    depth: u32,
}

const MAX_DEPTH: u32 = 3000;

/// Totality of a function used in a type.
pub fn total(ck: &mut Checker, fid: usize) -> bool {
    match ck.totality(fid) {
        Ok(()) => true,
        Err(why) => {
            ck.total_reason = Some(why);
            false
        }
    }
}

impl<'l> Checker<'l> {
    // ---- totality ----

    pub fn totality(&mut self, fid: usize) -> Result<(), String> {
        if let Some(r) = self.fn_total.get(&fid) {
            return r.clone();
        }
        // mutual recursion among functions that must be total is rejected
        if self.total_stack.contains(&fid) {
            return Err("it is mutually recursive".into());
        }
        self.total_stack.push(fid);
        let r = self.totality_inner(fid);
        self.total_stack.pop();
        self.fn_total.insert(fid, r.clone());
        r
    }

    fn totality_inner(&mut self, fid: usize) -> Result<(), String> {
        let decl = self.fns[fid].decl.clone();
        let module = self.fns[fid].module;
        if decl.mods.is_extern || decl.mods.is_unsafe {
            return Err("it is an extern or unsafe function".into());
        }
        let Some(body) = &decl.body else { return Err("it has no body".into()) };
        let mut self_calls: Vec<Vec<Expr>> = Vec::new();
        self.total_walk(body, fid, module, &mut self_calls)?;
        for args in &self_calls {
            let decreasing = args.iter().enumerate().any(|(k, a)| self.is_decreasing(&decl, k, a));
            if !decreasing {
                return Err("it recurses without a strictly decreasing parameter".into());
            }
        }
        Ok(())
    }

    fn total_walk(&mut self, e: &Expr, fid: usize, module: usize, self_calls: &mut Vec<Vec<Expr>>) -> Result<(), String> {
        match &e.kind {
            ExprKind::Loop(_) => return Err("it contains an unbounded `loop`".into()),
            ExprKind::While { cond, body } => {
                if !self.while_has_measure(cond, body) {
                    return Err("a `while` loop has no decreasing measure".into());
                }
            }
            ExprKind::Unsafe(_) => return Err("it contains an `unsafe` block".into()),
            ExprKind::Call(f, args) => {
                let callee = match &f.kind {
                    ExprKind::Path(p) if p.len() == 1 => self.modules[module].names.get(&p[0]).copied(),
                    ExprKind::GArgs(b, _) => match &b.kind {
                        ExprKind::Path(p) if p.len() == 1 => self.modules[module].names.get(&p[0]).copied(),
                        _ => None,
                    },
                    ExprKind::Field(_, name) => {
                        // a method: every candidate must be total
                        let cands: Vec<usize> = self.modules[module].names.values().filter_map(|it| if let Item::Fn(g) = it { Some(*g) } else { None }).filter(|g| &self.fns[*g].decl.name == name).collect();
                        for g in cands {
                            if g != fid {
                                self.totality(g).map_err(|_| format!("it calls `{name}`, which is not total"))?;
                            }
                        }
                        None
                    }
                    _ => None,
                };
                match callee {
                    Some(Item::Fn(g)) if g == fid => self_calls.push(args.clone()),
                    Some(Item::Fn(g)) => {
                        let name = self.fns[g].decl.name.clone();
                        self.totality(g).map_err(|_| format!("it calls `{name}`, which is not total"))?;
                    }
                    _ => {
                        if !matches!(f.kind, ExprKind::Field(..)) && !matches!(&f.kind, ExprKind::Path(p) if self.modules[module].names.get(&p[0]).is_none() && true) {
                            // builtin or local callee
                        }
                    }
                }
            }
            _ => {}
        }
        let mut subs = Vec::new();
        sub_exprs(e, &mut subs);
        for s in subs {
            self.total_walk(s, fid, module, self_calls)?;
        }
        Ok(())
    }

    /// Is argument `k` a decreasing function of parameter `k` (bounded below by its type)?
    fn is_decreasing(&mut self, decl: &FnDecl, k: usize, arg: &Expr) -> bool {
        let Some(param) = decl.params.get(k) else { return false };
        let pname = &param.name;
        let shrinks = match &arg.kind {
            ExprKind::Binary(BinOp::Sub, l, r) => matches!((&l.kind, &r.kind), (ExprKind::Path(p), ExprKind::Int { val, .. }) if &p[0] == pname && *val >= 1),
            ExprKind::Binary(BinOp::Div, l, r) | ExprKind::Binary(BinOp::Shr, l, r) => {
                matches!((&l.kind, &r.kind), (ExprKind::Path(p), ExprKind::Int { val, .. }) if &p[0] == pname && *val >= if matches!(arg.kind, ExprKind::Binary(BinOp::Div, ..)) { 2 } else { 1 })
            }
            _ => false,
        };
        if !shrinks {
            return false;
        }
        // bounded below: an unsigned parameter, or one with a refinement
        let module_fx = self.fx.module;
        let _ = module_fx;
        let ty_is_bounded = match &param.ty.kind {
            ExprKind::Path(p) => IntTy::from_name(&p[0]).map(|i| !i.signed()).unwrap_or(false),
            ExprKind::Binary(..) => true,
            _ => false,
        };
        ty_is_bounded
    }

    fn while_has_measure(&self, cond: &Expr, body: &Expr) -> bool {
        let mut atoms = Vec::new();
        collect_atoms(cond, &mut atoms);
        let mut assigns: Vec<(String, &Expr)> = Vec::new();
        collect_assigns(body, &mut assigns);
        let assigned: HashSet<String> = assigns.iter().map(|(n, _)| n.clone()).collect();
        for (op, l, r) in atoms {
            // `v < e` / `v <= e`: v must increase; `v > e` / `v >= e`: v must decrease
            let (var, bound, increasing) = match (&l.kind, &r.kind) {
                (ExprKind::Path(p), _) if p.len() == 1 && matches!(op, BinOp::Lt | BinOp::Le) => (p[0].clone(), r, true),
                (ExprKind::Path(p), _) if p.len() == 1 && matches!(op, BinOp::Gt | BinOp::Ge) => (p[0].clone(), r, false),
                (_, ExprKind::Path(p)) if p.len() == 1 && matches!(op, BinOp::Gt | BinOp::Ge) => (p[0].clone(), l, true),
                (_, ExprKind::Path(p)) if p.len() == 1 && matches!(op, BinOp::Lt | BinOp::Le) => (p[0].clone(), l, false),
                _ => continue,
            };
            // the bound must not change inside the loop
            let mut names = HashSet::new();
            crate::uses::idents(bound, &mut names);
            if names.iter().any(|n| assigned.contains(n)) {
                continue;
            }
            let mine: Vec<&&Expr> = assigns.iter().filter(|(n, _)| *n == var).map(|(_, e)| e).collect();
            if mine.is_empty() {
                continue;
            }
            let ok = mine.iter().all(|e| match &e.kind {
                ExprKind::Binary(BinOp::Add, a, b) => increasing && matches!((&a.kind, &b.kind), (ExprKind::Path(p), ExprKind::Int { val, .. }) if p[0] == var && *val >= 1),
                ExprKind::Binary(BinOp::Sub, a, b) => !increasing && matches!((&a.kind, &b.kind), (ExprKind::Path(p), ExprKind::Int { val, .. }) if p[0] == var && *val >= 1),
                _ => false,
            });
            if ok {
                return true;
            }
        }
        false
    }

    // ---- compile-time evaluation of type-level functions ----

    pub fn eval_ty_call_impl(&mut self, e: &Expr) -> Ty {
        let mut env = CtEnv { frames: vec![HashMap::new()], steps: 0, depth: 0 };
        match self.ct_eval(e, &mut env) {
            Ok(CtVal::Ty(t)) => t,
            Ok(_) => {
                self.err("T0017", e.span, &[("expr", self.snippet(e.span)), ("detail", "this call does not produce a type".into())]);
                Ty::Err
            }
            Err(()) => Ty::Err,
        }
    }

    fn ct_fail(&mut self, span: Span, detail: &str) -> Result<CtVal, ()> {
        self.err("T0017", span, &[("expr", self.snippet(span)), ("detail", detail.to_string())]);
        Err(())
    }

    fn ct_budget(&mut self, env: &mut CtEnv, span: Span) -> Result<(), ()> {
        env.steps += 1;
        if env.steps > self.cfg.eval_fuel || env.depth > MAX_DEPTH {
            let subject = self.snippet(span);
            let limit = self.cfg.eval_fuel.to_string();
            self.err("R0008", span, &[("budget", "evaluation".into()), ("subject", subject), ("limit", limit)]);
            return Err(());
        }
        Ok(())
    }

    fn ct_lookup(&self, env: &CtEnv, name: &str) -> Option<CtVal> {
        env.frames.last().and_then(|f| f.get(name).cloned())
    }

    fn ct_ty(&mut self, e: &Expr, env: &mut CtEnv) -> Result<Ty, ()> {
        match &e.kind {
            ExprKind::Path(p) if p.len() == 1 => {
                if let Some(CtVal::Ty(t)) = self.ct_lookup(env, &p[0]) {
                    return Ok(t);
                }
                let t = self.eval_ty(e);
                if t.is_err() {
                    Err(())
                } else {
                    Ok(t)
                }
            }
            ExprKind::Repeat(t, n) => {
                let et = self.ct_ty(t, env)?;
                match self.ct_eval(n, env)? {
                    CtVal::Int(c) if c >= 0 => Ok(Ty::Array(Box::new(et), Len::Const(c as u128))),
                    _ => {
                        self.ct_fail(n.span, "an array length must be a non-negative integer")?;
                        Err(())
                    }
                }
            }
            ExprKind::Array(v) if v.len() == 1 => Ok(Ty::Slice(Box::new(self.ct_ty(&v[0], env)?))),
            ExprKind::Tuple(v) => {
                let mut ts = Vec::new();
                for x in v {
                    ts.push(self.ct_ty(x, env)?);
                }
                Ok(Ty::Tuple(ts))
            }
            ExprKind::PtrTy { mutable, inner, .. } => {
                let it = self.ct_ty(inner, env)?;
                Ok(self.mk_ptr(*mutable, Origin::Inferred, it))
            }
            ExprKind::Binary(BinOp::BitOr, a, b) => {
                let (ta, tb) = (self.ct_ty(a, env)?, self.ct_ty(b, env)?);
                Ok(self.union_of(vec![ta, tb], e.span))
            }
            ExprKind::GArgs(b, args) => {
                if let ExprKind::Path(p) = &b.kind {
                    if p.len() == 1 {
                        match self.lookup_item(&p[0]) {
                            Some(Item::Adt(def)) => {
                                let mut targs = Vec::new();
                                for a in args {
                                    targs.push(self.ct_ty(a, env)?);
                                }
                                return Ok(self.adt_inst(def, targs, e.span));
                            }
                            _ => {}
                        }
                    }
                }
                let t = self.eval_ty(e);
                if t.is_err() {
                    Err(())
                } else {
                    Ok(t)
                }
            }
            ExprKind::Call(..) | ExprKind::If { .. } | ExprKind::Block(_) | ExprKind::Match { .. } => match self.ct_eval(e, env)? {
                CtVal::Ty(t) => Ok(t),
                _ => {
                    self.ct_fail(e.span, "expected a type")?;
                    Err(())
                }
            },
            _ => {
                let t = self.eval_ty(e);
                if t.is_err() {
                    Err(())
                } else {
                    Ok(t)
                }
            }
        }
    }

    fn ct_eval(&mut self, e: &Expr, env: &mut CtEnv) -> Result<CtVal, ()> {
        self.ct_budget(env, e.span)?;
        match &e.kind {
            ExprKind::Int { val, .. } => Ok(CtVal::Int(*val as i128)),
            ExprKind::Bool(b) => Ok(CtVal::Bool(*b)),
            ExprKind::Unit => Ok(CtVal::Unit),
            ExprKind::Path(p) if p.len() == 1 => {
                if let Some(v) = self.ct_lookup(env, &p[0]) {
                    return Ok(v);
                }
                if let Some(Item::Global(g)) = self.lookup_item(&p[0]) {
                    if let Some(c) = self.globals[g].const_val {
                        return Ok(CtVal::Int(c));
                    }
                    if let Some(t) = self.globals[g].type_val.clone() {
                        return Ok(CtVal::Ty(t));
                    }
                }
                self.ct_ty(e, env).map(CtVal::Ty)
            }
            ExprKind::Unary(UnOp::Neg, a) => match self.ct_eval(a, env)? {
                CtVal::Int(v) => Ok(CtVal::Int(-v)),
                _ => self.ct_fail(e.span, "negation needs an integer"),
            },
            ExprKind::Unary(UnOp::Not, a) => match self.ct_eval(a, env)? {
                CtVal::Bool(b) => Ok(CtVal::Bool(!b)),
                _ => self.ct_fail(e.span, "`!` needs a Bool"),
            },
            ExprKind::Binary(op, a, b) => {
                if matches!(op, BinOp::And | BinOp::Or) {
                    let l = self.ct_eval(a, env)?;
                    let CtVal::Bool(lb) = l else { return self.ct_fail(e.span, "logic needs Booleans") };
                    if (*op == BinOp::And && !lb) || (*op == BinOp::Or && lb) {
                        return Ok(CtVal::Bool(lb));
                    }
                    return self.ct_eval(b, env);
                }
                let l = self.ct_eval(a, env)?;
                let r = self.ct_eval(b, env)?;
                match (op, &l, &r) {
                    (BinOp::BitOr, CtVal::Ty(x), CtVal::Ty(y)) => Ok(CtVal::Ty(self.union_of(vec![x.clone(), y.clone()], e.span))),
                    (_, CtVal::Int(x), CtVal::Int(y)) => {
                        let (x, y) = (*x, *y);
                        let v = match op {
                            BinOp::Add => x.checked_add(y),
                            BinOp::Sub => x.checked_sub(y),
                            BinOp::Mul => x.checked_mul(y),
                            BinOp::Div => if y == 0 { None } else { Some(x / y) },
                            BinOp::Rem => if y == 0 { None } else { Some(x % y) },
                            BinOp::Shl => if (0..120).contains(&y) { x.checked_mul(1i128 << y) } else { None },
                            BinOp::Shr => if (0..120).contains(&y) { Some(x >> y) } else { None },
                            BinOp::BitAnd => Some(x & y),
                            BinOp::BitOr => Some(x | y),
                            BinOp::BitXor => Some(x ^ y),
                            BinOp::Eq => return Ok(CtVal::Bool(x == y)),
                            BinOp::Ne => return Ok(CtVal::Bool(x != y)),
                            BinOp::Lt => return Ok(CtVal::Bool(x < y)),
                            BinOp::Le => return Ok(CtVal::Bool(x <= y)),
                            BinOp::Gt => return Ok(CtVal::Bool(x > y)),
                            BinOp::Ge => return Ok(CtVal::Bool(x >= y)),
                            _ => None,
                        };
                        match v {
                            Some(v) => Ok(CtVal::Int(v)),
                            None => self.ct_fail(e.span, "arithmetic failed during compile-time evaluation"),
                        }
                    }
                    (BinOp::Eq, CtVal::Bool(x), CtVal::Bool(y)) => Ok(CtVal::Bool(x == y)),
                    (BinOp::Ne, CtVal::Bool(x), CtVal::Bool(y)) => Ok(CtVal::Bool(x != y)),
                    _ => self.ct_fail(e.span, "this operation is not available at compile time"),
                }
            }
            ExprKind::If { cond, then, els } => match self.ct_eval(cond, env)? {
                CtVal::Bool(true) => self.ct_eval(then, env),
                CtVal::Bool(false) => match els {
                    Some(x) => self.ct_eval(x, env),
                    None => Ok(CtVal::Unit),
                },
                _ => self.ct_fail(cond.span, "a condition must be a Bool"),
            },
            ExprKind::Block(b) => {
                let frame = env.frames.last().cloned().unwrap_or_default();
                env.frames.push(frame);
                let mut result = Ok(CtVal::Unit);
                for s in &b.stmts {
                    if let Stmt::Let(l) = s {
                        if let (PatKind::Name { path, fields: None }, Some(init)) = (&l.pat.kind, &l.init) {
                            if let ExprKind::Path(p) = &path.kind {
                                match self.ct_eval(init, env) {
                                    Ok(v) => {
                                        env.frames.last_mut().unwrap().insert(p[0].clone(), v);
                                        continue;
                                    }
                                    Err(()) => {
                                        result = Err(());
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    result = self.ct_fail(e.span, "only simple `let` statements are available at compile time");
                    break;
                }
                if result.is_ok() {
                    result = match &b.tail {
                        Some(t) => self.ct_eval(t, env),
                        None => Ok(CtVal::Unit),
                    };
                }
                env.frames.pop();
                result
            }
            ExprKind::Match { scrut, arms } => {
                let v = self.ct_eval(scrut, env)?;
                for a in arms {
                    let hit = match &a.pat.kind {
                        PatKind::Wild => true,
                        PatKind::Lit(l) => match (self.ct_eval(l, env)?, &v) {
                            (CtVal::Int(x), CtVal::Int(y)) => x == *y,
                            (CtVal::Bool(x), CtVal::Bool(y)) => x == *y,
                            _ => false,
                        },
                        PatKind::Name { path, fields: None } => {
                            if let ExprKind::Path(p) = &path.kind {
                                env.frames.last_mut().unwrap().insert(p[0].clone(), v.clone());
                            }
                            true
                        }
                        _ => return self.ct_fail(a.span, "this pattern is not available at compile time"),
                    };
                    if hit {
                        if let Some(g) = &a.guard {
                            if !matches!(self.ct_eval(g, env)?, CtVal::Bool(true)) {
                                continue;
                            }
                        }
                        return self.ct_eval(&a.body, env);
                    }
                }
                self.ct_fail(e.span, "no match arm applies")
            }
            ExprKind::Call(f, args) => {
                let ExprKind::Path(p) = &f.kind else { return self.ct_fail(e.span, "only named functions can be called at compile time") };
                let Some(Item::Fn(fid)) = (if p.len() == 1 { self.lookup_item(&p[0]) } else { None }) else {
                    return self.ct_fail(e.span, "unknown function");
                };
                let decl = self.fns[fid].decl.clone();
                if decl.params.len() != args.len() {
                    self.err("T0013", e.span, &[("fn", decl.name.clone()), ("expected", decl.params.len().to_string()), ("found", args.len().to_string())]);
                    return Err(());
                }
                // functions evaluated at compile time must be pure and total
                if !self.fn_is_pure(fid) {
                    let call = self.snippet(e.span);
                    self.err("T0007", e.span, &[("call", call), ("callee", decl.name.clone()), ("impurity", "is not pure".into())]);
                    return Err(());
                }
                if let Err(why) = self.totality(fid) {
                    self.err("T0008", e.span, &[("fn", decl.name.clone()), ("why", why)]);
                    return Err(());
                }
                let mut vals = Vec::new();
                for a in args {
                    vals.push(self.ct_eval(a, env)?);
                }
                let mut frame = HashMap::new();
                for (pm, v) in decl.params.iter().zip(vals) {
                    frame.insert(pm.name.clone(), v);
                }
                env.depth += 1;
                env.frames.push(frame);
                let r = match &decl.body {
                    Some(b) => {
                        let saved_mod = self.fx.module;
                        self.fx.module = self.fns[fid].module;
                        let r = self.ct_eval(b, env);
                        self.fx.module = saved_mod;
                        r
                    }
                    None => self.ct_fail(e.span, "this function has no body"),
                };
                env.frames.pop();
                env.depth -= 1;
                r
            }
            ExprKind::Repeat(..) | ExprKind::Array(_) | ExprKind::Tuple(_) | ExprKind::PtrTy { .. } | ExprKind::GArgs(..) => self.ct_ty(e, env).map(CtVal::Ty),
            _ => self.ct_fail(e.span, "this expression is not available at compile time"),
        }
    }
}

fn collect_atoms<'a>(e: &'a Expr, out: &mut Vec<(BinOp, &'a Expr, &'a Expr)>) {
    match &e.kind {
        ExprKind::Binary(BinOp::And, a, b) | ExprKind::Binary(BinOp::Or, a, b) => {
            collect_atoms(a, out);
            collect_atoms(b, out);
        }
        ExprKind::Binary(op, a, b) if op.is_cmp() => out.push((*op, a, b)),
        _ => {}
    }
}

fn collect_assigns<'a>(e: &'a Expr, out: &mut Vec<(String, &'a Expr)>) {
    if let ExprKind::Block(b) | ExprKind::Unsafe(b) = &e.kind {
        for s in &b.stmts {
            if let Stmt::Assign { place, value, .. } = s {
                if let ExprKind::Path(p) = &place.kind {
                    if p.len() == 1 {
                        out.push((p[0].clone(), value));
                    }
                }
            }
        }
    }
    let mut subs = Vec::new();
    sub_exprs(e, &mut subs);
    for s in subs {
        collect_assigns(s, out);
    }
}
