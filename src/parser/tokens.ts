import type { NumericTypeName } from "../type-names.ts";

/** The set of operator characters recognized by the lexer. */
export type OperatorToken =
  "+" | "-" | "*" | "/" | "%" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||" | "!" | "|";

/** A token representing a numeric literal. */
export interface NumberToken {
  /** The discriminant tag for this token type. */
  kind: "number";
  /** The numeric value. */
  value: number;
  /** The suffixed numeric type name written directly after the digits, if any. */
  suffix?: NumericTypeName;
  /** Whether the literal was written in float form: with a fractional part, or with a float-width suffix. */
  isFloat?: boolean;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing an operator. */
export interface OperatorTokenInterface {
  /** The discriminant tag for this token type. */
  kind: "operator";
  /** The operator character. */
  operator: OperatorToken;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a left parenthesis. */
export interface LeftParenToken {
  /** The discriminant tag for this token type. */
  kind: "leftParen";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a right parenthesis. */
export interface RightParenToken {
  /** The discriminant tag for this token type. */
  kind: "rightParen";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a left brace. */
export interface LeftBraceToken {
  /** The discriminant tag for this token type. */
  kind: "leftBrace";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a right brace. */
export interface RightBraceToken {
  /** The discriminant tag for this token type. */
  kind: "rightBrace";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'let' keyword. */
export interface LetKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "let";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'mut' keyword. */
export interface MutKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "mut";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'if' keyword. */
export interface IfKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "if";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'else' keyword. */
export interface ElseKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "else";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'while' keyword. */
export interface WhileKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "while";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'for' keyword. */
export interface ForKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "for";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'in' keyword. */
export interface InKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "in";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'break' keyword. */
export interface BreakKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "break";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'continue' keyword. */
export interface ContinueKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "continue";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'match' keyword. */
export interface MatchKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "match";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'case' keyword. */
export interface CaseKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "case";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'is' keyword. */
export interface IsKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "is";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '=>' arm separator. */
export interface ArrowToken {
  /** The discriminant tag for this token type. */
  kind: "arrow";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '_' wildcard pattern. */
export interface WildcardToken {
  /** The discriminant tag for this token type. */
  kind: "wildcard";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a boolean literal. */
export interface BooleanToken {
  /** The discriminant tag for this token type. */
  kind: "boolean";
  /** The boolean value. */
  value: boolean;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a character literal, such as 'a' or '\n'. */
export interface CharToken {
  /** The discriminant tag for this token type. */
  kind: "char";
  /** The Unicode code point of the written character. */
  value: number;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a string literal, such as "hello". */
export interface StringToken {
  /** The discriminant tag for this token type. */
  kind: "string";
  /** The decoded text of the written string. */
  value: string;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing an identifier. */
export interface IdentifierToken {
  /** The discriminant tag for this token type. */
  kind: "identifier";
  /** The identifier name. */
  name: string;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '=' assignment operator. */
export interface AssignToken {
  /** The discriminant tag for this token type. */
  kind: "assign";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a compound assignment operator (+=, -=, *=, /=, %=). */
export interface CompoundAssignToken {
  /** The discriminant tag for this token type. */
  kind: "compoundAssign";
  /** The compound assignment operator. */
  operator: "+" | "-" | "*" | "/" | "%";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the ';' statement separator. */
export interface SemicolonToken {
  /** The discriminant tag for this token type. */
  kind: "semicolon";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '&' reference operator. */
export interface AmpersandToken {
  /** The discriminant tag for this token type. */
  kind: "ampersand";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the ':' annotation separator. */
export interface ColonToken {
  /** The discriminant tag for this token type. */
  kind: "colon";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the ',' argument separator. */
export interface CommaToken {
  /** The discriminant tag for this token type. */
  kind: "comma";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'fn' keyword. */
export interface FnKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "fn";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a '[' array or index opener. */
export interface LeftBracketToken {
  /** The discriminant tag for this token type. */
  kind: "leftBracket";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a ']' array or index closer. */
export interface RightBracketToken {
  /** The discriminant tag for this token type. */
  kind: "rightBracket";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'struct' keyword. */
export interface StructKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "struct";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'type' keyword. */
export interface TypeKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "type";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '.' field separator. */
export interface DotToken {
  /** The discriminant tag for this token type. */
  kind: "dot";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token produced by the lexer. */
export type Token =
  | NumberToken
  | OperatorTokenInterface
  | LeftParenToken
  | RightParenToken
  | LeftBraceToken
  | RightBraceToken
  | LetKeywordToken
  | MutKeywordToken
  | IfKeywordToken
  | ElseKeywordToken
  | WhileKeywordToken
  | ForKeywordToken
  | InKeywordToken
  | BreakKeywordToken
  | ContinueKeywordToken
  | MatchKeywordToken
  | CaseKeywordToken
  | IsKeywordToken
  | ArrowToken
  | WildcardToken
  | BooleanToken
  | CharToken
  | StringToken
  | IdentifierToken
  | AssignToken
  | CompoundAssignToken
  | SemicolonToken
  | AmpersandToken
  | ColonToken
  | CommaToken
  | FnKeywordToken
  | StructKeywordToken
  | TypeKeywordToken
  | DotToken
  | LeftBracketToken
  | RightBracketToken;
