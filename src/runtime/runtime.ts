import assert from "node:assert/strict";
import {
  breakSignal,
  continueSignal,
  copyValue,
  isCell,
  isStructValue,
  makeCell,
  makeStructValue,
  type Cell,
  type Value,
} from "../evaluator/environment.ts";
import { applyArithmetic } from "./arithmetic.ts";
import type { ArithmeticOperator } from "../parser/ast.ts";

/** The signature every compiled Tuff function shares in generated code. */
export type CompiledFunction = (...args: Value[]) => Value;

/**
 * Steps a stored value through one borrowed cell when it is one, resolving the
 * array storage an index or write acts on. The checker proves the storage is
 * an array, so no validation runs; the assert narrows the value model and
 * flags a checker regression as an internal fault.
 * @param stored - The value stored at the place being indexed.
 * @returns The array storage.
 */
function arrayOf(stored: Value): Value[] {
  // A slice local holds the borrowed array's cell itself, so indexing a
  // slice steps through one more level of storage than indexing directly.
  const array = isCell(stored) ? stored.value : stored;
  assert(
    Array.isArray(array),
    "Indexed a value that is not an array: the checker should have rejected indexing a non-array; report this as an internal fault",
  );
  return array;
}

/**
 * Reads the element one position of the storage names. The checker proves every
 * position inside its storage, so no bounds check runs here.
 * @param array - The array storage to read from.
 * @param position - The index to read.
 * @returns The element value.
 */
function indexRead(array: Value[], position: number): Value {
  return array[position];
}

/**
 * Reads a member of a base value: the code-point length of a string, the
 * storage length of an array or slice, or one field of a struct. The checker
 * proves the base carries the member read, so no validation runs; the assert
 * narrows the value model and flags a checker regression as an internal fault.
 * @param base - The evaluated base value.
 * @param field - The member name to read.
 * @returns The field value or the base's length.
 */
function fieldRead(base: Value, field: string): Value {
  if (typeof base === "string") {
    // Spread counts code points, not UTF-16 units.
    return [...base].length;
  }
  // An array or slice read of 'length' counts its storage, which a slice's cell holds.
  const storage = isCell(base) ? base.value : base;
  if (field === "length" && Array.isArray(storage)) return storage.length;
  assert(
    isStructValue(base),
    "Accessed a field of a value that is not a struct: the checker should have rejected a field access on a non-struct; report this as an internal fault",
  );
  return base[field];
}

/**
 * Writes one scalar field of a struct record. The checker proves the record a
 * struct and the value scalar, so no validation runs; the assert narrows the
 * value model and flags a checker regression as an internal fault.
 * @param record - The struct record to write into.
 * @param field - The field name to write.
 * @param written - The value to store.
 */
function setField(record: Value, field: string, written: number | boolean): void {
  assert(
    isStructValue(record),
    "Accessed a field of a value that is not a struct: the checker should have rejected a field access on a non-struct; report this as an internal fault",
  );
  record[field] = written;
}

/** Helpers that build, copy, and mark values. */
export interface RuntimeValues {
  /** Copies a value so a variable read never shares composite storage. */
  copy: (value: Value) => Value;
  /** Wraps a value in a fresh storage cell. */
  cell: (value: Value) => Cell;
  /** Builds a tagged struct record from one entry per declared field. */
  struct: (entries: Record<string, number | boolean>) => Value;
  /** The 'break' unwinding marker, so a value position can carry it as a value. */
  breakSignal: typeof breakSignal;
  /** The 'continue' unwinding marker, so a value position can carry it as a value. */
  continueSignal: typeof continueSignal;
}

/**
 * The shared semantic operations the generated code calls. The checker proves
 * every invariant these act on, so each helper is total; the asserts inside
 * narrow the value model and flag a checker regression as an internal fault.
 */
export interface RuntimeChecks {
  /** Applies an arithmetic operator. */
  arith: (operator: ArithmeticOperator, left: number, right: number) => number;
  /** Steps a stored value through one borrowed cell to its array storage. */
  arrayOf: (stored: Value) => Value[];
  /** Reads the element one position of the storage names. */
  indexRead: (array: Value[], position: number) => Value;
  /** Reads a struct field or a string's or array's length. */
  fieldRead: (base: Value, field: string) => Value;
  /** Writes one scalar field of a struct record. */
  setField: (record: Value, field: string, written: number | boolean) => void;
  /** Runs one function value over its evaluated arguments. */
  call: (target: CompiledFunction, args: Value[]) => Value;
}

/**
 * The runtime namespace the generated code closes over. The builtin 'args'
 * cell, the flat function table, and each semantic helper live here, built once
 * per execution by the compile-and-execute boundary. The checker proves every
 * invariant before a program compiles, so the helpers are total and the
 * generated code is plain JavaScript.
 */
export interface RuntimeNamespace {
  /** The builtin 'args' cell, seeded from the program's argv. */
  args: Cell;
  /** Every declared function, keyed by its unique name, for dynamic dispatch. */
  functions: Map<string, CompiledFunction>;
  /** Helpers that build, copy, and mark values. */
  values: RuntimeValues;
  /** The shared operations the generated code calls. */
  checked: RuntimeChecks;
}

/**
 * Builds the runtime namespace for one execution: the builtin 'args' cell
 * seeded from argv, the empty function table the emitted code fills, and every
 * semantic helper the generated code calls.
 * @param argv - The program's argument list, led by the placeholder name.
 * @returns The namespace the generated function receives as '$rt'.
 */
export function createRuntime(argv: readonly string[]): RuntimeNamespace {
  const ns: RuntimeNamespace = {
    args: makeCell([...argv]),
    functions: new Map(),
    values: {
      copy: copyValue,
      cell: makeCell,
      struct: (entries) => Object.assign(makeStructValue(), entries),
      breakSignal,
      continueSignal,
    },
    checked: {
      arith: applyArithmetic,
      arrayOf,
      indexRead,
      fieldRead,
      setField,
      call: (target, args) => target(...args),
    },
  };
  return ns;
}
