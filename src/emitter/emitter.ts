import type { CheckedProgram } from "../checker/core/ir.ts";
import type { FunctionDeclNode, ProgramNode } from "../parser/ast.ts";
import {
  createEmissionContext,
  emitSequence,
  enterScope,
  fresh,
  functionBinding,
  leaveScope,
  currentScope,
  parameterBinding,
  type EmissionContext,
} from "./core.ts";
import { emitValue } from "./expressions.ts";
import { emitStatement } from "./statements.ts";

/**
 * Emits one whole program as the body of a JavaScript function taking the
 * runtime namespace '$rt' and the host 'process'. Every declared function hoists ahead of the body
 * and registers itself in the shared dispatch table, so calls resolve the
 * same flat namespace the checker used; the program's statements follow, and
 * the tail passes the evaluator's 'Number(result.value ?? 0)' result to 'process.exit'.
 * @param program - The parsed program carrying the tail fact.
 * @param checked - The type-checked program carrying the static facts.
 * @returns The JavaScript function body, without its signature.
 */
export function emitProgram(program: ProgramNode, checked: CheckedProgram): string {
  const ctx = createEmissionContext(checked);
  ctx.core = { value: emitValue, statement: emitStatement };
  const lines: string[] = [];
  for (const [name, decl] of checked.functions) {
    lines.push(emitFunction(decl, ctx));
    lines.push(`$rt.functions.set(${JSON.stringify(name)}, ${functionBinding(name)});`);
  }
  const body: string[] = [];
  emitSequence(program, ctx, body, (value) => `process.exit(Number((${value}) ?? 0));`);
  if (!program.hasTail) body.push("process.exit(0);");
  return lines.concat(body).join("\n");
}

/**
 * Emits one function declaration as a JavaScript function: the parameters
 * become JavaScript parameters, each bound into the frame scope as a fresh
 * cell, and the body emits as the frame's statements. A block body opens one
 * child scope for itself; an expression body evaluates in the frame scope
 * alone, mirroring the evaluator's environment chain.
 * @param decl - The declared function.
 * @param ctx - The emission context.
 * @returns The JavaScript function declaration.
 */
function emitFunction(decl: FunctionDeclNode, ctx: EmissionContext): string {
  const params = decl.params.map((param) => parameterBinding(param.name));
  const lines = [`function ${functionBinding(decl.name)}(${params.join(", ")}) {`];
  enterScope(ctx);
  for (const param of decl.params) {
    const binding = fresh(ctx, "v");
    currentScope(ctx).set(param.name, binding);
    lines.push(`let ${binding} = $rt.values.cell(${parameterBinding(param.name)});`);
  }
  const body = decl.body;
  if (body.kind === "block") {
    enterScope(ctx);
    emitSequence(body, ctx, lines);
    if (!body.hasTail) lines.push("return undefined;");
    leaveScope(ctx);
  } else {
    lines.push(`return ${ctx.core.value(body, ctx)};`);
  }
  leaveScope(ctx);
  lines.push("}");
  return lines.join("\n");
}
