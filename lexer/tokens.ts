export * from "./tokens/literals.ts";
export * from "./tokens/operators.ts";
export * from "./tokens/keywords.ts";
export * from "./tokens/punctuation.ts";
import type { NumberToken, BoolToken, IdentifierToken } from "./tokens/literals.ts";
import type { OpToken, CompareToken, CompoundAssignToken, LogicToken, NotToken, AmpersandToken, EqualsToken, DotToken, ArrowToken, DoubleColonToken } from "./tokens/operators.ts";
import type { LetToken, MutToken, IfToken, ElseToken, WhileToken, MatchToken, CaseToken, StructToken, FnToken, EnumToken, OutToken, IsToken, TypeToken, ThisToken } from "./tokens/keywords.ts";
import type { ParenToken, BraceToken, SemicolonToken, BracketToken, CommaToken, ColonToken } from "./tokens/punctuation.ts";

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
  | TypeToken
  | ThisToken
  | DoubleColonToken;
