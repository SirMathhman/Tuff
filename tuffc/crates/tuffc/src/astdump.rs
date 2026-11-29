//! Canonical AST dump. The self-hosted parser prints the same format, so the two parsers
//! can be compared on any input (see selfhost/tools/diff_parser.py).

use tuff_syntax::ast::*;
use tuff_syntax::lexer::{lex, Tok};
use tuff_syntax::parse_module;

struct D<'a> {
    chars: &'a [char],
    out: String,
}

fn hexlist(s: &str) -> String {
    if s.is_empty() {
        "-".to_string()
    } else {
        s.chars().map(|c| format!("{:x}", c as u32)).collect::<Vec<_>>().join(".")
    }
}

fn mods(m: &Mods) -> String {
    let mut v = Vec::new();
    if m.out {
        v.push("out");
    }
    if m.is_in {
        v.push("in");
    }
    if m.is_extern {
        v.push("extern");
    }
    if m.expect {
        v.push("expect");
    }
    if m.actual {
        v.push("actual");
    }
    if m.is_unsafe {
        v.push("unsafe");
    }
    if v.is_empty() {
        "-".into()
    } else {
        v.join(",")
    }
}

fn sp(s: tuff_diag::Span) -> String {
    format!("@{}-{}", s.start, s.end)
}

impl<'a> D<'a> {
    fn opt(&self, e: &Option<Expr>) -> String {
        match e {
            Some(e) => self.expr(e),
            None => "-".into(),
        }
    }
    fn optb(&self, e: &Option<Box<Expr>>) -> String {
        match e {
            Some(e) => self.expr(e),
            None => "-".into(),
        }
    }
    fn list(&self, label: &str, items: Vec<String>) -> String {
        if items.is_empty() {
            format!("({label})")
        } else {
            format!("({label} {})", items.join(" "))
        }
    }
    fn block(&self, tag: &str, span: tuff_diag::Span, b: &Block) -> String {
        let stmts: Vec<String> = b.stmts.iter().map(|s| self.stmt(s)).collect();
        let tail = match &b.tail {
            Some(t) => self.expr(t),
            None => "-".into(),
        };
        format!("({tag}{} {} {})", sp(span), self.list("stmts", stmts), tail)
    }
    fn expr(&self, e: &Expr) -> String {
        let s = sp(e.span);
        match &e.kind {
            ExprKind::Int { val, suffix } => format!("(Int{s} {} {})", if *val >= (1u128 << 56) { "big".to_string() } else { val.to_string() }, suffix.clone().unwrap_or("-".into())),
            ExprKind::Float { .. } => format!("(Float{s} {})", self.chars[e.span.start as usize..e.span.end as usize].iter().collect::<String>()),
            ExprKind::Bool(b) => format!("(Bool{s} {b})"),
            ExprKind::Char(c) => format!("(Char{s} {:x})", c),
            ExprKind::Str(t) => format!("(Str{s} {})", hexlist(t)),
            ExprKind::CStr(t) => format!("(CStr{s} {})", hexlist(t)),
            ExprKind::Unit => format!("(Unit{s})"),
            ExprKind::Path(p) => format!("(Path{s} {})", p.join("::")),
            ExprKind::Hole => format!("(Hole{s})"),
            ExprKind::Unary(UnOp::Neg, a) => format!("(Neg{s} {})", self.expr(a)),
            ExprKind::Unary(UnOp::Not, a) => format!("(Not{s} {})", self.expr(a)),
            ExprKind::Deref(a) => format!("(Deref{s} {})", self.expr(a)),
            ExprKind::PtrTy { origin, mutable, inner } => format!("(PtrTy{s} {} {} {})", origin.clone().unwrap_or("-".into()), if *mutable { "mut" } else { "imm" }, self.expr(inner)),
            ExprKind::Ref { mutable, inner } => format!("(Ref{s} {} {})", if *mutable { "mut" } else { "imm" }, self.expr(inner)),
            ExprKind::Binary(op, a, b) => format!("(Bin{s} {} {} {})", op.text(), self.expr(a), self.expr(b)),
            ExprKind::Call(f, args) => format!("(Call{s} {} {})", self.expr(f), self.list("args", args.iter().map(|a| self.expr(a)).collect())),
            ExprKind::Field(a, n) => format!("(Field{s} {} {n})", self.expr(a)),
            ExprKind::TupleField(a, n) => format!("(TField{s} {} {n})", self.expr(a)),
            ExprKind::GArgs(a, args) => format!("(GArgs{s} {} {})", self.expr(a), self.list("args", args.iter().map(|x| self.expr(x)).collect())),
            ExprKind::As(a, t) => format!("(As{s} {} {})", self.expr(a), self.expr(t)),
            ExprKind::Is(a, t) => format!("(Is{s} {} {})", self.expr(a), self.expr(t)),
            ExprKind::Tuple(v) => format!("(Tuple{s}{})", v.iter().map(|x| format!(" {}", self.expr(x))).collect::<String>()),
            ExprKind::Array(v) => format!("(Array{s}{})", v.iter().map(|x| format!(" {}", self.expr(x))).collect::<String>()),
            ExprKind::Repeat(a, b) => format!("(Repeat{s} {} {})", self.expr(a), self.expr(b)),
            ExprKind::StructLit { path, fields } => {
                let fs: Vec<String> = fields.iter().map(|f| format!("(Init{} {} {})", sp(f.span), f.name, self.opt(&f.value))).collect();
                format!("(StructLit{s} {} {})", self.expr(path), self.list("fields", fs))
            }
            ExprKind::Block(b) => self.block("Block", e.span, b),
            ExprKind::Unsafe(b) => self.block("Unsafe", e.span, b),
            ExprKind::If { cond, then, els } => format!("(If{s} {} {} {})", self.expr(cond), self.expr(then), self.optb(els)),
            ExprKind::While { cond, body } => format!("(While{s} {} {})", self.expr(cond), self.expr(body)),
            ExprKind::Loop(b) => format!("(Loop{s} {})", self.expr(b)),
            ExprKind::Match { scrut, arms } => {
                let a: Vec<String> = arms.iter().map(|a| format!("(Arm{} {} {} {})", sp(a.span), self.pat(&a.pat), self.opt(&a.guard), self.expr(&a.body))).collect();
                format!("(Match{s} {} {})", self.expr(scrut), self.list("arms", a))
            }
            ExprKind::Lambda { params, ret, body } => {
                let ps: Vec<String> = params.iter().map(|p| format!("(LP{} {} {})", sp(p.span), p.name.clone().unwrap_or("-".into()), self.opt(&p.ty))).collect();
                format!("(Lambda{s} {} {} {})", self.list("params", ps), self.optb(ret), self.expr(body))
            }
            ExprKind::Return(v) => format!("(Return{s} {})", self.optb(v)),
            ExprKind::Break(v) => format!("(Break{s} {})", self.optb(v)),
            ExprKind::Continue => format!("(Continue{s})"),
        }
    }
    fn pat(&self, p: &Pat) -> String {
        let s = sp(p.span);
        match &p.kind {
            PatKind::Wild => format!("(PWild{s})"),
            PatKind::Lit(e) => format!("(PLit{s} {})", self.expr(e)),
            PatKind::Name { path, fields } => {
                let f = match fields {
                    None => "-".to_string(),
                    Some(fs) => self.list(
                        "fields",
                        fs.iter().map(|(n, sub, fsp)| format!("(FP{} {} {})", sp(*fsp), n, sub.as_ref().map(|x| self.pat(x)).unwrap_or("-".into()))).collect(),
                    ),
                };
                format!("(PName{s} {} {})", self.expr(path), f)
            }
            PatKind::Tuple(v) => format!("(PTuple{s}{})", v.iter().map(|x| format!(" {}", self.pat(x))).collect::<String>()),
            PatKind::Type(e) => format!("(PType{s} {})", self.expr(e)),
        }
    }
    fn gparams(&self, g: &[GParam]) -> String {
        self.list("gp", g.iter().map(|x| format!("(G{} {} {})", sp(x.span), x.name, self.opt(&x.bound))).collect())
    }
    fn params(&self, label: &str, p: &[Param]) -> String {
        self.list(label, p.iter().map(|x| format!("(Pm{} {} {})", sp(x.span), x.name, self.expr(&x.ty))).collect())
    }
    fn func(&self, f: &FnDecl) -> String {
        format!(
            "(Fn{} {} {}{} {} {} {} {})",
            sp(f.span),
            mods(&f.mods),
            f.name,
            sp(f.name_span),
            self.gparams(&f.gparams),
            self.params("params", &f.params),
            self.expr(&f.ret),
            self.opt(&f.body)
        )
    }
    fn items(&self, it: &[ImportItem]) -> String {
        self.list("items", it.iter().map(|i| format!("(II{} {} {})", sp(i.span), i.name, i.alias.clone().unwrap_or("-".into()))).collect())
    }
    fn stmt(&self, s: &Stmt) -> String {
        match s {
            Stmt::Let(l) => format!("(Let{} {} {} {} {} {})", sp(l.span), mods(&l.mods), if l.mutable { "mut" } else { "imm" }, self.pat(&l.pat), self.opt(&l.ty), self.opt(&l.init)),
            Stmt::Fn(f) => self.func(f),
            Stmt::Struct(d) => format!("(Struct{} {} {} {} {} {})", sp(d.span), mods(&d.mods), d.name, self.gparams(&d.gparams), self.params("fields", &d.fields), self.opt(&d.then)),
            Stmt::TypeAlias(d) => format!("(Type{} {} {} {} {} {})", sp(d.span), mods(&d.mods), d.name, self.gparams(&d.gparams), self.expr(&d.ty), self.opt(&d.then)),
            Stmt::Trait(d) => format!("(Trait{} {} {} {} {})", sp(d.span), mods(&d.mods), d.name, self.gparams(&d.gparams), self.list("methods", d.methods.iter().map(|m| self.func(m)).collect())),
            Stmt::Satisfies(d) => {
                let vt = match &d.vtable {
                    None => "-".to_string(),
                    Some(v) => self.list("vt", v.iter().map(|(n, e)| format!("(VT {} {})", n, self.expr(e))).collect()),
                };
                format!("(Sat{} {} {} {})", sp(d.span), self.expr(&d.trait_ref), self.expr(&d.ty), vt)
            }
            Stmt::Import(d) => format!(
                "(Import{} {} {}{} {})",
                sp(d.span),
                self.items(&d.items),
                d.path.join("::"),
                sp(d.path_span),
                self.list("args", d.args.iter().map(|(n, e)| format!("(A {} {})", n, self.expr(e))).collect())
            ),
            Stmt::ExternImport(d) => format!("(Extern{} {} {})", sp(d.span), self.items(&d.items), d.lib),
            Stmt::Assign { place, value, span } => format!("(Assign{} {} {})", sp(*span), self.expr(place), self.expr(value)),
            Stmt::Expr { expr, semi } => format!("(ExprStmt {} {})", if *semi { "semi" } else { "nosemi" }, self.expr(expr)),
        }
    }
}

/// Parse `text` and print the module and every diagnostic (lexer ones first, as produced).
pub fn dump_ast(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut diags = Vec::new();
    let m = parse_module(0, &chars, &mut diags);
    let d = D { chars: &chars, out: String::new() };
    let mut out = String::new();
    for s in &m.stmts {
        out.push_str(&d.stmt(s));
        out.push('\n');
    }
    if let Some(t) = &m.tail {
        out.push_str(&format!("(Tail {})\n", d.expr(t)));
    }
    for x in &diags {
        out.push_str(&format!("D {} {} {}\n", x.code, x.span.start, x.span.end));
    }
    let _ = (lex, Tok::Eof, &d.out);
    out
}

/// Canonical dump of the use analysis and the free item names of one module:
/// `L <binder> <last use>`, `S <binder>` (used), `I <name>`, each sorted.
pub fn dump_uses(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut diags = Vec::new();
    let m = parse_module(0, &chars, &mut diags);
    let u = tuff_check::uses::analyze(&m);
    let mut last: Vec<(u32, u32)> = u.last_use.iter().map(|(a, b)| (*a, *b)).collect();
    last.sort();
    let mut used: Vec<u32> = u.used.iter().copied().collect();
    used.sort();
    let mut names: Vec<String> = tuff_check::uses::item_names(&m.stmts).into_iter().collect();
    names.sort();
    let mut out = String::new();
    for (b, p) in last {
        out.push_str(&format!("L {b} {p}\n"));
    }
    for b in used {
        out.push_str(&format!("S {b}\n"));
    }
    for n in names {
        out.push_str(&format!("I {n}\n"));
    }
    out
}
