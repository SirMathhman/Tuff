import { textAt, type Token } from "../lex/tokenizer.ts";
import { ok, type Result, type TuffError } from "../errors.ts";
import {
  type Link,
} from "../ast.ts";
import { isIdentifier } from "../lex/tokenizer.ts";
import {
  whereAt,
  invalidAt,
  type Parse,
  type ExprRule,
} from "./parse-errors.ts";
import { type StatementParsed } from "./parse-errors.ts";
import { closingOf } from "../lex/tokenizer.ts";

/**
 * Parses the value of a statement that must end with a semicolon.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for values.
 * @param keyword - The value to read.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function parseStatementValue(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
  keyword: string,
): Parse {
  const value = expr(tokens, pos, depth);

  if (!value.ok) {
    return value;
  }

  if (textAt(tokens, value.value.next) !== ";") {
    return invalidAt(
      tokens,
      value.value.next,
      "';' after the value",
      `End the ${keyword} with ';'.`,
    );
  }

  return ok({ value: value.value.value, next: value.value.next + 1 });
}

/**
 * Parses a plain assignment, name = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for values.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function parseAssign(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
): Result<StatementParsed, TuffError> {
  const name = textAt(tokens, pos) ?? "";
  const value = parseStatementValue(tokens, pos + 2, depth, expr, "assignment");

  if (!value.ok) {
    return value;
  }

  return ok({
    statement: {
      kind: "assign",
      name,
      value: value.value.value,
      where: whereAt(tokens, pos),
    },
    next: value.value.next,
  });
}

// x op= value; reads x, applies op, and assigns the result: the same as x = x op value;.
/**
 * Parses a compound assignment, name op= value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for values.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function parseCompoundAssign(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
): Result<StatementParsed, TuffError> {
  const op = compoundOpAt(textAt(tokens, pos + 1));

  if (op === undefined) {
    return invalidAt(
      tokens,
      pos + 1,
      "a compound operator",
      "Use +=, -=, *=, or /=.",
    );
  }

  const value = parseStatementValue(tokens, pos + 2, depth, expr, "assignment");

  if (!value.ok) {
    return value;
  }

  const name = textAt(tokens, pos);
  const where = whereAt(tokens, pos);
  const read = { kind: "reference" as const, name, where };
  const link = {
    op,
    operand: value.value.value,
    where: whereAt(tokens, pos + 1),
  };

  return ok({
    statement: {
      kind: "assign",
      name,
      value: { kind: "chain", first: read, links: [link] },
      where,
    },
    next: value.value.next,
  });
}

// An assignment to one element, as in array[0] = 5; : a name, a bracketed index, and "=".
/**
 * Reports whether a statement is an element assignment, name[index] = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function isElementAssign(tokens: Token[], pos: number): boolean {
  if (!isIdentifier(textAt(tokens, pos)) || textAt(tokens, pos + 1) !== "[") {
    return false;
  }

  const closing = closingOf(tokens, pos + 1, "[", "]");

  return closing !== undefined && textAt(tokens, closing + 1) === "=";
}

// A write through a reference: *name = expr;
/**
 * Reports whether a statement is a write through a reference, *name = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function isDerefAssign(tokens: Token[], pos: number): boolean {
  return (
    textAt(tokens, pos) === "*" &&
    isIdentifier(textAt(tokens, pos + 1)) &&
    textAt(tokens, pos + 2) === "="
  );
}

/**
 * Parses a write through a mutable reference, *name = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for values.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function parseDerefAssign(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
): Result<StatementParsed, TuffError> {
  const value = parseStatementValue(tokens, pos + 3, depth, expr, "assignment");

  if (!value.ok) {
    return value;
  }

  return ok({
    statement: {
      kind: "derefAssign",
      name: textAt(tokens, pos + 1),
      value: value.value.value,
      where: whereAt(tokens, pos),
    },
    next: value.value.next,
  });
}

/**
 * Parses an element assignment, name[index] = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for values.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function parseElementAssign(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
): Result<StatementParsed, TuffError> {
  const closing = closingOf(tokens, pos + 1, "[", "]") ?? pos + 1;
  const index = expr(tokens, pos + 2, depth + 1);

  if (!index.ok) {
    return index;
  }

  if (index.value.next !== closing) {
    return invalidAt(
      tokens,
      index.value.next,
      "']' after the index",
      "Close the index with ']'.",
    );
  }

  const value = parseStatementValue(
    tokens,
    closing + 2,
    depth,
    expr,
    "element assignment",
  );

  if (!value.ok) {
    return value;
  }

  return ok({
    statement: {
      kind: "element",
      name: textAt(tokens, pos),
      index: index.value.value,
      value: value.value.value,
      where: whereAt(tokens, pos),
    },
    next: value.value.next,
  });
}

/**
 * The arithmetic operator a compound assignment token names.
 * @param token - The token to test.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function compoundOpAt(token: string | undefined): Link["op"] | undefined {
  return token === "+="
    ? "+"
    : token === "-="
      ? "-"
      : token === "*="
        ? "*"
        : token === "/="
          ? "/"
          : undefined;
}

// A field assignment such as pt.x = 5; : a name, a field name, and "=" after the dot.
/**
 * Reports whether a statement is a field assignment, name.field = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function isFieldAssign(tokens: Token[], pos: number): boolean {
  return (
    isIdentifier(textAt(tokens, pos)) &&
    textAt(tokens, pos + 1) === "." &&
    isIdentifier(textAt(tokens, pos + 2)) &&
    textAt(tokens, pos + 3) === "="
  );
}

// this.x += 5; (or -=, *=, /=) changes the binding x, exactly as x += 5; does.
/**
 * Reports whether a statement is a compound assignment through this, this.name op= value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function isThisCompound(tokens: Token[], pos: number): boolean {
  return (
    textAt(tokens, pos) === "this" &&
    textAt(tokens, pos + 1) === "." &&
    isIdentifier(textAt(tokens, pos + 2)) &&
    compoundOpAt(textAt(tokens, pos + 3)) !== undefined
  );
}

// this.x = 5; assigns the binding x, exactly as x = 5; does.
/**
 * Reports whether a statement is an assignment through this, this.name = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function isThisAssign(tokens: Token[], pos: number): boolean {
  return (
    textAt(tokens, pos) === "this" &&
    textAt(tokens, pos + 1) === "." &&
    isIdentifier(textAt(tokens, pos + 2)) &&
    textAt(tokens, pos + 3) === "="
  );
}

/**
 * Parses a field assignment, name.field = value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for values.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function parseFieldAssign(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
): Result<StatementParsed, TuffError> {
  const value = parseStatementValue(
    tokens,
    pos + 4,
    depth,
    expr,
    "field assignment",
  );

  if (!value.ok) {
    return value;
  }

  return ok({
    statement: {
      kind: "fieldAssign",
      name: textAt(tokens, pos),
      field: textAt(tokens, pos + 2),
      value: value.value.value,
      where: whereAt(tokens, pos),
    },
    next: value.value.next,
  });
}

// A compound assignment such as x += 1; : a name followed by an operator and "=".
/**
 * Reports whether a statement is a compound assignment, name op= value;.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the statement.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function isCompoundAssign(tokens: Token[], pos: number): boolean {
  return (
    isIdentifier(textAt(tokens, pos)) &&
    compoundOpAt(textAt(tokens, pos + 1)) !== undefined
  );
}
