//! Dependent types: type-level function evaluation and totality.

use crate::checker::*;
use crate::ty::*;
use tuff_syntax::ast::*;

/// Totality of a function used in a type (spec TOT-1). Filled in by the dependent-types milestone.
pub fn total(_ck: &mut Checker, _fid: usize) -> bool {
    true
}

impl<'l> Checker<'l> {
    pub fn eval_ty_call_impl(&mut self, e: &Expr) -> Ty {
        self.err("T0017", e.span, &[("expr", self.snippet(e.span)), ("detail", "type-level function calls are not supported yet".into())]);
        Ty::Err
    }
}
