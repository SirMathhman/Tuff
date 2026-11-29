//! Ownership: moves, borrows (non-lexical, via last-use positions), loans, escapes.

use crate::checker::*;
use crate::expr::Access;
use crate::tir::*;
use crate::ty::*;
use tuff_diag::{Diagnostic, Span};

impl<'l> Checker<'l> {
    pub fn last_use_of(&self, id: LocalId) -> u32 {
        let Some(li) = self.fx.locals.get(&id) else { return 0 };
        self.modules[self.fx.module].uses.get(&li.binder.file).and_then(|u| u.last_use.get(&li.binder.start)).copied().unwrap_or(0)
    }

    fn loan_live(&self, l: &Loan, pos: u32) -> bool {
        match l.holder {
            None => true,
            Some(h) => self.last_use_of(h) > pos,
        }
    }

    pub fn place_path(&self, te: &TExpr) -> Vec<usize> {
        match &te.kind {
            TKind::Field(b, i) => {
                let mut p = self.place_path(b);
                p.push(*i);
                p
            }
            TKind::UnionGet { value: b, .. } | TKind::Wrap(b) => self.place_path(b),
            _ => Vec::new(),
        }
    }

    pub fn check_access(&mut self, root: Root, access: Access, span: Span) {
        self.check_access_path(root, Vec::new(), access, span)
    }

    /// Check an access to a part of `root` against live loans (spec BOR-2, BOR-3).
    pub fn check_access_path(&mut self, root: Root, path: Vec<usize>, access: Access, span: Span) {
        if self.fx.unsafe_depth > 0 || self.fx.sig_mode || self.fx.no_obligations {
            return;
        }
        let pos = span.start;
        let mut found: Option<Loan> = None;
        for l in self.fx.env.loans.iter().chain(self.fx.temp_loans.iter()) {
            if l.root != Some(root) || !self.loan_live(l, pos) {
                continue;
            }
            // borrows of unrelated fields do not conflict
            let n = l.path.len().min(path.len());
            if l.path[..n] != path[..n] {
                continue;
            }
            let conflicts = match access {
                Access::Read | Access::SharedBorrow => l.mutable,
                Access::Write | Access::MutBorrow | Access::Move => true,
            };
            if conflicts {
                found = Some(l.clone());
                break;
            }
        }
        if let Some(l) = found {
            let (verb, place) = (
                match access {
                    Access::Read => "read",
                    Access::Write => "assign to",
                    Access::MutBorrow => "mutably borrow",
                    Access::SharedBorrow => "borrow",
                    Access::Move => "move",
                },
                self.root_name(root),
            );
            let kind = if l.mutable { "mutable" } else { "shared" };
            let borrow_site = self.site(l.span);
            let use_site = self.site(span);
            let d = Diagnostic::new("O0003", span)
                .arg("access", verb)
                .arg("place", place)
                .arg("kind", kind)
                .arg("borrowSite", borrow_site)
                .arg("useSite", use_site)
                .note("the borrow is created here", l.span)
                .build();
            self.report(d);
        }
    }

    pub fn root_name(&self, r: Root) -> String {
        match r {
            Root::Local(id) => self.fx.locals.get(&id).map(|l| l.name.clone()).unwrap_or_default(),
            Root::Global(g) => self.globals.get(g).map(|g| g.name.clone()).unwrap_or_default(),
        }
    }

    pub fn global_index(&self, tglobal: usize) -> Option<usize> {
        self.globals.iter().position(|g| g.tglobal == tglobal)
    }

    /// The local or global a place expression lives in, if it is reached without a deref.
    pub fn place_root(&self, te: &TExpr) -> Option<Root> {
        match &te.kind {
            TKind::Local(id) => Some(Root::Local(*id)),
            TKind::Global(g) => self.global_index(*g).map(Root::Global),
            TKind::Field(b, _) | TKind::UnionGet { value: b, .. } | TKind::Wrap(b) => self.place_root(b),
            _ => None,
        }
    }

    pub fn root_local(&self, te: &TExpr) -> Option<LocalId> {
        match self.place_root(te) {
            Some(Root::Local(id)) => Some(id),
            _ => None,
        }
    }

    /// Loans a borrow of this place holds: its root, or what the pointer it goes through holds.
    pub fn place_borrows(&self, te: &TExpr, mutable: bool) -> Vec<(Root, bool, Vec<usize>)> {
        if let Some(r) = self.place_root(te) {
            return vec![(r, mutable, self.place_path(te))];
        }
        match &te.kind {
            TKind::Field(b, _) | TKind::UnionGet { value: b, .. } | TKind::Wrap(b) => self.place_borrows(b, mutable),
            TKind::Deref(b) => match &b.kind {
                TKind::Local(id) => self.fx.env.loans.iter().filter(|l| l.holder == Some(*id)).filter_map(|l| l.root.map(|r| (r, l.mutable && mutable, l.path.clone()))).collect(),
                _ => b.borrows.clone(),
            },
            _ => Vec::new(),
        }
    }

    pub fn record_loans(&mut self, holder: LocalId, te: &TExpr) {
        if self.fx.sig_mode {
            return;
        }
        let mut loans: Vec<Loan> = Vec::new();
        for (root, mutable, path) in &te.borrows {
            loans.push(Loan { holder: Some(holder), root: Some(*root), mutable: *mutable, span: te.span, path: path.clone() });
        }
        // copying a borrow-holding local copies its loans
        if let TKind::Local(src) = &te.kind {
            for l in self.fx.env.loans.iter().filter(|l| l.holder == Some(*src)) {
                loans.push(Loan { holder: Some(holder), ..l.clone() });
            }
        }
        self.fx.env.loans.extend(loans);
    }

    /// Mark a place as moved when its (non-Copy) value is used by value.
    pub fn consume(&mut self, te: &TExpr) {
        if self.fx.sig_mode || self.fx.no_obligations || te.ty.is_err() {
            return;
        }
        if !self.is_place_expr(te) {
            return;
        }
        let ty = te.ty.clone();
        if self.is_copy(&ty) {
            return;
        }
        if self.fx.unsafe_depth > 0 {
            return;
        }
        match self.place_root(te) {
            Some(Root::Local(id)) => {
                let path = self.place_path(te);
                self.check_access_path(Root::Local(id), path, Access::Move, te.span);
                self.fx.env.moved.insert(id, te.span);
            }
            Some(Root::Global(g)) => {
                let name = self.globals[g].name.clone();
                self.err("O0006", te.span, &[("place", name), ("why", "a global cannot be moved out of".into())]);
            }
            None => {
                if matches!(te.kind, TKind::Deref(_) | TKind::Field(..)) {
                    let place = self.snippet(te.span);
                    self.err("O0006", te.span, &[("place", place), ("why", "it is behind a borrow".into())]);
                }
            }
        }
    }

    /// Passing a `*mut` place as an argument reborrows it instead of moving it (spec FN-4).
    pub fn consume_arg(&mut self, te: &TExpr) {
        let mut cur = te;
        loop {
            match &cur.kind {
                TKind::Cast(inner) | TKind::Wrap(inner) => cur = inner,
                _ => break,
            }
        }
        if matches!(cur.ty.base(), Ty::Ptr { mutable: true, .. }) && self.is_place_expr(cur) {
            return;
        }
        self.consume(te);
    }

    pub fn is_place_expr(&self, te: &TExpr) -> bool {
        match &te.kind {
            TKind::Local(_) | TKind::Global(_) | TKind::Deref(_) => true,
            TKind::Field(b, _) | TKind::UnionGet { value: b, .. } | TKind::Wrap(b) => self.is_place_expr(b),
            _ => false,
        }
    }

    /// Writes through a place must be allowed by mutability.
    pub fn check_assignable(&mut self, pe: &TExpr, span: Span) {
        match &pe.kind {
            TKind::Local(id) => {
                let li = self.local_info(*id);
                if !li.mutable && self.fx.env.inited.contains(id) {
                    self.err("O0005", span, &[("place", li.name), ("why", "an immutable binding".into())]);
                }
            }
            TKind::Global(g) => {
                if let Some(gi) = self.global_index(*g) {
                    if !self.globals[gi].mutable {
                        let n = self.globals[gi].name.clone();
                        self.err("O0005", span, &[("place", n), ("why", "an immutable global".into())]);
                    }
                }
            }
            TKind::Field(b, _) | TKind::UnionGet { value: b, .. } | TKind::Wrap(b) => self.check_assignable(b, span),
            TKind::Deref(b) => match b.ty.base() {
                Ty::Ptr { mutable: true, .. } => {}
                Ty::Adt(..) => {}
                _ => {
                    let place = self.snippet(span);
                    self.err("O0005", span, &[("place", place), ("why", "behind a shared borrow".into())]);
                }
            },
            _ => {
                let place = self.snippet(span);
                self.err("O0005", span, &[("place", place), ("why", "not a place".into())]);
            }
        }
    }

    /// A returned borrow must not point into a local of this function (spec BOR-5).
    pub fn check_escapes(&mut self, te: &TExpr, span: Span) {
        if self.fx.sig_mode || self.fx.unsafe_depth > 0 {
            return;
        }
        for (root, _, _) in &te.borrows {
            if let Root::Local(id) = root {
                let name = self.local_info(*id).name;
                self.err("O0004", span, &[("origin", name), ("event", "goes out of scope when the function returns".into())]);
            }
        }
        if let TKind::Local(id) = &te.kind {
            let loans: Vec<Loan> = self.fx.env.loans.iter().filter(|l| l.holder == Some(*id)).cloned().collect();
            for l in loans {
                if let Some(Root::Local(r)) = l.root {
                    let name = self.local_info(r).name;
                    self.err("O0004", span, &[("origin", name), ("event", "goes out of scope when the function returns".into())]);
                }
            }
        }
    }
}
