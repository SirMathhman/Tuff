import { textAt, type Token } from "./tokenizer.ts";
import { ok, type Result, type TuffError } from "../errors.ts";
import {
  type Expr,
  type Statement,
} from "../ast.ts";
import { intLiteralType, isDigits, isIdentifier } from "./tokenizer.ts";
import {
  whereAt,
  invalidAt,
  nestingTooDeepAt,
  MAX_NESTING_DEPTH,
  type ExprRule,
} from "./parse-errors.ts";
import { parseCondition } from "./conditions.ts";
import { isElementAssign, isDerefAssign, isFieldAssign, isThisCompound, isThisAssign, isCompoundAssign } from "./assignments.ts";
import { type StatementParsed } from "./parse-errors.ts";
import { closingOf } from "./tokenizer.ts";

/** A parsed statement list and the index after it. */
export interface StatementsParsed {
  /** The statements parsed, in source order. */
    statements: Statement[];
  /** The index just after the parsed part. */
    next: number;
}

export type StatementsRule = (
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
) => Result<StatementsParsed, TuffError>;

// Parses exactly one statement; see parseOneStatement.
export type OneStatementRule = (
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
  statementsRule: StatementsRule,
) => Result<StatementParsed, TuffError>;

// x op= value; reads x, applies op, and assigns the result: the same as x = x op value;.
// The "(condition)" after if or while, then its body.
/** A parsed condition and the body that follows it. */
export interface ConditionBody {
  /** The parsed condition expression. */
    condition: Expr;
  /** The statements of the body. */
    body: BodyParsed;
}

/**
 * Parses a parenthesized condition and the statement body that follows it.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for conditions and values.
 * @param statementsRule - The value to read.
 * @param oneRule - The value to read.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function parseConditionBody(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
  statementsRule: StatementsRule,
  oneRule: OneStatementRule,
): Result<ConditionBody, TuffError> {
  if (depth >= MAX_NESTING_DEPTH) {
    return nestingTooDeepAt(tokens, pos);
  }

  const condition = parseCondition(tokens, pos, depth, expr);

  if (!condition.ok) {
    return condition;
  }

  const body = parseBody(
    tokens,
    condition.value.next,
    depth,
    expr,
    statementsRule,
    oneRule,
  );

  if (!body.ok) {
    return body;
  }

  return ok({ condition: condition.value.value, body: body.value });
}

// while (condition) body: runs the body while the condition holds.
/**
 * Parses a while statement: while (cond) body.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for conditions and values.
 * @param statementsRule - The value to read.
 * @param oneRule - The value to read.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function parseWhile(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
  statementsRule: StatementsRule,
  oneRule: OneStatementRule,
): Result<StatementParsed, TuffError> {
  const loop = parseConditionBody(
    tokens,
    pos,
    depth,
    expr,
    statementsRule,
    oneRule,
  );

  if (!loop.ok) {
    return loop;
  }

  return ok({
    statement: {
      kind: "while",
      condition: loop.value.condition,
      body: loop.value.body.statements,
      where: whereAt(tokens, pos),
    },
    next: loop.value.body.next,
  });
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
    token === "let" ||
    token === "while" ||
    token === "return" ||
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

// A branch or loop body: a block's statements, or one unbraced statement other than let.
/** A parsed statement body and the index after it. */
export interface BodyParsed {
  /** The statements parsed, in source order. */
    statements: Statement[];
  // The index just after the body.
  /** The index just after the parsed part. */
    next: number;
}

/**
 * Parses a statement body: a braced block, or one unbraced statement.
 * @param tokens - The token list being parsed.
 * @param start - The index where the body starts.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for conditions and values.
 * @param statementsRule - The value to read.
 * @param oneRule - The value to read.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function parseBody(
  tokens: Token[],
  start: number,
  depth: number,
  expr: ExprRule,
  statementsRule: StatementsRule,
  oneRule: OneStatementRule,
): Result<BodyParsed, TuffError> {
  if (textAt(tokens, start) === "{") {
    const body = statementsRule(tokens, start + 1, depth + 1, expr);

    if (!body.ok) {
      return body;
    }

    if (textAt(tokens, body.value.next) !== "}") {
      return invalidAt(
        tokens,
        body.value.next,
        "'}' after the statements",
        "Close the statement block with '}'.",
      );
    }

    return ok({ statements: body.value.statements, next: body.value.next + 1 });
  }

  if (textAt(tokens, start) === "let") {
    return invalidAt(
      tokens,
      start,
      "a statement other than let as the body",
      "Wrap the let in braces, or use a statement that does not bind a name.",
    );
  }

  const single = oneRule(tokens, start, depth + 1, expr, statementsRule);

  if (!single.ok) {
    return single;
  }

  return ok({ statements: [single.value.statement], next: single.value.next });
}

// if (condition) body, with an optional else body; each body is braced or one unbraced statement.
/**
 * Parses an if statement whose branches are statements.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for conditions and values.
 * @param statementsRule - The value to read.
 * @param oneRule - The value to read.
 * @returns The result of the parse, or the first error, or a yes or no answer.
 */
export function parseBranchStatement(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
  statementsRule: StatementsRule,
  oneRule: OneStatementRule,
): Result<StatementParsed, TuffError> {
  const head = parseConditionBody(
    tokens,
    pos,
    depth,
    expr,
    statementsRule,
    oneRule,
  );

  if (!head.ok) {
    return head;
  }

  const then = head.value.body;

  if (textAt(tokens, then.next) !== "else") {
    return ok({
      statement: {
        kind: "branch",
        condition: head.value.condition,
        then: then.statements,
        otherwise: [],
        where: whereAt(tokens, pos),
      },
      next: then.next,
    });
  }

  const otherwise = parseBody(
    tokens,
    then.next + 1,
    depth,
    expr,
    statementsRule,
    oneRule,
  );

  if (!otherwise.ok) {
    return otherwise;
  }

  return ok({
    statement: {
      kind: "branch",
      condition: head.value.condition,
      then: then.statements,
      otherwise: otherwise.value.statements,
      where: whereAt(tokens, pos),
    },
    next: otherwise.value.next,
  });
}
