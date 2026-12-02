import { type Result } from "../core/result.ts";
import { fail, invalidSource, overflow, type TuffError } from "../core/tuff-error.ts";
import type { Token } from "../lexer/tokenize.ts";

/** Deepest allowed parenthesis nesting. Deeper input returns an error instead of exhausting the stack. */
const MAX_NESTING = 1000;

/** Values bound by let declarations in one block, keyed by name. */
type Scope = Map<string, number>;

/** Read position over the token list. */
interface Cursor {
  tokens: Token[];
  index: number;
  sourceLength: number;
  depth: number;
  /** Blocks currently being parsed, outermost first. */
  scopes: Scope[];
}

/** Parses the body of a group. Passed in so operand does not import the group parsers. */
type ParseGroup = (cursor: Cursor, closer: ")" | "}") => Result<number, TuffError>;

/**
 * Returns the closing character that a grouping opener requires.
 * @param token The token to check, if any.
 * @returns ")" for "(", "}" for "{", or undefined if the token opens no group.
 */
function closerFor(token: Token | undefined): ")" | "}" | undefined {
  if (token?.kind === "paren" && token.paren === "(") return ")";
  if (token?.kind === "brace" && token.brace === "{") return "}";
  return undefined;
}

/**
 * Reports whether a token is the given closing character.
 * @param token The token to check, if any.
 * @param closer The closing character the group requires.
 * @returns True if the token is that closing character.
 */
function isCloser(token: Token | undefined, closer: ")" | "}"): boolean {
  if (token?.kind === "paren") return token.paren === closer;
  return token?.kind === "brace" && token.brace === closer;
}

/**
 * Finds the value bound to a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The bound value, or undefined if no enclosing block declares the name.
 */
function lookup(scopes: Scope[], name: string): number | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const value = scopes[i]?.get(name);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Parses one let declaration and binds its name in the block's scope.
 * @param cursor The read position, at the let keyword.
 * @param scope The block's scope, which receives the name.
 * @returns Ok when the declaration is valid, or Err describing the failure.
 */
function declaration(cursor: Cursor, scope: Scope): Result<null, TuffError> {
  cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(
      nameToken?.position ?? cursor.sourceLength,
      'Expected a name after "let", but found an operator, a number, a bracket, or the end of the source.',
      'Write a name made of letters, digits and underscores, not starting with a digit, between "let" and "=".',
    );
  }

  if (scope.has(nameToken.name)) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is already declared in this block.`,
      "Rename one of the declarations, or remove the duplicate.",
    );
  }

  cursor.index++;
  const equals = cursor.tokens[cursor.index];

  if (equals?.kind !== "equals") {
    return invalidSource(
      equals?.position ?? cursor.sourceLength,
      `Expected "=" after the name "${nameToken.name}".`,
      `Write "=" and a value after the name, such as let ${nameToken.name} = 1;.`,
    );
  }

  cursor.index++;
  const value = expression(cursor);
  if (!value.ok) return value;

  const semicolon = cursor.tokens[cursor.index];

  if (semicolon?.kind !== "semicolon") {
    return invalidSource(
      semicolon?.position ?? cursor.sourceLength,
      `Expected ";" after the value of "${nameToken.name}".`,
      `End the declaration with ";", such as let ${nameToken.name} = 1;.`,
    );
  }

  cursor.index++;
  scope.set(nameToken.name, value.value);
  return { ok: true, value: null };
}

/**
 * Parses a braced block: zero or more let declarations, then a final expression that gives the block its value.
 * @param cursor The read position, just past the opening brace.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
function block(cursor: Cursor): Result<number, TuffError> {
  const scope: Scope = new Map();
  cursor.scopes.push(scope);

  while (cursor.tokens[cursor.index]?.kind === "let") {
    const declared = declaration(cursor, scope);
    if (!declared.ok) return declared;
  }

  const next = cursor.tokens[cursor.index];

  if (isCloser(next, "}")) {
    return invalidSource(
      next?.position ?? cursor.sourceLength,
      "This block ends without a final expression, so it has no value.",
      "Add an expression as the block's last item, such as a number or a name declared with let.",
    );
  }

  const result = expression(cursor);
  if (!result.ok) return result;
  cursor.scopes.pop();

  const after = cursor.tokens[cursor.index];

  if (after?.kind === "semicolon") {
    return invalidSource(
      after.position,
      'A block allows only let declarations before its final expression, so ";" cannot follow an expression here.',
      'Remove the expression, or declare it with "let name = ...;".',
    );
  }
  return result;
}

/**
 * Parses the body of a group: a block for braces, an expression for parentheses.
 * @param cursor The read position, just past the opening bracket.
 * @param closer The closing character the group requires.
 * @returns Ok with the group's value, or Err describing the failure.
 */
function groupBody(cursor: Cursor, closer: ")" | "}"): Result<number, TuffError> {
  return closer === "}" ? block(cursor) : expression(cursor);
}

/**
 * Parses one operand: a number, a declared name, or a group.
 * @param cursor The read position.
 * @param parseGroup Parses the body of a group.
 * @returns Ok with the operand's value, or Err describing the failure.
 */
function operand(cursor: Cursor, parseGroup: ParseGroup): Result<number, TuffError> {
  const token = cursor.tokens[cursor.index];
  const closer = closerFor(token);

  if (token && closer) {
    if (cursor.depth >= MAX_NESTING) {
      return invalidSource(
        token.position,
        "Groups are nested more than 1,000 levels deep, so the parser stops here to avoid exhausting the stack.",
        "Reduce the nesting to 1,000 levels or fewer.",
      );
    }
    cursor.index++;
    cursor.depth++;
    const inner = parseGroup(cursor, closer);
    cursor.depth--;
    if (!inner.ok) return inner;
    const close = cursor.tokens[cursor.index];

    if (!isCloser(close, closer)) {
      return invalidSource(
        close?.position ?? cursor.sourceLength,
        `Expected '${closer}' to close the group opened at position ${token.position}, but found a different token.`,
        `Add '${closer}' where the group should end, or remove the unmatched opener.`,
      );
    }
    cursor.index++;
    return inner;
  }

  if (token?.kind === "identifier") {
    const value = lookup(cursor.scopes, token.name);

    if (value === undefined) {
      return invalidSource(
        token.position,
        `Name "${token.name}" is not declared.`,
        `Declare it with "let ${token.name} = ...;" in this block or an enclosing one before using it.`,
      );
    }
    cursor.index++;
    return { ok: true, value };
  }

  if (token?.kind === "let") {
    return invalidSource(
      token.position,
      '"let" can only appear inside braces, where it declares a name for the expression that follows it.',
      "Wrap the declaration and the expression that uses it in braces, such as { let x = 1; x }.",
    );
  }

  if (token?.kind !== "number") {
    return invalidSource(
      token?.position ?? cursor.sourceLength,
      "Expected a number or a group here, but found an operator, a closing bracket, or the end of the source.",
      "Insert a number, or a parenthesized or braced expression, at this position.",
    );
  }
  cursor.index++;
  return { ok: true, value: token.value };
}

/**
 * Parses a run of operands joined by `*` and `/`.
 * @param cursor The read position.
 * @param parseGroup Parses the body of a group.
 * @returns Ok with the value, or Err describing the failure.
 */
function term(cursor: Cursor, parseGroup: ParseGroup): Result<number, TuffError> {
  const first = operand(cursor, parseGroup);
  if (!first.ok) return first;
  let value = first.value;

  for (;;) {
    const token = cursor.tokens[cursor.index];

    if (token?.kind !== "op" || (token.op !== "*" && token.op !== "/")) {
      return { ok: true, value };
    }
    cursor.index++;
    const right = operand(cursor, parseGroup);
    if (!right.ok) return right;

    if (token.op === "/" && right.value === 0) {
      return fail({
        kind: "division-by-zero",
        position: token.position,
        message: "The divisor is zero, and division by zero is undefined.",
        fix: "Change the divisor to a non-zero number.",
      });
    }
    const next = token.op === "*" ? value * right.value : Math.trunc(value / right.value);
    if (!Number.isSafeInteger(next)) return overflow(token.position, `${value} ${token.op} ${right.value}`);
    value = next;
  }
}

/**
 * Parses a full expression: terms joined by `+` and `-`.
 * @param cursor The read position.
 * @returns Ok with the value, or Err describing the failure.
 */
function expression(cursor: Cursor): Result<number, TuffError> {
  const first = term(cursor, groupBody);
  if (!first.ok) return first;
  let value = first.value;

  for (;;) {
    const token = cursor.tokens[cursor.index];

    if (token?.kind !== "op" || (token.op !== "+" && token.op !== "-")) {
      return { ok: true, value };
    }
    cursor.index++;
    const right = term(cursor, groupBody);
    if (!right.ok) return right;
    const next = token.op === "+" ? value + right.value : value - right.value;
    if (!Number.isSafeInteger(next)) return overflow(token.position, `${value} ${token.op} ${right.value}`);
    value = next;
  }
}

/**
 * Evaluates tokens with standard precedence: `*` and `/` bind tighter than `+` and `-`.
 * Division truncates toward zero.
 * @param tokens The tokens produced by tokenize.
 * @param sourceLength Length of the original source, used to position end-of-input errors.
 * @returns Ok with the value, or Err describing the failure.
 */
export function evaluate(tokens: Token[], sourceLength: number): Result<number, TuffError> {
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0, scopes: [] };
  const result = expression(cursor);
  if (!result.ok) return result;
  const leftover = tokens[cursor.index];
  if (leftover) return invalidSource(
      leftover.position,
      "This token follows a complete expression, so the source has no operator or group to combine it with.",
      "Remove the token, or add the operator or group that should combine with it.",
    );
  return result;
}
