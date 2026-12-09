import { Err, type Result } from "../../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  ArrayLiteralNode,
  AstNode,
  BinaryNode,
  CompoundAssignNode,
  FunctionDeclNode,
  IsTypeNode,
  LambdaNode,
  Refinement,
  StructDeclNode,
  TypeAliasDeclNode,
} from "../../parser/ast.ts";
import type { FlowGraph, Instruction, RefOrigin } from "./ir.ts";
import type { Type } from "./types.ts";

/** A declared variable. */
export interface VariableInfo {
  /** The local id in the flow graph. */
  local: number;
  /** The variable's static type. */
  type: Type;
  /** Whether it was declared with 'mut'. */
  mutable: boolean;
  /** Which frame a reference-typed variable's target belongs to. */
  origin?: RefOrigin;
  /** The constant value an immutable declaration's initializer folds to, when it folds. */
  constant?: number;
  /** The constant string an immutable declaration's initializer folds to, when it folds. */
  constantString?: string;
  /** The code-point count the binding's '*Str[N]' annotation demands; undefined when the binding carries no written length. */
  strLength?: number;
}

/** The integers a value may take: inclusive bounds, minus some points. */
export interface Range {
  /** The least value. */
  lo: number;
  /** The greatest value. */
  hi: number;
  /** Values inside the bounds that are excluded. */
  holes: number[];
}

/** One thing an enclosing guard proves about its operands. */
export interface Fact {
  /** 'nonzero', 'nonnegative', 'below' (the left index is under the right slice's length), or the operation proven not to overflow. */
  op: "range" | "nonzero" | "below" | "+" | "-" | "*" | "neg";
  /** The left, or only, operand: a variable or a constant. */
  left: VariableInfo | number;
  /** The right operand of a binary operation: for 'below', the slice whose length bounds the left. */
  right?: VariableInfo | number | undefined;
  /** The comparison a 'range' fact establishes about its left operand. */
  condition?: Refinement;
}

/** One declared function and its lowered region in the flow graph. */
export interface FunctionSignature {
  /** The declaration node being checked and lowered. */
  node: FunctionDeclNode;
  /** The parameter types, in order. */
  paramTypes: Type[];
  /** The declared or inferred return type, undefined until inference resolves an omitted one. */
  ret?: Type;
  /** The body-entry block, allocated when lowering begins. */
  entry?: number;
  /** The block control resumes in after a return. */
  exit?: number;
  /** One local per parameter, allocated when lowering begins. */
  paramLocals?: number[];
  /** The temporary carrying a reference result back to callers. */
  resultLocal?: number;
  /** Whether the body has been lowered (or is being lowered recursively). */
  lowered?: boolean;
}

/** One declared struct field and its checked shape. */
export interface StructFieldInfo {
  /** The field's name. */
  name: string;
  /** The field's declared scalar type. */
  type: Type;
  /** Whether writes need 'mut' on both the definition and the variable. */
  mutable: boolean;
}

/** A declared struct and its fields keyed by name. */
export interface StructSignature {
  /** The declaration node that was collected. */
  node: StructDeclNode;
  /** The declared fields, keyed by name in declaration order. */
  fields: Map<string, StructFieldInfo>;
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

/** The blocks a loop body's transfer statements jump to, for 'while' and 'for'. */
export interface LoopTargets {
  /** The block control resumes in after the loop ends, targeted by 'break'. */
  exit: number;
  /** The block the next iteration re-tests the loop's bound in, targeted by 'continue'. */
  next: number;
}

/** One anonymous function body being checked: the scope its parameters and
 * captured names resolve against, the lambda node the facts belong to, and the
 * captured names collected so far, in resolution order. */
export interface LambdaScopeFrame {
  /** The lambda's parameter scope, parented under the position's chain. */
  scope: Scope;
  /** The lambda node the collected captures are recorded for. */
  node: LambdaNode;
  /** Names the body resolved outside the lambda's own scope, in order. */
  captures: Set<string>;
}

/** Names collected ahead of checking. */
export interface CheckDeclarations {
  /** Declared functions by name, collected before checking. */
  functions: Map<string, FunctionSignature>;
  /** Declared structs by name, collected before checking. */
  structs: Map<string, StructSignature>;
  /** Declared type aliases by name, collected before checking. */
  aliases: Map<string, TypeAliasDeclNode>;
  /** Element widths a pre-pass collects for unannotated array literals, keyed
   * by the literal node: a later annotated declaration that reads through the
   * array demands a numeric width the literal's elements adopt. */
  arrayDemands: Map<ArrayLiteralNode, Type>;
  /** The builtin 'args' variable, seeded by the type checker; name lookup falls
   * back to it after the scope walk, so any declaration shadows it. */
  builtinArgs?: VariableInfo;
}

/** Where in the program the checker currently stands. */
export interface CheckPosition {
  /** How many function regions enclose the position being checked. */
  fnDepth: number;
  /** The transfer targets of each enclosing loop — 'while' or 'for' — in this body, innermost last. */
  loops: LoopTargets[];
  /** Whether the position being checked must produce a value, where 'break' and 'continue' are rejected. */
  valuePosition: boolean;
  /** Whether this context runs inside a return-type inference probe. */
  inferring: boolean;
  /** The type parameters of the function body being lowered, innermost last:
   * an annotation inside it resolves those names to the symbolic kind. */
  typeParams: string[];
  /** The name of the function whose body is being lowered, so a bare call to
   * it — recursion — defaults to its own type parameters. */
  lowering?: string;
  /** What enclosing guards prove here, until a write undoes it. */
  facts: Set<Fact>;
  /** Each enclosing anonymous function body being checked, innermost last:
   * names resolving outside the innermost lambda's own scope are captures,
   * recorded on its frame for the strategies to copy at creation. */
  lambdaScopes: LambdaScopeFrame[];
}

/** Mutable state threaded through type checking and lowering. */
export interface CheckContext {
  /** The flow graph being built. */
  graph: FlowGraph;
  /** The statically folded 'is' results collected for the checked program. */
  folded: Map<IsTypeNode, boolean>;
  /** The bases whose storage is a borrowed array's cell, so emission steps
   * through them once when indexing or reading their length. */
  borrowedBases: Set<AstNode>;
  /** The bases whose value is a string: '.length' counts code points, and
   * an index read takes one code point. */
  stringBases: Set<AstNode>;
  /** The division sites that compute in float width — a float-typed binary
   * or compound assignment, keyed by their node: both execution strategies
   * consult it, since runtime values carry no types. */
  floatDivision: Set<BinaryNode | CompoundAssignNode>;
  /** The names each checked lambda body captures from the names around it,
   * keyed by its node: both strategies copy those bindings when the value is
   * created, so a capture reads the value the checker saw. */
  lambdaCaptures: Map<LambdaNode, readonly string[]>;
  /** Index of the block receiving instructions. */
  current: number;
  /** The innermost scope. */
  scope: Scope;
  /** Names collected ahead of checking. */
  declarations: CheckDeclarations;
  /** Where in the program the checker currently stands. */
  position: CheckPosition;
}

/**
 * Creates an empty checking context.
 * @returns A context with a single entry block and root scope.
 */
export function createContext(): CheckContext {
  return {
    graph: { blocks: [{ instructions: [], successors: [] }], names: [] },
    folded: new Map(),
    borrowedBases: new Set(),
    stringBases: new Set(),
    floatDivision: new Set(),
    lambdaCaptures: new Map(),
    current: 0,
    scope: { names: new Map(), locals: [] },
    declarations: {
      functions: new Map(),
      structs: new Map(),
      aliases: new Map(),
      arrayDemands: new Map(),
    },
    position: {
      fnDepth: 0,
      loops: [],
      valuePosition: false,
      inferring: false,
      typeParams: [],
      facts: new Set(),
      lambdaScopes: [],
    },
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
 * Finds a variable by name, innermost scope first, falling back to the builtin
 * 'args' variable when the context carries one.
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
  // The builtin 'args' is visible everywhere no declaration shadows it,
  // including inside function bodies, whose scopes start fresh.
  if (name === "args" && context.declarations.builtinArgs !== undefined) {
    return { ok: true, value: context.declarations.builtinArgs };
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

/** A name resolved against the enclosing anonymous function bodies. */
export interface ScopedBinding {
  /** The resolved binding. */
  info: VariableInfo;
  /** True when the binding lives outside the innermost enclosing lambda's own
   * scope: reading it captures its value, and writing it or borrowing it is
   * refused. The builtin 'args' is never a capture — every frame sees it. */
  captured: boolean;
}

/**
 * Resolves a name through the scope chain, classifying the binding against the
 * innermost enclosing lambda body: a binding found beyond that lambda's
 * parameter scope is a capture, and its name is recorded for the strategies to
 * copy when the value is created. Outside any lambda body it classifies
 * everything as local and records nothing. Falls back to the builtin 'args'
 * exactly as {@link lookup} does.
 * @param context - The checking context.
 * @param name - The variable name.
 * @param span - Where the name is used.
 * @returns The classified binding or an undefined-variable diagnostic.
 */
export function lookupClassified(
  context: CheckContext,
  name: string,
  span: SourceSpan,
): Result<ScopedBinding, Diagnostic> {
  const frames = context.position.lambdaScopes;
  const innermost = frames.length > 0 ? frames[frames.length - 1] : undefined;
  // Without an enclosing lambda body every binding is local and nothing is
  // recorded; the walk below classifies only against the innermost frame.
  let passedBase = innermost === undefined;
  for (let scope: Scope | undefined = context.scope; scope; scope = scope.parent) {
    const found = scope.names.get(name);
    if (found !== undefined) {
      if (passedBase && innermost !== undefined) innermost.captures.add(name);
      return { ok: true, value: { info: found, captured: passedBase && innermost !== undefined } };
    }
    // The binding found at the innermost lambda's own scope is a parameter —
    // local; anything one level further out is a capture.
    if (innermost !== undefined && scope === innermost.scope) passedBase = true;
  }
  if (name === "args" && context.declarations.builtinArgs !== undefined) {
    return { ok: true, value: { info: context.declarations.builtinArgs, captured: false } };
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
