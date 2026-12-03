import { type Err } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";

/**
 * Builds the error for input nested deeper than MAX_NESTING.
 * @param position Zero-based source index of the opener that exceeds the limit.
 * @returns A failed Result explaining the nesting limit.
 */
export function nestingError(position: number): Err<TuffError> {
  return invalidSource(position, {
    message: "Groups and conditionals are nested more than 1,000 levels deep.",
    context: `the opener at position ${position}`,
    why: "Each level of nesting uses stack space in the parser, so the depth is capped to keep the parser from overflowing.",
    fix: "Reduce the nesting to 1,000 levels or fewer.",
  });
}
