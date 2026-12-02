import { type Result } from "../core/result.ts";
import { invalidSource, type TuffError } from "../core/tuff-error.ts";
import type {
  AmpersandToken,
  CompareToken,
  IdentifierToken,
  IfToken,
  LetToken,
  LogicToken,
  NotToken,
  OpToken,
  Token,
} from "../lexer/tokenize.ts";
import type { Link } from "./ast.ts";
import { block, program, type ParsedBody } from "./block.ts";
import { type Cursor, describeFound, isCloser, lookupStatic, type Typed, type ValueType } from "./cursor.ts";
import { dereference } from "./reference.ts";

/** Deepest allowed nesting of groups and conditionals. Deeper input returns an error instead of exhausting the stack. */
const MAX_NESTING = 1000;

/** Returns the operator token if it belongs to one precedence level, or undefined. */
type Matcher = (token: Token | undefined) => OpToken | LogicToken | undefined;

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
 * Builds the error for input nested deeper than MAX_NESTING.
 * @param position Zero-based source index of the opener that exceeds the limit.
 * @returns A failed Result explaining the nesting limit.
 */
function nestingError(position: number): Result<Typed, TuffError> {
  return invalidSource(
    position,
    "Groups and conditionals are nested more than 1,000 levels deep, so the parser stops here to avoid exhausting the stack.",
    "Reduce the nesting to 1,000 levels or fewer.",
  );
}

/**
 * Reports an operand whose type does not match what its operator requires.
 * @param found The type of the operand.
 * @param required The type the operator requires.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns A failed Result naming the mismatch.
 */
function typeMismatch(found: ValueType, required: ValueType, position: number, op: string): Result<never, TuffError> {
  if (required === "number") {
    return invalidSource(
      position,
      `"${op}" needs numbers, but one of its operands is a ${found}.`,
      "Use a number here, or combine booleans with && and ||.",
    );
  }
  return invalidSource(
    position,
    `"${op}" needs booleans, but one of its operands is a ${found}.`,
    "Compare the number with == or != to get a boolean, such as x != 0.",
  );
}

/**
 * Parses the body of a group: a block for braces, an expression for parentheses.
 * @param cursor The read position, just past the opening bracket.
 * @param closer The closing character the group requires.
 * @returns Ok with the group's typed value, or Err describing the failure.
 */
function groupBody(cursor: Cursor, closer: ")" | "}"): Result<Typed, TuffError> {
  if (closer === "}") {
    const parsed = block(cursor, expression);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { expr: { kind: "block", body: parsed.value.body }, type: parsed.value.type } };
  }
  return expression(cursor);
}

/**
 * Parses a group that starts at an opening bracket, and checks that it closes with the matching bracket.
 * @param cursor The read position, at the opening bracket.
 * @param token The opening bracket token.
 * @param closer The closing character the group requires.
 * @returns Ok with the group's typed value, or Err describing the failure.
 */
function groupOperand(cursor: Cursor, token: Token, closer: ")" | "}"): Result<Typed, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  cursor.index++;
  cursor.depth++;
  const inner = groupBody(cursor, closer);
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

/**
 * Parses the condition and branches of an `if`: `if (condition) then else otherwise`.
 * @param cursor The read position, at the `if` keyword.
 * @param token The `if` keyword token.
 * @returns Ok with the conditional's typed value, or Err describing the failure.
 */
function conditional(cursor: Cursor, token: IfToken): Result<Typed, TuffError> {
  cursor.index++;
  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "paren" || open.paren !== "(") {
    return invalidSource(
      open?.position ?? cursor.sourceLength,
      `Expected "(" after "if", but found ${describeFound(open)}.`,
      "Write the condition in parentheses, such as if (x < 2) 1 else 2.",
    );
  }
  cursor.index++;
  const condition = expression(cursor);
  if (!condition.ok) return condition;

  const close = cursor.tokens[cursor.index];

  if (!isCloser(close, ")")) {
    return invalidSource(
      close?.position ?? cursor.sourceLength,
      `Expected ")" to close the condition of "if", but found ${describeFound(close)}.`,
      "Add \")\" after the condition, such as if (x < 2) 1 else 2.",
    );
  }
  cursor.index++;

  if (condition.value.type !== "boolean") {
    return invalidSource(
      token.position,
      'The condition of "if" must be a boolean, but it is a number.',
      "Compare the number to get a boolean, such as if (x != 0) ... else ....",
    );
  }

  const then = expression(cursor);
  if (!then.ok) return then;

  const elseToken = cursor.tokens[cursor.index];

  if (elseToken?.kind !== "else") {
    return invalidSource(
      elseToken?.position ?? cursor.sourceLength,
      `Expected "else" after the "if" branch, but found ${describeFound(elseToken)}.`,
      'Add "else" and a value after the branch, such as if (x < 2) 1 else 2.',
    );
  }
  cursor.index++;

  const otherwise = expression(cursor);
  if (!otherwise.ok) return otherwise;

  if (then.value.type !== otherwise.value.type) {
    return invalidSource(
      token.position,
      `The branches of "if" have different types: a ${then.value.type} and a ${otherwise.value.type}.`,
      "Make both branches produce a number, or both produce a boolean.",
    );
  }
  return {
    ok: true,
    value: {
      expr: {
        kind: "if",
        condition: condition.value.expr,
        then: then.value.expr,
        otherwise: otherwise.value.expr,
        position: token.position,
      },
      type: then.value.type,
    },
  };
}

/**
 * Parses an `if` in operand position, counting it toward the nesting limit.
 * @param cursor The read position, at the `if` keyword.
 * @param token The `if` keyword token.
 * @returns Ok with the conditional's typed value, or Err describing the failure.
 */
function ifOperand(cursor: Cursor, token: IfToken): Result<Typed, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  cursor.depth++;
  const result = conditional(cursor, token);
  cursor.depth--;
  return result;
}

/**
 * Resolves a name to the scalar bound by an enclosing let declaration.
 * @param cursor The read position, at the name.
 * @param token The identifier token being read.
 * @returns Ok with the typed name, or Err if no enclosing block declares it or it holds a reference.
 */
function nameOperand(cursor: Cursor, token: IdentifierToken): Result<Typed, TuffError> {
  const binding = lookupStatic(cursor.scopes, token.name);

  if (binding === undefined) {
    return invalidSource(
      token.position,
      `Name "${token.name}" is not declared.`,
      `Declare it with "let ${token.name} = ...;" in this block or an enclosing one before using it.`,
    );
  }

  if (binding.kind === "reference") {
    return invalidSource(
      token.position,
      `Name "${token.name}" holds a reference, and a reference cannot be used as a value.`,
      `Read the value it points to with *${token.name}.`,
    );
  }
  cursor.index++;
  return { ok: true, value: { expr: { kind: "name", name: token.name, position: token.position }, type: binding.type } };
}

/**
 * Reports a let keyword that appears where a value is expected.
 * @param token The let keyword token.
 * @returns A failed Result explaining where let is allowed.
 */
function misplacedLet(token: LetToken): Result<Typed, TuffError> {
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
function misplacedAmpersand(token: AmpersandToken): Result<Typed, TuffError> {
  return invalidSource(
    token.position,
    'The "&" starts a reference, which can only be declared with let.',
    "Declare the reference with let r = &x; and read it with *r.",
  );
}

/**
 * Applies `!` to the operand that follows it.
 * @param cursor The read position, at the exclamation mark.
 * @param token The exclamation mark token.
 * @returns Ok with the negation, or Err if the operand is a number.
 */
function negation(cursor: Cursor, token: NotToken): Result<Typed, TuffError> {
  cursor.index++;
  const inner = operand(cursor);
  if (!inner.ok) return inner;
  if (inner.value.type !== "boolean") return typeMismatch(inner.value.type, "boolean", token.position, "!");
  return {
    ok: true,
    value: { expr: { kind: "not", operand: inner.value.expr, position: token.position }, type: "boolean" },
  };
}

/**
 * Parses one operand: a literal, a declared name, a dereference, a negation, a group or a conditional.
 * @param cursor The read position.
 * @returns Ok with the typed operand, or Err describing the failure.
 */
function operand(cursor: Cursor): Result<Typed, TuffError> {
  const token = cursor.tokens[cursor.index];
  const closer = closerFor(token);

  if (token && closer) return groupOperand(cursor, token, closer);
  if (token?.kind === "not") return negation(cursor, token);
  if (token?.kind === "op" && token.op === "*") return dereference(cursor);
  if (token?.kind === "identifier") return nameOperand(cursor, token);
  if (token?.kind === "if") return ifOperand(cursor, token);
  if (token?.kind === "let") return misplacedLet(token);
  if (token?.kind === "ampersand") return misplacedAmpersand(token);

  if (token?.kind === "bool") {
    cursor.index++;
    return { ok: true, value: { expr: { kind: "literal", value: token.value }, type: "boolean" } };
  }

  if (token?.kind !== "number") {
    return invalidSource(
      token?.position ?? cursor.sourceLength,
      "Expected a number, true or false, or a group here, but found an operator, a closing bracket, or the end of the source.",
      "Insert a number, true or false, or a parenthesized or braced expression, at this position.",
    );
  }
  cursor.index++;
  return { ok: true, value: { expr: { kind: "literal", value: token.value }, type: "number" } };
}

/**
 * Builds a matcher for the operators of one precedence level.
 * @param ops The operators that belong to the level.
 * @returns A matcher that returns the token if its operator is one of ops, or undefined.
 */
function levelOf(...ops: string[]): Matcher {
  return (token) => {
    if (token?.kind !== "op" && token?.kind !== "logic") return undefined;
    return ops.includes(token.op) ? token : undefined;
  };
}

/**
 * Parses operands joined by one precedence level's operators, checking that every operand has the level's type.
 * @param cursor The read position.
 * @param parseOperand Parses an operand on either side of an operator.
 * @param matches Returns the token if it is an operator of this level.
 * @param required The type the level's operands and result have.
 * @returns Ok with the typed chain, or Err describing the failure.
 */
function foldLeft(
  cursor: Cursor,
  parseOperand: (cursor: Cursor) => Result<Typed, TuffError>,
  matches: Matcher,
  required: ValueType,
): Result<Typed, TuffError> {
  const first = parseOperand(cursor);
  if (!first.ok) return first;
  const links: Link[] = [];
  let leftType = first.value.type;

  for (;;) {
    const token = matches(cursor.tokens[cursor.index]);
    if (token === undefined) break;
    cursor.index++;

    const right = parseOperand(cursor);
    if (!right.ok) return right;
    if (leftType !== required) return typeMismatch(leftType, required, token.position, token.op);
    if (right.value.type !== required) return typeMismatch(right.value.type, required, token.position, token.op);
    links.push({ op: token.op, position: token.position, operand: right.value.expr });
    leftType = required;
  }

  if (links.length === 0) return first;
  return { ok: true, value: { expr: { kind: "chain", first: first.value.expr, links }, type: required } };
}

/**
 * Parses a run of operands joined by `*` and `/`.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
function term(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, operand, levelOf("*", "/"), "number");
}

/**
 * Parses terms joined by `+` and `-`.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
function additive(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, term, levelOf("+", "-"), "number");
}

/**
 * Checks two typed operands of a comparison and builds the comparison.
 * @param left The left operand.
 * @param right The right operand.
 * @param token The comparison operator token.
 * @returns Ok with the boolean comparison, or Err if the operands cannot be compared.
 */
function compareTyped(left: Typed, right: Typed, token: CompareToken): Result<Typed, TuffError> {
  if (token.op !== "==" && token.op !== "!=") {
    if (left.type !== "number" || right.type !== "number") {
      return invalidSource(
        token.position,
        `"${token.op}" orders numbers, but one of its operands is a boolean.`,
        "Use == or != to compare booleans, or order numbers only.",
      );
    }
  } else if (left.type !== right.type) {
    return invalidSource(
      token.position,
      `"${token.op}" needs both sides to have the same type, but found a ${left.type} and a ${right.type}.`,
      "Compare two numbers, or two booleans.",
    );
  }
  return {
    ok: true,
    value: {
      expr: { kind: "compare", left: left.expr, op: token.op, right: right.expr, position: token.position },
      type: "boolean",
    },
  };
}

/**
 * Parses an optional single comparison between two additive expressions.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
function comparison(cursor: Cursor): Result<Typed, TuffError> {
  const left = additive(cursor);
  if (!left.ok) return left;

  const token = cursor.tokens[cursor.index];
  if (token?.kind !== "compare") return left;
  cursor.index++;

  const right = additive(cursor);
  if (!right.ok) return right;
  return compareTyped(left.value, right.value, token);
}

/**
 * Parses comparisons joined by `&&`.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
function conjunction(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, comparison, levelOf("&&"), "boolean");
}

/**
 * Parses conjunctions joined by `||`, the lowest-precedence level. This is the full expression parser.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
function expression(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, conjunction, levelOf("||"), "boolean");
}

/**
 * Parses a whole program into a typed body, and rejects any tokens that follow the final expression.
 * @param tokens The tokens produced by tokenize.
 * @param sourceLength Length of the original source, used to position end-of-input errors.
 * @returns Ok with the parsed program, or Err describing the failure.
 */
export function parseProgram(tokens: Token[], sourceLength: number): Result<ParsedBody, TuffError> {
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0, scopes: [] };
  const result = program(cursor, expression);
  if (!result.ok) return result;
  const leftover = tokens[cursor.index];

  if (leftover) {
    return invalidSource(
      leftover.position,
      "This token follows a complete expression, so the source has no operator or group to combine it with.",
      "Remove the token, or add the operator or group that should combine with it.",
    );
  }
  return result;
}
