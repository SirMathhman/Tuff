import type { IsToken } from "./is-token.ts";

/** A decimal integer literal. */
/** The type suffix a number literal may carry, such as the U8 in 100U8. */
export type NumSuffix = "U8" | "U16" | "U32" | "U64" | "I8" | "I16" | "I32" | "I64";

/**
 *
 */
export interface NumberToken {
  /** Discriminant for number tokens. */
  kind: "number";
  /** The integer value of the literal. */
  value: number;
  /** The type suffix, if the literal has one. */
  suffix?: NumSuffix;
  /** Zero-based index where the literal starts. */
  position: number;
}

/** An arithmetic operator. */
export interface OpToken {
  /** Discriminant for operator tokens. */
  kind: "op";
  /** The operator character. */
  op: "+" | "-" | "*" | "/";
  /** Zero-based index of the operator. */
  position: number;
}

/** A parenthesis used for grouping. */
export interface ParenToken {
  /** Discriminant for parenthesis tokens. */
  kind: "paren";
  /** The parenthesis character. */
  paren: "(" | ")";
  /** Zero-based index of the parenthesis. */
  position: number;
}

/** A brace used for grouping. */
export interface BraceToken {
  /** Discriminant for brace tokens. */
  kind: "brace";
  /** The brace character. */
  brace: "{" | "}";
  /** Zero-based index of the brace. */
  position: number;
}

/** A name that a let declaration binds or an expression refers to. */
export interface IdentifierToken {
  /** Discriminant for identifier tokens. */
  kind: "identifier";
  /** The name as written in the source. */
  name: string;
  /** Zero-based index where the name starts. */
  position: number;
}

/** The reserved word that starts a declaration. */
export interface LetToken {
  /** Discriminant for let tokens. */
  kind: "let";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The reserved word that makes a declared name assignable. */
export interface MutToken {
  /** Discriminant for mut tokens. */
  kind: "mut";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The equals sign that separates a declared name from its value. */
export interface EqualsToken {
  /** Discriminant for equals tokens. */
  kind: "equals";
  /** Zero-based index of the equals sign. */
  position: number;
}

/** The `+=` that adds a value to a let mut name. */
export interface CompoundAssignToken {
  /** Discriminant for compound assignment tokens. */
  kind: "compoundAssign";
  /** The operator the assignment applies, which is always addition. */
  op: "+";
  /** Zero-based index of the plus sign. */
  position: number;
}

/** The semicolon that ends a declaration. */
export interface SemicolonToken {
  /** Discriminant for semicolon tokens. */
  kind: "semicolon";
  /** Zero-based index of the semicolon. */
  position: number;
}

/** The ampersand that starts a reference. */
export interface AmpersandToken {
  /** Discriminant for ampersand tokens. */
  kind: "ampersand";
  /** Zero-based index of the ampersand. */
  position: number;
}

/** A boolean literal, `true` or `false`. */
export interface BoolToken {
  /** Discriminant for boolean tokens. */
  kind: "bool";
  /** The value of the literal. */
  value: boolean;
  /** Zero-based index where the literal starts. */
  position: number;
}

/** A comparison operator. */
export interface CompareToken {
  /** Discriminant for comparison tokens. */
  kind: "compare";
  /** The comparison operator. */
  op: CompareOp;
  /** Zero-based index where the operator starts. */
  position: number;
}

/** A short-circuit logical operator. */
export interface LogicToken {
  /** Discriminant for logical tokens. */
  kind: "logic";
  /** The logical operator. */
  op: "&&" | "||";
  /** Zero-based index where the operator starts. */
  position: number;
}

/** The logical negation prefix. */
export interface NotToken {
  /** Discriminant for negation tokens. */
  kind: "not";
  /** Zero-based index of the exclamation mark. */
  position: number;
}

/** The keyword that starts a conditional expression. */
export interface IfToken {
  /** Discriminant for if tokens. */
  kind: "if";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that introduces the branch a conditional takes when its condition is false. */
export interface ElseToken {
  /** Discriminant for else tokens. */
  kind: "else";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts a while loop. */
export interface WhileToken {
  /** Discriminant for while tokens. */
  kind: "while";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** A comparison operator. */
export type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=";

/** The keyword that starts a function declaration. */
export interface FnToken {
  /** Discriminant for fn tokens. */
  kind: "fn";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts a struct declaration. */
export interface StructToken {
  /** Discriminant for struct tokens. */
  kind: "struct";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The dot that reads a field of a struct. */
export interface DotToken {
  /** Discriminant for dot tokens. */
  kind: "dot";
  /** Zero-based index of the dot. */
  position: number;
}
/**
 *
 */
export interface MatchToken {
  /** Discriminant for match tokens. */
  kind: "match";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The keyword that starts one case of a match. */
export interface CaseToken {
  /** Discriminant for case tokens. */
  kind: "case";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The arrow that separates a case pattern from its body. */
export interface ArrowToken {
  /** Discriminant for arrow tokens. */
  kind: "arrow";
  /** Zero-based index of the equals sign. */
  position: number;
}
/** A square bracket, which opens or closes an array type, literal or index. */
export interface BracketToken {
  /** Discriminant for square bracket tokens. */
  kind: "bracket";
  /** The bracket character. */
  bracket: "[" | "]";
  /** Zero-based index of the bracket. */
  position: number;
}
/** The comma that separates the elements of an array literal. */
export interface CommaToken {
  /** Discriminant for comma tokens. */
  kind: "comma";
  /** Zero-based index of the comma. */
  position: number;
}
/** The colon that introduces a type annotation on a declaration. */
export interface ColonToken {
  /** Discriminant for colon tokens. */
  kind: "colon";
  /** Zero-based index of the colon. */
  position: number;
}
/** The keyword that starts an enum declaration. */
export interface EnumToken {
  /** Discriminant for enum tokens. */
  kind: "enum";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The keyword that marks a top-level let declaration as an export of its module. */
export interface OutToken {
  /** Discriminant for out tokens. */
  kind: "out";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The double colon that separates an enum name from one of its variants. */
export interface DoubleColonToken {
  /** Discriminant for double colon tokens. */
  kind: "doubleColon";
  /** Zero-based index of the first colon. */
  position: number;
}
/** A lexical token. */
export type Token =
  | NumberToken
  | OpToken
  | CompoundAssignToken
  | ParenToken
  | BraceToken
  | IdentifierToken
  | LetToken
  | MutToken
  | EqualsToken
  | SemicolonToken
  | ColonToken
  | BracketToken
  | CommaToken
  | AmpersandToken
  | BoolToken
  | CompareToken
  | LogicToken
  | NotToken
  | IfToken
  | ElseToken
  | WhileToken
  | MatchToken
  | StructToken
  | FnToken
  | DotToken
  | CaseToken
  | ArrowToken
  | EnumToken
  | OutToken
  | IsToken
  | DoubleColonToken;
