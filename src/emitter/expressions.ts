import type {
  BinaryNode,
  BlockNode,
  CallNode,
  IfNode,
  IndexNode,
  LambdaNode,
  MatchNode,
  StatementNode,
  StructLiteralNode,
  VariableRefNode,
} from "../parser/ast.ts";
import {
  emitArith,
  emitSequence,
  enterScope,
  fresh,
  leaveScope,
  resolve,
  functionBinding,
  currentScope,
  parameterBinding,
  type EmissionContext,
} from "./core.ts";
import { emitCellForName, emitPlaceCell, emitStorage, emitStored } from "./references.ts";

/**
 * Emits any node in a value position as one JavaScript expression, mirroring
 * the evaluator's value dispatch: literals, arithmetic, name reads, refs,
 * derefs, and the unwinding markers are handled here; every other shape
 * delegates to the structural family.
 * @param node - The node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the node's value.
 */
export function emitValue(node: StatementNode, ctx: EmissionContext): string {
  switch (node.kind) {
    case "literal":
      // A negative limit is parenthesized so a leading '-' cannot fuse with it.
      return node.value < 0 ? `(${node.value})` : String(node.value);
    case "charLiteral":
    case "booleanLiteral":
      return String(node.value);
    case "stringLiteral":
      return JSON.stringify(node.value);
    case "unary":
      return node.operator === "!"
        ? `(!(${ctx.core.value(node.operand, ctx)}))`
        : `(0 - (${ctx.core.value(node.operand, ctx)}))`;
    case "binary":
      return emitBinary(node, ctx);
    case "variableRef":
      return emitVariableValue(node, ctx);
    case "ref":
      return emitCellForName(node.name, ctx);
    case "deref":
      return `${emitPlaceCell(node, ctx)}.value`;
    case "break":
      return "$rt.values.breakSignal";
    case "continue":
      return "$rt.values.continueSignal";
    default:
      return emitStructuralValue(node, ctx);
  }
}

/**
 * Emits the structural value shapes — indexed, field, and tuple reads, the
 * composite literals, if, match, the folded 'is' test, calls, anonymous
 * functions, and value position blocks. Any statement shape the checker keeps
 * out of value positions falls back to an IIFE that runs it and yields
 * undefined, which mirrors the evaluator returning no value for those nodes.
 * @param node - The node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the node's value.
 */
function emitStructuralValue(node: StatementNode, ctx: EmissionContext): string {
  switch (node.kind) {
    case "index":
      return emitIndexRead(node, ctx);
    case "fieldAccess":
      // A string base's '.length' spreads to count code points; every other
      // base reads the member straight off the storage, which covers struct
      // fields, array lengths, and stepped slice lengths in one shape.
      return ctx.facts.stringBases.has(node.target)
        ? `[...${emitStored(node.target, ctx)}].length`
        : `${emitStorage(node.target, ctx)}[${JSON.stringify(node.field)}]`;
    case "tupleAccess":
      return `$rt.values.copy(${emitStored(node.target, ctx)}[${node.index}])`;
    case "arrayLiteral":
    case "tupleLiteral":
      return `[${node.elements.map((element) => ctx.core.value(element, ctx)).join(", ")}]`;
    case "structLiteral":
      return emitStructLiteral(node, ctx);
    case "if":
      return emitIfValue(node, ctx);
    case "match":
      return emitMatch(node, ctx);
    case "isType":
      return `(${ctx.core.value(node.operand, ctx)}, ${ctx.facts.folded.get(node) === true})`;
    case "call":
      return emitCall(node, ctx);
    case "lambda":
      return emitLambda(node, ctx);
    case "block":
      return emitBlockValue(node, ctx);
    default:
      return emitFallbackValue(node, ctx);
  }
}

/**
 * Emits a lambda expression as a JavaScript arrow value. The captures copy
 * into fresh cells inside an immediately-invoked wrapper, so every call reads
 * the value the bindings held when the function was created; the parameters
 * bind into fresh cells per call, exactly as a named function's frame does.
 * @param node - The lambda node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the lambda value.
 */
function emitLambda(node: LambdaNode, ctx: EmissionContext): string {
  ctx.iifeBases.push(ctx.loopDepth);
  enterScope(ctx);
  const copies: string[] = [];
  for (const name of ctx.facts.lambdaCaptures.get(node) ?? []) {
    // The outer cell resolves before the copy binding shadows the name, so
    // the copy reads the capture around the lambda, never itself.
    const cell = emitCellForName(name, ctx);
    const binding = fresh(ctx, "v");
    currentScope(ctx).set(name, binding);
    copies.push(`let ${binding} = $rt.values.cell($rt.values.copy(${cell}.value));`);
  }
  const params = node.params.map((param) => parameterBinding(param.name));
  enterScope(ctx);
  const lines: string[] = [];
  for (const param of node.params) {
    const binding = fresh(ctx, "v");
    currentScope(ctx).set(param.name, binding);
    lines.push(`let ${binding} = $rt.values.cell(${parameterBinding(param.name)});`);
  }
  const body = node.body;
  if (body.kind === "block") {
    enterScope(ctx);
    emitSequence(body, ctx, lines);
    if (!body.hasTail) lines.push("return undefined;");
    leaveScope(ctx);
  } else {
    lines.push(`return ${ctx.core.value(body, ctx)};`);
  }
  leaveScope(ctx);
  leaveScope(ctx);
  ctx.iifeBases.pop();
  return `(() => {\n${copies.join("\n")}\nreturn (${params.join(", ")}) => {\n${lines.join("\n")}\n};\n})()`;
}

/**
 * Emits a binary node: equality compares with JavaScript identity, ordering
 * compares the numbers directly, and arithmetic goes through the shared
 * runtime helper, which carries the float flag at a recorded division site.
 * @param node - The binary node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the comparison or result.
 */
function emitBinary(node: BinaryNode, ctx: EmissionContext): string {
  const left = ctx.core.value(node.left, ctx);
  const right = ctx.core.value(node.right, ctx);
  switch (node.operator) {
    case "==":
      return `(${left} === ${right})`;
    case "!=":
      return `(${left} !== ${right})`;
    case "<":
      return `(${left} < ${right})`;
    case "<=":
      return `(${left} <= ${right})`;
    case ">":
      return `(${left} > ${right})`;
    case ">=":
      return `(${left} >= ${right})`;
    case "&&":
      return `(${left} && ${right})`;
    case "||":
      return `(${left} || ${right})`;
    default:
      return emitArith(node.operator, left, right, ctx.facts.floatDivision.has(node));
  }
}

/**
 * Emits a variable read exactly as the evaluator does: a local is copied out
 * of its cell, the builtin 'args' cell is copied, and a bare function name
 * evaluates to the name string itself.
 * @param node - The variable reference to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the read's value.
 */
function emitVariableValue(node: VariableRefNode, ctx: EmissionContext): string {
  const resolution = resolve(ctx, node.name);
  if (resolution.kind === "local") return `$rt.values.copy(${resolution.binding}.value)`;
  if (resolution.kind === "builtin") return "$rt.values.copy($rt.args.value)";
  if (resolution.kind === "function") return JSON.stringify(node.name);
  return node.name;
}

/**
 * Emits an indexed read as a direct JavaScript index. JavaScript evaluates
 * the base before the index, so the storage resolves first and the index
 * expression runs next — exactly the evaluator's order. A string base's read
 * takes one code point: the spread counts code points, not units, and
 * codePointAt yields the numeric value char literals carry.
 * @param node - The index expression to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the element value.
 */
function emitIndexRead(node: IndexNode, ctx: EmissionContext): string {
  const index = ctx.core.value(node.index, ctx);
  return ctx.facts.stringBases.has(node.target)
    ? `[...${emitStored(node.target, ctx)}][${index}].codePointAt(0)`
    : `${emitStorage(node.target, ctx)}[${index}]`;
}

/**
 * Emits a struct literal as a quoted-key object record wrapped by the shared
 * struct builder, one evaluated value per written entry.
 * @param node - The struct literal to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the struct value.
 */
function emitStructLiteral(node: StructLiteralNode, ctx: EmissionContext): string {
  const entries = node.entries
    .map((entry) => `${JSON.stringify(entry.name)}: ${ctx.core.value(entry.value, ctx)}`)
    .join(", ");
  return `$rt.values.struct({${entries}})`;
}

/**
 * Emits an if in a value position as a ternary: the condition runs once, the
 * taken branch produces the value, and a missing else yields undefined.
 * @param node - The if node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the branch's value.
 */
function emitIfValue(node: IfNode, ctx: EmissionContext): string {
  const condition = ctx.core.value(node.condition, ctx);
  const consequent = ctx.core.value(node.consequent, ctx);
  if (node.alternate === undefined) return `(${condition} ? ${consequent} : undefined)`;
  const alternate = ctx.core.value(node.alternate, ctx);
  return `(${condition} ? ${consequent} : ${alternate})`;
}

/**
 * Emits a match as an IIFE: the scrutinee evaluates once into a fresh
 * constant, and the arms test against it in order. The checker requires a '_'
 * wildcard arm, so some arm always returns and the IIFE carries no tail.
 * @param node - The match node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the matched arm's value.
 */
function emitMatch(node: MatchNode, ctx: EmissionContext): string {
  const scrutinee = fresh(ctx, "s");
  const lines = [`const ${scrutinee} = ${ctx.core.value(node.scrutinee, ctx)};`];
  for (const arm of node.arms) {
    const test =
      arm.pattern.kind === "wildcardPattern"
        ? "true"
        : `(${JSON.stringify(arm.pattern.value)} === ${scrutinee})`;
    lines.push(`if (${test}) return ${ctx.core.value(arm.body, ctx)};`);
  }
  return `(() => {\n${lines.join("\n")}\n})()`;
}

/**
 * Emits a call. A local or builtin callee holds a function name string and
 * dispatches dynamically through the shared table; a declared name compiles
 * to a direct call.
 * @param node - The call node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the call's result.
 */
function emitCall(node: CallNode, ctx: EmissionContext): string {
  const target = emitCallTarget(node.callee, ctx);
  const args = node.args.map((arg) => ctx.core.value(arg, ctx)).join(", ");
  return `(${target})(${args})`;
}

/**
 * Resolves a call's callee the way the evaluator's evalCall does: a scope
 * variable holding a stored function value dispatches on it — a name string
 * through the function table, a lambda's arrow function called directly —
 * and a declared function compiles to its direct binding.
 * @param callee - The written callee name.
 * @param ctx - The emission context.
 * @returns The JavaScript expression naming the function to invoke.
 */
function emitCallTarget(callee: string, ctx: EmissionContext): string {
  const resolution = resolve(ctx, callee);
  if (resolution.kind === "local") {
    const stored = `${resolution.binding}.value`;
    return `((typeof ${stored} === "string") ? $rt.functions.get(${stored}) : ${stored})`;
  }
  if (resolution.kind === "builtin") return "$rt.functions.get($rt.args.value)";
  return functionBinding(callee);
}

/**
 * Emits a block in a value position as an IIFE: the statements run in order
 * and the tail, when the block has one, returns its value. The loop depth at
 * entry is recorded so an unwinding marker inside knows whether a native
 * JavaScript loop is still reachable.
 * @param node - The block node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing the block's value.
 */
function emitBlockValue(node: BlockNode, ctx: EmissionContext): string {
  ctx.iifeBases.push(ctx.loopDepth);
  enterScope(ctx);
  const lines: string[] = [];
  emitSequence(node, ctx, lines);
  if (!node.hasTail) lines.push("return undefined;");
  leaveScope(ctx);
  ctx.iifeBases.pop();
  return `(() => {\n${lines.join("\n")}\n})()`;
}

/**
 * Emits a statement shape the checker keeps out of value positions as an
 * IIFE that runs it and yields undefined, mirroring the evaluator's no-value
 * result for those nodes.
 * @param node - The statement node to emit.
 * @param ctx - The emission context.
 * @returns The JavaScript expression producing undefined.
 */
function emitFallbackValue(node: StatementNode, ctx: EmissionContext): string {
  ctx.iifeBases.push(ctx.loopDepth);
  const emitted = ctx.core.statement(node, ctx);
  ctx.iifeBases.pop();
  return `(() => {\n${emitted}\nreturn undefined;\n})()`;
}
