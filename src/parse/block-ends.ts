import { textAt, type Token } from "../lex/tokenizer.ts";
import { intLiteralType, isDigits, isIdentifier } from "../lex/tokenizer.ts";
import { isElementAssign, isDerefAssign, isFieldAssign, isThisCompound, isThisAssign, isCompoundAssign } from "./assignments.ts";
import { closingOf } from "../lex/tokenizer.ts";

export type IfEndRule = (tokens: Token[], pos: number) => number | undefined;

/** Where a statement body ends, and whether it is braced. */
export interface BodyEnd {
  // The index just after the body.
  /** The index just after the parsed part. */
    next: number;
  // True for a { } block, whose last statement must end with ";" to count as a statement.
  /** True when the body is a braced block. */
    braced: boolean;
}

/**
 * Reports whether a token may follow a statement block, so the block ends a statement.
 * @param token - The token to test.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function canFollowStatementBlock(token: string | undefined): boolean {
  return (
    token === "let" ||
    token === "(" ||
    token === "{" ||
    token === "}" ||
    token === "if" ||
    token === "while" ||
    (token !== undefined &&
      (isDigits(token) ||
        intLiteralType(token) !== undefined ||
        isIdentifier(token)))
  );
}

// A "{" starts a statement block when its contents begin with a statement and
// the token after its closing "}" can start a statement, an expression, or end
// an enclosing block. A block followed by an operator is a value, as in
// "{ let x = 2; x } * 4".
/**
 * Reports whether a brace at a position opens a statement block rather than a record or an expression block.
 * @param tokens - The token list being parsed.
 * @param open - The index of the opening brace.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function isStatementBlock(tokens: Token[], open: number): boolean {
  if (
    textAt(tokens, open) !== "{" ||
    (!startsStatement(tokens, open + 1) && !isIfStatement(tokens, open + 1))
  ) {
    return false;
  }

  const close = closingOf(tokens, open, "{", "}");

  if (close === undefined) {
    return false;
  }

  const follower = textAt(tokens, close + 1);

  if (close + 1 >= tokens.length) {
    return textAt(tokens, close - 1) === ";";
  }

  return canFollowStatementBlock(follower);
}

// An "if" is a statement when its branches are statement blocks (each ends
// with ";") and the token after the whole if cannot continue an expression.
// A following operator makes the whole if an expression. The else is optional.
/**
 * Reports whether a token continues an expression, such as an operator.
 * @param token - The token to test.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function continuesExpression(token: string | undefined): boolean {
  return token === "+" || token === "-" || token === "*";
}

// The index just after a statement that ends at its first ";" outside any brackets, or undefined.
/**
 * Finds where an unbraced statement body ends.
 * @param tokens - The token list being parsed.
 * @param start - The index where the body starts.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function simpleStatementEnd(
  tokens: Token[],
  start: number,
): number | undefined {
  let depth = 0;
  let index = start;

  while (index < tokens.length) {
    const token = textAt(tokens, index);

    if (token === "(" || token === "[" || token === "{") {
      depth += 1;
    } else if (token === ")" || token === "]" || token === "}") {
      depth -= 1;

      if (depth < 0) {
        return undefined;
      }
    } else if (token === ";" && depth === 0) {
      return index + 1;
    }

    index += 1;
  }

  return undefined;
}

// Where the body that starts at start ends. An if inside the body is measured by ifRule, which is passed in
// rather than named, so the recursion does not close a cycle of functions.
/**
 * Finds where a statement body ends, whether it is braced or not.
 * @param tokens - The token list being parsed.
 * @param start - The index where the body starts.
 * @param ifRule - The value to read.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function bodyEnd(
  tokens: Token[],
  start: number,
  ifRule: IfEndRule,
): BodyEnd | undefined {
  const token = textAt(tokens, start);

  if (token === "{") {
    const close = closingOf(tokens, start, "{", "}");

    return close === undefined ? undefined : { next: close + 1, braced: true };
  }

  if (token === "if") {
    const end = ifRule(tokens, start);

    return end === undefined ? undefined : { next: end, braced: false };
  }

  if (token === "while") {
    const closing = closingOf(tokens, start + 1, "(", ")");
    const body =
      closing === undefined ? undefined : bodyEnd(tokens, closing + 1, ifRule);

    return body === undefined ? undefined : { next: body.next, braced: false };
  }

  if (
    token === "let" ||
    startsStatement(tokens, start) ||
    isElementAssign(tokens, start) ||
    isDerefAssign(tokens, start)
  ) {
    const end = simpleStatementEnd(tokens, start);

    return end === undefined ? undefined : { next: end, braced: false };
  }

  return undefined;
}

// The index just after the if statement at pos, or undefined when the tokens there are not an if
// statement. An if whose branches begin like an expression, such as if (c) 1 else 2, is not a statement.
// The then and else branches may each be a block or one statement, including let, which parseBody rejects.
/**
 * Finds where an if statement ends.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function ifStatementEnd(tokens: Token[], pos: number): number | undefined {
  if (textAt(tokens, pos) !== "if" || textAt(tokens, pos + 1) !== "(") {
    return undefined;
  }

  const closing = closingOf(tokens, pos + 1, "(", ")");

  if (closing === undefined) {
    return undefined;
  }

  const then = bodyEnd(tokens, closing + 1, ifStatementEnd);

  if (
    then === undefined ||
    (then.braced && textAt(tokens, then.next - 2) !== ";")
  ) {
    return undefined;
  }

  if (textAt(tokens, then.next) !== "else") {
    return continuesExpression(textAt(tokens, then.next))
      ? undefined
      : then.next;
  }

  const otherwise = bodyEnd(tokens, then.next + 1, ifStatementEnd);

  if (
    otherwise === undefined ||
    (otherwise.braced && textAt(tokens, otherwise.next - 2) !== ";")
  ) {
    return undefined;
  }

  return continuesExpression(textAt(tokens, otherwise.next))
    ? undefined
    : otherwise.next;
}

/**
 * Reports whether a position starts an if statement.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function isIfStatement(tokens: Token[], pos: number): boolean {
  return ifStatementEnd(tokens, pos) !== undefined;
}

// An assignment to one element, as in array[0] = 5; : a name, a bracketed index, and "=".
// A write through a reference: *name = expr;
// A field assignment such as pt.x = 5; : a name, a field name, and "=" after the dot.
// this.x += 5; (or -=, *=, /=) changes the binding x, exactly as x += 5; does.
// this.x = 5; assigns the binding x, exactly as x = 5; does.
// A compound assignment such as x += 1; : a name followed by an operator and "=".

/**
 * Reports whether the token at a position starts a statement in a statement list.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function startsStatement(tokens: Token[], pos: number): boolean {
  const token = textAt(tokens, pos);

  return (
    isCallStatement(tokens, pos) ||
    token === "let" ||
    token === "while" ||
    token === "return" ||
    token === "fn" ||
    isThisAssign(tokens, pos) ||
    isThisCompound(tokens, pos) ||
    (token !== undefined &&
      isIdentifier(token) &&
      (textAt(tokens, pos + 1) === "=" ||
        isCompoundAssign(tokens, pos) ||
        isFieldAssign(tokens, pos)))
  );
}

/**
 * Reports whether a call at pos is a statement: a name, a parenthesized argument list, and then ';'.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token.
 * @returns True when the tokens there are a call that ends with ';'.
 */
export function isCallStatement(tokens: Token[], pos: number): boolean {
  if (!isIdentifier(textAt(tokens, pos) ?? "")) {
    return false;
  }

  let next = pos + 1;

  while (textAt(tokens, next) === "." && isIdentifier(textAt(tokens, next + 1) ?? "")) {
    next += 2;
  }

  if (textAt(tokens, next) !== "(") {
    return false;
  }

  const close = closingOf(tokens, next, "(", ")");

  return close !== undefined && textAt(tokens, close + 1) === ";";
}
