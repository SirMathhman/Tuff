import type { Expression, IndexAssign } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import {
  advance,
  compoundOp,
  describeToken,
  peek,
  peekAt,
  tokenValue,
  type Cursor,
  type ExprRule,
} from "./factor.ts";

/**
 * Reports whether the token stream at the cursor starts an index-assignment
 * statement: a postfix chain of `.` IDENT steps and `[ ... ]` index steps
 * (brackets balanced) that ends in an assignment operator (`=` or a compound
 * one).
 *
 * @param cursor - The shared token cursor positioned on the first identifier.
 * @returns True when the chain ends in an assignment operator.
 * @purpose Lets the statement dispatch commit to an index assignment without stealing a plain indexing expression such as a program tail (`x[0] + x[1]`).
 */
export function isIndexAssignStart(cursor: Cursor): boolean {
  let offset = 1;
  for (;;) {
    if (offset >= cursor.tokens.length) {
      return false;
    }
    const token = peekAt(cursor, offset);
    if (token.type === "DOT") {
      if (peekAt(cursor, offset + 1).type !== "IDENT") {
        return false;
      }
      offset += 2;
    } else if (token.type === "LBRACKET") {
      let depth = 1;
      offset += 1;
      while (depth > 0) {
        // An unclosed '[' never balances; end the scan so the statement
        // falls through to the expression parse, which reports the missing
        // ']' at the right position.
        if (offset >= cursor.tokens.length) {
          return false;
        }
        const inner = peekAt(cursor, offset);
        if (inner.type === "LBRACKET") {
          depth += 1;
        } else if (inner.type === "RBRACKET") {
          depth -= 1;
        }
        offset += 1;
      }
    } else {
      break;
    }
  }
  const op = peekAt(cursor, offset);
  return op.type === "EQ" || compoundOp(op) !== null;
}

/**
 * Parses an index-assignment statement:
 * `IDENT '[' expr ']' ('=' | '+=' | '-=' | '*=' | '/=') expr ';'`, where the
 * leading `IDENT '[' expr ']'` is a postfix index expression (so `o.arr[1]`
 * parses as an index over a field access).
 *
 * @param cursor - The shared token cursor positioned on the target's first identifier.
 * @param parseOr - The top-level expression rule, used for the right-hand side.
 * @returns The parsed index-assignment statement, or a parse diagnostic.
 * @purpose Writes one element of an array value; a compound operator desugars to `target[index] = target[index] op value`, exactly like variable compound assignments.
 */
export function parseIndexAssignStatement(
  cursor: Cursor,
  parseOr: ExprRule,
): Result<IndexAssign, TuffError> {
  // The target is a postfix expression: the first identifier plus every
  // following '.' IDENT step and '[' expr ']' step. The final index is kept
  // separate so the node mirrors IndexExpression — `target[index]` is the
  // full access being written.
  const base: Expression = {
    kind: "var",
    name: tokenValue(peek(cursor)),
    position: peek(cursor).position,
  };
  advance(cursor);
  let target: Expression = base;
  for (;;) {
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
      target = {
        kind: "field",
        target,
        field: tokenValue(fieldToken),
        position: dot.position,
      };
      continue;
    }
    if (peek(cursor).type === "LBRACKET") {
      const open = peek(cursor);
      advance(cursor);
      const index = parseOr(cursor, null);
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
      target = {
        kind: "index",
        target,
        index: index.value,
        position: open.position,
      };
      continue;
    }
    break;
  }
  // The dispatch only enters this rule when a '[' follows the chain, so the
  // target always ends in an index access; peel it off so `target` names the
  // array holding the assigned element.
  if (target.kind !== "index") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected an index before the assignment operator",
        position: peek(cursor).position,
        hint: "write an element with 'x[0] = value'",
      },
    };
  }
  const fullAccess = target;
  const assignTarget = target.target;
  const indexExpr = target.index;
  const opToken = peek(cursor);
  const compound = compoundOp(opToken);
  if (opToken.type !== "EQ" && compound === null) {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: `expected '=' after the index, found ${describeToken(opToken)}`,
        position: opToken.position,
        hint: "assign the element with 'x[0] = value'",
      },
    };
  }
  advance(cursor);
  const value = parseOr(cursor, null);
  if (!value.ok) {
    return value;
  }
  const semi = peek(cursor);
  if (semi.type !== "SEMICOLON") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected ';' after the assigned value",
        position: semi.position,
        hint: "end the index assignment with ';'",
      },
    };
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "index_assign",
      target: assignTarget,
      index: indexExpr,
      value:
        compound === null
          ? value.value
          : {
              kind: "binop",
              op: compound,
              left: fullAccess,
              right: value.value,
              position: opToken.position,
            },
      position: fullAccess.position,
    },
  };
}
