//! Semantic types.

use std::rc::Rc;
use tuff_solver::{Formula, Lin};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum IntTy {
    I8,
    I16,
    I32,
    I64,
    ISize,
    U8,
    U16,
    U32,
    U64,
    USize,
}

impl IntTy {
    pub fn name(self) -> &'static str {
        match self {
            IntTy::I8 => "I8",
            IntTy::I16 => "I16",
            IntTy::I32 => "I32",
            IntTy::I64 => "I64",
            IntTy::ISize => "ISize",
            IntTy::U8 => "U8",
            IntTy::U16 => "U16",
            IntTy::U32 => "U32",
            IntTy::U64 => "U64",
            IntTy::USize => "USize",
        }
    }
    pub fn from_name(s: &str) -> Option<IntTy> {
        Some(match s {
            "I8" => IntTy::I8,
            "I16" => IntTy::I16,
            "I32" => IntTy::I32,
            "I64" => IntTy::I64,
            "ISize" => IntTy::ISize,
            "U8" => IntTy::U8,
            "U16" => IntTy::U16,
            "U32" => IntTy::U32,
            "U64" => IntTy::U64,
            "USize" => IntTy::USize,
            _ => return None,
        })
    }
    /// ISize/USize are 64 bits (64-bit targets only for now; see DEVIATIONS.md).
    pub fn bits(self) -> u32 {
        match self {
            IntTy::I8 | IntTy::U8 => 8,
            IntTy::I16 | IntTy::U16 => 16,
            IntTy::I32 | IntTy::U32 => 32,
            _ => 64,
        }
    }
    pub fn signed(self) -> bool {
        matches!(self, IntTy::I8 | IntTy::I16 | IntTy::I32 | IntTy::I64 | IntTy::ISize)
    }
    pub fn min(self) -> i128 {
        if self.signed() {
            -(1i128 << (self.bits() - 1))
        } else {
            0
        }
    }
    pub fn max(self) -> i128 {
        if self.signed() {
            (1i128 << (self.bits() - 1)) - 1
        } else {
            (1i128 << self.bits()) - 1
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Len {
    Const(u128),
    /// A runtime length expressed over solver variables.
    Term(Lin),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Origin {
    Inferred,
    Global,
    Named(String),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Ty {
    /// Error recovery type: compatible with everything, never reported again.
    Err,
    Int(IntTy),
    F32,
    F64,
    Bool,
    Char,
    Void,
    Never,
    TypeT,
    OriginT,
    Str,
    CStr,
    /// Struct or nominal (`then`) wrapper, by definition index and type arguments.
    Adt(usize, Vec<Ty>),
    Tuple(Vec<Ty>),
    Array(Box<Ty>, Len),
    Slice(Box<Ty>),
    Ptr { mutable: bool, origin: Origin, inner: Box<Ty> },
    FnPtr(Vec<Ty>, Box<Ty>),
    /// Unsized callable `(A) => R`; used behind pointers and as bounds.
    Callable(Vec<Ty>, Box<Ty>),
    Closure(usize),
    Dyn(usize, Vec<Ty>),
    Union(Vec<Ty>),
    /// Base type refined by a predicate over the refined value (`Key::Value`).
    Refined(Box<Ty>, Rc<Formula>),
    /// Inference variable (call-site generic inference only).
    Infer(u32),
    /// A generic type parameter, during signature inference.
    Generic(String),
    /// A type used as a value (kind `Type`).
    TypeVal(Box<Ty>),
}

impl Ty {
    pub fn i32() -> Ty {
        Ty::Int(IntTy::I32)
    }
    pub fn usize() -> Ty {
        Ty::Int(IntTy::USize)
    }
    pub fn ptr(mutable: bool, inner: Ty) -> Ty {
        Ty::Ptr { mutable, origin: Origin::Inferred, inner: Box::new(inner) }
    }
    /// Strip refinements.
    pub fn base(&self) -> &Ty {
        match self {
            Ty::Refined(b, _) => b.base(),
            t => t,
        }
    }
    pub fn int(&self) -> Option<IntTy> {
        match self.base() {
            Ty::Int(i) => Some(*i),
            _ => None,
        }
    }
    pub fn is_err(&self) -> bool {
        matches!(self, Ty::Err)
    }
    pub fn is_never(&self) -> bool {
        matches!(self.base(), Ty::Never)
    }
    pub fn is_scalar(&self) -> bool {
        matches!(self.base(), Ty::Int(_) | Ty::Bool | Ty::Char)
    }
    pub fn is_float(&self) -> bool {
        matches!(self.base(), Ty::F32 | Ty::F64)
    }
    /// Inclusive value range of a scalar type.
    pub fn range(&self) -> Option<(i128, i128)> {
        match self.base() {
            Ty::Int(i) => Some((i.min(), i.max())),
            Ty::Bool => Some((0, 1)),
            Ty::Char => Some((0, 0x10FFFF)),
            _ => None,
        }
    }
    pub fn is_unsized(&self) -> bool {
        matches!(self.base(), Ty::Str | Ty::CStr | Ty::Slice(_) | Ty::Callable(..) | Ty::Dyn(..))
    }
    pub fn has_infer(&self) -> bool {
        match self {
            Ty::Infer(_) | Ty::Generic(_) => true,
            Ty::Adt(_, a) | Ty::Tuple(a) | Ty::Union(a) | Ty::Dyn(_, a) => a.iter().any(|t| t.has_infer()),
            Ty::Array(t, _) | Ty::Slice(t) | Ty::Refined(t, _) | Ty::TypeVal(t) => t.has_infer(),
            Ty::Ptr { inner, .. } => inner.has_infer(),
            Ty::FnPtr(a, r) | Ty::Callable(a, r) => a.iter().any(|t| t.has_infer()) || r.has_infer(),
            _ => false,
        }
    }
}
