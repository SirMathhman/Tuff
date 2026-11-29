//! AST. Types and values share one expression tree (see plan): the resolver
//! decides later whether a node denotes a type or a value.

use tuff_diag::Span;

#[derive(Clone, Debug)]
pub struct Expr {
    pub kind: ExprKind,
    pub span: Span,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Rem,
    Shl,
    Shr,
    BitAnd,
    BitXor,
    BitOr,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    And,
    Or,
}

impl BinOp {
    pub fn is_cmp(self) -> bool {
        matches!(self, BinOp::Eq | BinOp::Ne | BinOp::Lt | BinOp::Le | BinOp::Gt | BinOp::Ge)
    }
    pub fn text(self) -> &'static str {
        match self {
            BinOp::Add => "+",
            BinOp::Sub => "-",
            BinOp::Mul => "*",
            BinOp::Div => "/",
            BinOp::Rem => "%",
            BinOp::Shl => "<<",
            BinOp::Shr => ">>",
            BinOp::BitAnd => "&",
            BinOp::BitXor => "^",
            BinOp::BitOr => "|",
            BinOp::Eq => "==",
            BinOp::Ne => "!=",
            BinOp::Lt => "<",
            BinOp::Le => "<=",
            BinOp::Gt => ">",
            BinOp::Ge => ">=",
            BinOp::And => "&&",
            BinOp::Or => "||",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnOp {
    Neg,
    Not,
}

#[derive(Clone, Debug)]
pub struct LParam {
    pub name: Option<String>,
    pub ty: Option<Expr>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct Arm {
    pub pat: Pat,
    pub guard: Option<Expr>,
    pub body: Expr,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct FieldInit {
    pub name: String,
    pub value: Option<Expr>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub enum ExprKind {
    Int { val: u128, suffix: Option<String> },
    Float { val: f64, suffix: Option<String> },
    Bool(bool),
    Char(u32),
    Str(String),
    CStr(String),
    Unit,
    Path(Vec<String>),
    /// Refinement sugar: the implicit left operand in `I32 > 0 && < 10`.
    Hole,
    Unary(UnOp, Box<Expr>),
    Deref(Box<Expr>),
    PtrTy { origin: Option<String>, mutable: bool, inner: Box<Expr> },
    Ref { mutable: bool, inner: Box<Expr> },
    Binary(BinOp, Box<Expr>, Box<Expr>),
    Call(Box<Expr>, Vec<Expr>),
    Field(Box<Expr>, String),
    TupleField(Box<Expr>, u32),
    GArgs(Box<Expr>, Vec<Expr>),
    As(Box<Expr>, Box<Expr>),
    Is(Box<Expr>, Box<Expr>),
    Tuple(Vec<Expr>),
    /// `[a, b, c]`; a single element `[T]` doubles as the slice type.
    Array(Vec<Expr>),
    /// `[v; n]`; doubles as the array type `[T; n]`.
    Repeat(Box<Expr>, Box<Expr>),
    StructLit { path: Box<Expr>, fields: Vec<FieldInit> },
    Block(Block),
    If { cond: Box<Expr>, then: Box<Expr>, els: Option<Box<Expr>> },
    While { cond: Box<Expr>, body: Box<Expr> },
    Loop(Box<Expr>),
    Unsafe(Block),
    Match { scrut: Box<Expr>, arms: Vec<Arm> },
    /// Lambda in value position; function type `(A, B) => R` in type position.
    Lambda { params: Vec<LParam>, ret: Option<Box<Expr>>, body: Box<Expr> },
    Return(Option<Box<Expr>>),
    Break(Option<Box<Expr>>),
    Continue,
}

impl Expr {
    pub fn new(kind: ExprKind, span: Span) -> Expr {
        Expr { kind, span }
    }
    pub fn is_block_like(&self) -> bool {
        matches!(self.kind, ExprKind::If { .. } | ExprKind::While { .. } | ExprKind::Loop(_) | ExprKind::Unsafe(_) | ExprKind::Match { .. } | ExprKind::Block(_))
    }
}

#[derive(Clone, Debug)]
pub struct Block {
    pub stmts: Vec<Stmt>,
    pub tail: Option<Box<Expr>>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct Pat {
    pub kind: PatKind,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub enum PatKind {
    Wild,
    Lit(Expr),
    /// `x`, `Some[I32]`, `Some[I32] { value }`, `P { x, y : q }`. A bare identifier
    /// that resolves to a type is a type pattern; otherwise a binding.
    Name { path: Expr, fields: Option<Vec<(String, Option<Pat>, Span)>> },
    Tuple(Vec<Pat>),
    /// Parenthesized type, e.g. `(I32 > 0)`.
    Type(Expr),
}

#[derive(Clone, Debug, Default)]
pub struct Mods {
    pub out: bool,
    pub is_in: bool,
    pub is_extern: bool,
    pub expect: bool,
    pub actual: bool,
    pub is_unsafe: bool,
}

#[derive(Clone, Debug)]
pub struct GParam {
    pub name: String,
    pub bound: Option<Expr>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct Param {
    pub name: String,
    pub ty: Expr,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct FnDecl {
    pub mods: Mods,
    pub name: String,
    pub gparams: Vec<GParam>,
    pub params: Vec<Param>,
    pub ret: Expr,
    pub body: Option<Expr>,
    pub span: Span,
    pub name_span: Span,
}

#[derive(Clone, Debug)]
pub struct StructDecl {
    pub mods: Mods,
    pub name: String,
    pub gparams: Vec<GParam>,
    pub fields: Vec<Param>,
    pub then: Option<Expr>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct TypeDecl {
    pub mods: Mods,
    pub name: String,
    pub gparams: Vec<GParam>,
    pub ty: Expr,
    pub then: Option<Expr>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct TraitDecl {
    pub mods: Mods,
    pub name: String,
    pub gparams: Vec<GParam>,
    pub methods: Vec<FnDecl>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct SatisfiesDecl {
    pub trait_ref: Expr,
    pub ty: Expr,
    pub vtable: Option<Vec<(String, Expr)>>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct ImportItem {
    pub name: String,
    pub alias: Option<String>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct ImportDecl {
    pub items: Vec<ImportItem>,
    pub path: Vec<String>,
    pub args: Vec<(String, Expr)>,
    pub span: Span,
    pub path_span: Span,
}

#[derive(Clone, Debug)]
pub struct ExternImport {
    pub items: Vec<ImportItem>,
    pub lib: String,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub struct LetStmt {
    pub mods: Mods,
    pub mutable: bool,
    pub pat: Pat,
    pub ty: Option<Expr>,
    pub init: Option<Expr>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub enum Stmt {
    Let(LetStmt),
    Fn(FnDecl),
    Struct(StructDecl),
    TypeAlias(TypeDecl),
    Trait(TraitDecl),
    Satisfies(SatisfiesDecl),
    Import(ImportDecl),
    ExternImport(ExternImport),
    Assign { place: Expr, value: Expr, span: Span },
    Expr { expr: Expr, semi: bool },
}

#[derive(Clone, Debug)]
pub struct Module {
    pub stmts: Vec<Stmt>,
    pub tail: Option<Expr>,
}
