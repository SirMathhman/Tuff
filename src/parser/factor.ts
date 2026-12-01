import type {
  BinOp,
  Block,
  CompOp,
  Expression,
  StructLiteral,
} from "../ast.ts";
import type { TuffError } from "../errors.ts";
import { intWidthRange } from "../intwidth.ts";
import type { Token } from "../lexer.ts";
import type { Result } from "../result.ts";

/**
 * A cursor over the token stream.
 *
 * @purpose Tracks the parser's position so the grammar rules can share one stream.
 */
export interface Cursor {
  tokens: Token[];
  index: number;
}

/**
 * An arithmetic operator that immediately precedes an expression.
 *
 * @purpose Carried down the precedence chain so error messages can name the operator an operand was expected after.
 */
export type PrecedingOp = "+" | "-" | "*" | "/" | null;

/**
 * The shared shape of every expression rule in the precedence chain.
 *
 * @purpose Lets each level receive the tighter-level rule as a plain parameter, breaking the mutual recursion without imports.
 */
export type ExprRule = (
  cursor: Cursor,
  precedingOp: PrecedingOp,
) => Result<Expression, TuffError>;

/**
 * Reads the token at the cursor without advancing.
 *
 * @param cursor - The cursor to peek at.
 * @returns The current token; the stream always ends in EOF, so this never fails.
 * @purpose Lets a grammar rule inspect what comes next before committing to a branch.
 */
export function peek(cursor: Cursor): Token {
  const token = cursor.tokens[cursor.index];
  return token ?? { type: "EOF", position: cursor.tokens.length };
}

/**
 * Advances the cursor past the current token.
 *
 * @param cursor - The cursor to advance.
 * @purpose Moves the parser forward after a rule has consumed a token.
 */
export function advance(cursor: Cursor): void {
  cursor.index += 1;
}

/**
 * Reads the token `offset` positions ahead of the cursor without advancing.
 *
 * @param cursor - The cursor to read from.
 * @param offset - How many tokens ahead to look.
 * @returns The token at that distance; EOF when past the end of the stream.
 * @purpose Lets a rule disambiguate statement kinds by looking one token ahead.
 */
export function peekAt(cursor: Cursor, offset: number): Token {
  const token = cursor.tokens[cursor.index + offset];
  return token ?? { type: "EOF", position: cursor.tokens.length };
}

/**
 * Reads the text carried by a token.
 *
 * @param token - A token known to carry text, such as an integer literal or identifier.
 * @returns The token's text; an empty string when the token carries none.
 * @purpose Gives the grammar rules a plain string without repeating undefined checks.
 */
export function tokenValue(token: Token): string {
  return token.value ?? "";
}

/**
 * Describes a token for error messages.
 *
 * @param token - The token to describe.
 * @returns A human-readable name for the token.
 * @purpose Produces stable wording for diagnostics about unexpected tokens.
 */
export function describeToken(token: Token): string {
  switch (token.type) {
    case "INT":
      return `integer literal ${JSON.stringify(token.value)}`;
    case "IDENT":
      return `variable ${JSON.stringify(token.value)}`;
    case "LET":
      return "'let'";
    case "GLOBAL":
      return "'global'";
    case "MUT":
      return "'mut'";
    case "FN":
      return "'fn'";
    case "STRUCT":
      return "'struct'";
    case "NAMESPACE":
      return "'namespace'";
    case "OBJECT":
      return "'object'";
    case "SCOPE":
      return "'::'";
    case "IF":
      return "'if'";
    case "ELSE":
      return "'else'";
    case "WHILE":
      return "'while'";
    case "MATCH":
      return "'match'";
    case "CASE":
      return "'case'";
    case "IS":
      return "'is'";
    case "WILDCARD":
      return "'_'";
    case "ARROW":
      return "'=>'";
    case "TRUE":
      return "'true'";
    case "FALSE":
      return "'false'";
    case "PLUS":
      return "'+'";
    case "MINUS":
      return "'-'";
    case "MULTIPLY":
      return "'*'";
    case "DIVIDE":
      return "'/'";
    case "PLUS_EQ":
      return "'+='";
    case "MINUS_EQ":
      return "'-='";
    case "MULTIPLY_EQ":
      return "'*='";
    case "DIVIDE_EQ":
      return "'/='";
    case "LOGICAL_OR":
      return "'||'";
    case "LOGICAL_AND":
      return "'&&'";
    case "PIPE":
      return "'|'";
    case "NOT":
      return "'!'";
    case "LT":
      return "'<'";
    case "LTE":
      return "'<='";
    case "GT":
      return "'>'";
    case "GTE":
      return "'>='";
    case "EQEQ":
      return "'=='";
    case "NEQ":
      return "'!='";
    case "EQ":
      return "'='";
    case "COLON":
      return "':'";
    case "SEMICOLON":
      return "';'";
    case "LPAREN":
      return "'('";
    case "RPAREN":
      return "')'";
    case "LBRACE":
      return "'{'";
    case "RBRACE":
      return "'}'";
    case "LBRACKET":
      return "'['";
    case "RBRACKET":
      return "']'";
    case "COMMA":
      return "','";
    case "DOT":
      return "'.'";
    case "EOF":
      return "end of input";
  }
}

/**
 * Maps a token to its compound-assignment operator symbol, if it is one.
 *
 * @param token - The token to inspect.
 * @returns The operator symbol for `+=`, `-=`, `*=`, or `/=`, or null for any other token.
 * @purpose Lets the statement loop and the assignment rule recognize compound operators in one place.
 */
export function compoundOp(token: Token): BinOp | null {
  switch (token.type) {
    case "PLUS_EQ":
      return "+";
    case "MINUS_EQ":
      return "-";
    case "MULTIPLY_EQ":
      return "*";
    case "DIVIDE_EQ":
      return "/";
    default:
      return null;
  }
}

/**
 * Maps a token to its comparison operator symbol, if it is one.
 *
 * @param token - The token to inspect.
 * @returns The operator symbol for `<`, `<=`, `>`, `>=`, `==`, or `!=`, or null for any other token.
 * @purpose Lets the relational loop both recognize and read its operators in one place.
 */
export function comparisonOp(token: Token): CompOp | null {
  switch (token.type) {
    case "LT":
      return "<";
    case "LTE":
      return "<=";
    case "GT":
      return ">";
    case "GTE":
      return ">=";
    case "EQEQ":
      return "==";
    case "NEQ":
      return "!=";
    default:
      return null;
  }
}

/**
 * Parses a factor: an integer literal, a variable reference, a negation, a
 * grouped expression, an if-expression, a match expression, or a block.
 *
 * The rules that can appear inside a factor — the top-level expression rule
 * (`parseOr`), the if-expression rule, the match rule, and the block rule —
 * are passed in as parameters rather than imported, so this file never
 * depends on the files that depend on it.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this factor, for error messages.
 * @param parseOr - The top-level expression rule, used for grouped expressions and the right-hand side of an in-expression assignment.
 * @param parseIfExpression - The if-expression rule, invoked when a factor begins with `if`.
 * @param parseMatchExpression - The match rule, invoked when a factor begins with `match`.
 * @param parseBlock - The block rule, invoked when a factor begins with `{`; a block is an expression.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Handles the atomic units of the grammar: literals, names, and grouped sub-expressions.
 */
export function parseFactor(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parseOr: ExprRule,
  parseIfExpression: (
    cursor: Cursor,
    allowMissingElse: boolean,
  ) => Result<Expression, TuffError>,
  parseMatchExpression: (cursor: Cursor) => Result<Expression, TuffError>,
  parseBlock: (cursor: Cursor) => Result<Block, TuffError>,
): Result<Expression, TuffError> {
  const token = peek(cursor);
  if (token.type === "INT") {
    advance(cursor);
    const number = Number(tokenValue(token));
    // A suffixed literal must fit its width's range; this is checked here so
    // the validator never sees an out-of-range value.
    if (token.width !== undefined) {
      const [min, max] = intWidthRange(token.width);
      if (number < min || number > max) {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: `${number} does not fit in ${token.width}`,
            position: token.position,
            hint: `a ${token.width} holds values from ${min} to ${max}`,
          },
        };
      }
    }
    return {
      ok: true,
      value: {
        kind: "int",
        value: number,
        width: token.width,
        position: token.position,
      },
    };
  }
  if (token.type === "TRUE" || token.type === "FALSE") {
    advance(cursor);
    return {
      ok: true,
      value: {
        kind: "bool",
        value: token.type === "TRUE",
        position: token.position,
      },
    };
  }
  if (token.type === "GLOBAL") {
      // 'global' pins the scope mechanism to the top level: 'global.this.x'
      // reads the top-level 'x' even when an inner binding shadows it, and a
      // bare 'global.this' snapshots only the top-level bindings. The result
      // carries the `global` flag so later stages resolve against the root
      // environment instead of the current one.
      const identPosition = token.position;
      advance(cursor);
      const firstDot = peek(cursor);
      if (firstDot.type !== "DOT") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected '.' after 'global'",
            position: firstDot.position,
            hint: "'global' addresses the top-level scope: 'global.this.x'",
          },
        };
      }
      advance(cursor);
      const thisToken = peek(cursor);
      if (thisToken.type !== "IDENT" || tokenValue(thisToken) !== "this") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected 'this' after 'global.'",
            position: thisToken.position,
            hint: "'global' addresses the top-level scope: 'global.this.x'",
          },
        };
      }
      advance(cursor);
      const dot = peek(cursor);
      if (dot.type !== "DOT") {
        return {
          ok: true,
          value: {
            kind: "scope",
            position: identPosition,
            global: true,
          },
        };
      }
      advance(cursor);
      const fieldToken = peek(cursor);
      if (fieldToken.type !== "IDENT") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected a variable name after 'global.this.'",
            position: fieldToken.position,
            hint: "name the top-level variable to read: 'global.this.x'",
          },
        };
      }
      advance(cursor);
      return {
        ok: true,
        value: {
          kind: "var",
          name: tokenValue(fieldToken),
          position: identPosition,
          global: true,
        },
      };
    }
    if (token.type === "IDENT") {
    const identPosition = token.position;
    const name = tokenValue(token);
      if (peekAt(cursor, 1).type === "SCOPE") {
        // 'A::b::c' is a qualified reference into a namespace: the first
        // segment names the namespace, each '::' descends one level, and the
        // final segment names the member (a function, constant, or struct).
        advance(cursor);
        const path = [name];
        while (peek(cursor).type === "SCOPE") {
          advance(cursor);
          const segment = peek(cursor);
          if (segment.type !== "IDENT") {
            return {
              ok: false,
              error: {
                kind: "parse",
                message: "expected an identifier after '::'",
                position: segment.position,
                hint: "name the next segment of the qualified path",
              },
            };
          }
          advance(cursor);
          path.push(tokenValue(segment));
        }
        if (peek(cursor).type === "LBRACE") {
          // 'Foo::Point { ... }' is a struct literal of a namespaced struct:
          // the last segment names the struct itself, the rest its namespace.
          const name = path.pop()!;
          return parseStructLiteral(
            cursor,
            parseOr,
            name,
            identPosition,
            path,
          );
        }
        // 'Name::this' names the object itself (an instance of Name); it is
        // valid only inside that object's own methods, which validation checks.
        if (path.length >= 2 && path[path.length - 1] === "this") {
          const objectName = path[0]!;
          return {
            ok: true,
            value: {
              kind: "scope",
              objectName,
              position: identPosition,
            },
          };
        }
        return {
          ok: true,
          value: {
            kind: "qualified",
            path,
            position: identPosition,
          },
        };
      }
      if (
        name !== "this" &&
        peekAt(cursor, 1).type === "DOT" &&
        peekAt(cursor, 2).type === "IDENT" &&
        tokenValue(peekAt(cursor, 2)) === "this"
      ) {
        // 'NAME.this' snapshots the running frame of the named function: its
        // parameters plus any locals declared so far. It is distinct from a
        // field read because 'this' is a reserved keyword, never a field name.
        advance(cursor);
        advance(cursor);
        advance(cursor);
        return {
          ok: true,
          value: {
            kind: "scope",
            fnName: name,
            position: identPosition,
          },
        };
      }
      if (name === "this") {
      // 'this' names the current scope: 'this.x' reads the variable 'x' from
      // the enclosing environment, so it desugars to a plain variable
      // reference and reuses every existing resolution rule. A bare 'this'
      // (not followed by '.name') evaluates to a snapshot of the bindings in
      // scope, readable back by name through field access.
      advance(cursor);
      const dot = peek(cursor);
      if (dot.type !== "DOT") {
        return {
          ok: true,
          value: {
            kind: "scope",
            position: identPosition,
          },
        };
      }
      advance(cursor);
      const fieldToken = peek(cursor);
      if (fieldToken.type !== "IDENT") {
        return {
          ok: false,
          error: {
            kind: "parse",
              message: "expected a variable name after 'this.'",
            position: fieldToken.position,
              hint: "name the variable to read: 'this.x'",
          },
        };
      }
      advance(cursor);
      return {
        ok: true,
        value: {
          kind: "var",
          name: tokenValue(fieldToken),
          position: identPosition,
        },
      };
    }
    advance(cursor);
    if (peek(cursor).type === "LBRACE") {
      // A name followed by '{' is a struct literal: 'Point { x : 3, y : 4 }'.
      return parseStructLiteral(
        cursor,
        parseOr,
        name,
        identPosition,
      );
    }
    if (peek(cursor).type === "EQ") {
      // A simple assignment is an expression: 'name = value'. Compound
      // assignments ('+=' and friends) remain statement-only.
      advance(cursor);
      const value = parseOr(cursor, null);
      if (!value.ok) {
        return value;
      }
      return {
        ok: true,
        value: {
          kind: "assign",
          target: {
            kind: "var",
            name,
            position: identPosition,
          },
          value: value.value,
          position: identPosition,
        },
      };
    }
    return {
      ok: true,
      value: { kind: "var", name, position: identPosition },
    };
  }
  if (token.type === "MINUS") {
    advance(cursor);
    const operand = parseFactor(
      cursor,
      null,
      parseOr,
      parseIfExpression,
      parseMatchExpression,
      parseBlock,
    );
    if (!operand.ok) {
      return operand;
    }
    return {
      ok: true,
      value: {
        kind: "unary",
        op: "-",
        operand: operand.value,
        position: token.position,
      },
    };
  }
  if (token.type === "IF") {
    return parseIfExpression(cursor, false);
  }
  if (token.type === "MATCH") {
    return parseMatchExpression(cursor);
  }
  if (token.type === "LPAREN") {
    advance(cursor);
    const inner = parseOr(cursor, null);
    if (!inner.ok) {
      return inner;
    }
    const close = peek(cursor);
    if (close.type !== "RPAREN") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected ')'",
          position: close.position,
          hint: "add a matching closing delimiter after the grouped expression",
        },
      };
    }
    advance(cursor);
    return { ok: true, value: inner.value };
  }
  if (token.type === "LBRACE") {
    return parseBlock(cursor);
  }
  if (token.type === "LBRACKET") {
    advance(cursor);
    const elements: Expression[] = [];
    if (peek(cursor).type !== "RBRACKET") {
      for (;;) {
        const element = parseOr(cursor, null);
        if (!element.ok) {
          return element;
        }
        elements.push(element.value);
        const sep = peek(cursor);
        if (sep.type === "COMMA") {
          advance(cursor);
          continue;
        }
        break;
      }
    }
    const close = peek(cursor);
    if (close.type !== "RBRACKET") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected ']'",
          position: close.position,
          hint: "add a matching closing bracket after the last element",
        },
      };
    }
    advance(cursor);
    return {
      ok: true,
      value: {
        kind: "array_literal",
        elements,
        position: token.position,
      },
    };
  }
  const message =
    precedingOp !== null
      ? `expected an expression after '${precedingOp}'`
      : token.type === "EOF"
        ? "expected an expression"
        : `unexpected ${describeToken(token)}`;
  return {
    ok: false,
    error: {
      kind: "parse",
      message,
      position: token.position,
      hint: "an expression is an integer, a variable, a boolean, a negation, an if-expression, or a grouped expression",
    },
  };
}

/**
 * Parses a struct literal body: `'{' field (',' field)* '}'`, where each
 * field is `IDENT ':' expression`.
 *
 * @param cursor - The shared token cursor positioned on the opening `{`.
 * @param parseOr - The top-level expression rule, used for each field value.
 * @param name - The struct name the literal builds a value of.
 * @param position - The source position of the struct name.
 * @param path - The struct's namespace path, outermost first; present only for a qualified literal like `Foo::Point { ... }`.
 * @returns The parsed struct literal, or a parse diagnostic.
 * @purpose Builds the literal node; which fields exist and in what order is checked during validation against the struct definition.
 */
function parseStructLiteral(
  cursor: Cursor,
  parseOr: ExprRule,
  name: string,
  position: number,
  path?: string[],
): Result<StructLiteral, TuffError> {
  advance(cursor);
  const fields: StructLiteral["fields"] = [];
  if (peek(cursor).type !== "RBRACE") {
    for (;;) {
      const fieldName = peek(cursor);
      if (fieldName.type !== "IDENT") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected a field name",
            position: fieldName.position,
            hint: "name each field before its value: 'x : 3'",
          },
        };
      }
      advance(cursor);
      const colon = peek(cursor);
      if (colon.type !== "COLON") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected ':' after the field name",
            position: colon.position,
            hint: "separate the field name from its value with ':'",
          },
        };
      }
      advance(cursor);
      const value = parseOr(cursor, null);
      if (!value.ok) {
        return value;
      }
      fields.push({
        name: tokenValue(fieldName),
        value: value.value,
        position: fieldName.position,
      });
      const sep = peek(cursor);
      if (sep.type === "COMMA") {
        advance(cursor);
        continue;
      }
      break;
    }
  }
  const close = peek(cursor);
  if (close.type !== "RBRACE") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '}' after the last field",
        position: close.position,
        hint: "close the struct literal with '}'",
      },
    };
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "struct_literal",
      name,
      ...(path !== undefined ? { path } : {}),
      fields,
      position,
    },
  };
}
