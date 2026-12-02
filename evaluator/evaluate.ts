import { type Result } from "../core/result.ts";
import { fail, invalidSource, overflow, type TuffError } from "../core/tuff-error.ts";
import type {
  AmpersandToken,
  CompareToken,
  IdentifierToken,
  LetToken,
  NotToken,
  Token,
} from "../lexer/tokenize.ts";
import { block, program } from "./block.ts";
import { type Cursor, isCloser, isReference, lookup, type Scalar } from "./cursor.ts";
import { dereference } from "./reference.ts";

/** Deepest allowed parenthesis nesting. Deeper input returns an error instead of exhausting the stack. */
const MAX_NESTING = 1000;

/** Parses the body of a group. Passed in so operand does not import the group parsers. */
type ParseGroup = (cursor: Cursor, closer: ")" | "}") => Result<Scalar, TuffError>;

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
 * Parses the body of a group: a block for braces, an expression for parentheses.
 * @param cursor The read position, just past the opening bracket.
 * @param closer The closing character the group requires.
 * @returns Ok with the group's value, or Err describing the failure.
 */
function groupBody(cursor: Cursor, closer: ")" | "}"): Result<Scalar, TuffError> {
  return closer === "}" ? block(cursor, expression) : expression(cursor);
}

/**
 * Resolves a name to the value bound by an enclosing let declaration.
 * @param cursor The read position, at the name.
 * @param token The identifier token being read.
 * @returns Ok with the bound value, or Err if no enclosing block declares the name.
 */
function identifierOperand(cursor: Cursor, token: IdentifierToken): Result<Scalar, TuffError> {
  const binding = lookup(cursor.scopes, token.name);

  if (binding === undefined) {
    return invalidSource(
      token.position,
      `Name "${token.name}" is not declared.`,
      `Declare it with "let ${token.name} = ...;" in this block or an enclosing one before using it.`,
    );
  }

  if (isReference(binding.value)) {
    return invalidSource(
      token.position,
      `Name "${token.name}" holds a reference, and a reference cannot be used as a value.`,
      `Read the value it points to with *${token.name}.`,
    );
  }
  cursor.index++;
  return { ok: true, value: binding.value };
}

/**
 * Reports a let keyword that appears where a value is expected.
 * @param token The let keyword token.
 * @returns A failed Result explaining where let is allowed.
 */
function misplacedLet(token: LetToken): Result<Scalar, TuffError> {
  return invalidSource(
    token.position,
    '"let" starts a declaration, so it can only come at the start of a block or the program, not where a value is expected.',
    "Move the declaration to the start of a block or the program, such as { let x = 1; x }.",
  );
}

/**
 * Reports an ampersand that appears where a value is expected.
 * @param token The ampersand token.
 * @returns A failed Result explaining where references may appear.
 */
function misplacedAmpersand(token: AmpersandToken): Result<Scalar, TuffError> {
  return invalidSource(
    token.position,
    'The "&" starts a reference, which can only be declared with let.',
    "Declare the reference with let r = &x; and read it with *r.",
  );
}

/**
 * Narrows a scalar to a number for an arithmetic operator, or reports why it cannot be used.
 * @param value The operand's value.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns Ok with the number, or Err if the value is a boolean.
 */
function numberOperand(value: Scalar, position: number, op: string): Result<number, TuffError> {
  if (typeof value === "number") return { ok: true, value };
  return invalidSource(
    position,
    `"${op}" needs numbers, but one of its operands is a boolean.`,
    "Use a number here, or combine booleans with && and ||.",
  );
}

/**
 * Narrows a scalar to a boolean for a logical operator, or reports why it cannot be used.
 * @param value The operand's value.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns Ok with the boolean, or Err if the value is a number.
 */
function booleanOperand(value: Scalar, position: number, op: string): Result<boolean, TuffError> {
  if (typeof value === "boolean") return { ok: true, value };
  return invalidSource(
    position,
    `"${op}" needs booleans, but one of its operands is a number.`,
    "Compare the number with == or != to get a boolean, such as x != 0.",
  );
}

/**
 * Applies `!` to the operand that follows it.
 * @param cursor The read position, at the exclamation mark.
 * @param token The exclamation mark token.
 * @param parseGroup Parses the body of a group.
 * @returns Ok with the negated boolean, or Err if the operand is a number.
 */
function negation(cursor: Cursor, token: NotToken, parseGroup: ParseGroup): Result<Scalar, TuffError> {
  cursor.index++;
  const inner = operand(cursor, parseGroup);
  if (!inner.ok) return inner;
  const boolean = booleanOperand(inner.value, token.position, "!");
  if (!boolean.ok) return boolean;
  return { ok: true, value: !boolean.value };
}

/**
 * Parses one operand: a literal, a declared name, a dereference, a negation, or a group.
 * @param cursor The read position.
 * @param parseGroup Parses the body of a group.
 * @returns Ok with the operand's value, or Err describing the failure.
 */
function operand(cursor: Cursor, parseGroup: ParseGroup): Result<Scalar, TuffError> {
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

  if (token?.kind === "not") return negation(cursor, token, parseGroup);
  if (token?.kind === "op" && token.op === "*") return dereference(cursor);
  if (token?.kind === "identifier") return identifierOperand(cursor, token);
  if (token?.kind === "let") return misplacedLet(token);
  if (token?.kind === "ampersand") return misplacedAmpersand(token);

  if (token?.kind === "bool") {
    cursor.index++;
    return { ok: true, value: token.value };
  }

  if (token?.kind !== "number") {
    return invalidSource(
      token?.position ?? cursor.sourceLength,
      "Expected a number, true or false, or a group here, but found an operator, a closing bracket, or the end of the source.",
      "Insert a number, true or false, or a parenthesized or braced expression, at this position.",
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
function term(cursor: Cursor, parseGroup: ParseGroup): Result<Scalar, TuffError> {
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

    const left = numberOperand(value, token.position, token.op);
    if (!left.ok) return left;
    const divisor = numberOperand(right.value, token.position, token.op);
    if (!divisor.ok) return divisor;

    if (token.op === "/" && divisor.value === 0) {
      return fail({
        kind: "division-by-zero",
        position: token.position,
        message: "The divisor is zero, and division by zero is undefined.",
        fix: "Change the divisor to a non-zero number.",
      });
    }
    const next = token.op === "*" ? left.value * divisor.value : Math.trunc(left.value / divisor.value);

    if (!Number.isSafeInteger(next)) {
      return overflow(token.position, `${left.value} ${token.op} ${divisor.value}`);
    }
    value = next;
  }
}

/**
 * Parses terms joined by `+` and `-`.
 * @param cursor The read position.
 * @returns Ok with the value, or Err describing the failure.
 */
function additive(cursor: Cursor): Result<Scalar, TuffError> {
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

    const left = numberOperand(value, token.position, token.op);
    if (!left.ok) return left;
    const addend = numberOperand(right.value, token.position, token.op);
    if (!addend.ok) return addend;

    const next = token.op === "+" ? left.value + addend.value : left.value - addend.value;

    if (!Number.isSafeInteger(next)) {
      return overflow(token.position, `${left.value} ${token.op} ${addend.value}`);
    }
    value = next;
  }
}

/**
 * Applies a comparison operator to two scalars of matching type.
 * @param left The left operand.
 * @param right The right operand.
 * @param token The comparison operator token.
 * @returns Ok with the boolean result, or Err if the operands cannot be compared.
 */
function compareValues(left: Scalar, right: Scalar, token: CompareToken): Result<Scalar, TuffError> {
  if (token.op !== "==" && token.op !== "!=") {
    if (typeof left !== "number" || typeof right !== "number") {
      return invalidSource(
        token.position,
        `"${token.op}" orders numbers, but one of its operands is a boolean.`,
        "Use == or != to compare booleans, or order numbers only.",
      );
    }
    const ordered =
      token.op === "<" ? left < right : token.op === "<=" ? left <= right : token.op === ">" ? left > right : left >= right;
    return { ok: true, value: ordered };
  }

  if (typeof left !== typeof right) {
    return invalidSource(
      token.position,
      `"${token.op}" needs both sides to have the same type, but found a ${typeof left} and a ${typeof right}.`,
      "Compare two numbers, or two booleans.",
    );
  }
  const equal = left === right;
  return { ok: true, value: token.op === "==" ? equal : !equal };
}

/**
 * Parses an optional single comparison between two additive expressions.
 * @param cursor The read position.
 * @returns Ok with the value, or Err describing the failure.
 */
function comparison(cursor: Cursor): Result<Scalar, TuffError> {
  const left = additive(cursor);
  if (!left.ok) return left;

  const token = cursor.tokens[cursor.index];
  if (token?.kind !== "compare") return left;
  cursor.index++;

  const right = additive(cursor);
  if (!right.ok) return right;
  return compareValues(left.value, right.value, token);
}

/**
 * Parses comparisons joined by `&&`. Both sides are always evaluated, so errors on either side are reported.
 * @param cursor The read position.
 * @returns Ok with the value, or Err describing the failure.
 */
function conjunction(cursor: Cursor): Result<Scalar, TuffError> {
  const first = comparison(cursor);
  if (!first.ok) return first;
  let value = first.value;

  for (;;) {
    const token = cursor.tokens[cursor.index];
    if (token?.kind !== "logic" || token.op !== "&&") return { ok: true, value };
    cursor.index++;

    const right = comparison(cursor);
    if (!right.ok) return right;
    const left = booleanOperand(value, token.position, "&&");
    if (!left.ok) return left;
    const other = booleanOperand(right.value, token.position, "&&");
    if (!other.ok) return other;
    value = left.value && other.value;
  }
}

/**
 * Parses conjunctions joined by `||`, the lowest-precedence level. This is the full expression parser.
 * Division truncates toward zero, and a boolean result is returned as-is.
 * @param cursor The read position.
 * @returns Ok with the value, or Err describing the failure.
 */
function expression(cursor: Cursor): Result<Scalar, TuffError> {
  const first = conjunction(cursor);
  if (!first.ok) return first;
  let value = first.value;

  for (;;) {
    const token = cursor.tokens[cursor.index];
    if (token?.kind !== "logic" || token.op !== "||") return { ok: true, value };
    cursor.index++;

    const right = conjunction(cursor);
    if (!right.ok) return right;
    const left = booleanOperand(value, token.position, "||");
    if (!left.ok) return left;
    const other = booleanOperand(right.value, token.position, "||");
    if (!other.ok) return other;
    value = left.value || other.value;
  }
}

/**
 * Evaluates tokens with standard precedence: `!`, then `*` and `/`, then `+` and `-`, then comparisons,
 * then `&&`, then `||`. A boolean program result is an exit code of 1 for true and 0 for false.
 * @param tokens The tokens produced by tokenize.
 * @param sourceLength Length of the original source, used to position end-of-input errors.
 * @returns Ok with the exit code, or Err describing the failure.
 */
export function evaluate(tokens: Token[], sourceLength: number): Result<number, TuffError> {
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0, scopes: [] };
  const result = program(cursor, expression);
  if (!result.ok) return result;
  const leftover = tokens[cursor.index];
  if (leftover) return invalidSource(
      leftover.position,
      "This token follows a complete expression, so the source has no operator or group to combine it with.",
      "Remove the token, or add the operator or group that should combine with it.",
    );
  const exitCode = typeof result.value === "boolean" ? (result.value ? 1 : 0) : result.value;
  return { ok: true, value: exitCode };
}
