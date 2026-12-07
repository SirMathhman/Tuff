/** A source span indicating the location of a diagnostic in the input. */
export interface SourceSpan {
  /** The starting character offset (inclusive). */
  start: number;
  /** The ending character offset (exclusive). */
  end: number;
}

/** The stage that rejected a program. */
export type DiagnosticCode = "syntax" | "type" | "borrow" | "runtime";

/** A diagnostic message produced during parsing, checking, or evaluation. */
export interface Diagnostic {
  /** The human-readable error message. */
  message: string;
  /** Optional source span indicating where the error occurred. */
  span?: SourceSpan;
  /** Optional error code for programmatic handling. */
  code?: DiagnosticCode;
}

/**
 * Builds a diagnostic stating what is wrong, why, and how to fix it; the span
 * locates the offending source.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @param span - Where it is.
 * @returns The diagnostic.
 */
export function diagnostic(what: string, why: string, fix: string, span: SourceSpan): Diagnostic {
  return { message: `${what}: ${why}. Fix: ${fix}.`, span };
}
