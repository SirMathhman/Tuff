import { textAt, type Token } from "../lex/tokenizer.ts";
import { ok, type Result, type TuffError } from "../errors.ts";
import {
  type Expr,
  type Statement,
} from "../ast.ts";
import {
  whereAt,
  invalidAt,
  nestingTooDeepAt,
  MAX_NESTING_DEPTH,
  type ExprRule,
} from "./parse-errors.ts";
import { parseCondition } from "./expressions/conditions.ts";
import { type StatementParsed } from "./parse-errors.ts";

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
// A "{" starts a statement block when its contents begin with a statement and
// the token after its closing "}" can start a statement, an expression, or end
// an enclosing block. A block followed by an operator is a value, as in
// "{ let x = 2; x } * 4".
// An "if" is a statement when its branches are statement blocks (each ends
// with ";") and the token after the whole if cannot continue an expression.
// A following operator makes the whole if an expression. The else is optional.
// The index just after a statement that ends at its first ";" outside any brackets, or undefined.
// Where the body that starts at start ends. An if inside the body is measured by ifRule, which is passed in
// rather than named, so the recursion does not close a cycle of functions.
// The index just after the if statement at pos, or undefined when the tokens there are not an if
// statement. An if whose branches begin like an expression, such as if (c) 1 else 2, is not a statement.
// The then and else branches may each be a block or one statement, including let, which parseBody rejects.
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
