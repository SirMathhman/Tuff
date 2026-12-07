import { Err, type Result } from "../result.ts";
import {
  codedDiagnostic,
  diagnostic,
  type Diagnostic,
  type DiagnosticDetail,
  type SourceSpan,
} from "../diagnostic/diagnostic.ts";
import type { Type } from "./types.ts";

/** Where the storage a reference points into belongs. */
export type RefOrigin = "caller" | "local";

/** The outcome of checking a value. */
export interface Value {
  /** The static type. */
  type: Type;
  /** The temporary holding the value, present only for references. */
  temp?: number;
  /** Which frame a reference's target lives in, present only for references. */
  origin?: RefOrigin;
}

/** A checked value or a diagnostic. */
export type Checked = Result<Value, Diagnostic>;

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
