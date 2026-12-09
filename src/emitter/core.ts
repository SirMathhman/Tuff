import assert from "node:assert/strict";
import type { CheckedProgram } from "../checker/core/ir.ts";
import type {
  ArithmeticOperator,
  AstNode,
  BinaryNode,
  CompoundAssignNode,
  FunctionDeclNode,
  IsTypeNode,
  LambdaNode,
  Sequence,
  StatementNode,
} from "../parser/ast.ts";

/** A name resolved to one of the emitter's scope bindings. */
interface LocalResolution {
  /** What the name resolved to. */
  kind: "local";
  /** The generated binding the name maps to. */
  binding: string;
}

/** A name resolved to the builtin 'args' cell. */
interface BuiltinResolution {
  /** What the name resolved to. */
  kind: "builtin";
}

/** A name resolved to a declared function in the flat table. */
interface FunctionResolution {
  /** What the name resolved to. */
  kind: "function";
}

/** A name resolved to nothing; the checker rejects these before emission. */
interface UnresolvedResolution {
  /** What the name resolved to. */
  kind: "unresolved";
}

/** What a name resolved to while emitting: a binding, the builtin, or a function. */
export type NameResolution =
  LocalResolution | BuiltinResolution | FunctionResolution | UnresolvedResolution;

/**
 * The emitter callbacks statements and expressions need from each other,
 * injected once by the entry module so the families keep acyclic imports.
 */
export interface EmitterCore {
  /** Emits any node in a value position as one JavaScript expression. */
  value: (node: StatementNode, ctx: EmissionContext) => string;
  /** Emits any node in a statement position as JavaScript statements. */
  statement: (node: StatementNode, ctx: EmissionContext) => string;
}

/** The checker's static facts, every one keyed by a syntax node: emission
 * consumes them where runtime values carry no types. */
export interface EmissionFacts {
  /** The statically folded 'is' test results, keyed by their syntax node. */
  folded: ReadonlyMap<IsTypeNode, boolean>;
  /** The bases whose storage is a borrowed array's cell, so their reads step
   * through one more storage level, keyed by their syntax node. */
  borrowedBases: ReadonlySet<AstNode>;
  /** The bases whose value is a string — '.length' counts code points, an
   * index read takes one — keyed by their syntax node. */
  stringBases: ReadonlySet<AstNode>;
  /** The division sites that compute in float width — a float-typed binary
   * or compound assignment, keyed by their syntax node: their arithmetic call
   * carries the float flag. */
  floatDivision: ReadonlySet<BinaryNode | CompoundAssignNode>;
  /** The names each lambda body captures from the names around it, keyed by
   * its node: emission copies those bindings into fresh cells when the value
   * is created, so a capture reads the value the checker saw. */
  lambdaCaptures: ReadonlyMap<LambdaNode, readonly string[]>;
}

/**
 * The state one emission walk carries: the scope stack mirroring the
 * evaluator's environment chain, the checker's static facts, the fresh-name
 * counter, the open-loop depth, and the loop depth recorded at each value
 * position IIFE entry so unwinding markers know when a native 'break' can
 * still reach a JavaScript loop.
 */
export interface EmissionContext {
  /** One binding map per scope, outermost first; the last entry is innermost. */
  scopes: Map<string, string>[];
  /** The checker's static facts, shared by reference with every emission. */
  facts: EmissionFacts;
  /** Every declared function, flat by name, for hoisting and dispatch. */
  functions: ReadonlyMap<string, FunctionDeclNode>;
  /** The shared fresh-name counter behind every generated binding. */
  counter: number;
  /** How many JavaScript loops are currently open in the emission. */
  loopDepth: number;
  /** The loop depth recorded at each value position IIFE entry, outermost first. */
  iifeBases: number[];
  /** The value and statement dispatchers, wired by the entry module. */
  core: EmitterCore;
}

/**
 * Builds the emission context for one program: the program scope on the stack,
 * the checker's static facts, and placeholder dispatchers the entry module
 * replaces with the real families.
 * @param checked - The type-checked program carrying the static facts.
 * @returns The context every emitter family walks with.
 */
export function createEmissionContext(checked: CheckedProgram): EmissionContext {
  return {
    scopes: [new Map()],
    facts: {
      folded: checked.folded,
      borrowedBases: checked.borrowedBases,
      stringBases: checked.stringBases,
      floatDivision: checked.floatDivision,
      lambdaCaptures: checked.lambdaCaptures,
    },
    functions: checked.functions,
    counter: 0,
    loopDepth: 0,
    iifeBases: [],
    core: { value: () => "", statement: () => "" },
  };
}

/**
 * Mints one fresh generated name. Every local binding is unique by
 * construction, so a Tuff declaration that shadows an outer name can never
 * collide with it — or hit a JavaScript temporal dead zone.
 * @param ctx - The emission context holding the shared counter.
 * @param kind - The name's letter tag, one of 'v', 't', 'i', or 's'.
 * @returns The fresh '$<kind><counter>' name.
 */
export function fresh(ctx: EmissionContext, kind: string): string {
  ctx.counter += 1;
  return `$${kind}${ctx.counter}`;
}

/**
 * Resolves one Tuff name the way the evaluator's findCell does: innermost
 * scope first, then the builtin 'args', then the flat function table.
 * @param ctx - The emission context holding the scope stack.
 * @param name - The Tuff name to resolve.
 * @returns What the name resolved to, or 'unresolved' for unreachable code.
 */
export function resolve(ctx: EmissionContext, name: string): NameResolution {
  for (let index = ctx.scopes.length - 1; index >= 0; index--) {
    const binding = ctx.scopes[index]?.get(name);
    if (binding !== undefined) return { kind: "local", binding };
  }
  if (name === "args") return { kind: "builtin" };
  if (ctx.functions.has(name)) return { kind: "function" };
  return { kind: "unresolved" };
}

/**
 * Pushes one fresh scope onto the stack, mirroring the evaluator's
 * createEnvironment for a block or call frame.
 * @param ctx - The emission context holding the scope stack.
 */
export function enterScope(ctx: EmissionContext): void {
  ctx.scopes.push(new Map());
}

/**
 * Pops the innermost scope, mirroring the evaluator leaving a block or frame.
 * @param ctx - The emission context holding the scope stack.
 */
export function leaveScope(ctx: EmissionContext): void {
  ctx.scopes.pop();
}

/**
 * Returns the innermost scope, throwing the same plain internal fault the
 * evaluator's lookupCell throws when a name has no storage in any scope.
 * @param ctx - The emission context holding the scope stack.
 * @returns The innermost scope's binding map.
 */
export function currentScope(ctx: EmissionContext): Map<string, string> {
  const scope = ctx.scopes[ctx.scopes.length - 1];
  assert(scope !== undefined, "Internal fault: emission walked with no scope open");
  return scope;
}

/**
 * Emits one statement sequence — the program body, a block body, or a
 * function body — collecting JavaScript lines. Every statement but the tail
 * emits in statement position; the tail, when the sequence has one, emits in
 * value position and hands its expression to the tail wrapper.
 * @param sequence - The sequence whose statements are emitted.
 * @param ctx - The emission context holding the scope stack.
 * @param lines - The collected JavaScript lines, appended to.
 * @param tailWrapper - Shapes the tail's value expression into a line.
 */
export function emitSequence(
  sequence: Sequence,
  ctx: EmissionContext,
  lines: string[],
  tailWrapper: (value: string) => string = (value) => `return ${value};`,
): void {
  const last = sequence.body.length - 1;
  for (const [index, item] of sequence.body.entries()) {
    if (index === last && sequence.hasTail) {
      lines.push(tailWrapper(ctx.core.value(item, ctx)));
    } else {
      const emitted = ctx.core.statement(item, ctx);
      if (emitted !== "") lines.push(emitted);
    }
  }
}

/**
 * Builds the generated JavaScript function name for a declared Tuff function.
 * The '$' prefix is ungrammatical in Tuff, so no written name can collide.
 * @param name - The declared function's name.
 * @returns The '$f_<name>' binding name.
 */
export function functionBinding(name: string): string {
  return `$f_${name}`;
}

/**
 * Builds the generated JavaScript parameter name for one declared parameter.
 * @param name - The parameter's Tuff name.
 * @returns The '$p_<name>' binding name.
 */
export function parameterBinding(name: string): string {
  return `$p_${name}`;
}

/**
 * Emits one call to the shared arithmetic runtime helper, appending the float
 * flag when the checker recorded the site as float division, so the quotient
 * keeps its fraction instead of truncating.
 * @param operator - The arithmetic operator.
 * @param left - The emitted left operand.
 * @param right - The emitted right operand.
 * @param floats - Whether the site computes in float width.
 * @returns The JavaScript expression performing the operation.
 */
export function emitArith(
  operator: ArithmeticOperator,
  left: string,
  right: string,
  floats: boolean,
): string {
  return `$rt.values.arith(${JSON.stringify(operator)}, ${left}, ${right}${floats ? ", true" : ""})`;
}
