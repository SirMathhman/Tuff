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

/**
 * Builds the fix hint for a type-mismatch diagnostic based on the expected type.
 *
 * @param expected - The type the context requires.
 * @param context - An optional description of the construct being checked, such as an operator name.
 * @returns A hint naming the rule broken for that direction of mismatch.
 * @purpose Lets the validation and evaluation stages produce identical wording for the same mismatch.
 */
export function typeMismatchHint(expected: string, context?: string): string {
  if (context !== undefined) {
    if (context === "if condition") {
      return "the if-expression's condition must be a boolean";
    }
    if (context === "while condition") {
      return "the while loop's condition must be a boolean";
    }
    if (context === "if branch") {
      return "both branches of an if-expression must share a type";
    }
    if (context === "match pattern") {
      return "a match pattern must be a value of the subject's type";
    }
    if (context === "match case") {
      return "every case body of a match must share a type";
    }
    if (context === "let annotation") {
      return "the initializer's type must match the declared type";
    }
    if (context === "return") {
      return "the function body's type must satisfy the declared return type";
    }
    if (context === "function argument") {
      return "each argument's type must satisfy its parameter's type";
    }
    if (context === "array element") {
      return "every element of an array literal must share a type";
    }
    if (context === "struct field") {
      return "each field's value must satisfy its declared type";
    }
    if (context === "index target") {
      return "only arrays may be indexed";
    }
    if (context === "index") {
      return "an array index must be an integer";
    }
    if (context === "!") {
      return expected === "bool"
        ? "only booleans may be negated with '!' or assigned to boolean variables"
        : "booleans cannot be negated with '!' or assigned to integer variables";
    }
    return expected === "bool"
      ? `only booleans may be combined with '${context}' or assigned to boolean variables`
      : `booleans cannot be used with '${context}' or assigned to integer variables`;
  }
  return expected === "bool"
    ? "only booleans may be combined with '||' or assigned to boolean variables"
    : "booleans cannot be used in arithmetic or assigned to integer variables";
}
