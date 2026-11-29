//! Typed IR produced by the checker and consumed by code generation.

use crate::ty::Ty;
use tuff_diag::Span;
use tuff_solver::{Formula, Lin};
use tuff_syntax::ast::{BinOp, UnOp};

pub type LocalId = u32;

/// What a borrow points into (for the borrow checker).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Root {
    Local(LocalId),
    Global(usize),
}

#[derive(Clone, Debug)]
pub struct TExpr {
    pub kind: TKind,
    pub ty: Ty,
    pub span: Span,
    /// Checker-only: the value as a linear term (scalars).
    pub term: Option<Lin>,
    /// Checker-only: the value as a formula (Booleans).
    pub form: Option<Formula>,
    /// Checker-only: loans this value holds (borrow-typed values).
    pub borrows: Vec<(Root, bool, Vec<usize>)>,
}

impl TExpr {
    pub fn new(kind: TKind, ty: Ty, span: Span) -> TExpr {
        TExpr { kind, ty, span, term: None, form: None, borrows: Vec::new() }
    }
    pub fn unit(span: Span) -> TExpr {
        TExpr::new(TKind::Unit, Ty::Void, span)
    }
    pub fn err(span: Span) -> TExpr {
        TExpr::new(TKind::Unit, Ty::Err, span)
    }
}

#[derive(Clone, Debug)]
pub enum UnionTest {
    /// Tag equals the member at this canonical index (or niche test).
    Member(usize),
    /// Runtime evaluation of a refinement predicate on the value.
    Pred(Box<TExpr>),
}

#[derive(Clone, Debug)]
pub enum TKind {
    Int(i128),
    Float(f64),
    Bool(bool),
    Char(u32),
    Str(String),
    CStr(String),
    Unit,
    Local(LocalId),
    Global(usize),
    FnRef(usize),
    Unary(UnOp, Box<TExpr>),
    Bin(BinOp, Box<TExpr>, Box<TExpr>),
    And(Box<TExpr>, Box<TExpr>),
    Or(Box<TExpr>, Box<TExpr>),
    Call { callee: usize, args: Vec<TExpr> },
    CallPtr { f: Box<TExpr>, args: Vec<TExpr> },
    CallDyn { obj: Box<TExpr>, method: usize, args: Vec<TExpr> },
    Field(Box<TExpr>, usize),
    Ref { mutable: bool, place: Box<TExpr> },
    Deref(Box<TExpr>),
    PtrAdd(Box<TExpr>, Box<TExpr>),
    /// Convert to `self.ty` (numeric casts, array-to-slice, ptr-to-dyn...).
    Cast(Box<TExpr>),
    Struct(Vec<TExpr>),
    Tuple(Vec<TExpr>),
    Array(Vec<TExpr>),
    Repeat(Box<TExpr>, u128),
    MkUnion { variant: usize, value: Box<TExpr> },
    UnionIs { value: Box<TExpr>, test: UnionTest },
    UnionGet { value: Box<TExpr>, variant: usize },
    Block(Vec<TStmt>, Option<Box<TExpr>>),
    If(Box<TExpr>, Box<TExpr>, Option<Box<TExpr>>),
    While(Box<TExpr>, Box<TExpr>),
    Loop(Box<TExpr>),
    Break(Option<Box<TExpr>>),
    Continue,
    Return(Option<Box<TExpr>>),
    /// Wrap into / unwrap from a nominal `then` wrapper (same representation).
    Wrap(Box<TExpr>),
    Closure { id: usize, captures: Vec<TExpr> },
    /// Build a trait object from a pointer.
    MkDyn { ptr: Box<TExpr>, vtable: usize },
    /// `alloc[T](n)`: a zero-initialized slice of `n` elements that lives for the whole program.
    Alloc { elem: Ty, n: Box<TExpr> },
}

#[derive(Clone, Debug)]
pub enum TStmt {
    Let { local: LocalId, ty: Ty, init: Option<TExpr> },
    Assign { place: TExpr, value: TExpr },
    Expr(TExpr),
}

#[derive(Clone, Debug)]
pub struct TLocal {
    pub id: LocalId,
    pub name: String,
    pub ty: Ty,
}

#[derive(Clone, Debug)]
pub enum TAdtKind {
    Struct { fields: Vec<(String, Ty)>, extern_c: bool },
    /// Nominal wrapper (`then`): same representation as the inner type.
    Wrapper(Ty),
}

#[derive(Clone, Debug)]
pub struct TAdt {
    pub name: String,
    pub kind: TAdtKind,
}

#[derive(Clone, Debug)]
pub struct TFn {
    pub name: String,
    pub params: Vec<TLocal>,
    pub ret: Ty,
    pub body: Option<TExpr>,
    /// For extern functions: the C symbol.
    pub extern_sym: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TGlobal {
    pub name: String,
    pub ty: Ty,
    pub mutable: bool,
}

#[derive(Clone, Debug)]
pub struct TClosure {
    pub name: String,
    pub captures: Vec<TLocal>,
    pub params: Vec<TLocal>,
    pub ret: Ty,
    pub body: Option<TExpr>,
}

#[derive(Clone, Debug)]
pub struct TVtable {
    pub trait_name: String,
    /// One function index per trait method, in declaration order.
    pub methods: Vec<usize>,
    pub self_ty: Ty,
}

#[derive(Clone, Debug, Default)]
pub struct TProgram {
    pub adts: Vec<TAdt>,
    pub fns: Vec<TFn>,
    pub globals: Vec<TGlobal>,
    pub closures: Vec<TClosure>,
    pub vtables: Vec<TVtable>,
    /// Top-level statements of every module instance, in execution order.
    pub init: Vec<TStmt>,
    pub exit: Option<TExpr>,
    /// Dyn-trait method signatures: (trait index) -> methods (name, params excluding self, ret).
    pub dyn_traits: Vec<Vec<(String, Vec<Ty>, Ty)>>,
}
