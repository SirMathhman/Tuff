import type { Expression, FieldAssign } from "../ast.ts";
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
 * Reports whether the token stream at the cursor starts a field-assignment
 * statement: a run of `IDENT '.' IDENT` steps followed by an assignment
 * operator (`=` or a compound one).
 *
 * @param cursor - The shared token cursor positioned on the first identifier.
 * @returns True when the chain ends in an assignment operator.
 * @purpose Lets the statement dispatch commit to a field assignment without stealing a plain field-access expression such as a program tail (`pt.x + pt.y`).
 */
export function isFieldAssignStart(cursor: Cursor): boolean {
  let offset = 1;
  while (peekAt(cursor, offset).type === "DOT") {
    if (peekAt(cursor, offset + 1).type !== "IDENT") {
      return false;
    }
    offset += 2;
  }
  const op = peekAt(cursor, offset);
  return op.type === "EQ" || compoundOp(op) !== null;
}

/**
 * Parses a field-assignment statement:
 * `IDENT ('.' IDENT)+ ('=' | '+=' | '-=' | '*=' | '/=') expr ';'`, where the
 * leading chain is a postfix expression (so `o.inner.v` parses as nested field
 * accesses).
 *
 * @param cursor - The shared token cursor positioned on the target's first identifier.
 * @param parseOr - The top-level expression rule, used for the right-hand side.
 * @returns The parsed field-assignment statement, or a parse diagnostic.
 * @purpose Writes one field of a struct value; a compound operator desugars to `target.field = target.field op value`, exactly like variable compound assignments.
 */
export function parseFieldAssignStatement(
  cursor: Cursor,
  parseOr: ExprRule,
): Result<FieldAssign, TuffError> {
  // The target is a postfix expression: the first identifier plus every
  // following '.' IDENT step. The final field is kept separate so the node
  // mirrors FieldAccess — `target.field` is the full access being written.
  const base: Expression = {
    kind: "var",
    name: tokenValue(peek(cursor)),
    position: peek(cursor).position,
  };
  advance(cursor);
  let target: Expression = base;
  let lastDotPosition = 0;
  let lastFieldName = "";
  for (;;) {
    if (peek(cursor).type !== "DOT") {
      break;
    }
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
          hint: "name the field to write: 'pt.x'",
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
    lastDotPosition = dot.position;
    lastFieldName = tokenValue(fieldToken);
  }
  // The dispatch only enters this rule when a '.' follows the first
  // identifier, so the chain always ends in a field access; peel it off so
  // `target` names the record holding the assigned field.
  if (target.kind !== "field") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected a field name after '.'",
        position: lastDotPosition,
        hint: "name the field to write: 'pt.x'",
      },
    };
  }
  const fullAccess = target;
  const assignTarget = target.target;
  const opToken = peek(cursor);
  const compound = compoundOp(opToken);
  if (opToken.type !== "EQ" && compound === null) {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: `expected '=' after the field name, found ${describeToken(opToken)}`,
        position: opToken.position,
        hint: "assign the field with 'pt.x = value'",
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
        hint: "end the field assignment with ';'",
      },
    };
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "field_assign",
      target: assignTarget,
      field: lastFieldName,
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
      position: lastDotPosition,
    },
  };
}
