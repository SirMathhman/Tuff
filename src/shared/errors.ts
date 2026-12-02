/**
 * The category of an error, so callers and tests can match on it instead of on message text.
 * - syntax: the source does not parse, or a statement is misplaced
 * - name:   a variable is unknown or declared twice in one block
 * - type:   a value has the wrong kind, or a write breaks a declared kind or mutability
 * - range:  an integer lies outside its range
 * - division: a quotient or remainder by zero
 * - index:  an array index is not a plain integer inside the array
 * - limit:  a nesting or loop budget is exceeded
 */
export type ErrorCode = "syntax" | "name" | "type" | "range" | "division" | "index" | "limit";

/**
 * Every error in the project must explain itself with four criteria:
 * - what:  what the error is
 * - where: where it occurred (file and function)
 * - why:   why it is an error
 * - how:   how to fix it
 * It also carries a code, so that its category can be matched without reading the text.
 */
export type ProjectError = {
  readonly code: ErrorCode;
  readonly what: string;
  readonly where: string;
  readonly why: string;
  readonly how: string;
};
