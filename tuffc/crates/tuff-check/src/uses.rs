//! Source-order use analysis: for every binder (identified by the start offset
//! of its name) the position of its last use. Borrow liveness (non-lexical
//! lifetimes) and unused-binding warnings are derived from this. A use inside a
//! loop of a binder declared before the loop extends to the end of the loop.

use std::collections::{HashMap, HashSet};
use tuff_syntax::ast::*;

#[derive(Default, Debug, Clone)]
pub struct Uses {
    pub last_use: HashMap<u32, u32>,
    pub used: HashSet<u32>,
}

pub fn analyze(m: &Module) -> Uses {
    let mut w = W { scopes: vec![HashMap::new()], loops: Vec::new(), uses: Uses::default() };
    // hoisted top-level names are visible everywhere: pre-declare nothing, uses of
    // unknown names are simply ignored.
    for s in &m.stmts {
        w.stmt(s);
    }
    if let Some(t) = &m.tail {
        w.expr(t);
    }
    w.uses
}

struct W {
    scopes: Vec<HashMap<String, u32>>,
    loops: Vec<(u32, u32)>,
    uses: Uses,
}

impl W {
    fn declare(&mut self, name: &str, at: u32) {
        self.scopes.last_mut().unwrap().insert(name.to_string(), at);
    }
    fn use_name(&mut self, name: &str, pos: u32) {
        for sc in self.scopes.iter().rev() {
            if let Some(&b) = sc.get(name) {
                self.uses.used.insert(b);
                let mut end = pos;
                for &(ls, le) in &self.loops {
                    if ls > b {
                        end = end.max(le);
                    }
                }
                let e = self.uses.last_use.entry(b).or_insert(0);
                *e = (*e).max(end);
                return;
            }
        }
    }
    fn push(&mut self) {
        self.scopes.push(HashMap::new());
    }
    fn pop(&mut self) {
        self.scopes.pop();
    }

    fn pat(&mut self, p: &Pat) {
        match &p.kind {
            PatKind::Wild => {}
            PatKind::Lit(e) => self.expr(e),
            PatKind::Name { path, fields } => match fields {
                None => {
                    if let ExprKind::Path(segs) = &path.kind {
                        if segs.len() == 1 {
                            self.declare(&segs[0], path.span.start);
                        }
                    }
                }
                Some(fs) => {
                    for (n, sub, sp) in fs {
                        match sub {
                            Some(s) => self.pat(s),
                            None => self.declare(n, sp.start),
                        }
                    }
                }
            },
            PatKind::Tuple(ps) => ps.iter().for_each(|p| self.pat(p)),
            PatKind::Type(e) => self.expr(e),
        }
    }

    fn stmt(&mut self, s: &Stmt) {
        match s {
            Stmt::Let(l) => {
                if let Some(t) = &l.ty {
                    self.expr(t);
                }
                if let Some(i) = &l.init {
                    self.expr(i);
                }
                self.pat(&l.pat);
            }
            Stmt::Fn(f) => self.func(f),
            Stmt::Struct(sd) => sd.fields.iter().for_each(|f| self.expr(&f.ty)),
            Stmt::TypeAlias(t) => self.expr(&t.ty),
            Stmt::Trait(t) => t.methods.iter().for_each(|m| self.func(m)),
            Stmt::Satisfies(_) => {}
            Stmt::Import(i) => {
                for (_, e) in &i.args {
                    self.expr(e);
                }
                for it in &i.items {
                    self.declare(it.alias.as_ref().unwrap_or(&it.name), it.span.start);
                }
            }
            Stmt::ExternImport(i) => {
                for it in &i.items {
                    self.declare(&it.name, it.span.start);
                }
            }
            Stmt::Assign { place, value, .. } => {
                self.expr(value);
                self.expr(place);
            }
            Stmt::Expr { expr, .. } => self.expr(expr),
        }
    }

    fn func(&mut self, f: &FnDecl) {
        self.push();
        for p in &f.params {
            self.expr(&p.ty);
            self.declare(&p.name, p.span.start);
        }
        self.expr(&f.ret);
        if let Some(b) = &f.body {
            self.expr(b);
        }
        self.pop();
    }

    fn block(&mut self, b: &Block) {
        self.push();
        for s in &b.stmts {
            self.stmt(s);
        }
        if let Some(t) = &b.tail {
            self.expr(t);
        }
        self.pop();
    }

    fn expr(&mut self, e: &Expr) {
        match &e.kind {
            ExprKind::Path(segs) => {
                if segs.len() == 1 {
                    self.use_name(&segs[0], e.span.start);
                }
            }
            ExprKind::Unary(_, a) | ExprKind::Deref(a) | ExprKind::Field(a, _) | ExprKind::TupleField(a, _) => self.expr(a),
            ExprKind::PtrTy { origin, inner, .. } => {
                if let Some(o) = origin {
                    self.use_name(o, e.span.start);
                }
                self.expr(inner);
            }
            ExprKind::Ref { inner, .. } => self.expr(inner),
            ExprKind::Binary(_, a, b) | ExprKind::Repeat(a, b) | ExprKind::As(a, b) | ExprKind::Is(a, b) => {
                self.expr(a);
                self.expr(b);
            }
            ExprKind::Call(f, args) => {
                self.expr(f);
                args.iter().for_each(|a| self.expr(a));
            }
            ExprKind::GArgs(f, args) => {
                self.expr(f);
                args.iter().for_each(|a| self.expr(a));
            }
            ExprKind::Tuple(v) | ExprKind::Array(v) => v.iter().for_each(|a| self.expr(a)),
            ExprKind::StructLit { path, fields } => {
                self.expr(path);
                for f in fields {
                    match &f.value {
                        Some(v) => self.expr(v),
                        None => self.use_name(&f.name, f.span.start),
                    }
                }
            }
            ExprKind::Block(b) | ExprKind::Unsafe(b) => self.block(b),
            ExprKind::If { cond, then, els } => {
                self.expr(cond);
                self.push();
                self.expr(then);
                self.pop();
                if let Some(x) = els {
                    self.push();
                    self.expr(x);
                    self.pop();
                }
            }
            ExprKind::While { cond, body } => {
                self.loops.push((e.span.start, e.span.end));
                self.expr(cond);
                self.push();
                self.expr(body);
                self.pop();
                self.loops.pop();
            }
            ExprKind::Loop(body) => {
                self.loops.push((e.span.start, e.span.end));
                self.expr(body);
                self.loops.pop();
            }
            ExprKind::Match { scrut, arms } => {
                self.expr(scrut);
                for a in arms {
                    self.push();
                    self.pat(&a.pat);
                    if let Some(g) = &a.guard {
                        self.expr(g);
                    }
                    self.expr(&a.body);
                    self.pop();
                }
            }
            ExprKind::Lambda { params, body, .. } => {
                self.push();
                for p in params {
                    if let Some(t) = &p.ty {
                        self.expr(t);
                    }
                    if let Some(n) = &p.name {
                        self.declare(n, p.span.start);
                    }
                }
                self.expr(body);
                self.pop();
            }
            ExprKind::Return(v) | ExprKind::Break(v) => {
                if let Some(v) = v {
                    self.expr(v);
                }
            }
            _ => {}
        }
    }
}

/// Free single-segment names mentioned inside the non-statement items (functions, types,
/// traits) of a module. Top-level `let`s named here must be real globals.
pub fn item_names(stmts: &[Stmt]) -> HashSet<String> {
    let mut f = Free { scopes: Vec::new(), out: HashSet::new() };
    for s in stmts {
        match s {
            Stmt::Fn(d) => f.func(d),
            Stmt::Struct(sd) => sd.fields.iter().for_each(|x| f.expr(&x.ty)),
            Stmt::TypeAlias(t) => f.expr(&t.ty),
            Stmt::Trait(t) => t.methods.iter().for_each(|m| f.func(m)),
            _ => {}
        }
    }
    f.out
}

struct Free {
    scopes: Vec<HashSet<String>>,
    out: HashSet<String>,
}

impl Free {
    fn name(&mut self, n: &str) {
        if !self.scopes.iter().any(|s| s.contains(n)) {
            self.out.insert(n.to_string());
        }
    }
    fn bind(&mut self, n: &str) {
        if let Some(s) = self.scopes.last_mut() {
            s.insert(n.to_string());
        }
    }
    fn func(&mut self, d: &FnDecl) {
        self.scopes.push(HashSet::new());
        for p in &d.params {
            self.expr(&p.ty);
            self.bind(&p.name);
        }
        for g in &d.gparams {
            self.bind(&g.name);
        }
        self.expr(&d.ret);
        if let Some(b) = &d.body {
            self.expr(b);
        }
        self.scopes.pop();
    }
    fn pat(&mut self, p: &Pat) {
        match &p.kind {
            PatKind::Lit(e) | PatKind::Type(e) => self.expr(e),
            PatKind::Name { path, fields } => match fields {
                None => {
                    if let ExprKind::Path(s) = &path.kind {
                        if s.len() == 1 {
                            self.bind(&s[0]);
                            return;
                        }
                    }
                    self.expr(path);
                }
                Some(fs) => {
                    self.expr(path);
                    for (n, sub, _) in fs {
                        match sub {
                            Some(x) => self.pat(x),
                            None => self.bind(n),
                        }
                    }
                }
            },
            PatKind::Tuple(ps) => ps.iter().for_each(|x| self.pat(x)),
            PatKind::Wild => {}
        }
    }
    fn stmt(&mut self, s: &Stmt) {
        match s {
            Stmt::Let(l) => {
                if let Some(t) = &l.ty {
                    self.expr(t);
                }
                if let Some(i) = &l.init {
                    self.expr(i);
                }
                self.pat(&l.pat);
            }
            Stmt::Assign { place, value, .. } => {
                self.expr(place);
                self.expr(value);
            }
            Stmt::Expr { expr, .. } => self.expr(expr),
            _ => {}
        }
    }
    fn expr(&mut self, e: &Expr) {
        match &e.kind {
            ExprKind::Path(s) => self.name(&s[0]),
            ExprKind::Unary(_, a) | ExprKind::Deref(a) | ExprKind::Field(a, _) | ExprKind::TupleField(a, _) => self.expr(a),
            ExprKind::PtrTy { origin, inner, .. } => {
                if let Some(o) = origin {
                    self.name(o);
                }
                self.expr(inner);
            }
            ExprKind::Ref { inner, .. } => self.expr(inner),
            ExprKind::Binary(_, a, b) | ExprKind::Repeat(a, b) | ExprKind::As(a, b) | ExprKind::Is(a, b) => {
                self.expr(a);
                self.expr(b);
            }
            ExprKind::Call(f, args) | ExprKind::GArgs(f, args) => {
                self.expr(f);
                args.iter().for_each(|a| self.expr(a));
            }
            ExprKind::Tuple(v) | ExprKind::Array(v) => v.iter().for_each(|a| self.expr(a)),
            ExprKind::StructLit { path, fields } => {
                self.expr(path);
                for f in fields {
                    match &f.value {
                        Some(v) => self.expr(v),
                        None => self.name(&f.name),
                    }
                }
            }
            ExprKind::Block(b) | ExprKind::Unsafe(b) => {
                self.scopes.push(HashSet::new());
                b.stmts.iter().for_each(|s| self.stmt(s));
                if let Some(t) = &b.tail {
                    self.expr(t);
                }
                self.scopes.pop();
            }
            ExprKind::If { cond, then, els } => {
                self.expr(cond);
                self.expr(then);
                if let Some(e) = els {
                    self.expr(e);
                }
            }
            ExprKind::While { cond, body } => {
                self.expr(cond);
                self.expr(body);
            }
            ExprKind::Loop(b) => self.expr(b),
            ExprKind::Match { scrut, arms } => {
                self.expr(scrut);
                for a in arms {
                    self.scopes.push(HashSet::new());
                    self.pat(&a.pat);
                    if let Some(g) = &a.guard {
                        self.expr(g);
                    }
                    self.expr(&a.body);
                    self.scopes.pop();
                }
            }
            ExprKind::Lambda { params, body, .. } => {
                self.scopes.push(HashSet::new());
                for p in params {
                    if let Some(t) = &p.ty {
                        self.expr(t);
                    }
                    if let Some(n) = &p.name {
                        self.bind(n);
                    }
                }
                self.expr(body);
                self.scopes.pop();
            }
            ExprKind::Return(v) | ExprKind::Break(v) => {
                if let Some(v) = v {
                    self.expr(v);
                }
            }
            _ => {}
        }
    }
}

/// Free single-segment names of one expression.
pub fn idents(e: &Expr, out: &mut HashSet<String>) {
    let mut f = Free { scopes: vec![HashSet::new()], out: HashSet::new() };
    f.expr(e);
    out.extend(f.out);
}
