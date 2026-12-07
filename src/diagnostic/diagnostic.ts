/** A source span indicating the location of a diagnostic in the input. */
export interface SourceSpan {
  /** The starting character offset (inclusive). */
  start: number;
  /** The ending character offset (exclusive). */
  end: number;
}

/** A diagnostic message produced during parsing or evaluation. */
export interface Diagnostic {
  /** The human-readable error message. */
  message: string;
  /** Optional source span indicating where the error occurred. */
  span?: SourceSpan;
  /** Optional error code for programmatic handling. */
  code?: string;
}
