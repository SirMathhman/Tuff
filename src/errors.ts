/**
 * A structured diagnostic produced by the lexer, parser, or evaluator.
 *
 * @purpose Carries a precise, position-annotated error so callers can locate the problem.
 */
export interface TuffError {
  kind: "lex" | "parse" | "validate" | "eval";
  message: string;
  position: number;
  hint: string;
}

/**
 * Formats a structured diagnostic into the user-facing error string.
 *
 * @param error - The diagnostic to format.
 * @returns A single-line message including the offending position and a fix hint.
 * @purpose Turns an internal diagnostic into the string carried by a failed Result.
 */
export function formatError(error: TuffError): string {
  return `invalid Tuff source at position ${error.position}: ${error.message} (${error.hint})`;
}
