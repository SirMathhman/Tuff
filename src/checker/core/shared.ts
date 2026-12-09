import { Err, type Result } from "../../result.ts";
import {
  codedDiagnostic,
  diagnostic,
  type Diagnostic,
  type DiagnosticDetail,
  type SourceSpan,
} from "../../diagnostic/diagnostic.ts";
import type { Place, RefOrigin } from "./ir.ts";
import type { Type } from "./types.ts";
import type { CheckContext, Range } from "./context.ts";

/** The outcome of checking a value. */
export interface Value {
  /** The static type. */
  type: Type;
  /** The temporary holding the value, present only for references. */
  temp?: number;
  /** Which frame a reference's target lives in, present only for references. */
  origin?: RefOrigin;
  /** What an integer value may be, fixed at the moment it was evaluated. */
  range?: Range | undefined;
}

/** The outcome of resolving a variable or dereference expression to storage. */
export interface PlaceValue {
  /** The storage location the expression names. */
  place: Place;
  /** The static type stored at the location. */
  type: Type;
  /** Whether writing through the location is allowed by mutability. */
  writable: boolean;
  /** Which frame a reference target lives in, present only on references. */
  origin?: RefOrigin;
  /** True when the location names a binding captured by the enclosing lambda
   * body: reads take its value, and writes through it are refused. */
  captured?: boolean;
}

/** A checked value or a diagnostic. */
export type Checked = Result<Value, Diagnostic>;

/**
 * Tests whether a resolved place is the builtin 'args' variable. The storage
 * the builtin names is the bare argv array, not a borrowed cell, so the
 * recording sites exclude it from the stepped-base facts; the comparison is
 * the local id, never the name, because a user declaration shadows the
 * builtin and resolves to a different local.
 * @param context - The checking context holding the builtin declaration.
 * @param place - The resolved base place to test.
 * @returns True when the place is the builtin 'args'.
 */
export function isBuiltinArgs(context: CheckContext, place: PlaceValue): boolean {
  const args = context.declarations.builtinArgs;
  return args !== undefined && place.place.local === args.local;
}

/**
 * Builds a type-error result.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @param span - Where it is.
 * @returns A failed result.
 */
export function fail(
  what: string,
  why: string,
  fix: string,
  span: SourceSpan,
): Result<never, Diagnostic> {
  return Err(diagnostic(what, why, fix, span));
}

/**
 * Builds a type-error result carrying a fine-grained condition code.
 * @param detail - The specific condition.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @param span - Where it is.
 * @returns A failed result.
 */
export function failCoded(
  detail: DiagnosticDetail,
  what: string,
  why: string,
  fix: string,
  span: SourceSpan,
): Result<never, Diagnostic> {
  return Err(codedDiagnostic(detail, what, why, fix, span));
}

/** The sentinel marking a check blocked on a type still being inferred. */
const inferenceDeferred: Diagnostic = diagnostic(
  "inference deferred",
  "a call's return type is not known yet",
  "retry once the callee resolves",
  { start: 0, end: 0 },
);

/**
 * Builds the deferral result for a position whose type depends on an
 * unresolved call. The inference loop recognizes it and retries instead of
 * reporting it, so a placeholder never surfaces as a user-facing failure.
 * @returns A failed result carrying the deferral sentinel.
 */
export function deferInference(): Result<never, Diagnostic> {
  return Err(inferenceDeferred);
}

/**
 * Tests whether an error is the deferral sentinel rather than a real failure.
 * @param error - The diagnostic carried by a failed result.
 * @returns True when inference should retry the body instead of failing.
 */
export function isDeferring(error: Diagnostic): boolean {
  return error === inferenceDeferred;
}
