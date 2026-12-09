import assert from "node:assert/strict";
import type {
  BinaryNode,
  CompoundAssignNode,
  FunctionDeclNode,
  LambdaNode,
} from "../parser/ast.ts";
import { Err, type Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";

/** The marker distinguishing a storage cell from every other object value. */
const cellTag: unique symbol = Symbol("tuff.cell");

/** A variable's storage. A reference value is the cell it points to. */
export interface Cell {
  /** The marker distinguishing a storage cell from every other object value. */
  [cellTag]: true;
  /** The value currently stored. */
  value: Value;
}

/** A fixed-size array value: contiguous element values; a string is a handle. */
export type ArrayValue = (number | boolean | string)[];

/** The marker separating struct records from cells and other object values. */
const structTag: unique symbol = Symbol("tuff.struct");

/** A struct value: one entry per declared field, holding that field's scalar value. */
export interface StructValue {
  /** The marker distinguishing a struct record from every other object value. */
  [structTag]: true;
  /** One entry per declared field, keyed by the field name. */
  [field: string]: number | boolean;
}

/** A tuple value: element values in written order; the checker guarantees the shape. */
export type TupleValue = Value[];

/** The marker a 'break' statement evaluates to while unwinding to its loop. */
export const breakSignal: unique symbol = Symbol("tuff.break");

/** The marker a 'continue' statement evaluates to while unwinding to its loop. */
export const continueSignal: unique symbol = Symbol("tuff.continue");

/** The marker separating anonymous-function values from every other object. */
const lambdaTag: unique symbol = Symbol("tuff.lambda");

/** An anonymous function value: the body each call evaluates, the copies of
 * the bindings it captured when the value was created, and the environment
 * the creation happened in, through which the call frame resolves the flat
 * function table and the builtins. */
export interface LambdaValue {
  /** The marker separating anonymous-function values from every other object. */
  [lambdaTag]: true;
  /** The lambda node whose body each call evaluates. */
  lambda: LambdaNode;
  /** Copies of the captured bindings, taken when the value was created. */
  captures: ReadonlyMap<string, Value>;
  /** The environment the value was created in. */
  defEnv: Environment;
}

/** A runtime value; undefined stands for "no value". A string is a plain JS string. */
export type Value =
  | number
  | boolean
  | string
  | Cell
  | ArrayValue
  | StructValue
  | TupleValue
  | LambdaValue
  | typeof breakSignal
  | typeof continueSignal
  | undefined;

/** An evaluated value or a runtime diagnostic. */
export type Evaluated = Result<Value, Diagnostic>;

/**
 * Tests whether a runtime value is the 'break' unwinding marker.
 * @param value - The runtime value to test.
 * @returns True when the value signals a loop exit.
 */
export function isBreakSignal(value: Value): value is typeof breakSignal {
  return value === breakSignal;
}

/**
 * Tests whether a runtime value is the 'continue' unwinding marker.
 * @param value - The runtime value to test.
 * @returns True when the value signals the next iteration.
 */
export function isContinueSignal(value: Value): value is typeof continueSignal {
  return value === continueSignal;
}

/**
 * Guards a value position against unwinding signals: the checker rejects
 * every 'break' and 'continue' in a value position, so a signal arriving here
 * means the two stages disagree. Any other result passes through unchanged.
 * @param result - The child evaluation feeding the value position.
 * @param span - The source of the construct receiving the value.
 * @returns The result unchanged, or an internal-fault diagnostic.
 */
export function rejectUnwindInValue(
  result: Result<Value, Diagnostic>,
  span: SourceSpan,
): Result<Value, Diagnostic> {
  if (result.ok && (isBreakSignal(result.value) || isContinueSignal(result.value))) {
    const keyword = isBreakSignal(result.value) ? "break" : "continue";
    return Err(
      diagnostic(
        `A '${keyword}' reached a value position`,
        `the checker should have rejected a ${keyword} in a value position`,
        "report this as an internal fault",
        span,
      ),
    );
  }
  return result;
}

/**
 * Creates a fresh, empty struct record tagged as a struct value.
 * @returns The new record, ready for its field entries.
 */
export function makeStructValue(): StructValue {
  return { [structTag]: true };
}

/**
 * Tests whether a runtime value is a struct record rather than a cell, array,
 * or scalar.
 * @param value - The runtime value.
 * @returns True when the value carries the struct marker.
 */
export function isStructValue(value: Value): value is StructValue {
  return typeof value === "object" && value !== null && structTag in value;
}

/**
 * Tests whether a runtime value is an anonymous-function value. Only the
 * brand every lambda value is created with marks it, never the object's shape.
 * @param value - The runtime value to test.
 * @returns True when the value is an anonymous function's.
 */
export function isLambdaValue(value: Value): value is LambdaValue {
  return typeof value === "object" && value !== null && lambdaTag in value;
}

/**
 * Creates an anonymous-function value carrying the captured bindings' copies.
 * @param lambda - The lambda node whose body each call evaluates.
 * @param captures - Copies of the captured bindings, in capture order.
 * @param defEnv - The environment the value was created in.
 * @returns The lambda value.
 */
export function makeLambdaValue(
  lambda: LambdaNode,
  captures: ReadonlyMap<string, Value>,
  defEnv: Environment,
): LambdaValue {
  return { [lambdaTag]: true, lambda, captures, defEnv };
}

/**
 * Creates a fresh storage cell holding one value. Every cell in a running
 * program is created here, so the brand is the single definition of what a
 * cell is and no other object shape passes for one.
 * @param value - The value the cell starts out holding.
 * @returns The new cell.
 */
export function makeCell(value: Value): Cell {
  return { [cellTag]: true, value };
}

/**
 * Tests whether a runtime value is a storage cell. Reference and slice values
 * are the cells they point to, so a cell nested inside stored values marks a
 * view into another variable's storage rather than a value of its own. Only
 * the brand every cell is created with marks it, never the object's shape.
 * @param value - The runtime value.
 * @returns True when the value is a storage cell.
 */
export function isCell(value: Value): value is Cell {
  return typeof value === "object" && value !== null && cellTag in value;
}

/**
 * Narrows a runtime value the checker guaranteed to be a number. A failure
 * here means the checker admitted a non-number operand: an internal fault.
 * @param value - The value to narrow.
 * @returns The value as a number.
 */
export function numberValue(value: Value): number {
  assert(typeof value === "number", "Internal fault: the checker admitted a non-number operand");
  return value;
}

/**
 * Narrows a runtime value the checker guaranteed to be an array element:
 * a number, a boolean, or a string handle. A failure here is an internal fault.
 * @param value - The value to narrow.
 * @returns The value as an array element.
 */
export function scalarValue(value: Value): number | boolean | string {
  assert(
    typeof value === "number" || typeof value === "boolean" || typeof value === "string",
    "Internal fault: the checker admitted a non-scalar array element",
  );
  return value;
}

/**
 * Narrows a runtime value the checker guaranteed to be a struct field: a
 * number or a boolean. A failure here is an internal fault.
 * @param value - The value to narrow.
 * @returns The value as a field scalar.
 */
export function fieldValue(value: Value): number | boolean {
  assert(
    typeof value === "number" || typeof value === "boolean",
    "Internal fault: the checker admitted a non-scalar struct field",
  );
  return value;
}

/**
 * Copies a value recursively so a read never shares composite storage: arrays
 * and tuples copy element-wise, struct records copy their field entries, and
 * scalars pass through. Elements are copies already, so nested composites
 * inside tuples get value semantics at every depth.
 * @param value - The value to copy.
 * @returns A value sharing no storage with the original.
 */
export function copyValue(value: Value): Value {
  if (Array.isArray(value)) return value.map(copyValue);
  if (isStructValue(value)) return { ...value };
  return value;
}

/** Environment for variable bindings with lexical scoping support. */
export interface Environment {
  /** Map of variable names to their storage. */
  variables: Map<string, Cell>;
  /** Parent environment for nested scopes. */
  parent?: Environment;
  /** Declared functions, carried by the root environment only. */
  functions?: Map<string, FunctionDeclNode>;
  /** Whether this environment is a function body's call frame: variable
   * resolution ends here instead of continuing into the caller's chain. */
  frame?: boolean;
  /** The program's builtins, shared by reference with the root environment;
   * consulted when variable resolution ends at this environment. */
  builtins?: Map<string, Cell>;
  /** The checker's float-division fact, shared by reference with every
   * environment: a recorded division site computes its quotient without
   * truncation in both execution strategies. */
  floatDivision?: ReadonlySet<BinaryNode | CompoundAssignNode>;
  /** The checker's capture lists, shared by reference with every environment:
   * creating a lambda value copies the names its body captured, and a nested
   * lambda created inside a body reads them from the frame's chain. */
  lambdaCaptures?: ReadonlyMap<LambdaNode, readonly string[]>;
}

/**
 * Creates a new empty environment.
 * @param parent - Optional parent environment for nested scopes.
 * @returns A fresh environment with no variables.
 */
export function createEnvironment(parent?: Environment): Environment {
  return {
    variables: new Map(),
    parent,
    floatDivision: parent?.floatDivision,
    lambdaCaptures: parent?.lambdaCaptures,
  };
}

/**
 * Creates the environment of one in-flight call, one level deeper than the
 * caller and lexically nested inside it. The frame is a resolution boundary:
 * it carries the root environment's builtins by reference, so a body resolves
 * its names against its own bindings and the builtins without ever walking
 * into the caller's chain.
 * @param parent - The caller's environment.
 * @returns A fresh frame with no variables.
 */
export function createCallFrame(parent: Environment): Environment {
  let rootEnv = parent;
  while (rootEnv.parent !== undefined) rootEnv = rootEnv.parent;
  return {
    variables: new Map(),
    parent,
    frame: true,
    builtins: rootEnv.builtins,
    floatDivision: rootEnv.floatDivision,
    lambdaCaptures: rootEnv.lambdaCaptures,
  };
}

/**
 * Looks up a variable in the environment chain. The type checker guarantees the
 * name is declared, so a miss here means the stages disagree.
 * @param env - The environment to search.
 * @param name - The variable name to find.
 * @returns The variable's cell.
 */
export function lookupCell(env: Environment, name: string): Cell {
  const cell = findCell(env, name);
  assert(cell !== undefined, `Internal fault: variable '${name}' has no storage in this scope`);
  return cell;
}

/**
 * Finds the cell a lambda capture names: the walk follows the lexical chain
 * past any call frame, because a lambda captures the names around where it is
 * written — the checker resolved them there — and an intermediate frame seals
 * only a named function body's reads, never a capture taken inside it. The
 * builtins are never captures, so the walk consults no builtin fallback.
 * @param env - The environment the lambda expression stands in.
 * @param name - The captured name.
 * @returns The cell the capture copies from.
 */
export function lookupCellCaptured(env: Environment, name: string): Cell {
  let cell: Cell | undefined;
  for (
    let current: Environment | undefined = env;
    current !== undefined;
    current = current.parent
  ) {
    cell = current.variables.get(name);
    if (cell !== undefined) break;
  }
  assert(cell !== undefined, `Internal fault: variable '${name}' has no storage in this scope`);
  return cell;
}

/**
 * Finds a variable cell without assuming the name is bound. The walk ends at
 * the enclosing call frame or the root environment, then falls back to the
 * builtins, mirroring the checker: a body resolves its own bindings and the
 * builtins, never the caller's, and a declaration shadows a builtin only
 * within the scope that declares it.
 * @param env - The environment to search.
 * @param name - The variable name to find.
 * @returns The variable's cell, or undefined when nothing in reach binds it.
 */
export function findCell(env: Environment, name: string): Cell | undefined {
  for (let current: Environment | undefined = env; current; current = current.parent) {
    const found = current.variables.get(name);
    if (found !== undefined) return found;
    if (current.frame === true || current.parent === undefined) {
      return current.builtins?.get(name);
    }
  }
  return undefined;
}

/**
 * Finds a declared function by walking toward the root environment, which
 * carries the function table. The type checker guarantees the name exists.
 * @param env - The environment to start from.
 * @param name - The function name to find.
 * @returns The declaration or undefined when the root has no such name.
 */
export function lookupFunction(env: Environment, name: string): FunctionDeclNode | undefined {
  for (let current: Environment | undefined = env; current; current = current.parent) {
    const found = current.functions?.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}
