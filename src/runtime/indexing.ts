import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";

/**
 * Validates an array or slice index against the backing storage's length, with
 * the language's one definition of run-time bounds: a non-integer, negative, or
 * too-large position is a runtime diagnostic naming the storage's actual size.
 * The evaluator and the generated code share this function, so both strategies
 * agree exactly on which indices are in range.
 * @param length - The number of elements the storage holds.
 * @param position - The index to validate.
 * @param span - The source of the index expression.
 * @returns The validated position or a runtime diagnostic.
 */
export function checkArrayIndex(
  length: number,
  position: number,
  span: SourceSpan,
): Result<number, Diagnostic> {
  if (!Number.isSafeInteger(position) || position < 0 || position >= length) {
    return Err(
      diagnostic(
        `Array index ${position} is out of range`,
        `the array holds ${length} element${length === 1 ? "" : "s"}, so valid indices run from 0 to ${length - 1}`,
        "use an index within that range",
        span,
      ),
    );
  }
  return Ok(position);
}
