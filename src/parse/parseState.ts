import type { ArrayNode, Expr } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import type { Result } from "../shared/result";

// Grammar (tokens are those of tokenize.ts: integers, identifiers, keywords and symbols):
//   expr        := conjunction ('||' conjunction)*
//   conjunction := comparison ('&&' comparison)*
//   comparison  := sum (('<' | '<=' | '>' | '>=' | '==' | '!=') sum)?
//   sum         := term (('+' | '-') term)*
//   term        := factor (('*' | '/' | '%') factor)*
//   factor := '-' factor | '!' factor | '*' IDENT | '(' expr ')' | block | IDENT | IDENT index+ | INTEGER | SUFFIXED | '-' SUFFIXED | 'true' | 'false'
//           | 'if' '(' expr ')' expr 'else' expr | 'loop' loopBody | 'match' matchBody
//   matchBody := '(' expr ')' '{' ('case' pattern '=>' expr ';')* '}'
//   pattern   := INTEGER | 'true' | 'false' | '_'   ('_' matches any value)
//   block  := '{' statements '}'
//   loopBody   := '{' (binding | assignment | break | blockStatement | ifStatement)* expr? '}'
//   statements := (binding | assignment | break | blockStatement | ifStatement | whileStatement)* expr
//   whileStatement := 'while' '(' expr ')' statement   (a statement, with no value)
//   blockStatement := '{' statements '}' ';'?   (only when the body ends in ';' or a nested block statement)
//   ifStatement    := 'if' '(' expr ')' statement ('else' statement)?   (only when the then-branch is a statement)
//   break      := 'break' expr ';'
//   binding    := 'let' 'mut'? IDENT '=' (reference | arrayLiteral | expr) ';'
//   reference  := '&' 'mut'? IDENT
//   assignment := '*'? IDENT ('[' expr ']')* '=' (arrayLiteral | expr) ';'   ('*' takes no indexes)
//   arrayLiteral := '[' (element (',' element)*)? ']'   element := arrayLiteral | expr
//   program := statements
//
// This module only builds the tree in ast.ts. It reports syntax errors and the checks that need no values:
// where 'break' may stand and what it carries, a name bound twice in one block, and literal range.
// Kinds, bindings, array shapes and the other value checks are made by evaluate.ts.

// Factor nesting beyond this is reported as an error instead of exhausting the call stack.
export const MAX_DEPTH = 256;

// Explicit parser state. The grammar rules are mutually recursive and all live in this module.
export type Parser = {
  readonly tokens: readonly string[];
  readonly brackets: BracketPairs;
  position: number;
  depth: number;
  // The names bound so far in the block being parsed, so a second binding of one name in a block is an error.
  declared: Set<string>;
  // The kind of the innermost loop being parsed, or undefined outside every loop.
  loop: "loop" | "while" | undefined;
  // Entry points into the expression rules, which live in parse.ts. Statement rules reach expressions through
  // these, so parseStatements.ts never imports parse.ts and the two modules have no import cycle.
  readonly rules: {
    readonly expr: (p: Parser) => Result<Expr, ProjectError>;
    readonly arrayLiteral: (p: Parser) => Result<ArrayNode, ProjectError>;
  };
};

export const peek = (p: Parser): string | undefined => p.tokens[p.position];

export const advance = (p: Parser): string | undefined => p.tokens[p.position++];

// Where each bracket opens and closes, computed once per parse so lookahead never rescans the source.
// A bracket with no partner is absent from the maps.
export type BracketPairs = {
  readonly braceClose: ReadonlyMap<number, number>;
  readonly braceOpen: ReadonlyMap<number, number>;
  readonly parenClose: ReadonlyMap<number, number>;
  readonly squareClose: ReadonlyMap<number, number>;
};

// Where each bracket opens and closes, computed once per parse so lookahead never rescans the source.
// A bracket with no partner is absent from the maps.

export function pairBrackets(tokens: readonly string[]): BracketPairs {
  const braceClose = new Map<number, number>();
  const braceOpen = new Map<number, number>();
  const parenClose = new Map<number, number>();
  const squareClose = new Map<number, number>();
  const braces: number[] = [];
  const parens: number[] = [];
  const squares: number[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "{") braces.push(index);
    if (token === "}") {
      const open = braces.pop();
      if (open !== undefined) {
        braceClose.set(open, index);
        braceOpen.set(index, open);
      }
    }
    if (token === "(") parens.push(index);
    if (token === ")") {
      const open = parens.pop();
      if (open !== undefined) parenClose.set(open, index);
    }
    if (token === "[") squares.push(index);
    if (token === "]") {
      const open = squares.pop();
      if (open !== undefined) squareClose.set(open, index);
    }
  }
  return { braceClose, braceOpen, parenClose, squareClose };
}
