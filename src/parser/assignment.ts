import { Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { AstNode, StatementNode } from "./ast.ts";
import { peek, spanFrom, type ParserState } from "./state.ts";

/** Parses one expression, injected so this module stays independent of the grammar. */
export type ParseExpressionFn = (state: ParserState) => Result<AstNode, Diagnostic>;

/**
 * Parses an expression, then treats it as an assignment target if '=' or a
 * compound operator follows. No backtracking is needed.
 * @param state - The parser state.
 * @param parseExpression - The core parser's expression entry point.
 * @returns The parsed statement node or a diagnostic error.
 */
export function parseExpressionOrAssignment(
  state: ParserState,
  parseExpression: ParseExpressionFn,
): Result<StatementNode, Diagnostic> {
  const first = state.pos;
  const parsed = parseExpression(state);
  if (!parsed.ok) return parsed;
  const target = parsed.value;
  const next = peek(state);
  const assignable =
    target.kind === "variableRef" ||
    target.kind === "deref" ||
    target.kind === "index" ||
    target.kind === "fieldAccess" ||
    target.kind === "tupleAccess";
  if (!assignable) return parsed;
  if (next?.kind !== "assign" && next?.kind !== "compoundAssign") return parsed;

  state.pos++;
  const value = parseExpression(state);
  if (!value.ok) return value;
  const fields = { value: value.value, span: spanFrom(state, first) };
  if (next.kind === "compoundAssign") {
    return Ok({ kind: "compoundAssign", operator: next.operator, target, ...fields });
  }
  if (target.kind === "deref") return Ok({ kind: "derefAssign", target, ...fields });
  if (target.kind === "index") return Ok({ kind: "indexAssign", target, ...fields });
  if (target.kind === "fieldAccess") return Ok({ kind: "fieldAssign", target, ...fields });
  if (target.kind === "tupleAccess") return Ok({ kind: "tupleAssign", target, ...fields });
  return Ok({ kind: "assign", name: target.name, ...fields });
}
