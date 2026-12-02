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

/**
 * The error for a name that no binding in scope declares. A function name read as a variable gets its own fix,
 * and declare says which 'let' form the fix uses: 'let' for a read, 'let mut' for an assignment.
 */
export function unknownName(
  name: string,
  where: string,
  options: { readonly isFunction: boolean; readonly declare: "let" | "let mut" },
): ProjectError {
  if (options.isFunction) {
    return {
      code: "name",
      what: `${JSON.stringify(name)} is a function, not a variable`,
      where,
      why: "A function is called with parentheses, so it cannot be read as a variable.",
      how: `Call it as ${name}(...) or this.${name}(...), with its arguments inside the parentheses.`,
    };
  }
  return {
    code: "name",
    what: `unknown variable ${JSON.stringify(name)}`,
    where,
    why:
      options.declare === "let mut"
        ? "Only a variable that has been declared with 'let mut' can be assigned, and no such binding exists."
        : "A variable can be used only after it is declared in the current block or an enclosing one, and no such binding exists.",
    how: `Declare it first with '${options.declare} ${name} = <expression>;' in this block or an enclosing one.`,
  };
}
