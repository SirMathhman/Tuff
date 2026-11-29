//! C code generation from the typed IR.
//!
//! All proof obligations were discharged by the checker, so arithmetic is
//! emitted as plain C. Expressions are lowered to statements with explicit
//! temporaries, which fixes the evaluation order (left to right).

use std::collections::HashMap;
use tuff_check::*;
use tuff_solver::{Formula, Lin};
use tuff_syntax::ast::{BinOp, UnOp};

pub fn generate(p: &TProgram) -> String {
    let mut g = Gen::new(p);
    g.run()
}

struct Gen<'a> {
    p: &'a TProgram,
    names: HashMap<String, String>,
    fwd: String,
    defs: String,
    protos: String,
    data: String,
    bodies: String,
    n: usize,
    thunks: HashMap<usize, String>,
    vt_emitted: HashMap<usize, bool>,
    dyn_vt_types: HashMap<usize, String>,
}

#[derive(Clone, PartialEq)]
enum UnionKind {
    Niche { ptr_member: usize },
    SameBase,
    Tagged,
}

struct LoopCtx {
    result: Option<String>,
}

struct FnState {
    lines: Vec<String>,
    tmp: usize,
    loops: Vec<LoopCtx>,
}

fn strip(t: &Ty) -> &Ty {
    match t {
        Ty::Refined(b, _) => strip(b),
        t => t,
    }
}

fn norm_key(t: &Ty) -> String {
    match t {
        Ty::Refined(b, _) => norm_key(b),
        Ty::Int(i) => i.name().to_string(),
        Ty::Adt(i, _) => format!("adt{i}"),
        Ty::Tuple(v) => format!("({})", v.iter().map(norm_key).collect::<Vec<_>>().join(",")),
        Ty::Array(e, Len::Const(n)) => format!("[{};{}]", norm_key(e), n),
        Ty::Array(e, Len::Term(_)) => format!("[{};?]", norm_key(e)),
        Ty::Slice(e) => format!("[{}]", norm_key(e)),
        Ty::Ptr { mutable, inner, .. } => format!("*{}{}", if *mutable { "m" } else { "" }, norm_key(inner)),
        Ty::FnPtr(p, r) => format!("fn({})->{}", p.iter().map(norm_key).collect::<Vec<_>>().join(","), norm_key(r)),
        Ty::Closure(i) => format!("clo{i}"),
        Ty::Dyn(i, _) => format!("dyn{i}"),
        Ty::Union(v) => format!("U[{}]", v.iter().map(|m| format!("{}|{}", norm_key(m), refine_key(m))).collect::<Vec<_>>().join(";")),
        other => format!("{other:?}"),
    }
}

fn refine_key(t: &Ty) -> String {
    match t {
        Ty::Refined(_, f) => format!("{f:?}"),
        _ => String::new(),
    }
}

fn is_zero_singleton(t: &Ty) -> bool {
    if let Ty::Refined(b, f) = t {
        if matches!(b.as_ref(), Ty::Int(_)) {
            return **f == tuff_solver::eq(&Lin::var(0), &Lin::constant(0));
        }
    }
    false
}

impl<'a> Gen<'a> {
    fn new(p: &'a TProgram) -> Gen<'a> {
        Gen { p, names: HashMap::new(), fwd: String::new(), defs: String::new(), protos: String::new(), data: String::new(), bodies: String::new(), n: 0, thunks: HashMap::new(), vt_emitted: HashMap::new(), dyn_vt_types: HashMap::new() }
    }

    fn fresh(&mut self, prefix: &str) -> String {
        self.n += 1;
        format!("{prefix}{}", self.n)
    }

    // ---- types ----

    fn union_kind(&self, ms: &[Ty]) -> UnionKind {
        if ms.len() == 2 {
            let is_ptr = |t: &Ty| matches!(strip(t), Ty::Ptr { inner, .. } if !inner.is_unsized_ty()) || matches!(strip(t), Ty::FnPtr(..)) || self.wrapper_ptr(t);
            for (i, m) in ms.iter().enumerate() {
                let other = &ms[1 - i];
                if is_ptr(m) && is_zero_singleton(other) {
                    return UnionKind::Niche { ptr_member: i };
                }
            }
        }
        let same_base = ms.iter().all(|m| matches!(m, Ty::Refined(b, _) if matches!(b.as_ref(), Ty::Int(_) | Ty::Bool | Ty::Char)))
            && ms.windows(2).all(|w| strip(&w[0]) == strip(&w[1]));
        if same_base {
            return UnionKind::SameBase;
        }
        UnionKind::Tagged
    }

    fn wrapper_ptr(&self, t: &Ty) -> bool {
        if let Ty::Adt(i, _) = strip(t) {
            if let TAdtKind::Wrapper(inner) = &self.p.adts[*i].kind {
                return matches!(strip(inner), Ty::Ptr { inner: p, .. } if !p.is_unsized_ty());
            }
        }
        false
    }

    fn ctype(&mut self, t: &Ty) -> String {
        match t {
            Ty::Refined(b, _) => self.ctype(b),
            Ty::Int(i) => match i {
                IntTy::I8 => "int8_t",
                IntTy::I16 => "int16_t",
                IntTy::I32 => "int32_t",
                IntTy::I64 | IntTy::ISize => "int64_t",
                IntTy::U8 => "uint8_t",
                IntTy::U16 => "uint16_t",
                IntTy::U32 => "uint32_t",
                IntTy::U64 | IntTy::USize => "uint64_t",
            }
            .into(),
            Ty::F32 => "float".into(),
            Ty::F64 => "double".into(),
            Ty::Bool => "uint8_t".into(),
            Ty::Char => "uint32_t".into(),
            Ty::Void | Ty::Never | Ty::Err | Ty::TypeT | Ty::OriginT => "Unit".into(),
            Ty::Str | Ty::CStr => "uint8_t".into(),
            Ty::Ptr { inner, .. } => self.ptr_ctype(inner),
            Ty::FnPtr(p, r) => {
                let key = norm_key(t);
                if let Some(n) = self.names.get(&key) {
                    return n.clone();
                }
                let name = self.fresh("Fn");
                self.names.insert(key, name.clone());
                let ps: Vec<String> = p.iter().map(|x| self.ctype(x)).collect();
                let rt = self.ctype(r);
                let params = if ps.is_empty() { "void".to_string() } else { ps.join(", ") };
                self.defs.push_str(&format!("typedef {rt} (*{name})({params});\n"));
                name
            }
            Ty::Adt(i, _) => {
                let key = format!("adt{i}");
                if let Some(n) = self.names.get(&key) {
                    return n.clone();
                }
                match &self.p.adts[*i].kind {
                    TAdtKind::Wrapper(inner) => {
                        let inner = inner.clone();
                        let c = self.ctype(&inner);
                        self.names.insert(key, c.clone());
                        c
                    }
                    TAdtKind::Struct { fields, .. } => {
                        let name = format!("S{}_{}", i, sanitize(&self.p.adts[*i].name));
                        self.names.insert(key, name.clone());
                        self.fwd.push_str(&format!("typedef struct {name} {name};\n"));
                        let fields = fields.clone();
                        let mut body = String::new();
                        for (k, (_, ft)) in fields.iter().enumerate() {
                            let c = self.ctype(ft);
                            body.push_str(&format!("  {c} f{k};\n"));
                        }
                        if fields.is_empty() {
                            body.push_str("  uint8_t _unused;\n");
                        }
                        self.defs.push_str(&format!("struct {name} {{\n{body}}};\n"));
                        name
                    }
                }
            }
            Ty::Tuple(v) => {
                let key = norm_key(t);
                if let Some(n) = self.names.get(&key) {
                    return n.clone();
                }
                let name = self.fresh("Tup");
                self.names.insert(key, name.clone());
                self.fwd.push_str(&format!("typedef struct {name} {name};\n"));
                let mut body = String::new();
                for (k, ft) in v.iter().enumerate() {
                    let c = self.ctype(ft);
                    body.push_str(&format!("  {c} f{k};\n"));
                }
                self.defs.push_str(&format!("struct {name} {{\n{body}}};\n"));
                name
            }
            Ty::Array(e, Len::Const(n)) => {
                let key = norm_key(t);
                if let Some(x) = self.names.get(&key) {
                    return x.clone();
                }
                let name = self.fresh("Arr");
                self.names.insert(key, name.clone());
                self.fwd.push_str(&format!("typedef struct {name} {name};\n"));
                let c = self.ctype(e);
                self.defs.push_str(&format!("struct {name} {{ {c} a[{}]; }};\n", (*n).max(1)));
                name
            }
            Ty::Array(e, Len::Term(_)) => self.ctype(e),
            Ty::Closure(i) => {
                let key = format!("clo{i}");
                if let Some(n) = self.names.get(&key) {
                    return n.clone();
                }
                let name = format!("Clo{i}");
                self.names.insert(key, name.clone());
                self.fwd.push_str(&format!("typedef struct {name} {name};\n"));
                let caps = self.p.closures[*i].captures.clone();
                let mut body = String::new();
                for (k, c) in caps.iter().enumerate() {
                    let ct = self.ctype(&c.ty);
                    body.push_str(&format!("  {ct} c{k};\n"));
                }
                if caps.is_empty() {
                    body.push_str("  uint8_t _unused;\n");
                }
                self.defs.push_str(&format!("struct {name} {{\n{body}}};\n"));
                name
            }
            Ty::Union(ms) => match self.union_kind(ms) {
                UnionKind::Niche { ptr_member } => {
                    let m = ms[ptr_member].clone();
                    self.ctype(&m)
                }
                UnionKind::SameBase => {
                    let m = ms[0].clone();
                    self.ctype(&m)
                }
                UnionKind::Tagged => {
                    let key = norm_key(t);
                    if let Some(n) = self.names.get(&key) {
                        return n.clone();
                    }
                    let name = self.fresh("Un");
                    self.names.insert(key, name.clone());
                    self.fwd.push_str(&format!("typedef struct {name} {name};\n"));
                    let mut body = String::new();
                    for (k, m) in ms.iter().enumerate() {
                        let c = self.ctype(m);
                        body.push_str(&format!("    {c} m{k};\n"));
                    }
                    self.defs.push_str(&format!("struct {name} {{\n  uint8_t tag;\n  union {{\n{body}  }} u;\n}};\n"));
                    name
                }
            },
            Ty::Slice(_) | Ty::Callable(..) | Ty::Dyn(..) | Ty::Infer(_) | Ty::Generic(_) | Ty::TypeVal(_) => "Unit".into(),
        }
    }

    fn ptr_ctype(&mut self, inner: &Ty) -> String {
        match strip(inner) {
            Ty::Str => self.fat("StrFat", "uint8_t"),
            Ty::CStr => "uint8_t*".into(),
            Ty::Slice(e) => {
                let e = (**e).clone();
                let ec = self.ctype(&e);
                self.fat(&format!("SliceOf_{}", sanitize(&norm_key(&e))), &ec)
            }
            Ty::Dyn(tid, _) => {
                let tid = *tid;
                self.dyn_obj(tid)
            }
            Ty::Callable(..) => "void*".into(),
            Ty::Array(e, Len::Const(_)) => {
                let a = self.ctype(strip(inner));
                let _ = e;
                format!("{a}*")
            }
            Ty::Array(e, Len::Term(_)) => {
                let ec = self.ctype(e);
                format!("{ec}*")
            }
            other => {
                let other = other.clone();
                let c = self.ctype(&other);
                format!("{c}*")
            }
        }
    }

    fn fat(&mut self, name: &str, elem: &str) -> String {
        let key = format!("fat:{name}");
        if let Some(n) = self.names.get(&key) {
            return n.clone();
        }
        self.names.insert(key, name.to_string());
        self.fwd.push_str(&format!("typedef struct {name} {name};\n"));
        self.defs.push_str(&format!("struct {name} {{ uint64_t len; {elem}* ptr; }};\n"));
        name.to_string()
    }

    fn dyn_obj(&mut self, tid: usize) -> String {
        let name = format!("Dyn{tid}");
        let key = format!("dyn:{tid}");
        if self.names.contains_key(&key) {
            return name;
        }
        self.names.insert(key, name.clone());
        self.fwd.push_str(&format!("typedef struct {name} {name};\n"));
        // vtable struct
        let methods = self.p.dyn_traits.get(tid).cloned().unwrap_or_default();
        let mut vt = String::new();
        for (k, (_, ps, r)) in methods.iter().enumerate() {
            let mut params = vec!["void*".to_string()];
            for p in ps {
                params.push(self.ctype(p));
            }
            let rt = self.ctype(r);
            vt.push_str(&format!("  {rt} (*m{k})({});\n", params.join(", ")));
        }
        if methods.is_empty() {
            vt.push_str("  uint8_t _unused;\n");
        }
        self.defs.push_str(&format!("typedef struct {name}VT {{\n{vt}}} {name}VT;\n"));
        self.defs.push_str(&format!("struct {name} {{ void* data; const {name}VT* vt; }};\n"));
        self.dyn_vt_types.insert(tid, name.clone());
        name
    }

    // ---- program ----

    fn run(&mut self) -> String {
        // prototypes and bodies of functions
        let p = self.p;
        for (i, f) in p.fns.iter().enumerate() {
            if f.body.is_some() || f.extern_sym.is_some() {
                let proto = self.fn_proto(f, f.extern_sym.is_some());
                self.protos.push_str(&format!("{proto};\n"));
            }
            let _ = i;
        }
        for g in p.globals.iter() {
            let c = self.ctype(&g.ty);
            self.data.push_str(&format!("static {c} {} = {{0}};\n", g.name));
        }
        for (i, c) in p.closures.iter().enumerate() {
            let proto = self.closure_proto(i, c);
            self.protos.push_str(&format!("{proto};\n"));
        }
        for f in p.fns.iter() {
            if f.body.is_some() {
                let s = self.gen_fn(f);
                self.bodies.push_str(&s);
            }
        }
        for (i, c) in p.closures.iter().enumerate() {
            if c.body.is_some() {
                let s = self.gen_closure(i, c);
                self.bodies.push_str(&s);
            }
        }
        let main = self.gen_main();
        self.bodies.push_str(&main);
        let mut out = String::new();
        out.push_str("#include <stdint.h>\n#include <stddef.h>\n#include <string.h>\n#include <math.h>\nvoid* calloc(size_t, size_t);\ntypedef uint8_t Unit;\n");
        out.push_str(&self.fwd);
        out.push_str(&self.defs);
        out.push_str(&self.protos);
        out.push_str(&self.data);
        out.push_str(&self.bodies);
        out
    }

    fn fn_name(&self, idx: usize) -> String {
        let f = &self.p.fns[idx];
        f.extern_sym.clone().unwrap_or_else(|| f.name.clone())
    }

    fn fn_proto(&mut self, f: &TFn, is_extern: bool) -> String {
        let ret = self.ctype(&f.ret);
        let mut ps = Vec::new();
        for p in &f.params {
            let c = self.ctype(&p.ty);
            ps.push(format!("{c} l{}", p.id));
        }
        let params = if ps.is_empty() { "void".to_string() } else { ps.join(", ") };
        let name = f.extern_sym.clone().unwrap_or_else(|| f.name.clone());
        let _ = is_extern;
        format!("{ret} {name}({params})")
    }

    fn closure_proto(&mut self, i: usize, c: &TClosure) -> String {
        let env = self.ctype(&Ty::Closure(i));
        let ret = self.ctype(&c.ret);
        let mut ps = vec![format!("{env}* env")];
        for p in &c.params {
            let ct = self.ctype(&p.ty);
            ps.push(format!("{ct} l{}", p.id));
        }
        format!("{ret} clo_fn{i}({})", ps.join(", "))
    }

    fn gen_fn(&mut self, f: &TFn) -> String {
        let mut st = FnState { lines: Vec::new(), tmp: 0, loops: Vec::new() };
        let body = f.body.as_ref().unwrap();
        let mut lets = Vec::new();
        collect_lets(body, &mut lets);
        let mut decls = String::new();
        for (id, ty) in lets {
            let c = self.ctype(&ty);
            decls.push_str(&format!("  {c} l{id} = {{0}};\n"));
        }
        let v = self.expr(&mut st, body);
        let ret = self.ctype(&f.ret);
        let mut s = String::new();
        s.push_str(&format!("{} {{\n", self.fn_proto(f, false)));
        s.push_str(&decls);
        for l in &st.lines {
            s.push_str("  ");
            s.push_str(l);
            s.push('\n');
        }
        if body.ty.is_never_ty() {
            // unreachable fallthrough
            s.push_str(&format!("  {{ {ret} _u = {{0}}; return _u; }}\n"));
        } else {
            let v = self.coerce_to(&v, &body.ty, &f.ret);
            s.push_str(&format!("  return {v};\n"));
        }
        s.push_str("}\n");
        s
    }

    fn coerce_to(&mut self, v: &str, _from: &Ty, _to: &Ty) -> String {
        v.to_string()
    }

    fn gen_closure(&mut self, i: usize, c: &TClosure) -> String {
        let mut st = FnState { lines: Vec::new(), tmp: 0, loops: Vec::new() };
        let body = c.body.as_ref().unwrap();
        let mut lets = Vec::new();
        collect_lets(body, &mut lets);
        let mut decls = String::new();
        for (k, cap) in c.captures.iter().enumerate() {
            let ct = self.ctype(&cap.ty);
            decls.push_str(&format!("  {ct} l{} = env->c{k};\n", cap.id));
        }
        for (id, ty) in lets {
            let ct = self.ctype(&ty);
            decls.push_str(&format!("  {ct} l{id} = {{0}};\n"));
        }
        let v = self.expr(&mut st, body);
        let ret = self.ctype(&c.ret);
        let mut s = format!("{} {{\n", self.closure_proto(i, c));
        s.push_str(&decls);
        for l in &st.lines {
            s.push_str(&format!("  {l}\n"));
        }
        if body.ty.is_never_ty() {
            s.push_str(&format!("  {{ {ret} _u = {{0}}; return _u; }}\n"));
        } else {
            s.push_str(&format!("  return {v};\n"));
        }
        s.push_str("}\n");
        s
    }

    fn gen_main(&mut self) -> String {
        let mut st = FnState { lines: Vec::new(), tmp: 0, loops: Vec::new() };
        let mut lets = Vec::new();
        for s in &self.p.init {
            collect_lets_stmt(s, &mut lets);
        }
        if let Some(e) = &self.p.exit {
            collect_lets(e, &mut lets);
        }
        let mut decls = String::new();
        for (id, ty) in lets {
            let c = self.ctype(&ty);
            decls.push_str(&format!("  {c} l{id} = {{0}};\n"));
        }
        let p = self.p;
        for s in &p.init {
            self.stmt(&mut st, s);
        }
        let exit = match &p.exit {
            Some(e) => {
                let v = self.expr(&mut st, e);
                format!("return (int){v};")
            }
            None => "return 0;".to_string(),
        };
        let mut s = String::from("int main(void) {\n");
        s.push_str(&decls);
        for l in &st.lines {
            s.push_str(&format!("  {l}\n"));
        }
        s.push_str(&format!("  {exit}\n}}\n"));
        s
    }

    // ---- statements and expressions ----

    fn tmp(&mut self, st: &mut FnState, ty: &Ty, init: Option<String>) -> String {
        st.tmp += 1;
        let name = format!("t{}", st.tmp);
        let c = self.ctype(ty);
        match init {
            Some(i) => st.lines.push(format!("{c} {name} = {i};")),
            None => st.lines.push(format!("{c} {name} = {{0}};")),
        }
        name
    }

    fn stmt(&mut self, st: &mut FnState, s: &TStmt) {
        match s {
            TStmt::Let { local, init, .. } => {
                if let Some(i) = init {
                    let v = self.expr(st, i);
                    if !i.ty.is_void_ty() {
                        st.lines.push(format!("l{local} = {v};"));
                    }
                }
            }
            TStmt::Assign { place, value } => {
                let v = self.expr(st, value);
                let pl = self.place(st, place);
                st.lines.push(format!("{pl} = {v};"));
            }
            TStmt::Expr(e) => {
                let v = self.expr(st, e);
                if !is_atom(&v) {
                    st.lines.push(format!("(void)({v});"));
                }
            }
        }
    }

    fn place(&mut self, st: &mut FnState, e: &TExpr) -> String {
        match &e.kind {
            TKind::Local(id) => format!("l{id}"),
            TKind::Global(g) => self.p.globals[*g].name.clone(),
            TKind::Field(b, i) => {
                let bp = self.place(st, b);
                format!("{bp}.f{i}")
            }
            TKind::Deref(p) => {
                let v = self.expr(st, p);
                format!("(*{v})")
            }
            TKind::UnionGet { value, variant } => {
                let ms = match strip(&value.ty) {
                    Ty::Union(ms) => ms.clone(),
                    _ => Vec::new(),
                };
                match self.union_kind(&ms) {
                    UnionKind::Tagged => {
                        let vp = self.place(st, value);
                        format!("{vp}.u.m{variant}")
                    }
                    _ => self.place(st, value),
                }
            }
            TKind::Wrap(b) => self.place(st, b),
            _ => self.expr(st, e),
        }
    }

    fn lit_int(&self, v: i128, ty: &Ty) -> String {
        let c = match strip(ty) {
            Ty::Int(IntTy::U64) | Ty::Int(IntTy::USize) => format!("{v}ULL"),
            Ty::Int(IntTy::I64) | Ty::Int(IntTy::ISize) => {
                if v == i64::MIN as i128 {
                    "(-9223372036854775807LL-1)".to_string()
                } else {
                    format!("{v}LL")
                }
            }
            _ => format!("{v}"),
        };
        match strip(ty) {
            Ty::Int(i) => {
                let t = match i {
                    IntTy::I8 => "int8_t",
                    IntTy::I16 => "int16_t",
                    IntTy::I32 => "int32_t",
                    IntTy::I64 | IntTy::ISize => "int64_t",
                    IntTy::U8 => "uint8_t",
                    IntTy::U16 => "uint16_t",
                    IntTy::U32 => "uint32_t",
                    _ => "uint64_t",
                };
                format!("(({t}){c})")
            }
            _ => c,
        }
    }

    fn c_string(s: &str) -> String {
        let mut o = String::from("\"");
        for b in s.as_bytes() {
            match *b {
                b'"' => o.push_str("\\\""),
                b'\\' => o.push_str("\\\\"),
                b'\n' => o.push_str("\\n"),
                32..=126 => o.push(*b as char),
                other => o.push_str(&format!("\\{:03o}", other)),
            }
        }
        o.push('"');
        o
    }

    fn expr(&mut self, st: &mut FnState, e: &TExpr) -> String {
        match &e.kind {
            TKind::Int(v) => self.lit_int(*v, &e.ty),
            TKind::Float(v) => {
                let s = format!("{v:?}");
                let s = if s.contains('.') || s.contains('e') || s.contains("inf") || s.contains("NaN") { s } else { format!("{s}.0") };
                if matches!(strip(&e.ty), Ty::F32) {
                    format!("((float){s})")
                } else {
                    s
                }
            }
            TKind::Bool(b) => if *b { "1" } else { "0" }.to_string(),
            TKind::Char(c) => format!("{c}u"),
            TKind::Str(s) => {
                let fat = self.ctype(&e.ty);
                format!("(({fat}){{{}, (uint8_t*){}}})", s.len(), Self::c_string(s))
            }
            TKind::CStr(s) => format!("((uint8_t*){})", Self::c_string(s)),
            TKind::Unit => "0".to_string(),
            TKind::Local(id) => format!("l{id}"),
            TKind::Global(g) => self.p.globals[*g].name.clone(),
            TKind::FnRef(i) => self.fn_name(*i),
            TKind::Unary(op, a) => {
                let av = self.expr(st, a);
                let ct = self.ctype(&e.ty);
                let r = match (op, strip(&e.ty)) {
                    (UnOp::Neg, _) => format!("(({ct})(-{av}))"),
                    (UnOp::Not, Ty::Bool) => format!("(({ct})(!{av}))"),
                    (UnOp::Not, _) => format!("(({ct})(~{av}))"),
                };
                self.tmp(st, &e.ty, Some(r))
            }
            TKind::Bin(op, a, b) => {
                let av = self.expr(st, a);
                let bv = self.expr(st, b);
                let r = self.binop(*op, &av, &bv, a, e);
                self.tmp(st, &e.ty, Some(r))
            }
            TKind::And(a, b) | TKind::Or(a, b) => {
                let is_and = matches!(e.kind, TKind::And(..));
                let av = self.expr(st, a);
                let t = self.tmp(st, &Ty::Bool, Some(av));
                st.lines.push(format!("if ({}{t}) {{", if is_and { "" } else { "!" }));
                let bv = self.expr(st, b);
                st.lines.push(format!("{t} = {bv};"));
                st.lines.push("}".into());
                t
            }
            TKind::Call { callee, args } => {
                let mut avs = Vec::new();
                for a in args {
                    avs.push(self.expr(st, a));
                }
                let call = format!("{}({})", self.fn_name(*callee), avs.join(", "));
                self.finish_call(st, call, &e.ty)
            }
            TKind::CallPtr { f, args } => {
                let fv = self.expr(st, f);
                let mut avs = Vec::new();
                for a in args {
                    avs.push(self.expr(st, a));
                }
                let call = match strip(&f.ty) {
                    Ty::Closure(id) => {
                        let env = self.tmp(st, &f.ty, Some(fv));
                        let mut all = vec![format!("&{env}")];
                        all.extend(avs);
                        format!("clo_fn{id}({})", all.join(", "))
                    }
                    _ => format!("{fv}({})", avs.join(", ")),
                };
                self.finish_call(st, call, &e.ty)
            }
            TKind::CallDyn { obj, method, args } => {
                let ov = self.expr(st, obj);
                let o = self.tmp(st, &obj.ty, Some(ov));
                let mut avs = vec![format!("{o}.data")];
                for a in args {
                    avs.push(self.expr(st, a));
                }
                let call = format!("{o}.vt->m{method}({})", avs.join(", "));
                self.finish_call(st, call, &e.ty)
            }
            TKind::Field(b, i) => {
                if *i == usize::MAX {
                    return self.length_of(st, b);
                }
                let bv = self.place(st, b);
                format!("{bv}.f{i}")
            }
            TKind::Ref { place, .. } => {
                let pl = self.place(st, place);
                match strip(&place.ty) {
                    Ty::Array(_, Len::Term(_)) => format!("(&{pl})"),
                    _ => format!("(&{pl})"),
                }
            }
            TKind::Deref(p) => {
                let v = self.expr(st, p);
                let r = format!("(*{v})");
                if is_aggregate(&e.ty) {
                    r
                } else {
                    self.tmp(st, &e.ty, Some(r))
                }
            }
            TKind::PtrAdd(p, i) => {
                let pv = self.expr(st, p);
                let iv = self.expr(st, i);
                let pty = strip(&p.ty).clone();
                let base = match &pty {
                    Ty::Ptr { inner, .. } => match strip(inner) {
                        Ty::Array(_, Len::Const(_)) => format!("{pv}->a"),
                        Ty::Slice(_) => format!("{pv}.ptr"),
                        _ => pv,
                    },
                    _ => pv,
                };
                self.tmp(st, &e.ty, Some(format!("({base} + {iv})")))
            }
            TKind::Cast(a) => self.cast(st, a, e),
            TKind::Struct(fs) => {
                let mut vs = Vec::new();
                for f in fs {
                    vs.push(self.expr(st, f));
                }
                let ct = self.ctype(&e.ty);
                let init = if vs.is_empty() { "{0}".to_string() } else { format!("{{{}}}", vs.join(", ")) };
                self.tmp(st, &e.ty, Some(format!("({ct}){init}")))
            }
            TKind::Tuple(fs) => {
                let mut vs = Vec::new();
                for f in fs {
                    vs.push(self.expr(st, f));
                }
                let ct = self.ctype(&e.ty);
                self.tmp(st, &e.ty, Some(format!("({ct}){{{}}}", vs.join(", "))))
            }
            TKind::Array(es) => {
                let mut vs = Vec::new();
                for f in es {
                    vs.push(self.expr(st, f));
                }
                let ct = self.ctype(&e.ty);
                let body = if vs.is_empty() { "0".to_string() } else { vs.join(", ") };
                self.tmp(st, &e.ty, Some(format!("({ct}){{{{{body}}}}}")))
            }
            TKind::Repeat(v, n) => {
                let vv = self.expr(st, v);
                let t = self.tmp(st, &e.ty, None);
                st.tmp += 1;
                let i = format!("i{}", st.tmp);
                st.lines.push(format!("for (uint64_t {i} = 0; {i} < {n}; {i}++) {t}.a[{i}] = {vv};"));
                t
            }
            TKind::MkUnion { variant, value } => {
                let vv = self.expr(st, value);
                let Ty::Union(ms) = strip(&e.ty).clone() else { return vv };
                match self.union_kind(&ms) {
                    UnionKind::Niche { ptr_member } => {
                        if *variant == ptr_member {
                            vv
                        } else {
                            let ct = self.ctype(&e.ty);
                            format!("(({ct})0)")
                        }
                    }
                    UnionKind::SameBase => vv,
                    UnionKind::Tagged => {
                        let t = self.tmp(st, &e.ty, None);
                        if !value.ty.is_void_ty() {
                            st.lines.push(format!("{t}.u.m{variant} = {vv};"));
                        }
                        st.lines.push(format!("{t}.tag = {variant};"));
                        t
                    }
                }
            }
            TKind::UnionIs { value, test } => {
                let vv = self.place(st, value);
                let Ty::Union(ms) = strip(&value.ty).clone() else { return "1".into() };
                let UnionTest::Member(i) = test else { return "1".into() };
                let r = match self.union_kind(&ms) {
                    UnionKind::Tagged => format!("({vv}.tag == {i})"),
                    UnionKind::Niche { ptr_member } => {
                        if *i == ptr_member {
                            format!("({vv} != 0)")
                        } else {
                            format!("({vv} == 0)")
                        }
                    }
                    UnionKind::SameBase => match formula_c(&member_formula(&ms[*i]), &vv) {
                        Some(c) => c,
                        None => "0".into(),
                    },
                };
                self.tmp(st, &Ty::Bool, Some(format!("((uint8_t){r})")))
            }
            TKind::UnionGet { .. } => {
                let pl = self.place(st, e);
                if is_aggregate(&e.ty) {
                    pl
                } else {
                    self.tmp(st, &e.ty, Some(pl))
                }
            }
            TKind::Wrap(a) => self.expr(st, a),
            TKind::Block(stmts, tail) => {
                for s in stmts {
                    self.stmt(st, s);
                }
                match tail {
                    Some(t) => self.expr(st, t),
                    None => "0".into(),
                }
            }
            TKind::If(c, t, el) => {
                let cv = self.expr(st, c);
                let void = e.ty.is_void_ty() || e.ty.is_never_ty();
                let res = if void { None } else { Some(self.tmp(st, &e.ty, None)) };
                st.lines.push(format!("if ({cv}) {{"));
                let tv = self.expr(st, t);
                if let (Some(r), false) = (&res, t.ty.is_never_ty()) {
                    st.lines.push(format!("{r} = {tv};"));
                }
                if let Some(el) = el {
                    st.lines.push("} else {".into());
                    let ev = self.expr(st, el);
                    if let (Some(r), false) = (&res, el.ty.is_never_ty()) {
                        st.lines.push(format!("{r} = {ev};"));
                    }
                }
                st.lines.push("}".into());
                res.unwrap_or_else(|| "0".into())
            }
            TKind::While(c, body) => {
                st.lines.push("for (;;) {".into());
                st.loops.push(LoopCtx { result: None });
                let cv = self.expr(st, c);
                st.lines.push(format!("if (!{cv}) break;"));
                self.expr(st, body);
                st.loops.pop();
                st.lines.push("}".into());
                "0".into()
            }
            TKind::Loop(body) => {
                let void = e.ty.is_void_ty() || e.ty.is_never_ty();
                let res = if void { None } else { Some(self.tmp(st, &e.ty, None)) };
                st.lines.push("for (;;) {".into());
                st.loops.push(LoopCtx { result: res.clone() });
                self.expr(st, body);
                st.loops.pop();
                st.lines.push("}".into());
                res.unwrap_or_else(|| "0".into())
            }
            TKind::Break(v) => {
                if let Some(v) = v {
                    let vv = self.expr(st, v);
                    if let Some(Some(r)) = st.loops.last().map(|l| l.result.clone()) {
                        st.lines.push(format!("{r} = {vv};"));
                    }
                }
                st.lines.push("break;".into());
                "0".into()
            }
            TKind::Continue => {
                st.lines.push("continue;".into());
                "0".into()
            }
            TKind::Return(v) => {
                match v {
                    Some(v) => {
                        let vv = self.expr(st, v);
                        if v.ty.is_void_ty() {
                            st.lines.push("return 0;".into());
                        } else {
                            st.lines.push(format!("return {vv};"));
                        }
                    }
                    None => st.lines.push("return 0;".into()),
                }
                "0".into()
            }
            TKind::Closure { id, captures } => {
                let mut vs = Vec::new();
                for c in captures {
                    vs.push(self.expr(st, c));
                }
                let ct = self.ctype(&e.ty);
                let init = if vs.is_empty() { "{0}".to_string() } else { format!("{{{}}}", vs.join(", ")) };
                let _ = id;
                self.tmp(st, &e.ty, Some(format!("({ct}){init}")))
            }
            TKind::Alloc { elem, n } => {
                let nv = self.expr(st, n);
                let ec = self.ctype(elem);
                let fat = self.ctype(&e.ty);
                self.tmp(st, &e.ty, Some(format!("(({fat}){{{nv}, ({ec}*)calloc({nv} ? {nv} : 1, sizeof({ec}))}})")))
            }
            TKind::MkDyn { ptr, vtable } => {
                let pv = self.expr(st, ptr);
                let ct = self.ctype(&e.ty);
                self.emit_vtable(*vtable, &e.ty);
                self.tmp(st, &e.ty, Some(format!("({ct}){{(void*){pv}, &vt{vtable}}}")))
            }
        }
    }

    fn finish_call(&mut self, st: &mut FnState, call: String, ty: &Ty) -> String {
        if ty.is_never_ty() {
            st.lines.push(format!("{call};"));
            return "0".into();
        }
        self.tmp(st, ty, Some(call))
    }

    fn length_of(&mut self, st: &mut FnState, b: &TExpr) -> String {
        match strip(&b.ty) {
            Ty::Array(_, Len::Const(n)) => format!("{n}ULL"),
            Ty::Ptr { inner, .. } => match strip(inner) {
                Ty::Array(_, Len::Const(n)) => format!("{n}ULL"),
                Ty::Slice(_) | Ty::Str => {
                    let v = self.expr(st, b);
                    format!("{v}.len")
                }
                _ => "0ULL".into(),
            },
            _ => "0ULL".into(),
        }
    }

    fn binop(&mut self, op: BinOp, a: &str, b: &str, la: &TExpr, e: &TExpr) -> String {
        let ct = self.ctype(&e.ty);
        let is_float = matches!(strip(&la.ty), Ty::F32 | Ty::F64);
        match op {
            BinOp::Add | BinOp::Sub | BinOp::Mul | BinOp::Div => {
                let s = op.text();
                format!("(({ct})({a} {s} {b}))")
            }
            BinOp::Rem => {
                if is_float {
                    format!("(({ct})fmod({a}, {b}))")
                } else {
                    format!("(({ct})({a} % {b}))")
                }
            }
            BinOp::Shl => {
                let uct = unsigned_of(&e.ty);
                format!("(({ct})(({uct}){a} << {b}))")
            }
            BinOp::Shr => format!("(({ct})({a} >> {b}))"),
            BinOp::BitAnd | BinOp::BitOr | BinOp::BitXor => format!("(({ct})({a} {} {b}))", op.text()),
            _ => format!("((uint8_t)({a} {} {b}))", op.text()),
        }
    }

    fn cast(&mut self, st: &mut FnState, a: &TExpr, e: &TExpr) -> String {
        let av = self.expr(st, a);
        let from = strip(&a.ty).clone();
        let to = strip(&e.ty).clone();
        match (&from, &to) {
            (Ty::Ptr { inner: i1, .. }, Ty::Ptr { inner: i2, .. }) => {
                match (strip(i1), strip(i2)) {
                    (Ty::Str, Ty::Slice(_)) => {
                        let fat = self.ctype(&e.ty);
                        return self.tmp(st, &e.ty, Some(format!("(({fat}){{{av}.len, {av}.ptr}})")));
                    }
                    (Ty::Array(el, Len::Const(n)), Ty::Slice(_)) => {
                        let fat = self.ctype(&e.ty);
                        let _ = el;
                        return self.tmp(st, &e.ty, Some(format!("(({fat}){{{n}, {av}->a}})")));
                    }
                    (Ty::Array(_, Len::Term(_)), Ty::Slice(_)) => {
                        let fat = self.ctype(&e.ty);
                        return self.tmp(st, &e.ty, Some(format!("(({fat}){{0, {av}}})")));
                    }
                    _ => {}
                }
                let ct = self.ctype(&e.ty);
                if ct == self.ctype(&a.ty) {
                    av
                } else {
                    format!("(({ct}){av})")
                }
            }
            (Ty::Closure(id), Ty::FnPtr(..)) => self.thunk(*id, &e.ty),
            (Ty::Union(src), Ty::Union(dst)) => self.retag(st, &av, src, dst, &a.ty, &e.ty),
            _ => {
                let ct = self.ctype(&e.ty);
                if ct == "Unit" || is_aggregate(&e.ty) || is_aggregate(&a.ty) {
                    // same-size reinterpretation through memory
                    let t = self.tmp(st, &e.ty, None);
                    let src = self.tmp(st, &a.ty, Some(av));
                    st.lines.push(format!("memcpy(&{t}, &{src}, sizeof({t}) < sizeof({src}) ? sizeof({t}) : sizeof({src}));"));
                    t
                } else {
                    self.tmp(st, &e.ty, Some(format!("(({ct}){av})")))
                }
            }
        }
    }

    fn retag(&mut self, st: &mut FnState, av: &str, src: &[Ty], dst: &[Ty], sty: &Ty, dty: &Ty) -> String {
        let (sk, dk) = (self.union_kind(src), self.union_kind(dst));
        if sk == UnionKind::Tagged && dk == UnionKind::Tagged {
            let out = self.tmp(st, dty, None);
            let mut first = true;
            for (si, m) in src.iter().enumerate() {
                let di = dst.iter().position(|d| norm_key(d) == norm_key(m) && refine_key(d) == refine_key(m)).unwrap_or(0);
                st.lines.push(format!("{}if ({av}.tag == {si}) {{ {out}.tag = {di}; {out}.u.m{di} = {av}.u.m{si}; }}", if first { "" } else { "else " }));
                first = false;
            }
            return out;
        }
        let _ = sty;
        let ct = self.ctype(dty);
        format!("(({ct}){av})")
    }

    fn thunk(&mut self, id: usize, fty: &Ty) -> String {
        if let Some(n) = self.thunks.get(&id) {
            return n.clone();
        }
        let name = format!("clo_thunk{id}");
        let c = &self.p.closures[id];
        let env = self.ctype(&Ty::Closure(id));
        let ret = self.ctype(&c.ret);
        let mut ps = Vec::new();
        let mut names = Vec::new();
        for (k, p) in c.params.iter().enumerate() {
            let ct = self.ctype(&p.ty);
            ps.push(format!("{ct} a{k}"));
            names.push(format!("a{k}"));
        }
        let params = if ps.is_empty() { "void".to_string() } else { ps.join(", ") };
        let mut args = vec!["&env".to_string()];
        args.extend(names);
        self.protos.push_str(&format!("static {ret} {name}({params});\n"));
        self.bodies.push_str(&format!("static {ret} {name}({params}) {{ {env} env = {{0}}; return clo_fn{id}({}); }}\n", args.join(", ")));
        let _ = fty;
        self.thunks.insert(id, name.clone());
        name
    }

    fn emit_vtable(&mut self, vt: usize, ptr_ty: &Ty) {
        if self.vt_emitted.contains_key(&vt) {
            return;
        }
        self.vt_emitted.insert(vt, true);
        let Ty::Ptr { inner, .. } = strip(ptr_ty) else { return };
        let Ty::Dyn(tid, _) = strip(inner) else { return };
        let obj = self.dyn_obj(*tid);
        let v = &self.p.vtables[vt];
        let methods = self.p.dyn_traits.get(*tid).cloned().unwrap_or_default();
        let mut inits = Vec::new();
        for (k, f) in v.methods.iter().enumerate() {
            let (_, ps, r) = &methods[k];
            let mut params = vec!["void*".to_string()];
            for p in ps {
                params.push(self.ctype(p));
            }
            let rt = self.ctype(r);
            inits.push(format!("({rt}(*)({}))({})", params.join(", "), self.fn_name(*f)));
        }
        let body = if inits.is_empty() { "0".to_string() } else { inits.join(", ") };
        self.data.push_str(&format!("static const {obj}VT vt{vt} = {{ {body} }};\n"));
    }
}

fn sanitize(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect()
}

fn is_atom(s: &str) -> bool {
    s == "0" || s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn is_aggregate(t: &Ty) -> bool {
    matches!(strip(t), Ty::Adt(..) | Ty::Tuple(_) | Ty::Array(_, Len::Const(_)) | Ty::Union(_) | Ty::Closure(_))
}

fn unsigned_of(t: &Ty) -> &'static str {
    match strip(t) {
        Ty::Int(IntTy::I8) | Ty::Int(IntTy::U8) => "uint8_t",
        Ty::Int(IntTy::I16) | Ty::Int(IntTy::U16) => "uint16_t",
        Ty::Int(IntTy::I32) | Ty::Int(IntTy::U32) => "uint32_t",
        _ => "uint64_t",
    }
}

fn member_formula(t: &Ty) -> Formula {
    match t {
        Ty::Refined(_, f) => (**f).clone(),
        _ => Formula::True,
    }
}

/// Evaluate a refinement formula over the value variable (var 0) as a C expression.
fn formula_c(f: &Formula, v: &str) -> Option<String> {
    match f {
        Formula::True => Some("1".into()),
        Formula::False => Some("0".into()),
        Formula::Le(l) => {
            let mut parts = Vec::new();
            for (var, k) in &l.terms {
                if *var != 0 {
                    return None;
                }
                parts.push(format!("((int64_t){v} * {k}LL)"));
            }
            parts.push(format!("{}LL", l.c));
            Some(format!("({} <= 0)", parts.join(" + ")))
        }
        Formula::And(fs) => Some(format!("({})", fs.iter().map(|x| formula_c(x, v)).collect::<Option<Vec<_>>>()?.join(" && "))),
        Formula::Or(fs) => Some(format!("({})", fs.iter().map(|x| formula_c(x, v)).collect::<Option<Vec<_>>>()?.join(" || "))),
    }
}

trait TyExt {
    fn is_void_ty(&self) -> bool;
    fn is_never_ty(&self) -> bool;
    fn is_unsized_ty(&self) -> bool;
}

impl TyExt for Ty {
    fn is_void_ty(&self) -> bool {
        matches!(strip(self), Ty::Void | Ty::Never)
    }
    fn is_never_ty(&self) -> bool {
        matches!(strip(self), Ty::Never)
    }
    fn is_unsized_ty(&self) -> bool {
        self.is_unsized()
    }
}

fn collect_lets(e: &TExpr, out: &mut Vec<(LocalId, Ty)>) {
    match &e.kind {
        TKind::Block(stmts, tail) => {
            for s in stmts {
                collect_lets_stmt(s, out);
            }
            if let Some(t) = tail {
                collect_lets(t, out);
            }
        }
        TKind::Unary(_, a) | TKind::Cast(a) | TKind::Wrap(a) | TKind::Deref(a) | TKind::Field(a, _) | TKind::Repeat(a, _) => collect_lets(a, out),
        TKind::Ref { place, .. } => collect_lets(place, out),
        TKind::Bin(_, a, b) | TKind::And(a, b) | TKind::Or(a, b) | TKind::PtrAdd(a, b) | TKind::While(a, b) => {
            collect_lets(a, out);
            collect_lets(b, out);
        }
        TKind::Call { args, .. } => args.iter().for_each(|a| collect_lets(a, out)),
        TKind::CallPtr { f, args } => {
            collect_lets(f, out);
            args.iter().for_each(|a| collect_lets(a, out));
        }
        TKind::CallDyn { obj, args, .. } => {
            collect_lets(obj, out);
            args.iter().for_each(|a| collect_lets(a, out));
        }
        TKind::Struct(v) | TKind::Tuple(v) | TKind::Array(v) => v.iter().for_each(|a| collect_lets(a, out)),
        TKind::MkUnion { value, .. } | TKind::UnionGet { value, .. } => collect_lets(value, out),
        TKind::UnionIs { value, test } => {
            collect_lets(value, out);
            if let UnionTest::Pred(p) = test {
                collect_lets(p, out);
            }
        }
        TKind::If(c, t, el) => {
            collect_lets(c, out);
            collect_lets(t, out);
            if let Some(e) = el {
                collect_lets(e, out);
            }
        }
        TKind::Loop(b) => collect_lets(b, out),
        TKind::Break(v) | TKind::Return(v) => {
            if let Some(v) = v {
                collect_lets(v, out);
            }
        }
        TKind::Closure { captures, .. } => captures.iter().for_each(|a| collect_lets(a, out)),
        TKind::MkDyn { ptr, .. } => collect_lets(ptr, out),
        TKind::Alloc { n, .. } => collect_lets(n, out),
        _ => {}
    }
}

fn collect_lets_stmt(s: &TStmt, out: &mut Vec<(LocalId, Ty)>) {
    match s {
        TStmt::Let { local, ty, init } => {
            out.push((*local, ty.clone()));
            if let Some(i) = init {
                collect_lets(i, out);
            }
        }
        TStmt::Assign { place, value } => {
            collect_lets(place, out);
            collect_lets(value, out);
        }
        TStmt::Expr(e) => collect_lets(e, out),
    }
}
