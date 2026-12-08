import {
  breakSignal,
  continueSignal,
  copyValue,
  makeCell,
  makeStructValue,
  type Cell,
  type Value,
} from "../evaluator/environment.ts";
import { applyArithmetic } from "./arithmetic.ts";
import type { ArithmeticOperator } from "../parser/ast.ts";

/** The signature every compiled Tuff function shares in generated code. */
export type CompiledFunction = (...args: Value[]) => Value;

/** Helpers that build, copy, compute, and mark values. */
export interface RuntimeValues {
  /** Copies a value so a variable read never shares composite storage. */
  copy: (value: Value) => Value;
  /** Wraps a value in a fresh storage cell. */
  cell: (value: Value) => Cell;
  /** Builds a tagged struct record from one entry per declared field. */
  struct: (entries: Record<string, number | boolean>) => Value;
  /** Applies an arithmetic operator, flagging a recorded float-division site. */
  arith: (operator: ArithmeticOperator, left: number, right: number, floats?: boolean) => number;
  /** The 'break' unwinding marker, so a value position can carry it as a value. */
  breakSignal: typeof breakSignal;
  /** The 'continue' unwinding marker, so a value position can carry it as a value. */
  continueSignal: typeof continueSignal;
}

/**
 * The runtime namespace the generated code closes over: the builtin 'args'
 * cell, the flat function table, and the value helpers, built once per
 * execution by the compile-and-execute boundary. The checker proves every
 * invariant before a program compiles, so the helpers are total and the
 * generated code is plain JavaScript.
 */
export interface RuntimeNamespace {
  /** The builtin 'args' cell, seeded from the program's argv. */
  args: Cell;
  /** Every declared function, keyed by its unique name, for dynamic dispatch. */
  functions: Map<string, CompiledFunction>;
  /** Helpers that build, copy, compute, and mark values. */
  values: RuntimeValues;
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
      arith: applyArithmetic,
      breakSignal,
      continueSignal,
    },
  };
  return ns;
}
