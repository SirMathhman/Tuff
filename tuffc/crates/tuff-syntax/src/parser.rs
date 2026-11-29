//! Recursive-descent parser producing the unified type/value AST.

use crate::ast::*;
use crate::lexer::{lex, Tok, Token};
use tuff_diag::{Diagnostic, Span};

type PResult<T> = Result<T, ()>;

pub struct Parser<'a> {
    toks: Vec<Token>,
    pos: usize,
    file: u32,
    chars: &'a [char],
    diags: &'a mut Vec<Diagnostic>,
    no_as: bool,
    last_end: u32,
}

pub fn parse_module(file: u32, chars: &[char], diags: &mut Vec<Diagnostic>) -> Module {
    let toks = lex(file, chars, diags);
    let mut p = Parser { toks, pos: 0, file, chars, diags, no_as: false, last_end: 0 };
    p.module()
}

enum Item {
    Stmt(Stmt),
    Tail(Expr),
}

fn tok_text(t: &Tok) -> String {
    match t {
        Tok::Ident(s) => s.clone(),
        Tok::Kw(s) => s.to_string(),
        Tok::Int { val, .. } => val.to_string(),
        Tok::Float { val, .. } => val.to_string(),
        Tok::Char(c) => format!("'{}'", char::from_u32(*c).unwrap_or('?')),
        Tok::Str(s) => format!("\"{s}\""),
        Tok::CStr(s) => format!("c\"{s}\""),
        Tok::P(p) => p.to_string(),
        Tok::Eof => "end of file".to_string(),
    }
}

impl<'a> Parser<'a> {
    // ---- token helpers ----
    fn tok(&self) -> &Tok {
        &self.toks[self.pos.min(self.toks.len() - 1)].tok
    }
    fn tok_at(&self, k: usize) -> &Tok {
        &self.toks[(self.pos + k).min(self.toks.len() - 1)].tok
    }
    fn span(&self) -> Span {
        self.toks[self.pos.min(self.toks.len() - 1)].span
    }
    fn span_at(&self, k: usize) -> Span {
        self.toks[(self.pos + k).min(self.toks.len() - 1)].span
    }
    fn bump(&mut self) -> Token {
        let t = self.toks[self.pos.min(self.toks.len() - 1)].clone();
        if self.pos < self.toks.len() - 1 {
            self.pos += 1;
        }
        self.last_end = t.span.end;
        t
    }
    fn at_eof(&self) -> bool {
        matches!(self.tok(), Tok::Eof)
    }
    fn is_p(&self, p: &str) -> bool {
        matches!(self.tok(), Tok::P(q) if *q == p)
    }
    fn is_p_at(&self, k: usize, p: &str) -> bool {
        matches!(self.tok_at(k), Tok::P(q) if *q == p)
    }
    fn is_kw(&self, k: &str) -> bool {
        matches!(self.tok(), Tok::Kw(q) if *q == k)
    }
    fn is_kw_at(&self, n: usize, k: &str) -> bool {
        matches!(self.tok_at(n), Tok::Kw(q) if *q == k)
    }
    fn eat_p(&mut self, p: &str) -> bool {
        if self.is_p(p) {
            self.bump();
            true
        } else {
            false
        }
    }
    fn eat_kw(&mut self, k: &str) -> bool {
        if self.is_kw(k) {
            self.bump();
            true
        } else {
            false
        }
    }
    fn sp(&self, start: Span) -> Span {
        Span::new(self.file, start.start, self.last_end.max(start.start))
    }
    fn text_of(&self, s: Span) -> String {
        self.chars[(s.start as usize).min(self.chars.len())..(s.end as usize).min(self.chars.len())].iter().collect()
    }

    fn err_expected<T>(&mut self, what: &str) -> PResult<T> {
        let found = tok_text(self.tok());
        let span = self.span();
        self.diags.push(Diagnostic::new("P0001", span).arg("expected", what).arg("found", found).build());
        Err(())
    }
    fn expect_p(&mut self, p: &str) -> PResult<Token> {
        if self.is_p(p) {
            Ok(self.bump())
        } else {
            self.err_expected(&format!("`{p}`"))
        }
    }
    fn expect_kw(&mut self, k: &str) -> PResult<Token> {
        if self.is_kw(k) {
            Ok(self.bump())
        } else {
            self.err_expected(&format!("`{k}`"))
        }
    }
    fn ident(&mut self) -> PResult<(String, Span)> {
        if let Tok::Ident(s) = self.tok().clone() {
            let sp = self.span();
            self.bump();
            Ok((s, sp))
        } else {
            self.err_expected("an identifier")
        }
    }

    /// Skip to a statement boundary after an error.
    fn sync(&mut self) {
        let mut depth = 0i32;
        loop {
            match self.tok() {
                Tok::Eof => return,
                Tok::P(";") if depth <= 0 => {
                    self.bump();
                    return;
                }
                Tok::P("}") if depth <= 0 => return,
                Tok::P("{") | Tok::P("(") | Tok::P("[") => depth += 1,
                Tok::P("}") | Tok::P(")") | Tok::P("]") => depth -= 1,
                _ => {}
            }
            self.bump();
        }
    }

    // ---- module / statements ----
    fn module(&mut self) -> Module {
        let mut stmts = Vec::new();
        let mut tail = None;
        while !self.at_eof() {
            if self.is_p("}") {
                let _ = self.err_expected::<()>("a declaration or statement");
                self.bump();
                continue;
            }
            match self.item(true) {
                Ok(Item::Stmt(s)) => stmts.push(s),
                Ok(Item::Tail(e)) => {
                    tail = Some(e);
                    if !self.at_eof() {
                        let _ = self.err_expected::<()>("end of file");
                        break;
                    }
                }
                Err(()) => self.sync(),
            }
        }
        Module { stmts, tail }
    }

    fn at_end(&self) -> bool {
        self.at_eof() || self.is_p("}")
    }

    fn starts_block_like(&self) -> bool {
        matches!(self.tok(), Tok::Kw("if") | Tok::Kw("while") | Tok::Kw("loop") | Tok::Kw("match") | Tok::P("{")) || (self.is_kw("unsafe") && self.is_p_at(1, "{"))
    }

    fn is_modifier(&self) -> bool {
        match self.tok() {
            Tok::Kw("out") | Tok::Kw("in") | Tok::Kw("extern") | Tok::Kw("expect") | Tok::Kw("actual") => true,
            Tok::Kw("unsafe") => !self.is_p_at(1, "{"),
            _ => false,
        }
    }

    fn item(&mut self, top: bool) -> PResult<Item> {
        let start = self.span();
        let is_decl_kw = self.is_modifier() || matches!(self.tok(), Tok::Kw("fn") | Tok::Kw("struct") | Tok::Kw("type") | Tok::Kw("trait"));
        if is_decl_kw || self.is_kw("let") {
            let mut mods = Mods::default();
            while self.is_modifier() {
                match self.bump().tok {
                    Tok::Kw("out") => mods.out = true,
                    Tok::Kw("in") => mods.is_in = true,
                    Tok::Kw("extern") => mods.is_extern = true,
                    Tok::Kw("expect") => mods.expect = true,
                    Tok::Kw("actual") => mods.actual = true,
                    Tok::Kw("unsafe") => mods.is_unsafe = true,
                    _ => {}
                }
            }
            let is_let = self.is_kw("let");
            let non_let_decl = !is_let;
            let has_mods = mods.out || mods.is_in || mods.is_extern || mods.expect || mods.actual || mods.is_unsafe;
            if !top && (non_let_decl || has_mods || (is_let && self.is_p_at(1, "{"))) {
                let form = tok_text(self.tok());
                let sp = self.span();
                self.diags.push(Diagnostic::new("P0003", sp).arg("form", form).arg("context", "a block").build());
                return Err(());
            }
            let st = if self.eat_kw("let") {
                if self.is_p("{") {
                    if mods.is_extern {
                        self.extern_import(start)?
                    } else {
                        self.import(start)?
                    }
                } else {
                    self.let_decl(mods, start)?
                }
            } else if self.is_kw("fn") {
                Stmt::Fn(self.fn_decl(mods, start)?)
            } else if self.is_kw("struct") {
                self.struct_decl(mods, start)?
            } else if self.is_kw("type") {
                self.type_decl(mods, start)?
            } else if self.is_kw("trait") {
                self.trait_or_satisfies(mods, start)?
            } else {
                return self.err_expected("a declaration after modifier");
            };
            return Ok(Item::Stmt(st));
        }
        // expression / assignment statement
        if self.starts_block_like() {
            let e = self.block_like()?;
            if self.eat_p(";") {
                return Ok(Item::Stmt(Stmt::Expr { expr: e, semi: true }));
            }
            if self.at_end() {
                return Ok(Item::Tail(e));
            }
            return Ok(Item::Stmt(Stmt::Expr { expr: e, semi: false }));
        }
        let e = self.expr()?;
        if self.is_p("=") {
            self.bump();
            let value = self.expr()?;
            self.expect_p(";")?;
            let span = self.sp(start);
            return Ok(Item::Stmt(Stmt::Assign { place: e, value, span }));
        }
        if self.eat_p(";") {
            return Ok(Item::Stmt(Stmt::Expr { expr: e, semi: true }));
        }
        if self.at_end() {
            return Ok(Item::Tail(e));
        }
        self.err_expected("`;`")
    }

    fn let_decl(&mut self, mods: Mods, start: Span) -> PResult<Stmt> {
        let mutable = self.eat_kw("mut");
        let pat = self.pat()?;
        let ty = if self.eat_p(":") { Some(self.expr()?) } else { None };
        let init = if self.eat_p("=") { Some(self.expr()?) } else { None };
        self.expect_p(";")?;
        Ok(Stmt::Let(LetStmt { mods, mutable, pat, ty, init, span: self.sp(start) }))
    }

    fn import_items(&mut self) -> PResult<Vec<ImportItem>> {
        self.expect_p("{")?;
        let mut items = Vec::new();
        while !self.is_p("}") {
            let (name, sp) = self.ident()?;
            let alias = if self.eat_kw("as") { Some(self.ident()?.0) } else { None };
            items.push(ImportItem { name, alias, span: self.sp(sp) });
            if !self.eat_p(",") {
                break;
            }
        }
        self.expect_p("}")?;
        Ok(items)
    }

    fn import(&mut self, start: Span) -> PResult<Stmt> {
        let items = self.import_items()?;
        self.expect_p("=")?;
        let path_start = self.span();
        let mut path = vec![self.ident()?.0];
        while self.eat_p("::") {
            path.push(self.ident()?.0);
        }
        let path_span = self.sp(path_start);
        let mut args = Vec::new();
        if self.eat_p("{") {
            while !self.is_p("}") {
                let (n, _) = self.ident()?;
                self.expect_p(":")?;
                let e = self.expr()?;
                args.push((n, e));
                if !self.eat_p(",") {
                    break;
                }
            }
            self.expect_p("}")?;
        }
        self.expect_p(";")?;
        Ok(Stmt::Import(ImportDecl { items, path, args, span: self.sp(start), path_span }))
    }

    fn extern_import(&mut self, start: Span) -> PResult<Stmt> {
        let items = self.import_items()?;
        self.expect_p("=")?;
        self.expect_kw("extern")?;
        let (lib, _) = self.ident()?;
        self.expect_p(";")?;
        Ok(Stmt::ExternImport(ExternImport { items, lib, span: self.sp(start) }))
    }

    fn gparams(&mut self) -> PResult<Vec<GParam>> {
        let mut v = Vec::new();
        if self.eat_p("[") {
            while !self.is_p("]") {
                let (name, sp) = self.ident()?;
                let bound = if self.eat_p(":") { Some(self.expr()?) } else { None };
                v.push(GParam { name, bound, span: self.sp(sp) });
                if !self.eat_p(",") {
                    break;
                }
            }
            self.expect_p("]")?;
        }
        Ok(v)
    }

    fn fn_decl(&mut self, mods: Mods, start: Span) -> PResult<FnDecl> {
        self.expect_kw("fn")?;
        let (name, name_span) = self.ident()?;
        let gparams = self.gparams()?;
        self.expect_p("(")?;
        let mut params = Vec::new();
        while !self.is_p(")") {
            let psp = self.span();
            let pname = if self.is_kw("this") {
                self.bump();
                "this".to_string()
            } else {
                self.ident()?.0
            };
            self.expect_p(":")?;
            let ty = self.expr()?;
            params.push(Param { name: pname, ty, span: self.sp(psp) });
            if !self.eat_p(",") {
                break;
            }
        }
        self.expect_p(")")?;
        self.expect_p(":")?;
        let ret = self.expr()?;
        let body = if self.eat_p("=>") {
            let b = self.body_expr()?;
            if !self.eat_p(";") && !b.is_block_like() {
                return self.err_expected("`;`");
            }
            Some(b)
        } else {
            self.expect_p(";")?;
            None
        };
        Ok(FnDecl { mods, name, gparams, params, ret, body, span: self.sp(start), name_span })
    }

    fn struct_decl(&mut self, mods: Mods, start: Span) -> PResult<Stmt> {
        self.expect_kw("struct")?;
        let (name, _) = self.ident()?;
        let gparams = self.gparams()?;
        self.expect_p("{")?;
        let mut fields = Vec::new();
        while !self.is_p("}") {
            let (fname, fsp) = self.ident()?;
            self.expect_p(":")?;
            let ty = self.expr()?;
            fields.push(Param { name: fname, ty, span: self.sp(fsp) });
            if !self.eat_p(",") {
                break;
            }
        }
        self.expect_p("}")?;
        let then = if self.eat_kw("then") { Some(self.unary()?) } else { None };
        self.eat_p(";");
        Ok(Stmt::Struct(StructDecl { mods, name, gparams, fields, then, span: self.sp(start) }))
    }

    fn type_decl(&mut self, mods: Mods, start: Span) -> PResult<Stmt> {
        self.expect_kw("type")?;
        let (name, _) = self.ident()?;
        let gparams = self.gparams()?;
        self.expect_p("=")?;
        let ty = self.expr()?;
        let then = if self.eat_kw("then") { Some(self.unary()?) } else { None };
        self.expect_p(";")?;
        Ok(Stmt::TypeAlias(TypeDecl { mods, name, gparams, ty, then, span: self.sp(start) }))
    }

    fn trait_or_satisfies(&mut self, mods: Mods, start: Span) -> PResult<Stmt> {
        self.expect_kw("trait")?;
        // scan ahead: `satisfies` before `{` at depth 0 means a satisfaction.
        let mut k = 0;
        let mut depth = 0i32;
        let mut is_sat = false;
        loop {
            match self.tok_at(k) {
                Tok::Eof => break,
                Tok::P("[") => depth += 1,
                Tok::P("]") => depth -= 1,
                Tok::Kw("satisfies") if depth == 0 => {
                    is_sat = true;
                    break;
                }
                Tok::P("{") | Tok::P(";") if depth == 0 => break,
                _ => {}
            }
            k += 1;
        }
        if is_sat {
            let trait_ref = self.unary()?;
            self.expect_kw("satisfies")?;
            let saved = self.no_as;
            self.no_as = true;
            let ty = self.expr();
            self.no_as = saved;
            let ty = ty?;
            let mut vtable = None;
            if self.eat_kw("as") {
                self.expect_p("{")?;
                let mut v = Vec::new();
                while !self.is_p("}") {
                    let (n, _) = self.ident()?;
                    self.expect_p(":")?;
                    let e = self.unary()?;
                    v.push((n, e));
                    if !self.eat_p(",") {
                        break;
                    }
                }
                self.expect_p("}")?;
                vtable = Some(v);
            }
            self.expect_p(";")?;
            return Ok(Stmt::Satisfies(SatisfiesDecl { trait_ref, ty, vtable, span: self.sp(start) }));
        }
        let (name, _) = self.ident()?;
        let gparams = self.gparams()?;
        self.expect_p("{")?;
        let mut methods = Vec::new();
        while !self.is_p("}") {
            let ms = self.span();
            methods.push(self.fn_decl(Mods::default(), ms)?);
        }
        self.expect_p("}")?;
        Ok(Stmt::Trait(TraitDecl { mods, name, gparams, methods, span: self.sp(start) }))
    }

    // ---- patterns ----
    fn pat(&mut self) -> PResult<Pat> {
        let start = self.span();
        match self.tok().clone() {
            Tok::Ident(s) if s == "_" => {
                self.bump();
                Ok(Pat { kind: PatKind::Wild, span: start })
            }
            Tok::Int { .. } | Tok::Float { .. } | Tok::Char(_) | Tok::Str(_) | Tok::CStr(_) | Tok::Kw("true") | Tok::Kw("false") | Tok::P("-") => {
                let e = self.unary()?;
                Ok(Pat { kind: PatKind::Lit(e), span: self.sp(start) })
            }
            Tok::P("(") => {
                // tuple pattern if a comma appears at depth 1
                let mut depth = 0i32;
                let mut k = 0;
                let mut comma = false;
                loop {
                    match self.tok_at(k) {
                        Tok::Eof => break,
                        Tok::P("(") | Tok::P("[") | Tok::P("{") => depth += 1,
                        Tok::P(")") | Tok::P("]") | Tok::P("}") => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        Tok::P(",") if depth == 1 => comma = true,
                        _ => {}
                    }
                    k += 1;
                }
                self.bump();
                if comma {
                    let mut pats = Vec::new();
                    while !self.is_p(")") {
                        pats.push(self.pat()?);
                        if !self.eat_p(",") {
                            break;
                        }
                    }
                    self.expect_p(")")?;
                    Ok(Pat { kind: PatKind::Tuple(pats), span: self.sp(start) })
                } else {
                    let e = self.expr()?;
                    self.expect_p(")")?;
                    Ok(Pat { kind: PatKind::Type(e), span: self.sp(start) })
                }
            }
            Tok::Ident(_) | Tok::Kw("This") | Tok::Kw("Type") | Tok::Kw("Void") | Tok::Kw("Never") => {
                let path = self.path_expr()?;
                let path = if self.is_p("[") && self.span().start == self.last_end { self.garg_postfix(path)? } else { path };
                let mut fields = None;
                if self.is_p("{") {
                    self.bump();
                    let mut v = Vec::new();
                    while !self.is_p("}") {
                        let (n, nsp) = self.ident()?;
                        let sub = if self.eat_p(":") { Some(self.pat()?) } else { None };
                        v.push((n, sub, self.sp(nsp)));
                        if !self.eat_p(",") {
                            break;
                        }
                    }
                    self.expect_p("}")?;
                    fields = Some(v);
                }
                Ok(Pat { kind: PatKind::Name { path, fields }, span: self.sp(start) })
            }
            _ => self.err_expected("a pattern"),
        }
    }

    // ---- expressions ----
    pub fn expr(&mut self) -> PResult<Expr> {
        self.binary(0)
    }

    /// Body of if/while/loop/arm: an expression, or an assignment (wrapped in a block).
    fn body_expr(&mut self) -> PResult<Expr> {
        let start = self.span();
        if self.is_p("{") {
            return self.block_like();
        }
        let e = self.expr()?;
        if self.is_p("=") {
            self.bump();
            let value = self.expr()?;
            let span = self.sp(start);
            let blk = Block { stmts: vec![Stmt::Assign { place: e, value, span }], tail: None, span };
            return Ok(Expr::new(ExprKind::Block(blk), span));
        }
        Ok(e)
    }

    fn binop(&self) -> Option<(BinOp, u8)> {
        Some(match self.tok() {
            Tok::P("*") => (BinOp::Mul, 10),
            Tok::P("/") => (BinOp::Div, 10),
            Tok::P("%") => (BinOp::Rem, 10),
            Tok::P("+") => (BinOp::Add, 9),
            Tok::P("-") => (BinOp::Sub, 9),
            Tok::P("<<") => (BinOp::Shl, 8),
            Tok::P(">>") => (BinOp::Shr, 8),
            Tok::P("&") => (BinOp::BitAnd, 7),
            Tok::P("^") => (BinOp::BitXor, 6),
            Tok::P("|") => (BinOp::BitOr, 5),
            Tok::P("==") => (BinOp::Eq, 4),
            Tok::P("!=") => (BinOp::Ne, 4),
            Tok::P("<") => (BinOp::Lt, 4),
            Tok::P("<=") => (BinOp::Le, 4),
            Tok::P(">") => (BinOp::Gt, 4),
            Tok::P(">=") => (BinOp::Ge, 4),
            Tok::P("&&") => (BinOp::And, 3),
            Tok::P("||") => (BinOp::Or, 2),
            _ => return None,
        })
    }

    fn at_cmp_op(&self) -> bool {
        matches!(self.binop(), Some((op, _)) if op.is_cmp())
    }

    fn binary(&mut self, min_prec: u8) -> PResult<Expr> {
        let mut lhs = self.unary()?;
        loop {
            let Some((op, prec)) = self.binop() else { break };
            if prec < min_prec {
                break;
            }
            self.bump();
            let rhs = if matches!(op, BinOp::And | BinOp::Or) && self.at_cmp_op() {
                let (cop, _) = self.binop().unwrap();
                let hs = self.span();
                self.bump();
                let r = self.binary(5)?;
                let hole = Expr::new(ExprKind::Hole, hs);
                let sp = hs.to(r.span);
                Expr::new(ExprKind::Binary(cop, Box::new(hole), Box::new(r)), sp)
            } else {
                self.binary(prec + 1)?
            };
            let sp = lhs.span.to(rhs.span);
            lhs = Expr::new(ExprKind::Binary(op, Box::new(lhs), Box::new(rhs)), sp);
            if op.is_cmp() && self.at_cmp_op() {
                return self.err_expected("an operator that is not a comparison (comparisons do not chain)");
            }
        }
        Ok(lhs)
    }

    fn unary(&mut self) -> PResult<Expr> {
        let start = self.span();
        match self.tok().clone() {
            Tok::P("-") => {
                self.bump();
                let e = self.unary()?;
                Ok(Expr::new(ExprKind::Unary(UnOp::Neg, Box::new(e)), self.sp(start)))
            }
            Tok::P("!") => {
                self.bump();
                let e = self.unary()?;
                Ok(Expr::new(ExprKind::Unary(UnOp::Not, Box::new(e)), self.sp(start)))
            }
            Tok::P("&") => {
                self.bump();
                let mutable = self.eat_kw("mut");
                let e = self.unary()?;
                Ok(Expr::new(ExprKind::Ref { mutable, inner: Box::new(e) }, self.sp(start)))
            }
            Tok::P("*") => {
                self.bump();
                if self.eat_kw("mut") {
                    let inner = self.unary()?;
                    return Ok(Expr::new(ExprKind::PtrTy { origin: None, mutable: true, inner: Box::new(inner) }, self.sp(start)));
                }
                let origin_name = match self.tok().clone() {
                    Tok::Kw("global") => Some("global".to_string()),
                    Tok::Ident(s) => Some(s),
                    _ => None,
                };
                if let Some(name) = origin_name {
                    let next_is_mut = self.is_kw_at(1, "mut");
                    let next_is_type_start = match self.tok_at(1) {
                        Tok::Ident(_) | Tok::Kw("Type") | Tok::Kw("Void") | Tok::Kw("Never") | Tok::Kw("This") => true,
                        Tok::P("[") => self.span_at(1).start > self.span().end,
                        Tok::P("*") => name == "global",
                        Tok::P("(") => name == "global",
                        _ => false,
                    };
                    if next_is_mut || next_is_type_start {
                        self.bump();
                        let mutable = self.eat_kw("mut");
                        let inner = self.unary()?;
                        return Ok(Expr::new(ExprKind::PtrTy { origin: Some(name), mutable, inner: Box::new(inner) }, self.sp(start)));
                    }
                }
                let inner = self.unary()?;
                Ok(Expr::new(ExprKind::Deref(Box::new(inner)), self.sp(start)))
            }
            _ => self.postfix(),
        }
    }

    fn garg_postfix(&mut self, e: Expr) -> PResult<Expr> {
        let start = e.span;
        self.expect_p("[")?;
        let mut args = Vec::new();
        while !self.is_p("]") {
            args.push(self.expr()?);
            if !self.eat_p(",") {
                break;
            }
        }
        self.expect_p("]")?;
        Ok(Expr::new(ExprKind::GArgs(Box::new(e), args), self.sp(start)))
    }

    fn looks_like_struct_lit(&self) -> bool {
        if !self.is_p("{") {
            return false;
        }
        match self.tok_at(1) {
            Tok::P("}") => true,
            Tok::Ident(_) => matches!(self.tok_at(2), Tok::P(":") | Tok::P(",") | Tok::P("}")),
            _ => false,
        }
    }

    fn is_pathlike(e: &Expr) -> bool {
        match &e.kind {
            ExprKind::Path(_) => true,
            ExprKind::GArgs(inner, _) => Self::is_pathlike(inner),
            _ => false,
        }
    }

    fn postfix(&mut self) -> PResult<Expr> {
        let start = self.span();
        let mut e = self.primary()?;
        loop {
            match self.tok().clone() {
                Tok::P("(") => {
                    self.bump();
                    let mut args = Vec::new();
                    while !self.is_p(")") {
                        args.push(self.expr()?);
                        if !self.eat_p(",") {
                            break;
                        }
                    }
                    self.expect_p(")")?;
                    e = Expr::new(ExprKind::Call(Box::new(e), args), self.sp(start));
                }
                Tok::P(".") => {
                    self.bump();
                    match self.tok().clone() {
                        Tok::Ident(n) => {
                            self.bump();
                            e = Expr::new(ExprKind::Field(Box::new(e), n), self.sp(start));
                        }
                        Tok::Int { val, suffix: None } => {
                            self.bump();
                            e = Expr::new(ExprKind::TupleField(Box::new(e), val as u32), self.sp(start));
                        }
                        _ => return self.err_expected("a field name"),
                    }
                }
                Tok::P("[") => {
                    e = self.garg_postfix(e)?;
                }
                Tok::Kw("as") if !self.no_as => {
                    self.bump();
                    let t = self.unary()?;
                    e = Expr::new(ExprKind::As(Box::new(e), Box::new(t)), self.sp(start));
                }
                Tok::Kw("is") => {
                    self.bump();
                    let t = self.unary()?;
                    e = Expr::new(ExprKind::Is(Box::new(e), Box::new(t)), self.sp(start));
                }
                Tok::P("{") if Self::is_pathlike(&e) && self.looks_like_struct_lit() => {
                    self.bump();
                    let mut fields = Vec::new();
                    while !self.is_p("}") {
                        let (name, nsp) = self.ident()?;
                        let value = if self.eat_p(":") { Some(self.expr()?) } else { None };
                        fields.push(FieldInit { name, value, span: self.sp(nsp) });
                        if !self.eat_p(",") {
                            break;
                        }
                    }
                    self.expect_p("}")?;
                    e = Expr::new(ExprKind::StructLit { path: Box::new(e), fields }, self.sp(start));
                }
                _ => break,
            }
        }
        Ok(e)
    }

    fn path_expr(&mut self) -> PResult<Expr> {
        let start = self.span();
        let first = match self.tok().clone() {
            Tok::Ident(s) => s,
            Tok::Kw(k @ ("This" | "Type" | "Void" | "Never" | "Origin" | "global" | "this")) => k.to_string(),
            _ => return self.err_expected("a name"),
        };
        self.bump();
        let mut segs = vec![first];
        while self.is_p("::") {
            self.bump();
            segs.push(self.ident()?.0);
        }
        Ok(Expr::new(ExprKind::Path(segs), self.sp(start)))
    }

    fn cond(&mut self, construct: &str) -> PResult<Expr> {
        if self.is_p("(") {
            self.bump();
            let e = self.expr()?;
            self.expect_p(")")?;
            Ok(e)
        } else {
            let e = self.expr()?;
            let text = self.text_of(e.span);
            self.diags.push(Diagnostic::new("P0002", e.span).arg("construct", construct).arg("cond", text).build());
            Ok(e)
        }
    }

    fn block(&mut self) -> PResult<Block> {
        let start = self.span();
        self.expect_p("{")?;
        let mut stmts = Vec::new();
        let mut tail = None;
        loop {
            if self.is_p("}") || self.at_eof() {
                break;
            }
            match self.item(false) {
                Ok(Item::Stmt(s)) => stmts.push(s),
                Ok(Item::Tail(e)) => {
                    tail = Some(Box::new(e));
                    break;
                }
                Err(()) => self.sync(),
            }
        }
        self.expect_p("}")?;
        Ok(Block { stmts, tail, span: self.sp(start) })
    }

    fn block_like(&mut self) -> PResult<Expr> {
        let start = self.span();
        match self.tok().clone() {
            Tok::P("{") => {
                let b = self.block()?;
                Ok(Expr::new(ExprKind::Block(b), self.sp(start)))
            }
            Tok::Kw("unsafe") => {
                self.bump();
                let b = self.block()?;
                Ok(Expr::new(ExprKind::Unsafe(b), self.sp(start)))
            }
            Tok::Kw("loop") => {
                self.bump();
                let b = self.block()?;
                let be = Expr::new(ExprKind::Block(b), self.sp(start));
                Ok(Expr::new(ExprKind::Loop(Box::new(be)), self.sp(start)))
            }
            Tok::Kw("if") => {
                self.bump();
                let cond = self.cond("if")?;
                let then = self.body_expr()?;
                let els = if self.eat_kw("else") { Some(Box::new(self.body_expr()?)) } else { None };
                Ok(Expr::new(ExprKind::If { cond: Box::new(cond), then: Box::new(then), els }, self.sp(start)))
            }
            Tok::Kw("while") => {
                self.bump();
                let cond = self.cond("while")?;
                let body = self.body_expr()?;
                Ok(Expr::new(ExprKind::While { cond: Box::new(cond), body: Box::new(body) }, self.sp(start)))
            }
            Tok::Kw("match") => {
                self.bump();
                let scrut = self.cond("match")?;
                self.expect_p("{")?;
                let mut arms = Vec::new();
                while !self.is_p("}") {
                    let asp = self.span();
                    self.expect_kw("case")?;
                    let pat = self.pat()?;
                    let guard = if self.eat_kw("if") {
                        self.expect_p("(")?;
                        let g = self.expr()?;
                        self.expect_p(")")?;
                        Some(g)
                    } else {
                        None
                    };
                    self.expect_p("=>")?;
                    let body = self.body_expr()?;
                    if !self.eat_p(";") && !body.is_block_like() && !self.is_p("}") && !self.is_kw("case") {
                        return self.err_expected("`;`");
                    }
                    arms.push(Arm { pat, guard, body, span: self.sp(asp) });
                }
                self.expect_p("}")?;
                Ok(Expr::new(ExprKind::Match { scrut: Box::new(scrut), arms }, self.sp(start)))
            }
            _ => self.err_expected("an expression"),
        }
    }

    fn expr_can_start(&self) -> bool {
        !matches!(self.tok(), Tok::P(";") | Tok::P("}") | Tok::P(")") | Tok::P(",") | Tok::P("]") | Tok::Eof | Tok::Kw("else") | Tok::Kw("case") | Tok::P("=>"))
    }

    fn primary(&mut self) -> PResult<Expr> {
        let start = self.span();
        match self.tok().clone() {
            Tok::Int { val, suffix } => {
                self.bump();
                Ok(Expr::new(ExprKind::Int { val, suffix }, start))
            }
            Tok::Float { val, suffix } => {
                self.bump();
                Ok(Expr::new(ExprKind::Float { val, suffix }, start))
            }
            Tok::Char(c) => {
                self.bump();
                Ok(Expr::new(ExprKind::Char(c), start))
            }
            Tok::Str(s) => {
                self.bump();
                Ok(Expr::new(ExprKind::Str(s), start))
            }
            Tok::CStr(s) => {
                self.bump();
                Ok(Expr::new(ExprKind::CStr(s), start))
            }
            Tok::Kw("true") => {
                self.bump();
                Ok(Expr::new(ExprKind::Bool(true), start))
            }
            Tok::Kw("false") => {
                self.bump();
                Ok(Expr::new(ExprKind::Bool(false), start))
            }
            Tok::Ident(_) | Tok::Kw("this") | Tok::Kw("This") | Tok::Kw("Type") | Tok::Kw("Void") | Tok::Kw("Never") | Tok::Kw("Origin") | Tok::Kw("global") => self.path_expr(),
            Tok::P("(") => self.paren(),
            Tok::P("[") => {
                self.bump();
                if self.eat_p("]") {
                    return Ok(Expr::new(ExprKind::Array(vec![]), self.sp(start)));
                }
                let first = self.expr()?;
                if self.eat_p(";") {
                    let n = self.expr()?;
                    self.expect_p("]")?;
                    return Ok(Expr::new(ExprKind::Repeat(Box::new(first), Box::new(n)), self.sp(start)));
                }
                let mut items = vec![first];
                while self.eat_p(",") {
                    if self.is_p("]") {
                        break;
                    }
                    items.push(self.expr()?);
                }
                self.expect_p("]")?;
                Ok(Expr::new(ExprKind::Array(items), self.sp(start)))
            }
            Tok::P("{") | Tok::Kw("if") | Tok::Kw("while") | Tok::Kw("loop") | Tok::Kw("match") | Tok::Kw("unsafe") => self.block_like(),
            Tok::Kw("return") => {
                self.bump();
                let v = if self.expr_can_start() { Some(Box::new(self.expr()?)) } else { None };
                Ok(Expr::new(ExprKind::Return(v), self.sp(start)))
            }
            Tok::Kw("break") => {
                self.bump();
                let v = if self.expr_can_start() { Some(Box::new(self.expr()?)) } else { None };
                Ok(Expr::new(ExprKind::Break(v), self.sp(start)))
            }
            Tok::Kw("continue") => {
                self.bump();
                Ok(Expr::new(ExprKind::Continue, start))
            }
            _ => self.err_expected("an expression"),
        }
    }

    fn matching_close(&self) -> usize {
        let mut depth = 0i32;
        let mut k = 0;
        loop {
            match self.tok_at(k) {
                Tok::Eof => return k,
                Tok::P("(") | Tok::P("[") | Tok::P("{") => depth += 1,
                Tok::P(")") | Tok::P("]") | Tok::P("}") => {
                    depth -= 1;
                    if depth == 0 {
                        return k;
                    }
                }
                _ => {}
            }
            k += 1;
        }
    }

    fn paren(&mut self) -> PResult<Expr> {
        let start = self.span();
        let close = self.matching_close();
        let is_fn = self.is_p_at(close + 1, "=>");
        self.bump(); // (
        if is_fn {
            let mut params = Vec::new();
            while !self.is_p(")") {
                let psp = self.span();
                if let Tok::Ident(n) = self.tok().clone() {
                    if self.is_p_at(1, ":") {
                        self.bump();
                        self.bump();
                        let ty = self.expr()?;
                        params.push(LParam { name: Some(n), ty: Some(ty), span: self.sp(psp) });
                    } else if self.is_p_at(1, ",") || self.is_p_at(1, ")") {
                        self.bump();
                        params.push(LParam { name: Some(n), ty: None, span: self.sp(psp) });
                    } else {
                        let ty = self.expr()?;
                        params.push(LParam { name: None, ty: Some(ty), span: self.sp(psp) });
                    }
                } else {
                    let ty = self.expr()?;
                    params.push(LParam { name: None, ty: Some(ty), span: self.sp(psp) });
                }
                if !self.eat_p(",") {
                    break;
                }
            }
            self.expect_p(")")?;
            self.expect_p("=>")?;
            let body = self.expr()?;
            return Ok(Expr::new(ExprKind::Lambda { params, ret: None, body: Box::new(body) }, self.sp(start)));
        }
        if self.eat_p(")") {
            return Ok(Expr::new(ExprKind::Unit, self.sp(start)));
        }
        let first = self.expr()?;
        if self.is_p(",") {
            let mut items = vec![first];
            while self.eat_p(",") {
                if self.is_p(")") {
                    break;
                }
                items.push(self.expr()?);
            }
            self.expect_p(")")?;
            return Ok(Expr::new(ExprKind::Tuple(items), self.sp(start)));
        }
        self.expect_p(")")?;
        let mut e = first;
        e.span = self.sp(start);
        Ok(e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(src: &str) -> (Module, Vec<Diagnostic>) {
        let chars: Vec<char> = src.chars().collect();
        let mut d = Vec::new();
        let m = parse_module(0, &chars, &mut d);
        (m, d)
    }

    fn ok(src: &str) -> Module {
        let (m, d) = parse(src);
        assert!(d.is_empty(), "unexpected diagnostics for {src:?}: {:?}", d.iter().map(|d| (d.code, d.message.clone())).collect::<Vec<_>>());
        m
    }

    #[test]
    fn let_fn_and_tail() {
        let m = ok("fn add(a : I32, b : I32) : I32 => a + b; let x = add(1, 2); x");
        assert_eq!(m.stmts.len(), 2);
        assert!(m.tail.is_some());
    }

    #[test]
    fn refinement_forms() {
        ok("fn d(x : I32 > 0 && < 10) : I32 => x;");
        ok("fn index[T](this : *ArrayList[T], index : USize < this.size()) : T => this.get(index);");
        ok("let mut i : USize <= n = 0;");
        ok("let z : 0 = 0;");
    }

    #[test]
    fn pointers_and_origins() {
        ok("fn first(list : *mut ArrayList[I32]) : *list mut I32 => f(list);");
        ok("struct View[src : Origin] { data : *src [U8] }");
        ok("fn g(a : *[I32; 2]) : *a I32 => a + 0;");
        ok("let p : *global I32 = &x;");
        ok("let q = *p + 1;");
    }

    #[test]
    fn control_flow_and_match() {
        ok("let x = match (true) { case true => 1; case false => 2; }; x");
        ok("fn f(n : I32) : I32 => { if (n > 0) return 1; while (n < 3) n = n + 1; loop { break 5; } }");
        ok("fn g(x : I32) : I32 => match (x) { case 0 => 0; case m if (m > 0) => 1; case _ => 2; };");
    }

    #[test]
    fn traits_modules_and_externs() {
        ok("trait Show { fn show(this : *This) : String; } trait Show satisfies Point; trait Show satisfies Point as { show : show2 };");
        ok("let { a, b as c } = lib::util { n : 7 };");
        ok("extern let { malloc, free } = extern stdlib; extern fn free[T](this : Alloc[T]) : Void; type Alloc[T] = *mut T then free;");
        ok("in let n : I32; in out let m : I32; out let k : I32 = 1;");
        ok("expect fn now() : U64; actual fn now() : U64 => 0;");
    }

    #[test]
    fn lambdas_and_fn_types() {
        ok("let f = (x : I32) => x + 1; let g : *() => I32 = zero[I32]; let h : (I32, I32) => I32 = k;");
    }

    #[test]
    fn struct_literals_and_unions() {
        ok("struct P { x : I32, y : I32 } let p = P { x : 1, y : 2 }; let q : Some[I32] | None = None {};");
        ok("type Option[T] = Some[T] | None;");
    }

    #[test]
    fn errors() {
        let (_, d) = parse("let x = if true 1 else 2; 0");
        assert!(d.iter().any(|d| d.code == "P0002"), "{:?}", d.iter().map(|d| d.code).collect::<Vec<_>>());
        let (_, d) = parse("let b = 1 < 2 < 3; 0");
        assert!(d.iter().any(|d| d.code == "P0001"));
        let (_, d) = parse("let x = 1 let y = 2; 0");
        assert!(d.iter().any(|d| d.code == "P0001"));
        let (_, d) = parse("fn f() : I32 { 1 } 0");
        assert!(d.iter().any(|d| d.code == "P0001"));
        let (_, d) = parse("fn f() : Void => { fn g() : Void => (); };");
        assert!(d.iter().any(|d| d.code == "P0003"));
    }
}

#[cfg(test)]
mod example_tests {
    use super::*;

    #[test]
    fn scheduler_example_parses() {
        for f in ["common/arch.tuff", "common/sched.tuff", "common/app.tuff", "linux/arch.tuff"] {
            let path = format!("{}/../../../examples/scheduler/{f}", env!("CARGO_MANIFEST_DIR"));
            let src = std::fs::read_to_string(&path).unwrap();
            let chars: Vec<char> = src.chars().collect();
            let mut d = Vec::new();
            let _ = parse_module(0, &chars, &mut d);
            assert!(d.is_empty(), "{f}: {:?}", d.iter().map(|d| (d.code, d.message.clone(), d.span)).collect::<Vec<_>>());
        }
    }
}

#[cfg(test)]
mod fuzz_tests {
    use super::*;

    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            self.0 >> 33
        }
    }

    const SEEDS: &[&str] = &[
        "fn add(a : I32, b : I32 < 100) : I32 => a + b; let x = add(1, 2); x",
        "struct P { x : I32, y : I32 } let p = P { x : 1, y : 2 }; match (p) { case P { x } => x; }",
        "let { a, b as c } = lib::util { n : 7 }; trait Show satisfies Point as { show : f };",
        "fn f[T : Show & Eq](x : *list mut T) : *x I32 => { loop { break x; } };",
        "let f = (x : I32) => { while (x < 3) x = x + 1; unsafe { *(&a + 1) } };",
    ];

    /// The parser must never panic or hang on malformed input.
    #[test]
    fn mutated_programs_never_panic() {
        let mut rng = Lcg(0xFEED);
        let alphabet: Vec<char> = "(){}[];:,.=<>!&|*+-/%\"'#abcxyzI320 \n_".chars().collect();
        for seed in SEEDS {
            let base: Vec<char> = seed.chars().collect();
            for _ in 0..300 {
                let mut s = base.clone();
                for _ in 0..(1 + rng.next() % 4) {
                    let i = (rng.next() as usize) % s.len().max(1);
                    match rng.next() % 3 {
                        0 => {
                            s.remove(i.min(s.len() - 1));
                        }
                        1 => s.insert(i, alphabet[(rng.next() as usize) % alphabet.len()]),
                        _ => {
                            let n = s.len();
                            s[i.min(n - 1)] = alphabet[(rng.next() as usize) % alphabet.len()];
                        }
                    }
                    if s.is_empty() {
                        s.push(' ');
                    }
                }
                let mut d = Vec::new();
                let _ = parse_module(0, &s, &mut d);
            }
        }
    }

    #[test]
    fn random_token_soup_never_panics() {
        let mut rng = Lcg(42);
        let words = ["fn", "let", "mut", "if", "else", "while", "loop", "match", "case", "(", ")", "{", "}", "[", "]", ";", ":", ",", "=>", "=", "I32", "x", "1", "<", ">", "&&", "*", "&", "is", "as", "then", "in", "out", "trait", "satisfies", "struct", "type"];
        for _ in 0..2000 {
            let n = 1 + rng.next() % 40;
            let src: String = (0..n).map(|_| words[(rng.next() as usize) % words.len()]).collect::<Vec<_>>().join(" ");
            let chars: Vec<char> = src.chars().collect();
            let mut d = Vec::new();
            let _ = parse_module(0, &chars, &mut d);
        }
    }
}
