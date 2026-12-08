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
import { checkArrayIndex } from "./indexing.ts";
import { diagnostic, throwRuntimeCarrier, type SourceSpan } from "../diagnostic/diagnostic.ts";
import { DEFAULT_MAX_CALL_DEPTH, type ExecuteOptions } from "../evaluator/evaluator.ts";
import type { ArithmeticOperator } from "../parser/ast.ts";

/** The signature every compiled Tuff function shares in generated code. */
export type CompiledFunction = (...args: Value[]) => Value;

/**
 * Applies an arithmetic operator, throwing the carrier on a zero divisor or
 * an overflow so the generated code stays a single expression.
 * @param operator - The operator to apply.
 * @param left - The left operand.
 * @param right - The right operand.
 * @param span - The source of the operation.
 * @returns The computed result.
 */
function arith(
  operator: ArithmeticOperator,
  left: number,
  right: number,
  span: SourceSpan,
): number {
  const result = applyArithmetic(operator, left, right, span);
  if (!result.ok) throwRuntimeCarrier(result.error);
  return result.value;
}

/**
 * Steps a stored value through one borrowed cell when it is one and
 * validates it is an array, throwing the carrier otherwise.
 * @param stored - The value stored at the place being indexed.
 * @param span - The source of the index expression.
 * @returns The validated array storage.
 */
function arrayOf(stored: Value, span: SourceSpan): Value[] {
  // A slice local holds the borrowed array's cell itself, so indexing a
  // slice steps through one more level of storage than indexing directly.
  const array = isCell(stored) ? stored.value : stored;
  if (!Array.isArray(array)) {
    throwRuntimeCarrier(
      diagnostic(
        "Indexed a value that is not an array",
        "the checker should have rejected indexing a non-array",
        "report this as an internal fault",
        span,
      ),
    );
  }
  return array;
}

/**
 * Validates an index against the storage's length, throwing the carrier.
 * @param length - The number of elements the storage holds.
 * @param position - The index to validate.
 * @param span - The source of the index expression.
 */
function checkIndex(length: number, position: number, span: SourceSpan): void {
  const checked = checkArrayIndex(length, position, span);
  if (!checked.ok) throwRuntimeCarrier(checked.error);
}

/**
 * Validates an index and reads the element, throwing the carrier otherwise.
 * @param array - The array storage to read from.
 * @param position - The index to read.
 * @param span - The source of the index expression.
 * @returns The element value.
 */
function indexRead(array: Value[], position: number, span: SourceSpan): Value {
  checkIndex(array.length, position, span);
  return array[position];
}

/**
 * Reads a field of a struct base or the code-point length of a string base,
 * throwing the carrier on any other base.
 * @param base - The evaluated base value.
 * @param field - The member name to read.
 * @param span - The source of the access.
 * @returns The field value or the string's length.
 */
function fieldRead(base: Value, field: string, span: SourceSpan): Value {
  if (typeof base === "string") {
    if (field !== "length") {
      throwRuntimeCarrier(
        diagnostic(
          `String has no member '${field}'`,
          "the checker should have rejected a read of any string member but 'length'",
          "report this as an internal fault",
          span,
        ),
      );
    }
    // Spread counts code points, not UTF-16 units.
    return [...base].length;
  }
  // An array or slice read of 'length' counts its storage, which a slice's cell holds.
  const storage = isCell(base) ? base.value : base;
  if (field === "length" && Array.isArray(storage)) return storage.length;
  if (!isStructValue(base)) {
    throwRuntimeCarrier(
      diagnostic(
        "Accessed a field of a value that is not a struct",
        "the checker should have rejected a field access on a non-struct",
        "report this as an internal fault",
        span,
      ),
    );
  }
  return base[field];
}

/**
 * Writes a struct field, throwing the carrier when the record is not a struct.
 * @param record - The struct record to write into.
 * @param field - The field name to write.
 * @param written - The value to store.
 * @param span - The source of the assignment.
 */
function setField(record: Value, field: string, written: Value, span: SourceSpan): void {
  if (!isStructValue(record)) {
    throwRuntimeCarrier(
      diagnostic(
        "Accessed a field of a value that is not a struct",
        "the checker should have rejected a field access on a non-struct",
        "report this as an internal fault",
        span,
      ),
    );
  }
  if (typeof written !== "number" && typeof written !== "boolean") {
    throwRuntimeCarrier(
      diagnostic(
        "Stored a non-scalar value in a struct field",
        "the checker should have rejected a non-scalar written to a scalar field",
        "report this as an internal fault",
        span,
      ),
    );
  }
  record[field] = written;
}

/**
 * Throws the no-match carrier; exhaustive matching makes it unreachable.
 * @param span - The source of the match.
 */
function noMatch(span: SourceSpan): never {
  throwRuntimeCarrier(
    diagnostic(
      "No match arm applied",
      "the checker should have required an exhaustive match",
      "report this as an internal fault",
      span,
    ),
  );
}

/** The host's execution limits and the live call depth. */
export interface RuntimeLimits {
  /** The maximum iterations one loop may run; Infinity when the host sets none. */
  maxIterations: number;
  /** The maximum nested calls in flight; the default when the host sets none. */
  maxCallDepth: number;
  /** How many calls are in flight right now. */
  depth: number;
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

/** Helpers that throw the carrier on a runtime failure. */
export interface RuntimeChecks {
  /** Applies an arithmetic operator, throwing the carrier on failure. */
  arith: (operator: ArithmeticOperator, left: number, right: number, span: SourceSpan) => number;
  /** Steps a stored value through one borrowed cell and validates an array. */
  arrayOf: (stored: Value, span: SourceSpan) => Value[];
  /** Validates an index against the storage's length, throwing the carrier. */
  checkIndex: (length: number, position: number, span: SourceSpan) => void;
  /** Validates an index and reads the element, throwing the carrier. */
  indexRead: (array: Value[], position: number, span: SourceSpan) => Value;
  /** Reads a struct field or a string's length, throwing the carrier otherwise. */
  fieldRead: (base: Value, field: string, span: SourceSpan) => Value;
  /** Writes a struct field, throwing the carrier when the base is not a struct. */
  setField: (record: Value, field: string, written: Value, span: SourceSpan) => void;
  /**
   * Runs one call through the depth counter: arguments have already evaluated
   * when the cap is checked, mirroring the evaluator's order exactly.
   */
  call: (target: CompiledFunction, args: Value[], callee: string, span: SourceSpan) => Value;
  /** Throws the loop-limit carrier; the host's maxIterations names the count. */
  loopLimit: (span: SourceSpan) => never;
  /** Throws the no-match carrier; exhaustive matching makes it unreachable. */
  noMatch: (span: SourceSpan) => never;
}

/**
 * The runtime namespace the generated code closes over. Every limit, the
 * builtin 'args' cell, the flat function table, and each semantic helper live
 * here, built once per execution by the compile-and-execute boundary. Genuine
 * Tuff runtime failures throw a branded carrier the boundary recovers as a
 * diagnostic; everything else the generated code does is plain JavaScript.
 */
export interface RuntimeNamespace {
  /** The builtin 'args' cell, seeded from the program's argv. */
  args: Cell;
  /** Every declared function, keyed by its unique name, for dynamic dispatch. */
  functions: Map<string, CompiledFunction>;
  /** The host's execution limits and the live call depth. */
  limits: RuntimeLimits;
  /** Helpers that build, copy, and mark values. */
  values: RuntimeValues;
  /** Helpers that throw the carrier on a runtime failure. */
  checked: RuntimeChecks;
}

/**
 * Builds the runtime namespace for one execution: the host's limits, the
 * builtin 'args' cell seeded from argv, the empty function table the emitted
 * code fills, and every semantic helper the generated code calls.
 * @param options - The host's execution limits.
 * @param argv - The program's argument list, led by the placeholder name.
 * @returns The namespace the generated function receives as '$rt'.
 */
export function createRuntime(options: ExecuteOptions, argv: readonly string[]): RuntimeNamespace {
  const ns: RuntimeNamespace = {
    args: makeCell([...argv]),
    functions: new Map(),
    limits: {
      maxIterations: options.maxIterations ?? Infinity,
      maxCallDepth: options.maxCallDepth ?? DEFAULT_MAX_CALL_DEPTH,
      depth: 0,
    },
    values: {
      copy: copyValue,
      cell: makeCell,
      struct: (entries) => Object.assign(makeStructValue(), entries),
      breakSignal,
      continueSignal,
    },
    checked: {
      arith,
      arrayOf,
      checkIndex,
      indexRead,
      fieldRead,
      setField,
      call: (target, args, callee, span) => {
        ns.limits.depth += 1;
        if (ns.limits.depth > ns.limits.maxCallDepth) {
          throwRuntimeCarrier(
            diagnostic(
              `Call depth exceeded (${ns.limits.maxCallDepth}) calling '${callee}'`,
              "calls nest deeper than the host's maxCallDepth allows, which keeps runaway recursion from exhausting the host stack",
              "make the recursion terminate sooner, or raise maxCallDepth",
              span,
            ),
          );
        }
        const result = target(...args);
        ns.limits.depth -= 1;
        return result;
      },
      loopLimit: (span) => {
        throwRuntimeCarrier(
          diagnostic(
            `While loop exceeded maximum iteration count (${ns.limits.maxIterations})`,
            "the host limits loop iterations",
            "make the loop terminate sooner or raise maxIterations",
            span,
          ),
        );
      },
      noMatch,
    },
  };
  return ns;
}
