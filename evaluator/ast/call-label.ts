import type { CallExpr } from "./ast.ts";

/**
 * Names a call in messages: the function's name, or for a call of the function another call returns, a description of that function.
 * @param expr The call.
 * @returns The name to show.
 */
export function callLabel(expr: CallExpr): string {
  return expr.callee === undefined ? expr.name : "the function being called";
}
