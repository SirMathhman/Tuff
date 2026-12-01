import type { Expression, TypeNameRef } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import {
  advance,
  comparisonOp,
  peek,
  tokenValue,
  type Cursor,
  type ExprRule,
  type PrecedingOp,
} from "./factor.ts";

/**
 * Parses a logical-or expression: `and ('||' and)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @param parseAnd - The tighter-level rule, used for each operand.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines logical-and expressions with `||` at the lowest precedence level.
 */
export function parseOr(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parseAnd: ExprRule,
): Result<Expression, TuffError> {
  let left = parseAnd(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "LOGICAL_OR") {
    const opToken = peek(cursor);
    advance(cursor);
    const right = parseAnd(cursor, null);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "logical_or",
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a logical-and expression: `relational ('&&' relational)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @param parseRelational - The tighter-level rule, used for each operand.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines relational expressions with `&&` between `||` and comparisons.
 */
export function parseAnd(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parseRelational: ExprRule,
): Result<Expression, TuffError> {
  let left = parseRelational(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "LOGICAL_AND") {
    const opToken = peek(cursor);
    advance(cursor);
    const right = parseRelational(cursor, null);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "logical_and",
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a relational expression: `not (('<' | '<=' | '>' | '>=' | '==' | '!=') not | 'is' ('Int' | 'Bool'))*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @param parseNot - The tighter-level rule, used for each operand.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines negated expressions with comparison operators and the `is` type check between arithmetic and logical operators.
 */
export function parseRelational(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parseNot: ExprRule,
): Result<Expression, TuffError> {
  let left = parseNot(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (true) {
    const opToken = peek(cursor);
    if (opToken.type === "IS") {
      advance(cursor);
      // A type list names primitives or user-defined structs; whether a name
      // resolves is checked during validation against the struct table.
      const typeNames: TypeNameRef[] = [];
      for (;;) {
        const nameToken = peek(cursor);
        if (nameToken.type !== "IDENT") {
          return {
            ok: false,
            error: {
              kind: "parse",
              message: "expected a type name after 'is'",
              position: nameToken.position,
              hint: "name the types being checked: 'Int' and/or 'Bool', separated by '|'",
            },
          };
        }
        typeNames.push({
          name: tokenValue(nameToken),
          position: nameToken.position,
        });
        advance(cursor);
        if (peek(cursor).type !== "PIPE") {
          break;
        }
        advance(cursor);
      }
      left = {
        ok: true,
        value: {
          kind: "type_check",
          operand: left.value,
          typeNames,
          position: opToken.position,
          resolved: false,
        },
      };
      continue;
    }
    const op = comparisonOp(opToken);
    if (op === null) {
      break;
    }
    advance(cursor);
    const right = parseNot(cursor, null);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "comparison",
        op,
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a negated expression: `'!' not | additive`.
 *
 * Declared as a function declaration so it can recurse on itself for chained
 * `!` prefixes; the additive rule is passed in as a parameter.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @param parseAdditive - The tighter-level rule, used when no `!` prefix is present.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Applies `!` between comparisons and arithmetic so it binds tighter than comparisons but looser than `+` and `*`.
 */
export function parseNot(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parseAdditive: ExprRule,
): Result<Expression, TuffError> {
  if (peek(cursor).type === "NOT") {
    const opToken = peek(cursor);
    advance(cursor);
    const operand = parseNot(cursor, null, parseAdditive);
    if (!operand.ok) {
      return operand;
    }
    return {
      ok: true,
      value: {
        kind: "unary",
        op: "!",
        operand: operand.value,
        position: opToken.position,
      },
    };
  }
  return parseAdditive(cursor, precedingOp);
}

/**
 * Parses an additive expression: `term (('+' | '-') term)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @param parseTerm - The tighter-level rule, used for each operand.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines multiplicative terms with `+` and `-`.
 */
export function parseAdditive(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parseTerm: ExprRule,
): Result<Expression, TuffError> {
  let left = parseTerm(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "PLUS" || peek(cursor).type === "MINUS") {
    const opToken = peek(cursor);
    const op = opToken.type === "PLUS" ? "+" : "-";
    advance(cursor);
    const right = parseTerm(cursor, op);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "binop",
        op,
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a postfix expression: `factor ('.' IDENT | '[' expression ']' | '(' [expression (',' expression)*] ')')*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @param parseFactor - The atomic rule, used for the base expression.
 * @param parseExpression - The top-level expression rule, used for each index expression and call argument.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Applies field access (`pt.x`), array indexing (`target[index]`), and function calls (`name(args)`, `f().g()`) as the tightest-binding operations, so `a[0] * 2` reads as `(a[0]) * 2`; a call may apply to any postfix result, not just a bare name.
 */
export function parsePostfix(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parseFactor: ExprRule,
  parseExpression: ExprRule,
): Result<Expression, TuffError> {
  let left = parseFactor(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  for (;;) {
    if (peek(cursor).type === "LPAREN") {
      const open = peek(cursor);
      advance(cursor);
      const args: Expression[] = [];
      if (peek(cursor).type !== "RPAREN") {
        for (;;) {
          const arg = parseExpression(cursor, null);
          if (!arg.ok) {
            return arg;
          }
          args.push(arg.value);
          const sep = peek(cursor);
          if (sep.type === "COMMA") {
            advance(cursor);
            continue;
          }
          break;
        }
      }
      const close = peek(cursor);
      if (close.type !== "RPAREN") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected ')' after the last argument",
            position: close.position,
            hint: "close the argument list with ')'",
          },
        };
      }
      advance(cursor);
      left = {
        ok: true,
        value: {
          kind: "call",
          callee: left.value,
          args,
          position: open.position,
        },
      };
      continue;
    }
    if (
      peek(cursor).type !== "DOT" &&
      peek(cursor).type !== "LBRACKET" &&
      peek(cursor).type !== "SCOPE"
    ) {
      break;
    }
    if (peek(cursor).type === "SCOPE") {
      // 'expr::member' reads a member of an object value, so a returned
      // object chains: 'MySingleton::addOnce()::counter'.
      const scope = peek(cursor);
      advance(cursor);
      const memberToken = peek(cursor);
      if (memberToken.type !== "IDENT") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected a member name after '::'",
            position: memberToken.position,
            hint: "name the object's field or method to read: 'obj::counter'",
          },
        };
      }
      advance(cursor);
      left = {
        ok: true,
        value: {
          kind: "member",
          target: left.value,
          member: tokenValue(memberToken),
          position: scope.position,
        },
      };
      continue;
    }
    if (peek(cursor).type === "DOT") {
      const dot = peek(cursor);
      advance(cursor);
      const fieldToken = peek(cursor);
      if (fieldToken.type !== "IDENT") {
        return {
          ok: false,
          error: {
            kind: "parse",
            message: "expected a field name after '.'",
            position: fieldToken.position,
            hint: "name the field to read: 'pt.x'",
          },
        };
      }
      advance(cursor);
      left = {
        ok: true,
        value: {
          kind: "field",
          target: left.value,
          field: tokenValue(fieldToken),
          position: dot.position,
        },
      };
      continue;
    }
    const open = peek(cursor);
    advance(cursor);
    const index = parseExpression(cursor, null);
    if (!index.ok) {
      return index;
    }
    const close = peek(cursor);
    if (close.type !== "RBRACKET") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected ']'",
          position: close.position,
          hint: "add a matching closing bracket after the index expression",
        },
      };
    }
    advance(cursor);
    left = {
      ok: true,
      value: {
        kind: "index",
        target: left.value,
        index: index.value,
        position: open.position,
      },
    };
  }
  return left;
}

/**
 * Parses a multiplicative term: `postfix (('*' | '/') postfix)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this term, for error messages.
 * @param parsePostfix - The tighter-level rule, used for each operand.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines postfix expressions with `*` and `/` at the higher precedence level.
 */
export function parseTerm(
  cursor: Cursor,
  precedingOp: PrecedingOp,
  parsePostfix: ExprRule,
): Result<Expression, TuffError> {
  let left = parsePostfix(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "MULTIPLY" || peek(cursor).type === "DIVIDE") {
    const opToken = peek(cursor);
    const op = opToken.type === "MULTIPLY" ? "*" : "/";
    advance(cursor);
    const right = parsePostfix(cursor, op);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "binop",
        op,
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}
