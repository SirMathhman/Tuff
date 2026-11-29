//! Checker state: item tables, module collection, and type evaluation.

use crate::ctx::{Bind, Ctx, Key};
use crate::tir::*;
use crate::ty::*;
use crate::uses::{self, Uses};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use tuff_diag::{Diagnostic, Span};
use tuff_solver as sv;
use tuff_solver::{Formula, Lin};
use tuff_syntax::ast::*;

pub struct Config {
    pub platform: String,
    pub entry: String,
    pub solver_fuel: u64,
    pub eval_fuel: u64,
}

impl Default for Config {
    fn default() -> Config {
        Config { platform: "linux".into(), entry: "main".into(), solver_fuel: sv::DEFAULT_SOLVER_FUEL, eval_fuel: 1_000_000 }
    }
}

pub struct LoadedPart {
    pub file: u32,
    pub module: Module,
    /// True when the part comes from `common/`.
    pub common: bool,
}

pub trait Loader {
    /// Load every part (common, platform) of a module path. Empty = not found.
    fn load(&mut self, path: &[String]) -> Vec<LoadedPart>;
    /// Source text of a span (for diagnostics).
    fn snippet(&self, _span: Span) -> String {
        "<expression>".into()
    }
    /// `file:line:col` of a span.
    fn location(&self, _span: Span) -> String {
        "an earlier point".into()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Item {
    Fn(usize),
    Adt(usize),
    Alias(usize),
    Trait(usize),
    Global(usize),
}

#[derive(PartialEq, Eq, Clone, Copy, Debug)]
pub enum ModState {
    Collecting,
    Collected,
    Initializing,
    Initialized,
}

pub struct ModuleData {
    pub path: String,
    pub stmts: Vec<Stmt>,
    pub names: HashMap<String, Item>,
    pub exports: HashSet<String>,
    /// (base module, import span, [(original name, bound name, name span)])
    pub imports: Vec<(usize, Span, Vec<(String, String, Span)>)>,
    /// extra function bindings that share a name (method candidates)
    pub extras: Vec<(String, Item)>,
    pub extern_syms: HashMap<String, String>,
    pub state: ModState,
    pub uses: HashMap<u32, Uses>,
    pub tail: Option<Expr>,
    pub in_params: Vec<(String, Span)>,
    pub is_common_only: bool,
    pub has_platform_part: bool,
    pub used_names: HashSet<String>,
    pub satisfies_done: bool,
}

pub struct FnDef {
    pub name: String,
    pub module: usize,
    pub decl: Rc<FnDecl>,
    pub insts: HashMap<String, usize>,
    pub pure: Option<bool>,
    pub trait_of: Option<usize>,
}

pub struct AdtDef {
    pub name: String,
    pub module: usize,
    pub gparams: Vec<GParam>,
    pub fields: Vec<Param>,
    pub wrapper: Option<Expr>,
    pub then: Option<String>,
    pub extern_c: bool,
    pub span: Span,
    pub insts: HashMap<String, usize>,
}

pub struct AdtInfo {
    pub def: usize,
    pub then: Option<String>,
    pub args: Vec<Ty>,
}

pub struct AliasDef {
    pub name: String,
    pub module: usize,
    pub gparams: Vec<GParam>,
    pub ty: Expr,
    pub cache: Option<Ty>,
}

pub struct TraitDef {
    pub name: String,
    pub module: usize,
    pub gparams: Vec<GParam>,
    pub methods: Vec<Rc<FnDecl>>,
    pub span: Span,
}

pub struct GlobalDef {
    pub name: String,
    pub module: usize,
    pub mutable: bool,
    pub ty: Ty,
    pub const_val: Option<i128>,
    pub tglobal: usize,
    pub facts: Vec<Formula>,
    pub is_in: bool,
    pub initialized: bool,
    pub decl_span: Span,
    /// Shadow local used for flow facts about the global inside module-init code.
    pub pseudo: LocalId,
    /// For `in let T : Type;` inputs: the supplied type.
    pub type_val: Option<Ty>,
}

pub struct SatDef {
    pub trait_name: String,
    pub trait_id: Option<usize>,
    pub trait_args: Vec<Ty>,
    pub ty: Ty,
    /// (method name, function definition)
    pub methods: Vec<(String, usize)>,
    pub vtable: Option<usize>,
}

#[derive(Clone)]
pub enum GBind {
    Ty(Ty),
    Val(Ty, Lin),
    Origin(Origin),
}

#[derive(Clone)]
pub struct LocalInfo {
    pub id: LocalId,
    pub name: String,
    pub ty: Ty,
    pub mutable: bool,
    pub binder: Span,
    pub sig_param: bool,
    pub depth: usize,
    pub is_param: bool,
    pub is_binding: bool,
}

#[derive(Clone, Default)]
pub struct Loan {
    pub holder: Option<LocalId>,
    pub root: Option<Root>,
    pub mutable: bool,
    pub span: Span,
    /// Field path from the root (borrows of different fields do not conflict).
    pub path: Vec<usize>,
}

#[derive(Clone, Default)]
pub struct Env {
    pub facts: Vec<Formula>,
    pub ver: HashMap<LocalId, u32>,
    pub moved: HashMap<LocalId, Span>,
    pub dead: bool,
    pub loans: Vec<Loan>,
    pub inited: HashSet<LocalId>,
}

pub struct LoopInfo {
    pub depth: usize,
    pub break_envs: Vec<Env>,
    pub break_ty: Option<Ty>,
    pub is_while: bool,
    pub has_break: bool,
    pub locals_at_entry: usize,
}

pub struct Fx {
    pub module: usize,
    pub generics: HashMap<String, GBind>,
    pub scopes: Vec<HashMap<String, LocalId>>,
    pub locals: HashMap<LocalId, LocalInfo>,
    pub env: Env,
    pub loops: Vec<LoopInfo>,
    pub ret: Ty,
    pub ret_binds: HashMap<String, Bind>,
    pub fn_name: String,
    pub unsafe_depth: u32,
    pub pred_value: Option<(Span, Ty)>,
    pub no_obligations: bool,
    pub this_ty: Option<Ty>,
    pub in_closure: Option<usize>,
    pub sig_mode: bool,
    pub temp_loans: Vec<Loan>,
    pub used_unsafe: bool,
    pub linear_scopes: Vec<Vec<LocalId>>,
    pub param_ids: Vec<LocalId>,
    pub infer: Vec<Option<Ty>>,
    pub is_entry_init: bool,
    pub pred_subst: Option<TExpr>,
    pub in_type: u32,
    pub closure_stack: Vec<crate::closures::ClosureCtx>,
    pub capture_inner: HashSet<LocalId>,
}

impl Fx {
    pub fn new(module: usize) -> Fx {
        Fx {
            module,
            generics: HashMap::new(),
            scopes: vec![HashMap::new()],
            locals: HashMap::new(),
            env: Env::default(),
            loops: Vec::new(),
            ret: Ty::Void,
            ret_binds: HashMap::new(),
            fn_name: String::new(),
            unsafe_depth: 0,
            pred_value: None,
            no_obligations: false,
            this_ty: None,
            in_closure: None,
            sig_mode: false,
            temp_loans: Vec::new(),
            used_unsafe: false,
            linear_scopes: vec![Vec::new()],
            param_ids: Vec::new(),
            infer: Vec::new(),
            is_entry_init: false,
            pred_subst: None,
            in_type: 0,
            closure_stack: Vec::new(),
            capture_inner: HashSet::new(),
        }
    }
}

pub struct PendingBody {
    pub inst: usize,
    pub fid: usize,
    pub generics: HashMap<String, GBind>,
    pub this_ty: Option<Ty>,
}

pub struct Checker<'l> {
    pub diags: Vec<Diagnostic>,
    pub ctx: Ctx,
    pub loader: &'l mut dyn Loader,
    pub cfg: Config,
    pub modules: Vec<ModuleData>,
    pub module_ix: HashMap<String, usize>,
    pub fns: Vec<FnDef>,
    pub adts: Vec<AdtDef>,
    pub adt_info: Vec<AdtInfo>,
    pub aliases: Vec<AliasDef>,
    pub traits: Vec<TraitDef>,
    pub globals: Vec<GlobalDef>,
    pub sats: Vec<SatDef>,
    pub copy_adts: HashSet<usize>,
    pub out: TProgram,
    pub next_local: u32,
    pub fx: Fx,
    pub pending: Vec<PendingBody>,
    pub closure_n: usize,
    pub eval_steps: u64,
    pub fn_sigs: HashMap<(usize, String), Rc<Sig>>,
    pub dedup: HashSet<(String, Span)>,
    pub init_stack: Vec<usize>,
    pub closure_defs: Vec<crate::closures::ClosureDef>,
    pub fn_effects: HashMap<usize, (HashSet<usize>, HashSet<usize>)>,
    pub inst_cache: Vec<(usize, Vec<String>, usize)>,
    pub fn_total: HashMap<usize, Result<(), String>>,
    pub depth: u32,
    pub total_stack: Vec<usize>,
    pub total_reason: Option<String>,
}

pub struct Sig {
    pub params: Vec<(String, Ty)>,
    pub ret: Ty,
}

impl<'l> Checker<'l> {
    pub fn new(loader: &'l mut dyn Loader, cfg: Config) -> Checker<'l> {
        let fuel = cfg.solver_fuel;
        Checker {
            diags: Vec::new(),
            ctx: Ctx::new(fuel),
            loader,
            cfg,
            modules: Vec::new(),
            module_ix: HashMap::new(),
            fns: Vec::new(),
            adts: Vec::new(),
            adt_info: Vec::new(),
            aliases: Vec::new(),
            traits: Vec::new(),
            globals: Vec::new(),
            sats: Vec::new(),
            copy_adts: HashSet::new(),
            out: TProgram::default(),
            next_local: 1,
            fx: Fx::new(0),
            pending: Vec::new(),
            closure_n: 0,
            eval_steps: 0,
            fn_sigs: HashMap::new(),
            dedup: HashSet::new(),
            init_stack: Vec::new(),
            closure_defs: Vec::new(),
            fn_effects: HashMap::new(),
            inst_cache: Vec::new(),
            fn_total: HashMap::new(),
            depth: 0,
            total_stack: Vec::new(),
            total_reason: None,
        }
    }

    // ---- diagnostics ----
    pub fn report(&mut self, d: Diagnostic) {
        if self.dedup.insert((d.code.to_string(), d.span)) {
            self.diags.push(d);
        }
    }

    pub fn err(&mut self, code: &'static str, span: Span, args: &[(&str, String)]) {
        let mut b = Diagnostic::new(code, span);
        for (k, v) in args {
            b = b.arg(k, v);
        }
        self.report(b.build());
    }

    pub fn t0001(&mut self, span: Span, expected: &Ty, found: &Ty, detail: &str) {
        if expected.is_err() || found.is_err() {
            return;
        }
        let (e, f) = (self.show_ty(expected), self.show_ty(found));
        self.err("T0001", span, &[("expected", e), ("found", f), ("detail", detail.to_string())]);
    }

    pub fn new_local_id(&mut self) -> LocalId {
        let id = self.next_local;
        self.next_local += 1;
        id
    }

    // ---- module collection ----

    pub fn load_module(&mut self, path: &[String], span: Span) -> Option<usize> {
        let key = path.join("::");
        if let Some(&ix) = self.module_ix.get(&key) {
            if self.modules[ix].state == ModState::Collecting {
                let mut cyc: Vec<String> = self.init_stack.iter().map(|i| self.modules[*i].path.clone()).collect();
                cyc.push(key.clone());
                self.err("N0005", span, &[("cycle", cyc.join(" -> "))]);
                return None;
            }
            return Some(ix);
        }
        let parts = self.loader.load(path);
        if parts.is_empty() {
            let file = format!("{}.tuff", path.join("/"));
            self.err("N0004", span, &[("path", key), ("file", file)]);
            return None;
        }
        let ix = self.modules.len();
        let mut stmts = Vec::new();
        let mut uses_map = HashMap::new();
        let mut tail = None;
        let mut common_only = true;
        let mut bad_expects: Vec<(String, Span)> = Vec::new();
        for p in parts {
            uses_map.insert(p.file, uses::analyze(&p.module));
            if !p.common {
                common_only = false;
                for st in &p.module.stmts {
                    if let Stmt::Fn(f) = st {
                        if f.mods.expect {
                            bad_expects.push((f.name.clone(), f.name_span));
                        }
                    }
                }
            }
            stmts.extend(p.module.stmts);
            if let Some(t) = p.module.tail {
                tail = Some(t);
            }
        }
        self.modules.push(ModuleData {
            path: key.clone(),
            stmts,
            names: HashMap::new(),
            exports: HashSet::new(),
            imports: Vec::new(),
            extern_syms: HashMap::new(),
            state: ModState::Collecting,
            uses: uses_map,
            tail,
            extras: Vec::new(),
            in_params: Vec::new(),
            is_common_only: common_only,
            has_platform_part: !common_only,
            used_names: HashSet::new(),
            satisfies_done: false,
        });
        for (_, sp) in bad_expects {
            self.err("X0005", sp, &[]);
        }
        self.module_ix.insert(key, ix);
        self.init_stack.push(ix);
        self.collect_module(ix);
        self.init_stack.pop();
        self.modules[ix].state = ModState::Collected;
        Some(ix)
    }

    fn declare_name(&mut self, m: usize, name: &str, item: Item, span: Span, out: bool) {
        if self.modules[m].names.contains_key(name) {
            self.err("N0002", span, &[("name", name.to_string())]);
            return;
        }
        self.modules[m].names.insert(name.to_string(), item);
        if out {
            self.modules[m].exports.insert(name.to_string());
        }
    }

    fn collect_module(&mut self, m: usize) {
        let stmts = self.modules[m].stmts.clone();
        let static_names = uses::item_names(&stmts);
        for st in &stmts {
            match st {
                Stmt::Fn(f) => {
                    if f.mods.expect || f.mods.actual {
                        // handled by the platform pass (see `match_expect_actual`)
                        if f.mods.actual {
                            continue;
                        }
                    }
                    let id = self.fns.len();
                    self.fns.push(FnDef { name: f.name.clone(), module: m, decl: Rc::new(f.clone()), insts: HashMap::new(), pure: None, trait_of: None });
                    self.declare_name(m, &f.name, Item::Fn(id), f.name_span, f.mods.out);
                }
                Stmt::Struct(s) => {
                    let id = self.adts.len();
                    let then = s.then.as_ref().map(|e| Self::expr_name(e));
                    self.adts.push(AdtDef {
                        name: s.name.clone(),
                        module: m,
                        gparams: s.gparams.clone(),
                        fields: s.fields.clone(),
                        wrapper: None,
                        then,
                        extern_c: s.mods.is_extern,
                        span: s.span,
                        insts: HashMap::new(),
                    });
                    self.declare_name(m, &s.name, Item::Adt(id), s.span, s.mods.out);
                }
                Stmt::TypeAlias(t) => {
                    if let Some(th) = &t.then {
                        let id = self.adts.len();
                        self.adts.push(AdtDef {
                            name: t.name.clone(),
                            module: m,
                            gparams: t.gparams.clone(),
                            fields: Vec::new(),
                            wrapper: Some(t.ty.clone()),
                            then: Some(Self::expr_name(th)),
                            extern_c: false,
                            span: t.span,
                            insts: HashMap::new(),
                        });
                        self.declare_name(m, &t.name, Item::Adt(id), t.span, t.mods.out);
                    } else {
                        let id = self.aliases.len();
                        self.aliases.push(AliasDef { name: t.name.clone(), module: m, gparams: t.gparams.clone(), ty: t.ty.clone(), cache: None });
                        self.declare_name(m, &t.name, Item::Alias(id), t.span, t.mods.out);
                    }
                }
                Stmt::Trait(t) => {
                    let id = self.traits.len();
                    self.traits.push(TraitDef {
                        name: t.name.clone(),
                        module: m,
                        gparams: t.gparams.clone(),
                        methods: t.methods.iter().map(|f| Rc::new(f.clone())).collect(),
                        span: t.span,
                    });
                    self.declare_name(m, &t.name, Item::Trait(id), t.span, t.mods.out);
                }
                Stmt::Let(l) => {
                    if let PatKind::Name { path, fields: None } = &l.pat.kind {
                        if let ExprKind::Path(segs) = &path.kind {
                            let is_static = l.mods.out || l.mods.is_in || static_names.contains(&segs[0]);
                            if segs.len() == 1 && is_static {
                                let id = self.globals.len();
                                let pseudo = self.new_local_id();
                                let tg = self.out.globals.len();
                                self.out.globals.push(TGlobal { name: format!("g{}_{}", tg, segs[0]), ty: Ty::Err, mutable: l.mutable });
                                self.globals.push(GlobalDef {
                                    name: segs[0].clone(),
                                    module: m,
                                    mutable: l.mutable,
                                    ty: Ty::Err,
                                    const_val: None,
                                    tglobal: tg,
                                    facts: Vec::new(),
                                    is_in: l.mods.is_in,
                                    initialized: false,
                                    decl_span: path.span,
                                    pseudo,
                                    type_val: None,
                                });
                                self.ctx.global_names.insert(id, segs[0].clone());
                                let shadows = matches!(self.modules[m].names.get(&segs[0]), Some(Item::Global(_)));
                                if shadows {
                                    // top-level `let` may shadow an earlier one (rebinding happens in init order)
                                    if l.mods.out {
                                        self.modules[m].exports.insert(segs[0].clone());
                                    }
                                } else {
                                    self.declare_name(m, &segs[0], Item::Global(id), path.span, l.mods.out);
                                }
                                if l.mods.is_in {
                                    self.modules[m].in_params.push((segs[0].clone(), path.span));
                                }
                            }
                        }
                    }
                }
                Stmt::ExternImport(ei) => {
                    for it in &ei.items {
                        self.modules[m].extern_syms.insert(it.name.clone(), ei.lib.clone());
                    }
                }
                _ => {}
            }
        }
        // imports (after local names so cycles through names are reported properly)
        for st in &stmts {
            if let Stmt::Import(imp) = st {
                if let Some(target) = self.load_module(&imp.path, imp.path_span) {
                    let mut names = Vec::new();
                    for it in &imp.items {
                        names.push((it.name.clone(), it.alias.clone().unwrap_or(it.name.clone()), it.span));
                        let tm = &self.modules[target];
                        match tm.names.get(&it.name).copied() {
                            Some(item) if tm.exports.contains(&it.name) => {
                                let bind = it.alias.clone().unwrap_or(it.name.clone());
                                // functions that share a bound name become method candidates
                                let clash = matches!((self.modules[m].names.get(&bind), item), (Some(Item::Fn(a)), Item::Fn(b)) if *a != b);
                                if clash {
                                    self.modules[m].extras.push((bind, item));
                                } else {
                                    self.declare_name(m, &bind, item, it.span, false);
                                }
                            }
                            _ => {
                                let module = tm.path.clone();
                                self.err("N0006", it.span, &[("name", it.name.clone()), ("module", module)]);
                            }
                        }
                    }
                    self.modules[m].imports.push((target, imp.span, names));
                }
            }
        }
    }

    /// A fresh copy of a module (own items, globals and state) for one set of inputs.
    pub fn new_instance(&mut self, base: usize) -> usize {
        let n = self.modules.len();
        let b = &self.modules[base];
        let md = ModuleData {
            path: format!("{}#{}", b.path, n),
            stmts: b.stmts.clone(),
            names: HashMap::new(),
            exports: HashSet::new(),
            imports: Vec::new(),
            extras: Vec::new(),
            extern_syms: HashMap::new(),
            state: ModState::Collecting,
            uses: b.uses.clone(),
            tail: b.tail.clone(),
            in_params: Vec::new(),
            is_common_only: b.is_common_only,
            has_platform_part: b.has_platform_part,
            used_names: HashSet::new(),
            satisfies_done: false,
        };
        self.modules.push(md);
        self.init_stack.push(n);
        self.collect_module(n);
        self.init_stack.pop();
        self.modules[n].state = ModState::Collected;
        n
    }

    /// Declared type of an `in let` of a module, evaluated in that module.
    pub fn in_decl_ty(&mut self, module: usize, name: &str) -> Ty {
        let stmts = self.modules[module].stmts.clone();
        for s in &stmts {
            if let Stmt::Let(l) = s {
                if let (true, PatKind::Name { path, .. }) = (l.mods.is_in, &l.pat.kind) {
                    if matches!(&path.kind, ExprKind::Path(p) if p[0] == name) {
                        if let Some(t) = &l.ty {
                            let mut fx = Fx::new(module);
                            fx.no_obligations = true;
                            let saved = std::mem::replace(&mut self.fx, fx);
                            let ty = self.eval_ty(t);
                            self.fx = saved;
                            return ty;
                        }
                    }
                }
            }
        }
        Ty::Err
    }

    pub fn expr_name(e: &Expr) -> String {
        match &e.kind {
            ExprKind::Path(s) => s.join("::"),
            ExprKind::GArgs(b, _) => Self::expr_name(b),
            _ => "?".into(),
        }
    }

    // ---- lookups ----
    pub fn lookup_item(&self, name: &str) -> Option<Item> {
        self.modules[self.fx.module].names.get(name).copied()
    }

    // ---- type utilities ----

    pub fn show_ty(&self, t: &Ty) -> String {
        match t {
            Ty::Err => "{error}".into(),
            Ty::Int(i) => i.name().into(),
            Ty::F32 => "F32".into(),
            Ty::F64 => "F64".into(),
            Ty::Bool => "Bool".into(),
            Ty::Char => "Char".into(),
            Ty::Void => "Void".into(),
            Ty::Never => "Never".into(),
            Ty::TypeT => "Type".into(),
            Ty::OriginT => "Origin".into(),
            Ty::Str => "Str".into(),
            Ty::CStr => "CStr".into(),
            Ty::Adt(i, args) => {
                let n = self.out.adts[*i].name.split('<').next().unwrap_or("").to_string();
                if args.is_empty() {
                    n
                } else {
                    format!("{}[{}]", n, args.iter().map(|a| self.show_ty(a)).collect::<Vec<_>>().join(", "))
                }
            }
            Ty::Tuple(v) => format!("({})", v.iter().map(|a| self.show_ty(a)).collect::<Vec<_>>().join(", ")),
            Ty::Array(e, l) => match l {
                Len::Const(n) => format!("[{}; {}]", self.show_ty(e), n),
                Len::Term(l) => format!("[{}; {}]", self.show_ty(e), self.ctx.render_lin(l)),
            },
            Ty::Slice(e) => format!("[{}]", self.show_ty(e)),
            Ty::Ptr { mutable, origin, inner } => {
                let o = match origin {
                    Origin::Inferred => String::new(),
                    Origin::Global => " global".into(),
                    Origin::Named(n) => format!(" {n}"),
                };
                format!("*{}{} {}", o.trim_start(), if *mutable { if o.is_empty() { "mut" } else { " mut" } } else { "" }, self.show_ty(inner)).replace("* ", "*").replace("*mut ", "*mut ").replace("  ", " ")
            }
            Ty::FnPtr(a, r) => format!("*({}) => {}", a.iter().map(|x| self.show_ty(x)).collect::<Vec<_>>().join(", "), self.show_ty(r)),
            Ty::Callable(a, r) => format!("({}) => {}", a.iter().map(|x| self.show_ty(x)).collect::<Vec<_>>().join(", "), self.show_ty(r)),
            Ty::Closure(i) => format!("closure#{i}"),
            Ty::Dyn(i, _) => self.traits.get(*i).map(|t| t.name.clone()).unwrap_or("dyn".into()),
            Ty::Union(v) => v.iter().map(|a| self.show_ty(a)).collect::<Vec<_>>().join(" | "),
            Ty::Refined(b, f) => {
                let s = self.ctx.render(f);
                format!("{} where {}", self.show_ty(b), s.replace("this", "v"))
            }
            Ty::Infer(i) => format!("?{i}"),
            Ty::Generic(n) => n.clone(),
            Ty::TypeVal(t) => format!("type {}", self.show_ty(t)),
        }
    }

    /// Canonical, comparable name (for union ordering and instance keys).
    pub fn ty_key(&self, t: &Ty) -> String {
        match t {
            Ty::Adt(i, args) => {
                let def = self.adt_info[*i].def;
                let m = self.adts[def].module;
                let base = format!("{}::{}", self.modules[m].path, self.adts[def].name);
                if args.is_empty() {
                    format!("{base}#{i}")
                } else {
                    format!("{base}#{i}[{}]", args.iter().map(|a| self.ty_key(a)).collect::<Vec<_>>().join(","))
                }
            }
            Ty::Refined(b, f) => format!("{} {}", self.ty_key(b), self.ctx.render(f)),
            Ty::Ptr { mutable, inner, .. } => format!("*{}{}", if *mutable { "mut " } else { "" }, self.ty_key(inner)),
            Ty::Tuple(v) => format!("({})", v.iter().map(|a| self.ty_key(a)).collect::<Vec<_>>().join(",")),
            Ty::Array(e, l) => match l {
                Len::Const(n) => format!("[{};{}]", self.ty_key(e), n),
                Len::Term(l) => format!("[{};{}]", self.ty_key(e), self.ctx.render_lin(l)),
            },
            Ty::Slice(e) => format!("[{}]", self.ty_key(e)),
            Ty::Union(v) => v.iter().map(|a| self.ty_key(a)).collect::<Vec<_>>().join("|"),
            other => self.show_ty(other),
        }
    }

    /// Structural equality ignoring refinements and origins.
    pub fn ty_eq_base(&mut self, a: &Ty, b: &Ty) -> bool {
        match (a, b) {
            (Ty::Err, _) | (_, Ty::Err) => true,
            (Ty::Refined(x, _), y) => self.ty_eq_base(x, y),
            (x, Ty::Refined(y, _)) => self.ty_eq_base(x, y),
            (Ty::Int(x), Ty::Int(y)) => x == y,
            (Ty::Adt(i, a1), Ty::Adt(j, a2)) => {
                if i == j {
                    return true;
                }
                // same definition and equal arguments
                self.adt_info[*i].def == self.adt_info[*j].def && a1.len() == a2.len() && a1.clone().iter().zip(a2.clone().iter()).all(|(x, y)| self.ty_eq_base(x, y))
            }
            (Ty::Tuple(x), Ty::Tuple(y)) => x.len() == y.len() && x.iter().zip(y.iter()).all(|(p, q)| self.ty_eq_base(p, q)),
            (Ty::Array(x, l1), Ty::Array(y, l2)) => self.ty_eq_base(x, y) && self.len_eq(l1, l2),
            (Ty::Slice(x), Ty::Slice(y)) => self.ty_eq_base(x, y),
            (Ty::Ptr { mutable: m1, inner: i1, .. }, Ty::Ptr { mutable: m2, inner: i2, .. }) => m1 == m2 && self.ty_eq_base(i1, i2),
            (Ty::FnPtr(p1, r1), Ty::FnPtr(p2, r2)) | (Ty::Callable(p1, r1), Ty::Callable(p2, r2)) => {
                p1.len() == p2.len() && p1.iter().zip(p2.iter()).all(|(p, q)| self.ty_eq_base(p, q)) && self.ty_eq_base(r1, r2)
            }
            (Ty::Union(x), Ty::Union(y)) => x.len() == y.len() && x.iter().zip(y.iter()).all(|(p, q)| self.ty_eq_base(p, q) && self.refinement_eq(p, q)),
            (Ty::Dyn(i, a1), Ty::Dyn(j, a2)) => i == j && a1.len() == a2.len() && a1.iter().zip(a2.iter()).all(|(p, q)| p == q),
            (Ty::TypeVal(x), Ty::TypeVal(y)) => self.ty_eq_base(x, y),
            (Ty::TypeVal(_), Ty::TypeT) | (Ty::TypeT, Ty::TypeVal(_)) => true,
            (x, y) => x == y,
        }
    }

    fn refinement_eq(&self, a: &Ty, b: &Ty) -> bool {
        match (a, b) {
            (Ty::Refined(_, f), Ty::Refined(_, g)) => f == g,
            (Ty::Refined(..), _) | (_, Ty::Refined(..)) => false,
            _ => true,
        }
    }

    pub fn len_eq(&mut self, a: &Len, b: &Len) -> bool {
        match (a, b) {
            (Len::Const(x), Len::Const(y)) => x == y,
            (Len::Const(x), Len::Term(t)) | (Len::Term(t), Len::Const(x)) => {
                let goal = sv::eq(t, &Lin::constant(*x as i128));
                let facts = self.fx.env.facts.clone();
                self.ctx.prove(&facts, &goal) == sv::Verdict::Proved
            }
            (Len::Term(x), Len::Term(y)) => {
                if x == y {
                    return true;
                }
                let goal = sv::eq(x, y);
                let facts = self.fx.env.facts.clone();
                self.ctx.prove(&facts, &goal) == sv::Verdict::Proved
            }
        }
    }

    /// Unsized types cannot be used by value (spec T0009).
    pub fn require_sized(&mut self, t: &Ty, span: Span) {
        let bad = match t {
            Ty::Refined(b, _) => {
                let b = (**b).clone();
                return self.require_sized(&b, span);
            }
            Ty::Str | Ty::CStr | Ty::Slice(_) | Ty::Callable(..) | Ty::Dyn(..) => true,
            Ty::Array(_, Len::Term(_)) => true,
            _ => false,
        };
        if bad {
            let ts = self.show_ty(t);
            self.err("T0009", span, &[("type", ts)]);
        }
    }

    /// A borrow type written without an origin (required in return types and struct fields).
    pub fn has_inferred_origin(&self, t: &Ty) -> bool {
        match t {
            Ty::Ptr { origin: Origin::Inferred, inner, .. } => !matches!(inner.base(), Ty::Callable(..)),
            Ty::Ptr { inner, .. } => self.has_inferred_origin(inner),
            Ty::Refined(b, _) => self.has_inferred_origin(b),
            Ty::Tuple(v) | Ty::Union(v) => v.iter().any(|x| self.has_inferred_origin(x)),
            Ty::Array(e, _) | Ty::Slice(e) => self.has_inferred_origin(e),
            _ => false,
        }
    }

    pub fn is_copy(&mut self, t: &Ty) -> bool {
        match t {
            Ty::Refined(b, _) => self.is_copy(b),
            Ty::Int(_) | Ty::F32 | Ty::F64 | Ty::Bool | Ty::Char | Ty::Void | Ty::Never | Ty::Err | Ty::TypeT | Ty::OriginT => true,
            // `*global mut` points into program-lifetime storage (never freed), so copies cannot dangle
            Ty::Ptr { mutable, origin, .. } => !*mutable || *origin == Origin::Global,
            Ty::FnPtr(..) => true,
            Ty::Tuple(v) | Ty::Union(v) => v.clone().iter().all(|x| self.is_copy(x)),
            Ty::Array(e, _) => self.is_copy(e),
            Ty::Adt(i, _) => {
                let def = self.adt_info[*i].def;
                if self.adt_info[*i].then.is_some() {
                    return false;
                }
                self.copy_adts.contains(&def)
            }
            Ty::Closure(_) => false,
            _ => false,
        }
    }

    pub fn is_linear(&self, t: &Ty) -> bool {
        match t {
            Ty::Refined(b, _) => self.is_linear(b),
            Ty::Adt(i, _) => {
                if self.adt_info[*i].then.is_some() {
                    return true;
                }
                match &self.out.adts[*i].kind {
                    TAdtKind::Struct { fields, .. } => fields.iter().any(|(_, t)| self.is_linear(t)),
                    TAdtKind::Wrapper(t) => self.is_linear(t),
                }
            }
            Ty::Tuple(v) | Ty::Union(v) => v.iter().any(|x| self.is_linear(x)),
            Ty::Array(e, _) => self.is_linear(e),
            Ty::Closure(i) => self.closure_defs.get(*i).map(|d| d.captures.iter().any(|(_, t)| self.is_linear(t))).unwrap_or(false),
            _ => false,
        }
    }

    pub fn linear_consumer(&self, t: &Ty) -> String {
        match t {
            Ty::Refined(b, _) => self.linear_consumer(b),
            Ty::Adt(i, _) => self.adt_info[*i].then.clone().unwrap_or_else(|| "its consumer".into()),
            _ => "its consumer".into(),
        }
    }

    // ---- layout (SizeOf / AlignOf) ----
    pub fn layout(&self, t: &Ty) -> Option<(u128, u128)> {
        Some(match t {
            Ty::Refined(b, _) => return self.layout(b),
            Ty::Int(i) => ((i.bits() / 8) as u128, (i.bits() / 8) as u128),
            Ty::F32 => (4, 4),
            Ty::F64 => (8, 8),
            Ty::Bool => (1, 1),
            Ty::Char => (4, 4),
            Ty::Void => (0, 1),
            Ty::Ptr { inner, .. } => {
                if inner.is_unsized() || matches!(inner.base(), Ty::Dyn(..)) {
                    match inner.base() {
                        Ty::CStr => (8, 8),
                        Ty::Callable(..) => (8, 8),
                        _ => (16, 8),
                    }
                } else {
                    (8, 8)
                }
            }
            Ty::FnPtr(..) => (8, 8),
            Ty::Tuple(v) => self.struct_layout(&v.iter().collect::<Vec<_>>())?,
            Ty::Array(e, Len::Const(n)) => {
                let (s, a) = self.layout(e)?;
                (s * n, a)
            }
            Ty::Adt(i, _) => match &self.out.adts[*i].kind {
                TAdtKind::Struct { fields, .. } => self.struct_layout(&fields.iter().map(|(_, t)| t).collect::<Vec<_>>())?,
                TAdtKind::Wrapper(t) => return self.layout(t),
            },
            Ty::Union(m) => {
                // niche / same-base / tagged, mirroring code generation
                if let Some(l) = self.union_niche_or_base(m) {
                    return Some(l);
                }
                let mut size = 0u128;
                let mut align = 1u128;
                for x in m {
                    let (s, a) = self.layout(x)?;
                    size = size.max(s);
                    align = align.max(a);
                }
                let off = (1 + align - 1) / align * align;
                let total = off + size;
                (((total + align - 1) / align) * align, align)
            }
            _ => return None,
        })
    }

    fn struct_layout(&self, fields: &[&Ty]) -> Option<(u128, u128)> {
        let mut off = 0u128;
        let mut align = 1u128;
        for f in fields {
            let (s, a) = self.layout(f)?;
            off = (off + a - 1) / a * a + s;
            align = align.max(a);
        }
        Some(((off + align - 1) / align * align, align))
    }

    pub fn union_niche_or_base(&self, m: &[Ty]) -> Option<(u128, u128)> {
        if let Some(k) = self.niche_kind(m) {
            return Some(k);
        }
        // same-base
        let mut base: Option<&Ty> = None;
        for x in m {
            let b = x.base();
            if !matches!(b, Ty::Int(_) | Ty::Bool | Ty::Char) || !matches!(x, Ty::Refined(..)) {
                return None;
            }
            match base {
                None => base = Some(b),
                Some(p) if p == b => {}
                _ => return None,
            }
        }
        base.and_then(|b| self.layout(b))
    }

    /// A union of exactly one pointer-like type and a singleton integer `0`.
    pub fn niche_kind(&self, m: &[Ty]) -> Option<(u128, u128)> {
        if m.len() != 2 {
            return None;
        }
        let is_ptr = |t: &Ty| matches!(t, Ty::Ptr { inner, .. } if !inner.is_unsized()) || matches!(t, Ty::FnPtr(..)) || matches!(t.base(), Ty::Adt(..) if self.wrapper_is_ptr(t));
        let is_zero = |t: &Ty| matches!(t, Ty::Refined(b, f) if matches!(b.as_ref(), Ty::Int(_)) && self.is_singleton_zero(f));
        if (is_ptr(&m[0]) && is_zero(&m[1])) || (is_ptr(&m[1]) && is_zero(&m[0])) {
            return Some((8, 8));
        }
        None
    }

    pub fn wrapper_is_ptr(&self, t: &Ty) -> bool {
        if let Ty::Adt(i, _) = t.base() {
            if let TAdtKind::Wrapper(inner) = &self.out.adts[*i].kind {
                return matches!(inner, Ty::Ptr { inner: p, .. } if !p.is_unsized());
            }
        }
        false
    }

    pub fn is_singleton_zero(&self, f: &Formula) -> bool {
        // formula of the shape v == 0, i.e. And[Le(v), Le(-v)]
        let v = Lin::var(0);
        let want = sv::eq(&v, &Lin::constant(0));
        *f == want
    }

    // ---- ADT instantiation ----

    pub fn adt_inst(&mut self, def: usize, targs: Vec<Ty>, span: Span) -> Ty {
        let key = targs.iter().map(|t| self.ty_key(t)).collect::<Vec<_>>().join(",");
        if let Some(&i) = self.adts[def].insts.get(&key) {
            return Ty::Adt(i, targs);
        }
        let idx = self.out.adts.len();
        let name = self.adts[def].name.clone();
        self.out.adts.push(TAdt { name: name.clone(), kind: TAdtKind::Struct { fields: Vec::new(), extern_c: false } });
        self.adt_info.push(AdtInfo { def, then: self.adts[def].then.clone(), args: targs.clone() });
        self.adts[def].insts.insert(key, idx);
        let module = self.adts[def].module;
        let gparams = self.adts[def].gparams.clone();
        let mut fx = Fx::new(module);
        fx.no_obligations = true;
        for (gp, ta) in gparams.iter().zip(targs.iter()) {
            fx.generics.insert(gp.name.clone(), match ta {
                Ty::TypeVal(_) => GBind::Ty(ta.clone()),
                _ => GBind::Ty(ta.clone()),
            });
        }
        let saved = std::mem::replace(&mut self.fx, fx);
        let kind = if let Some(w) = self.adts[def].wrapper.clone() {
            TAdtKind::Wrapper(self.eval_ty(&w))
        } else {
            let fields = self.adts[def].fields.clone();
            let mut fs = Vec::new();
            for f in &fields {
                let t = self.eval_ty(&f.ty);
                self.require_sized(&t, f.ty.span);
                if self.has_inferred_origin(&t) {
                    let ts = self.show_ty(&t);
                    let pointee = ts.trim_start_matches('*').trim_start_matches("mut ").to_string();
                    self.err("O0008", f.ty.span, &[("type", ts), ("pointee", pointee)]);
                }
                fs.push((f.name.clone(), t));
            }
            TAdtKind::Struct { fields: fs, extern_c: self.adts[def].extern_c }
        };
        self.fx = saved;
        self.out.adts[idx].kind = kind;
        let _ = span;
        Ty::Adt(idx, targs)
    }

    // ---- type evaluation ----

    pub fn leftmost<'e>(e: &'e Expr) -> &'e Expr {
        match &e.kind {
            ExprKind::Binary(_, l, _) => Self::leftmost(l),
            _ => e,
        }
    }

    /// Does this expression denote a type (as opposed to a value)?
    pub fn is_type_expr(&mut self, e: &Expr) -> bool {
        match &e.kind {
            ExprKind::Path(segs) => self.path_is_type(segs),
            ExprKind::GArgs(b, _) => match &b.kind {
                ExprKind::Path(segs) => self.path_is_type(segs),
                _ => false,
            },
            ExprKind::PtrTy { .. } | ExprKind::Deref(_) | ExprKind::Repeat(..) | ExprKind::Lambda { .. } | ExprKind::Unit | ExprKind::Tuple(_) => true,
            ExprKind::Array(v) => v.len() == 1,
            ExprKind::Hole => true,
            ExprKind::Binary(BinOp::BitOr, l, _) => self.is_type_expr(l),
            ExprKind::Binary(_, l, _) => self.is_type_expr(l),
            _ => false,
        }
    }

    fn path_is_type(&mut self, segs: &[String]) -> bool {
        let n = &segs[0];
        if segs.len() == 1 {
            if self.local_exists(n) {
                return false;
            }
            if let Some(g) = self.fx.generics.get(n) {
                return matches!(g, GBind::Ty(_));
            }
        }
        if matches!(n.as_str(), "Type" | "Void" | "Never" | "Origin" | "This" | "Str" | "CStr" | "Bool" | "Char" | "F32" | "F64") || IntTy::from_name(n).is_some() {
            return true;
        }
        match self.lookup_item(n) {
            Some(Item::Adt(_)) | Some(Item::Alias(_)) | Some(Item::Trait(_)) => true,
            Some(Item::Global(g)) => self.globals[g].type_val.is_some(),
            _ => false,
        }
    }

    pub fn union_of(&mut self, parts: Vec<Ty>, span: Span) -> Ty {
        let mut members: Vec<Ty> = Vec::new();
        for p in parts {
            match p {
                Ty::Union(v) => members.extend(v),
                Ty::Err => return Ty::Err,
                other => members.push(other),
            }
        }
        // dedupe
        let mut uniq: Vec<Ty> = Vec::new();
        for m in members {
            if !uniq.iter().any(|u| *u == m) {
                uniq.push(m);
            }
        }
        // subsumption: a refined member is dropped when its unrefined base is present
        let snapshot = uniq.clone();
        uniq.retain(|m| match m {
            Ty::Refined(b, _) => !snapshot.iter().any(|o| !matches!(o, Ty::Refined(..)) && o == b.as_ref()),
            _ => true,
        });
        uniq.sort_by_key(|t| self.ty_key(t));
        if uniq.len() > 256 {
            self.err("T0005", span, &[("count", uniq.len().to_string())]);
            return Ty::Err;
        }
        if uniq.len() == 1 {
            return uniq.pop().unwrap();
        }
        Ty::Union(uniq)
    }

    pub fn eval_ty(&mut self, e: &Expr) -> Ty {
        // recursive definitions (aliases, type-level calls) must not overflow the stack
        self.depth += 1;
        if self.depth > 300 {
            self.depth -= 1;
            self.err("T0017", e.span, &[("expr", self.snippet(e.span)), ("detail", "this type is too deeply nested or defined recursively".into())]);
            return Ty::Err;
        }
        let r = self.eval_ty_inner(e);
        self.depth -= 1;
        if crate::calls::ty_nodes(&r, 400) > 300 {
            // runaway growth: an infinite instantiation
            let f = self.fx.fn_name.clone();
            self.err("T0006", e.span, &[("fn", f)]);
            return Ty::Err;
        }
        r
    }

    fn eval_ty_inner(&mut self, e: &Expr) -> Ty {
        match &e.kind {
            ExprKind::Path(segs) => self.ty_path(e, segs, &[]),
            ExprKind::GArgs(base, args) => match &base.kind {
                ExprKind::Path(segs) => self.ty_path(e, segs, args),
                _ => {
                    self.err("T0017", e.span, &[("expr", "expression".into()), ("detail", "expected a type".into())]);
                    Ty::Err
                }
            },
            ExprKind::Unit => Ty::Void,
            ExprKind::Tuple(items) => Ty::Tuple(items.iter().map(|i| self.eval_ty(i)).collect()),
            ExprKind::PtrTy { origin, mutable, inner } => {
                let o = match origin.as_deref() {
                    None => Origin::Inferred,
                    Some("global") => Origin::Global,
                    Some(n) => match self.fx.generics.get(n) {
                        Some(GBind::Origin(o)) => o.clone(),
                        _ => Origin::Named(n.to_string()),
                    },
                };
                let it = self.eval_ty(inner);
                self.mk_ptr(*mutable, o, it)
            }
            ExprKind::Deref(inner) => {
                // `*name[T]` written without a space: origin + slice
                if let ExprKind::GArgs(b, args) = &inner.kind {
                    if let ExprKind::Path(segs) = &b.kind {
                        if segs.len() == 1 && !self.path_is_type(segs) && args.len() == 1 {
                            let it = Ty::Slice(Box::new(self.eval_ty(&args[0])));
                            return Ty::Ptr { mutable: false, origin: Origin::Named(segs[0].clone()), inner: Box::new(it) };
                        }
                    }
                }
                let it = self.eval_ty(inner);
                self.mk_ptr(false, Origin::Inferred, it)
            }
            ExprKind::Array(items) if items.len() == 1 => Ty::Slice(Box::new(self.eval_ty(&items[0]))),
            ExprKind::Repeat(t, n) => {
                let et = self.eval_ty(t);
                let len = self.eval_len(n);
                Ty::Array(Box::new(et), len)
            }
            ExprKind::Lambda { params, body, .. } => {
                let ps: Vec<Ty> = params
                    .iter()
                    .map(|p| match (&p.ty, &p.name) {
                        (Some(t), _) => self.eval_ty(t),
                        (None, Some(n)) => {
                            let pe = Expr::new(ExprKind::Path(vec![n.clone()]), p.span);
                            self.eval_ty(&pe)
                        }
                        _ => Ty::Err,
                    })
                    .collect();
                let r = self.eval_ty(body);
                Ty::Callable(ps, Box::new(r))
            }
            ExprKind::Binary(BinOp::BitOr, a, b) => {
                let ta = self.eval_ty(a);
                let tb = self.eval_ty(b);
                self.union_of(vec![ta, tb], e.span)
            }
            ExprKind::Binary(op, _, _) if op.is_cmp() || matches!(op, BinOp::And | BinOp::Or) => self.refine(e),
            ExprKind::Hole => self.hole_ty(e),
            ExprKind::Call(f, args) => self.eval_ty_call(e, f, args),
            _ => self.singleton(e),
        }
    }

    pub fn mk_ptr(&mut self, mutable: bool, origin: Origin, inner: Ty) -> Ty {
        match inner {
            Ty::Callable(p, r) => Ty::FnPtr(p, r),
            other => Ty::Ptr { mutable, origin, inner: Box::new(other) },
        }
    }

    fn hole_ty(&mut self, e: &Expr) -> Ty {
        match self.fx.pred_value.clone() {
            Some((_, t)) => t,
            None => {
                self.err("T0017", e.span, &[("expr", "_".into()), ("detail", "the implicit refinement operand is only valid inside a refinement".into())]);
                Ty::Err
            }
        }
    }

    /// `Base <predicate...>`: a refinement type.
    fn refine(&mut self, e: &Expr) -> Ty {
        let lm = Self::leftmost(e);
        let base = if matches!(lm.kind, ExprKind::Hole) {
            match self.fx.pred_value.clone() {
                Some((_, t)) => t,
                None => return self.singleton(e),
            }
        } else if self.is_type_expr(lm) {
            self.eval_ty(lm)
        } else {
            return self.singleton(e);
        };
        if base.is_err() {
            return Ty::Err;
        }
        let saved_pv = self.fx.pred_value.take();
        let saved_no = self.fx.no_obligations;
        self.fx.no_obligations = true;
        self.fx.pred_value = Some((lm.span, base.clone()));
        self.fx.in_type += 1;
        let te = self.expr(e, Some(&Ty::Bool));
        self.fx.in_type -= 1;
        self.fx.pred_value = saved_pv;
        self.fx.no_obligations = saved_no;
        if !matches!(te.ty.base(), Ty::Bool) {
            if !te.ty.is_err() {
                self.t0001(e.span, &Ty::Bool, &te.ty, "a refinement predicate must be a Boolean expression");
            }
            return Ty::Err;
        }
        let f = self.formula_of(&te);
        Ty::Refined(Box::new(base), Rc::new(f))
    }

    /// Type of a value expression used in type position: its singleton.
    fn singleton(&mut self, e: &Expr) -> Ty {
        let saved_no = self.fx.no_obligations;
        self.fx.no_obligations = true;
        self.fx.in_type += 1;
        let te = self.expr(e, None);
        self.fx.in_type -= 1;
        self.fx.no_obligations = saved_no;
        if te.ty.is_err() {
            return Ty::Err;
        }
        if let TKind::Unit = te.kind {
            if matches!(te.ty, Ty::TypeT) {
                return Ty::Err;
            }
        }
        // a value of kind Type used as a type
        if let Ty::TypeVal(t) = &te.ty {
            return (**t).clone();
        }
        match (&te.term, te.ty.base()) {
            (Some(t), b) if matches!(b, Ty::Int(_) | Ty::Bool | Ty::Char) => {
                let v = Lin::var(self.ctx.value_var());
                let f = if matches!(b, Ty::Bool) && te.form.is_some() {
                    let ff = te.form.clone().unwrap();
                    sv::or(vec![sv::and(vec![sv::eq(&v, &Lin::constant(1)), ff.clone()]), sv::and(vec![sv::eq(&v, &Lin::constant(0)), sv::not(&ff)])])
                } else {
                    sv::eq(&v, t)
                };
                Ty::Refined(Box::new(b.clone()), Rc::new(f))
            }
            _ => {
                self.err("T0017", e.span, &[("expr", "value".into()), ("detail", "this expression is not a type and has no compile-time value".into())]);
                Ty::Err
            }
        }
    }

    /// Array length: constant when compile-time known, else a term.
    pub fn eval_len(&mut self, n: &Expr) -> Len {
        let saved_no = self.fx.no_obligations;
        self.fx.no_obligations = true;
        self.fx.in_type += 1;
        let te = self.expr(n, Some(&Ty::usize()));
        self.fx.in_type -= 1;
        self.fx.no_obligations = saved_no;
        if te.ty.is_err() {
            return Len::Const(0);
        }
        if te.ty.int().is_none() {
            self.t0001(n.span, &Ty::usize(), &te.ty, "an array length must be an integer");
            return Len::Const(0);
        }
        match te.term {
            Some(t) => match t.as_const() {
                Some(c) if c >= 0 => Len::Const(c as u128),
                Some(_) => {
                    self.err("R0001", n.span, &[("predicate", "length >= 0".into()), ("target", "array length".into()), ("facts", "(none)".into())]);
                    Len::Const(0)
                }
                None => Len::Term(t),
            },
            None => Len::Const(0),
        }
    }

    pub fn ty_path(&mut self, whole: &Expr, segs: &[String], args: &[Expr]) -> Ty {
        let name = segs[0].as_str();
        if segs.len() == 1 {
            if self.local_exists(name) {
                return self.singleton(whole);
            }
            if let Some(g) = self.fx.generics.get(name).cloned() {
                return match g {
                    GBind::Ty(t) => t,
                    GBind::Val(..) => self.singleton(whole),
                    GBind::Origin(_) => Ty::OriginT,
                };
            }
            match name {
                "Void" => return Ty::Void,
                "Never" => return Ty::Never,
                "Type" => return Ty::TypeT,
                "Origin" => return Ty::OriginT,
                "Bool" => return Ty::Bool,
                "Char" => return Ty::Char,
                "F32" => return Ty::F32,
                "F64" => return Ty::F64,
                "Str" => return Ty::Str,
                "CStr" => return Ty::CStr,
                "This" => {
                    return match self.fx.this_ty.clone() {
                        Some(t) => t,
                        None => {
                            self.err("N0001", whole.span, &[("name", "This".into())]);
                            Ty::Err
                        }
                    }
                }
                _ => {}
            }
            if let Some(i) = IntTy::from_name(name) {
                return Ty::Int(i);
            }
        }
        // item lookup (possibly module-qualified)
        let item = if segs.len() == 1 {
            self.modules[self.fx.module].used_names.insert(name.to_string());
            self.lookup_item(name)
        } else {
            self.qualified_item(segs, whole.span)
        };
        match item {
            Some(Item::Adt(def)) => {
                let gps = self.adts[def].gparams.clone();
                let targs = self.eval_targs(&gps, args, whole.span, &self.adts[def].name.clone());
                match targs {
                    Some(t) => self.adt_inst(def, t, whole.span),
                    None => Ty::Err,
                }
            }
            Some(Item::Alias(a)) => {
                let gps = self.aliases[a].gparams.clone();
                if gps.is_empty() {
                    if let Some(t) = self.aliases[a].cache.clone() {
                        return t;
                    }
                }
                let targs = self.eval_targs(&gps, args, whole.span, &self.aliases[a].name.clone());
                let Some(targs) = targs else { return Ty::Err };
                let module = self.aliases[a].module;
                let body = self.aliases[a].ty.clone();
                let mut fx = Fx::new(module);
                fx.no_obligations = true;
                for (gp, ta) in gps.iter().zip(targs.iter()) {
                    fx.generics.insert(gp.name.clone(), GBind::Ty(ta.clone()));
                }
                let saved = std::mem::replace(&mut self.fx, fx);
                let t = self.eval_ty(&body);
                self.fx = saved;
                if gps.is_empty() {
                    self.aliases[a].cache = Some(t.clone());
                }
                t
            }
            Some(Item::Trait(t)) => {
                let mut targs = Vec::new();
                for a in args {
                    targs.push(self.eval_ty(a));
                }
                Ty::Dyn(t, targs)
            }
            Some(Item::Global(g)) if self.globals[g].type_val.is_some() => self.globals[g].type_val.clone().unwrap(),
            Some(Item::Global(_)) | Some(Item::Fn(_)) => self.singleton(whole),
            None => {
                self.err("N0001", whole.span, &[("name", segs.join("::"))]);
                Ty::Err
            }
        }
    }

    /// Evaluate generic arguments against parameters. Type parameters take types;
    /// parameters with a non-`Type` kind bound take (singleton-typed) values.
    pub fn eval_targs(&mut self, gps: &[GParam], args: &[Expr], span: Span, what: &str) -> Option<Vec<Ty>> {
        if gps.len() != args.len() {
            let n = if args.is_empty() { gps.len() } else { args.len() };
            let _ = n;
            self.err("T0013", span, &[("fn", what.to_string()), ("expected", gps.len().to_string()), ("found", args.len().to_string())]);
            return None;
        }
        let mut out = Vec::new();
        for a in args {
            let t = self.eval_ty(a);
            out.push(t);
        }
        Some(out)
    }

    pub fn qualified_item(&mut self, segs: &[String], span: Span) -> Option<Item> {
        // a::b::Name, resolved as module path + item
        let (mp, last) = segs.split_at(segs.len() - 1);
        let key = mp.join("::");
        let ix = self.module_ix.get(&key).copied().or_else(|| self.load_module(mp, span))?;
        let md = &self.modules[ix];
        match md.names.get(&last[0]) {
            Some(it) if md.exports.contains(&last[0]) => Some(*it),
            _ => {
                let module = md.path.clone();
                self.err("N0006", span, &[("name", last[0].clone()), ("module", module)]);
                None
            }
        }
    }

    pub fn eval_ty_call(&mut self, e: &Expr, _f: &Expr, _args: &[Expr]) -> Ty {
        // Type-level function calls are handled by the dependent-types pass.
        self.eval_ty_call_impl(e)
    }

    /// The solver formula that a Boolean expression stands for.
    pub fn formula_of(&mut self, e: &TExpr) -> Formula {
        if let Some(f) = &e.form {
            return f.clone();
        }
        if let Some(t) = &e.term {
            return sv::eq(t, &Lin::constant(1));
        }
        Formula::True
    }
}
