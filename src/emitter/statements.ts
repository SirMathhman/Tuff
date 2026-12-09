import type {
  AssignNode,
  CompoundAssignNode,
  DerefAssignNode,
  FieldAccessNode,
  FieldAssignNode,
  ForNode,
  IndexAssignNode,
  IndexNode,
  TupleAccessNode,
  TupleAssignNode,
  VariableDeclNode,
  WhileNode,
  IfNode,
  BlockNode,
  StatementNode,
} from "../parser/ast.ts";
import {
  currentScope,
  emitArith,
  enterScope,
  fresh,
  leaveScope,
  type EmissionContext,
} from "./core.ts";
import { emitCellForName, emitPlaceCell, emitStorage, emitStored } from "./references.ts";

/**
 * Emits any node in a statement position as JavaScript statements. A
 * declaration binds one fresh unique name, the assignment shapes each store
 * their value before resolving the target — the evaluator's order — and the
 * unwinding statements choose between a native JavaScript unwind and riding
 * out as a marker value. Declarations of functions, structs, and type aliases
 * emit nothing: functions hoist ahead of the body, and structs and aliases
 * carry no run-time shape.
 * @param node - The node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript statements, or the empty string for none.
 */
export function emitStatement(node: StatementNode, ctx: EmissionContext): string {
  switch (node.kind) {
    case "variableDecl":
      return emitVariableDecl(node, ctx);
    case "assign":
      return emitAssign(node, ctx);
    case "compoundAssign":
      return emitCompoundAssign(node, ctx);
    case "derefAssign":
      return emitDerefAssign(node, ctx);
    case "fieldAssign":
      return emitFieldAssign(node, ctx);
    case "indexAssign":
      return emitIndexAssign(node, ctx);
    case "tupleAssign":
      return emitTupleAssign(node, ctx);
    case "block":
      return emitBlockStatement(node, ctx);
    case "while":
      return emitWhile(node, ctx);
    case "for":
      return emitFor(node, ctx);
    case "if":
      return emitIfStatement(node, ctx);
    case "break":
      return emitSignalStatement("break", ctx);
    case "continue":
      return emitSignalStatement("continue", ctx);
    case "functionDecl":
    case "structDecl":
    case "typeAlias":
      return "";
    default:
      return `${ctx.core.value(node, ctx)};`;
  }
}

/**
 * Emits a variable declaration: the initializer evaluates in the scope the
 * declaration is about to join, so it sees the outer name when one is
 * shadowed, exactly as the evaluator's pre-bind order does.
 * @param node - The declaration to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript 'let' statement binding the fresh name.
 */
function emitVariableDecl(node: VariableDeclNode, ctx: EmissionContext): string {
  const binding = fresh(ctx, "v");
  const init = ctx.core.value(node.init, ctx);
  currentScope(ctx).set(node.name, binding);
  return `let ${binding} = $rt.values.cell(${init});`;
}

/**
 * Emits a plain assignment: the value evaluates first into a temporary, then
 * lands in the named cell.
 * @param node - The assignment to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript statements performing the store.
 */
function emitAssign(node: AssignNode, ctx: EmissionContext): string {
  const temp = fresh(ctx, "t");
  const value = ctx.core.value(node.value, ctx);
  return `const ${temp} = ${value};\n${emitCellForName(node.name, ctx)}.value = ${temp};`;
}

/**
 * Emits a compound assignment, one shape per target: the value evaluates
 * first, the storage resolves next, and the shared arithmetic helper combines
 * the stored value with the value before the store lands.
 * @param node - The compound assignment to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript statements performing the combine-and-store.
 */
function emitCompoundAssign(node: CompoundAssignNode, ctx: EmissionContext): string {
  const temp = fresh(ctx, "t");
  const rhs = ctx.core.value(node.value, ctx);
  if (node.target.kind === "index") {
    return emitIndexCompound(node, node.target, ctx, temp, rhs);
  }
  if (node.target.kind === "fieldAccess") {
    return emitFieldCompound(node, node.target, ctx, temp, rhs);
  }
  if (node.target.kind === "tupleAccess") {
    return emitTupleCompound(node, node.target, ctx, temp, rhs);
  }
  const place = fresh(ctx, "p");
  const placeCell = emitPlaceCell(node.target, ctx);
  return [
    `const ${temp} = ${rhs};`,
    `const ${place} = ${placeCell};`,
    `${place}.value = ${emitArith(node.operator, `${place}.value`, temp, ctx.facts.floatDivision.has(node))};`,
  ].join("\n");
}

/**
 * Emits a compound assignment onto an indexed place: the storage resolves —
 * stepped through a borrowed cell when the checker recorded the base — the
 * position evaluates, and the arithmetic combines the stored element with the
 * value before the store lands.
 * @param node - The compound assignment.
 * @param target - The narrowed index target.
 * @param ctx - The emission context.
 * @param temp - The temporary holding the evaluated value.
 * @param rhs - The emitted value expression.
 * @returns The JavaScript statements performing the combine-and-store.
 */
function emitIndexCompound(
  node: CompoundAssignNode,
  target: IndexNode,
  ctx: EmissionContext,
  temp: string,
  rhs: string,
): string {
  const array = fresh(ctx, "a");
  const index = fresh(ctx, "i");
  const stored = emitStorage(target.target, ctx);
  const indexExpr = ctx.core.value(target.index, ctx);
  return [
    `const ${temp} = ${rhs};`,
    `const ${array} = ${stored};`,
    `const ${index} = ${indexExpr};`,
    `${array}[${index}] = ${emitArith(node.operator, `${array}[${index}]`, temp, ctx.facts.floatDivision.has(node))};`,
  ].join("\n");
}

/**
 * Emits a compound assignment onto a field place: the record resolves as a
 * place, and the arithmetic combines the stored field with the value.
 * @param node - The compound assignment.
 * @param target - The narrowed field target.
 * @param ctx - The emission context.
 * @param temp - The temporary holding the evaluated value.
 * @param rhs - The emitted value expression.
 * @returns The JavaScript statements performing the combine-and-store.
 */
function emitFieldCompound(
  node: CompoundAssignNode,
  target: FieldAccessNode,
  ctx: EmissionContext,
  temp: string,
  rhs: string,
): string {
  const record = fresh(ctx, "s");
  const field = JSON.stringify(target.field);
  const base = emitStored(target.target, ctx);
  return [
    `const ${temp} = ${rhs};`,
    `const ${record} = ${base};`,
    `${record}[${field}] = ${emitArith(node.operator, `${record}[${field}]`, temp, ctx.facts.floatDivision.has(node))};`,
  ].join("\n");
}

/**
 * Emits a compound assignment onto a tuple element: the tuple resolves as a
 * place, and the arithmetic combines the stored element with the value.
 * @param node - The compound assignment.
 * @param target - The narrowed tuple target.
 * @param ctx - The emission context.
 * @param temp - The temporary holding the evaluated value.
 * @param rhs - The emitted value expression.
 * @returns The JavaScript statements performing the combine-and-store.
 */
function emitTupleCompound(
  node: CompoundAssignNode,
  target: TupleAccessNode,
  ctx: EmissionContext,
  temp: string,
  rhs: string,
): string {
  const tuple = fresh(ctx, "u");
  const base = emitStored(target.target, ctx);
  return [
    `const ${temp} = ${rhs};`,
    `const ${tuple} = ${base};`,
    `${tuple}[${target.index}] = ${emitArith(node.operator, `${tuple}[${target.index}]`, temp, ctx.facts.floatDivision.has(node))};`,
  ].join("\n");
}

/**
 * Emits a dereference assignment: the value evaluates first, then the place
 * cell resolves, then the stored value is overwritten — the evaluator's
 * order, including the wrapper-target corner where the write lands in a
 * discarded cell.
 * @param node - The dereference assignment to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript statements performing the store.
 */
function emitDerefAssign(node: DerefAssignNode, ctx: EmissionContext): string {
  const temp = fresh(ctx, "t");
  const place = fresh(ctx, "p");
  const value = ctx.core.value(node.value, ctx);
  const placeCell = emitPlaceCell(node.target, ctx);
  return [
    `const ${temp} = ${value};`,
    `const ${place} = ${placeCell};`,
    `${place}.value = ${temp};`,
  ].join("\n");
}

/**
 * Emits a field assignment: the value evaluates first, then the base resolves
 * as a place — a struct base, never stepped — and the field is written
 * directly.
 * @param node - The field assignment to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript statements performing the store.
 */
function emitFieldAssign(node: FieldAssignNode, ctx: EmissionContext): string {
  const temp = fresh(ctx, "t");
  const value = ctx.core.value(node.value, ctx);
  const base = emitStored(node.target.target, ctx);
  return [
    `const ${temp} = ${value};`,
    `${base}[${JSON.stringify(node.target.field)}] = ${temp};`,
  ].join("\n");
}

/**
 * Emits an indexed assignment: the value evaluates first, then the storage
 * resolves — stepped through a borrowed cell when the checker recorded the
 * base — the position evaluates, and the store lands.
 * @param node - The indexed assignment to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript statements performing the store.
 */
function emitIndexAssign(node: IndexAssignNode, ctx: EmissionContext): string {
  const temp = fresh(ctx, "t");
  const array = fresh(ctx, "a");
  const index = fresh(ctx, "i");
  const value = ctx.core.value(node.value, ctx);
  const stored = emitStorage(node.target.target, ctx);
  const indexExpr = ctx.core.value(node.target.index, ctx);
  return [
    `const ${temp} = ${value};`,
    `const ${array} = ${stored};`,
    `const ${index} = ${indexExpr};`,
    `${array}[${index}] = ${temp};`,
  ].join("\n");
}

/**
 * Emits a tuple element assignment: the value evaluates first, then the tuple
 * resolves as a place and the element is overwritten. The checker bounds every
 * written index, so the emission skips the evaluator's defensive checks.
 * @param node - The tuple assignment to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript statements performing the store.
 */
function emitTupleAssign(node: TupleAssignNode, ctx: EmissionContext): string {
  const temp = fresh(ctx, "t");
  const value = ctx.core.value(node.value, ctx);
  const tuple = emitStored(node.target.target, ctx);
  return `const ${temp} = ${value};\n${tuple}[${node.target.index}] = ${temp};`;
}

/**
 * Emits a block in a statement position as a JavaScript block with one fresh
 * scope, running every statement — including a tail — in statement position.
 * @param node - The block to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript block.
 */
function emitBlockStatement(node: BlockNode, ctx: EmissionContext): string {
  enterScope(ctx);
  const lines: string[] = [];
  for (const item of node.body) {
    const emitted = ctx.core.statement(item, ctx);
    if (emitted !== "") lines.push(emitted);
  }
  leaveScope(ctx);
  return `{\n${lines.join("\n")}\n}`;
}

/**
 * Emits a while loop: the condition runs, then the body, mirroring the
 * evaluator's order.
 * @param node - The loop to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript block running the loop.
 */
function emitWhile(node: WhileNode, ctx: EmissionContext): string {
  const condition = ctx.core.value(node.condition, ctx);
  ctx.loopDepth += 1;
  const body = ctx.core.statement(node.body, ctx);
  ctx.loopDepth -= 1;
  return `{\nwhile (${condition}) {\n${body}\n}\n}`;
}

/**
 * Emits a for loop over an array or slice: the target's storage evaluates once
 * into a fresh binding, the loop counter runs it to its length, and each
 * iteration binds the loop variable to a copy of the element in the body's
 * scope. The loop depth rises across the body so an unwinding marker finds the
 * native JavaScript loop, exactly as the while's does.
 * @param node - The for node.
 * @param ctx - The emission context.
 * @returns The JavaScript statements.
 */
function emitFor(node: ForNode, ctx: EmissionContext): string {
  const storage = emitStorage(node.target, ctx);
  const index = fresh(ctx, "i");
  const storageBinding = fresh(ctx, "s");
  const varBinding = fresh(ctx, "v");
  enterScope(ctx);
  currentScope(ctx).set(node.name, varBinding);
  ctx.loopDepth += 1;
  const body = ctx.core.statement(node.body, ctx);
  ctx.loopDepth -= 1;
  leaveScope(ctx);
  return (
    `{\nconst ${storageBinding} = ${storage};\n` +
    `for (let ${index} = 0; ${index} < ${storageBinding}.length; ${index}++) {\n` +
    `let ${varBinding} = $rt.values.cell($rt.values.copy(${storageBinding}[${index}]));\n` +
    `${body}\n}\n}`
  );
}

/**
 * Emits an if in a statement position: the condition runs once and the taken
 * branch emits its statements.
 * @param node - The if to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript if statement.
 */
function emitIfStatement(node: IfNode, ctx: EmissionContext): string {
  const condition = ctx.core.value(node.condition, ctx);
  const consequent = ctx.core.statement(node.consequent, ctx);
  let emitted = `if (${condition}) {\n${consequent}\n}`;
  if (node.alternate !== undefined) {
    const alternate = ctx.core.statement(node.alternate, ctx);
    emitted += ` else {\n${alternate}\n}`;
  }
  return emitted;
}

/**
 * Emits an unwinding statement. A native JavaScript unwind only reaches a
 * loop opened inside the value position IIFE currently being emitted; when
 * no such loop exists, the marker rides out as a value, exactly as the
 * evaluator swallows it into the consuming declaration.
 * @param keyword - Which unwinding keyword to emit.
 * @param ctx - The emission context.
 * @returns The native unwind statement or the marker return.
 */
function emitSignalStatement(keyword: "break" | "continue", ctx: EmissionContext): string {
  const base = ctx.iifeBases[ctx.iifeBases.length - 1];
  const native = ctx.iifeBases.length === 0 || (base !== undefined && ctx.loopDepth > base);
  const marker = keyword === "break" ? "breakSignal" : "continueSignal";
  return native ? `${keyword};` : `return $rt.values.${marker};`;
}
