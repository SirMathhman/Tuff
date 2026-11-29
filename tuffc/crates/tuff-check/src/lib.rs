//! Semantic analysis for Tuff: name resolution, type checking with refinement
//! and dependent types, fact propagation and proof obligations, ownership, and
//! lowering to a typed IR.

pub mod calls;
pub mod checker;
pub mod closures;
pub mod ctx;
pub mod data;
pub mod dependent;
pub mod expr;
pub mod helpers;
pub mod own;
pub mod tir;
pub mod traits;
pub mod ty;
pub mod uses;

pub use checker::{Checker, Config, LoadedPart, Loader};
pub use tir::*;
pub use ty::*;

use checker::*;
use tuff_diag::{Diagnostic, Span};
use tuff_syntax::ast::*;

pub struct CheckOutput {
    pub program: TProgram,
    pub diags: Vec<Diagnostic>,
}

pub fn check_program(loader: &mut dyn Loader, cfg: Config) -> CheckOutput {
    let entry = cfg.entry.clone();
    let mut ck = Checker::new(loader, cfg);
    let path: Vec<String> = entry.split("::").map(String::from).collect();
    if let Some(ix) = ck.load_module(&path, Span::DUMMY) {
        ck.run_init(ix, true);
        ck.check_all_fns();
        ck.check_pending();
        ck.finish_warnings();
    }
    let mut diags = ck.diags;
    diags.retain(|d| !(d.code == "W0003" && d.span == Span::DUMMY));
    CheckOutput { program: ck.out, diags }
}

impl<'l> Checker<'l> {
    pub fn run_init(&mut self, m: usize, entry: bool) {
        if matches!(self.modules[m].state, ModState::Initializing | ModState::Initialized) {
            return;
        }
        self.modules[m].state = ModState::Initializing;
        self.process_satisfies_deep(m);
        self.match_expect_actual(m);
        let stmts = self.modules[m].stmts.clone();
        let mut fx = Fx::new(m);
        fx.fn_name = "<init>".into();
        fx.is_entry_init = entry;
        fx.used_unsafe = true;
        let saved = std::mem::replace(&mut self.fx, fx);
        for st in &stmts {
            self.init_stmt(m, st);
            self.fx.temp_loans.clear();
        }
        if let Some(tail) = self.modules[m].tail.clone() {
            if !entry {
                let name = self.modules[m].path.clone();
                self.err("P0004", tail.span, &[("module", name)]);
            } else {
                let te = self.expr(&tail, None);
                self.consume(&te);
                match te.ty.base() {
                    Ty::Void | Ty::Never | Ty::Err => {
                        self.out.init.push(TStmt::Expr(te));
                    }
                    Ty::Int(IntTy::I32) => self.out.exit = Some(te),
                    _ => {
                        let t = self.show_ty(&te.ty);
                        self.err("T0015", tail.span, &[("type", t)]);
                    }
                }
            }
        }
        // linear values at module level must have been consumed
        self.check_linear_from(0);
        self.fx = saved;
        self.modules[m].state = ModState::Initialized;
    }

    /// Satisfactions are global facts: process those of every imported module first.
    fn process_satisfies_deep(&mut self, m: usize) {
        if self.modules[m].satisfies_done {
            return;
        }
        self.modules[m].satisfies_done = true;
        let deps: Vec<usize> = self.modules[m].imports.iter().map(|(b, _, _)| *b).collect();
        for d in deps {
            if self.modules[d].in_params.is_empty() {
                self.process_satisfies_deep(d);
            }
        }
        self.process_satisfies(m);
    }

    fn init_stmt(&mut self, m: usize, st: &Stmt) {
        match st {
            Stmt::Import(imp) => {
                let Some((base, _, bound)) = self.modules[m].imports.iter().find(|(_, sp, _)| *sp == imp.span).cloned() else { return };
                if self.modules[base].in_params.is_empty() {
                    for (n, _) in &imp.args {
                        let module = self.modules[base].path.clone();
                        self.err("N0008", imp.span, &[("name", n.clone()), ("module", module)]);
                    }
                    self.run_init(base, false);
                } else {
                    self.import_with_inputs(m, base, imp, &bound);
                }
            }
            Stmt::Let(l) => {
                let is_global = match &l.pat.kind {
                    PatKind::Name { path, fields: None } => self.globals.iter().any(|g| g.module == m && g.decl_span == path.span),
                    _ => false,
                };
                if is_global {
                    self.init_global(m, l);
                } else {
                    let ts = self.stmt(st);
                    self.out.init.extend(ts);
                }
            }
            Stmt::Assign { .. } | Stmt::Expr { .. } => {
                let ts = self.stmt(st);
                self.out.init.extend(ts);
            }
            _ => {}
        }
    }

    fn init_global(&mut self, m: usize, l: &LetStmt) {
        let PatKind::Name { path, fields: None } = &l.pat.kind else {
            self.err("P0003", l.span, &[("form", "let pattern".into()), ("context", "module level".into())]);
            return;
        };
        let ExprKind::Path(segs) = &path.kind else { return };
        let Some(gi) = self.globals.iter().position(|g| g.module == m && g.decl_span == path.span) else { return };
        let declared = l.ty.as_ref().map(|t| self.eval_ty(t));
        let tg = self.globals[gi].tglobal;
        if l.mods.is_in && self.globals[gi].initialized {
            // supplied by an import
            return;
        }
        // rebind the name from here on (shadowing)
        let prior = self.modules[m].names.get(&segs[0]).copied();
        if l.init.is_some() && !l.mods.is_in {
            // the initializer still sees the previous binding
        }
        if l.mods.is_in {
            let ty = declared.unwrap_or(Ty::Err);
            self.globals[gi].ty = ty.clone();
            self.out.globals[tg].ty = ty;
            self.globals[gi].initialized = true;
            return;
        }
        let Some(init) = &l.init else {
            self.err("N0009", path.span, &[("name", segs[0].clone())]);
            return;
        };
        let te = self.expr(init, declared.as_ref());
        let te = match &declared {
            Some(d) => self.coerce(te, d, init.span),
            None => te,
        };
        self.consume(&te);
        let ty = match &declared {
            Some(d) => d.clone(),
            None => self.infer_binding_ty(&te),
        };
        self.globals[gi].ty = ty.clone();
        self.globals[gi].initialized = true;
        self.out.globals[tg].ty = ty.clone();
        if prior != Some(Item::Global(gi)) {
            self.modules[m].names.insert(segs[0].clone(), Item::Global(gi));
        }
        if !l.mutable && ty.is_scalar() {
            if let Some(t) = &te.term {
                if let Some(c) = t.as_const() {
                    self.globals[gi].const_val = Some(c);
                } else {
                    let var = self.ctx.lin(ctx::Key::Global(gi), ty.range());
                    let mut facts = vec![tuff_solver::eq(&var, t)];
                    facts.extend(self.type_facts(&ty, &var));
                    self.globals[gi].facts = facts;
                }
            }
        }
        if l.mutable && ty.is_scalar() {
            let p = self.globals[gi].pseudo;
            self.fx.locals.insert(p, LocalInfo { id: p, name: segs[0].clone(), ty: ty.clone(), mutable: true, binder: path.span, sig_param: false, depth: 0, is_param: false, is_binding: false });
            self.fx.env.ver.insert(p, 0);
            self.fx.env.inited.insert(p);
            self.ctx.local_names.insert(p, segs[0].clone());
            if let Some(var) = self.local_term(p) {
                let t = if matches!(ty.base(), Ty::Bool) { Some(self.bool_term(&te)) } else { te.term.clone() };
                if let Some(t) = t {
                    self.add_fact(tuff_solver::eq(&var, &t));
                }
                self.add_type_facts(&ty, &var);
            }
        }
        let place = TExpr::new(TKind::Global(tg), ty.clone(), path.span);
        self.out.init.push(TStmt::Assign { place, value: te });
    }

    /// Instantiate every non-generic function so that errors in unused functions are reported.
    pub fn check_all_fns(&mut self) {
        // evaluate every non-generic struct so that errors in unused types are reported
        for def in 0..self.adts.len() {
            if self.adts[def].gparams.is_empty() {
                self.adt_inst(def, Vec::new(), Span::DUMMY);
            }
        }
        let n = self.fns.len();
        for fid in 0..n {
            let d = self.fns[fid].decl.clone();
            if d.gparams.is_empty() && !d.mods.expect {
                let state_ok = self.modules[self.fns[fid].module].state == ModState::Initialized;
                if state_ok {
                    self.instance(fid, &[], d.span);
                }
            }
        }
    }

    /// Replace each `expect fn` by its `actual` implementation (spec PLT-2).
    fn match_expect_actual(&mut self, m: usize) {
        let stmts = self.modules[m].stmts.clone();
        let mut actuals: Vec<&FnDecl> = Vec::new();
        for s in &stmts {
            if let Stmt::Fn(f) = s {
                if f.mods.actual {
                    actuals.push(f);
                }
            }
        }
        let mut used: Vec<bool> = vec![false; actuals.len()];
        let names: Vec<(String, Item)> = self.modules[m].names.iter().map(|(k, v)| (k.clone(), *v)).collect();
        for (_, it) in names {
            let Item::Fn(fid) = it else { continue };
            let d = self.fns[fid].decl.clone();
            if !d.mods.expect || self.fns[fid].module != m {
                continue;
            }
            if !self.modules[m].is_common_only && !self.modules[m].has_platform_part {
                // single-set modules still need an actual
            }
            let matches: Vec<usize> = actuals.iter().enumerate().filter(|(_, a)| a.name == d.name).map(|(i, _)| i).collect();
            match matches.len() {
                0 => {
                    let platform = self.cfg.platform.clone();
                    let file = format!("{}/{}.tuff", platform, self.modules[m].path.replace("::", "/"));
                    self.err("X0001", d.name_span, &[("name", d.name.clone()), ("platform", platform), ("decl", format!("fn {}(...)", d.name)), ("file", file)]);
                }
                1 => {
                    used[matches[0]] = true;
                    let a = actuals[matches[0]];
                    let (sa, se) = (self.compute_sig(fid, &[], None), {
                        // signature of the actual: temporarily point the definition at it
                        let saved = self.fns[fid].decl.clone();
                        self.fns[fid].decl = std::rc::Rc::new(a.clone());
                        let s = self.compute_sig(fid, &[], None);
                        self.fns[fid].decl = saved;
                        s
                    });
                    let same = sa.params.len() == se.params.len()
                        && sa.params.iter().zip(se.params.iter()).all(|(x, y)| self.ty_eq_base(&x.1, &y.1))
                        && self.ty_eq_base(&sa.ret, &se.ret);
                    if !same {
                        let (e, f) = (
                            format!("fn {}({}) : {}", d.name, sa.params.iter().map(|p| self.show_ty(&p.1)).collect::<Vec<_>>().join(", "), self.show_ty(&sa.ret)),
                            format!("fn {}({}) : {}", a.name, se.params.iter().map(|p| self.show_ty(&p.1)).collect::<Vec<_>>().join(", "), self.show_ty(&se.ret)),
                        );
                        self.err("X0003", a.name_span, &[("name", a.name.clone()), ("expected", e), ("found", f)]);
                    } else {
                        let mut impl_decl = a.clone();
                        impl_decl.mods.actual = false;
                        impl_decl.mods.out = d.mods.out;
                        self.fns[fid].decl = std::rc::Rc::new(impl_decl);
                    }
                }
                _ => {
                    self.err("X0002", d.name_span, &[("name", d.name.clone())]);
                }
            }
        }
        for (i, a) in actuals.iter().enumerate() {
            if !used[i] {
                self.err("X0004", a.name_span, &[("name", a.name.clone()), ("decl", format!("fn {}(...)", a.name))]);
            }
        }
    }

    /// Import of a module that declares `in` inputs: one instance per distinct input set.
    fn import_with_inputs(&mut self, m: usize, base: usize, imp: &ImportDecl, bound: &[(String, String, Span)]) {
        let in_params = self.modules[base].in_params.clone();
        for (n, _) in &imp.args {
            if !in_params.iter().any(|(p, _)| p == n) {
                let module = self.modules[base].path.clone();
                self.err("N0008", imp.span, &[("name", n.clone()), ("module", module)]);
            }
        }
        enum Arg {
            Ty(Ty),
            Val(TExpr, Ty),
        }
        let mut args: Vec<(String, Arg)> = Vec::new();
        let mut key: Vec<String> = Vec::new();
        let mut missing = false;
        for (pname, _) in &in_params {
            let Some((_, e)) = imp.args.iter().find(|(n, _)| n == pname) else {
                let module = self.modules[base].path.clone();
                self.err("N0007", imp.span, &[("name", pname.clone()), ("module", module)]);
                missing = true;
                continue;
            };
            let declared = self.in_decl_ty(base, pname);
            if matches!(declared, Ty::TypeT) {
                let t = self.eval_ty(e);
                key.push(self.ty_key(&t));
                args.push((pname.clone(), Arg::Ty(t)));
            } else {
                let te = self.expr(e, Some(&declared));
                if let Ty::Ptr { origin, .. } = te.ty.base() {
                    if *origin != Origin::Global && self.fx.unsafe_depth == 0 {
                        self.err("O0007", e.span, &[("name", pname.clone())]);
                    }
                }
                let te = self.coerce(te, &declared, e.span);
                self.consume(&te);
                match te.term.as_ref().and_then(|t| t.as_const()) {
                    Some(c) => key.push(format!("c{c}")),
                    None => key.push(format!("u{}", self.modules.len() + args.len())),
                }
                args.push((pname.clone(), Arg::Val(te, declared)));
            }
        }
        if missing {
            return;
        }
        let reuse = self.inst_cache.iter().find(|(b, k, _)| *b == base && *k == key && !key.iter().any(|x| x.starts_with('u'))).map(|(_, _, i)| *i);
        let inst = match reuse {
            Some(i) => i,
            None => {
                let inst = self.new_instance(base);
                self.inst_cache.push((base, key.clone(), inst));
                for (pname, arg) in args {
                    let Some(Item::Global(gi)) = self.modules[inst].names.get(&pname).copied() else { continue };
                    let tg = self.globals[gi].tglobal;
                    self.globals[gi].initialized = true;
                    match arg {
                        Arg::Ty(t) => {
                            self.globals[gi].ty = Ty::TypeT;
                            self.globals[gi].type_val = Some(t);
                        }
                        Arg::Val(te, declared) => {
                            self.globals[gi].ty = declared.clone();
                            self.out.globals[tg].ty = declared.clone();
                            if declared.is_scalar() {
                                match te.term.as_ref().and_then(|t| t.as_const()) {
                                    Some(c) if !self.globals[gi].mutable => self.globals[gi].const_val = Some(c),
                                    _ => {
                                        if let Some(t) = &te.term {
                                            let var = self.ctx.lin(ctx::Key::Global(gi), declared.range());
                                            let mut facts = vec![tuff_solver::eq(&var, t)];
                                            facts.extend(self.type_facts(&declared, &var));
                                            self.globals[gi].facts = facts;
                                        }
                                    }
                                }
                            }
                            let place = TExpr::new(TKind::Global(tg), declared, te.span);
                            self.out.init.push(TStmt::Assign { place, value: te });
                        }
                    }
                }
                inst
            }
        };
        // rebind the imported names to the instance's items
        for (orig, bind, _) in bound {
            let item = self.modules[inst].names.get(orig).copied();
            if let (Some(item), true) = (item, self.modules[inst].exports.contains(orig)) {
                self.modules[m].names.insert(bind.clone(), item);
            }
        }
        self.run_init(inst, false);
    }

    pub fn finish_warnings(&mut self) {
        for m in 0..self.modules.len() {
            let imports = self.modules[m].imports.clone();
            if self.modules[m].state != ModState::Initialized {
                continue;
            }
            for (_, _, names) in imports {
                for (_, bind, span) in names {
                    if !bind.starts_with('_') && !self.modules[m].used_names.contains(&bind) {
                        self.report(Diagnostic::new("W0002", span).arg("name", &bind).build());
                    }
                }
            }
        }
    }
}
