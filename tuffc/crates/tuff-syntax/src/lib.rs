//! Lexer, AST, and parser for Tuff.

pub mod ast;
pub mod lexer;
pub mod parser;

pub use parser::parse_module;
