import { Err, type Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import type { DepthBudget } from "../depth.ts";
import type { IsTypeNode } from "../parser/ast.ts";
import type { FlowGraph, Instruction } from "./ir.ts";
import type { Type } from "./types.ts";

/** A declared variable. */
export interface VariableInfo {
  /** The local id in the flow graph. */
  local: number;
  /** The variable's static type. */
  type: Type;
  /** Whether it was declared with 'mut'. */
  mutable: boolean;
}

/** A lexical scope. */
export interface Scope {
  /** Variables visible by name in this scope. */
  names: Map<string, VariableInfo>;
  /** Every local declared here, including shadowed ones, in order. */
  locals: number[];
  /** The enclosing scope. */
  parent?: Scope;
}

/** Mutable state threaded through type checking and lowering. */
export interface CheckContext {
  /** The flow graph being built. */
  graph: FlowGraph;
  /** The statically folded 'is' results collected for the checked program. */
  folded: Map<IsTypeNode, boolean>;
  /** Index of the block receiving instructions. */
  current: number;
  /** The innermost scope. */
  scope: Scope;
  /** Depth budget for tracking recursion. */
  budget: DepthBudget;
}

/**
 * Creates an empty checking context.
 * @param budget - Depth budget for tracking recursion.
 * @returns A context with a single entry block and root scope.
 */
export function createContext(budget: DepthBudget): CheckContext {
  return {
    graph: { blocks: [{ instructions: [], successors: [] }], names: [] },
    folded: new Map(),
    current: 0,
    scope: { names: new Map(), locals: [] },
    budget,
  };
}

/**
 * Appends an instruction to the current block.
 * @param context - The checking context.
 * @param instruction - The instruction to append.
 */
export function emit(context: CheckContext, instruction: Instruction): void {
  context.graph.blocks[context.current]!.instructions.push(instruction);
}

/**
 * Adds an empty block to the graph.
 * @param context - The checking context.
 * @returns The new block's index.
 */
export function newBlock(context: CheckContext): number {
  return context.graph.blocks.push({ instructions: [], successors: [] }) - 1;
}

/**
 * Adds a control-flow edge.
 * @param context - The checking context.
 * @param from - The source block.
 * @param to - The destination block.
 */
export function link(context: CheckContext, from: number, to: number): void {
  context.graph.blocks[from]!.successors.push(to);
}

/**
 * Allocates a local.
 * @param context - The checking context.
 * @param name - The name used in diagnostics.
 * @returns The local id.
 */
export function newLocal(context: CheckContext, name = "<temporary>"): number {
  return context.graph.names.push(name) - 1;
}

/**
 * Finds a variable by name, innermost scope first.
 * @param context - The checking context.
 * @param name - The variable name.
 * @param span - Where the name is used.
 * @returns The variable or an undefined-variable diagnostic.
 */
export function lookup(
  context: CheckContext,
  name: string,
  span: SourceSpan,
): Result<VariableInfo, Diagnostic> {
  for (let scope: Scope | undefined = context.scope; scope; scope = scope.parent) {
    const found = scope.names.get(name);
    if (found) return { ok: true, value: found };
  }
  return Err(
    diagnostic(
      `Undefined variable '${name}'`,
      "no declaration of that name is in scope here",
      `declare it with 'let ${name} = ...;' before this point`,
      span,
    ),
  );
}
