import { textAt, type Token } from "../lex/tokenizer.ts";
import { ok, type Result, type TuffError } from "../errors.ts";
import {
  type Annotation,
  type Expr,
  type Statement,
} from "../ast.ts";
import { isIdentifier } from "../lex/tokenizer.ts";
import {
  whereAt,
  invalidAt,
  nestingTooDeepAt,
  MAX_NESTING_DEPTH,
  type Parse,
  type ExprRule,
} from "./parse-errors.ts";
import { parseAnnotation } from "./annotations.ts";
import { parseStatementValue, parseAssign, parseCompoundAssign, isElementAssign, isDerefAssign, parseDerefAssign, parseElementAssign, isFieldAssign, isThisCompound, isThisAssign, parseFieldAssign, isCompoundAssign } from "./assignments.ts";
import { type StatementParsed } from "./parse-errors.ts";
import { parseWhile, parseBody, parseBranchStatement, type StatementsParsed, type StatementsRule } from "./blocks.ts";
import { startsStatement, isStatementBlock, isIfStatement, isCallStatement } from "./block-ends.ts";
import { parseFunctionDecl } from "../declarations/functions.ts";

// Parses exactly one statement; see parseOneStatement.
// A function type such as &(I32, I32) => I32: scalar parameter types in parentheses, then a scalar result type.

function parseLet(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
): Result<StatementParsed, TuffError> {
  const mutable = textAt(tokens, pos + 1) === "mut";
  const nameIndex = mutable ? pos + 2 : pos + 1;
  const name = textAt(tokens, nameIndex);

  if (name === undefined || !isIdentifier(name)) {
    return invalidAt(
      tokens,
      nameIndex,
      "a name after 'let'",
      "Write a name such as x after 'let'.",
    );
  }

  let annotation: Annotation | undefined;
  let equalsIndex = nameIndex + 1;

  if (textAt(tokens, nameIndex + 1) === ":") {
    const parsedType = parseAnnotation(tokens, nameIndex + 2);

    if (!parsedType.ok) {
      return parsedType;
    }

    annotation = parsedType.value.annotation;
    equalsIndex = parsedType.value.next;
  }

  if (textAt(tokens, equalsIndex) !== "=") {
    return invalidAt(
      tokens,
      equalsIndex,
      "'=' after the name",
      "Write '=' and a value after the name.",
    );
  }

  const value = parseStatementValue(
    tokens,
    equalsIndex + 1,
    depth,
    expr,
    "let statement",
  );

  if (!value.ok) {
    return value;
  }

  return ok({
    statement: {
      kind: "let",
      name,
      mutable,
      annotation,
      value: value.value.value,
      where: whereAt(tokens, nameIndex),
    },
    next: value.value.next,
  });
}

// x op= value; reads x, applies op, and assigns the result: the same as x = x op value;.
// The "(condition)" after if or while, then its body.
// while (condition) body: runs the body while the condition holds.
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
// if (condition) body, with an optional else body; each body is braced or one unbraced statement.
// Parses exactly one statement at pos. Branches, loops, and blocks parse their bodies with statementsRule.
function parseOneStatement(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
  statementsRule: StatementsRule,
): Result<StatementParsed, TuffError> {
  const token = textAt(tokens, pos);

  if (token === "if") {
    return parseBranchStatement(
      tokens,
      pos,
      depth,
      expr,
      statementsRule,
      parseOneStatement,
    );
  }

  if (token === "while") {
    return parseWhile(
      tokens,
      pos,
      depth,
      expr,
      statementsRule,
      parseOneStatement,
    );
  }

  if (token === "{") {
    if (depth >= MAX_NESTING_DEPTH) {
      return nestingTooDeepAt(tokens, pos);
    }

    const block = parseBody(
      tokens,
      pos,
      depth,
      expr,
      statementsRule,
      parseOneStatement,
    );

    if (!block.ok) {
      return block;
    }

    return ok({
      statement: { kind: "scope", statements: block.value.statements },
      next: block.value.next,
    });
  }

  if (token === "return") {
    const value = parseStatementValue(tokens, pos + 1, depth, expr, "return");

    if (!value.ok) {
      return value;
    }

    return ok({
      statement: { kind: "return", value: value.value.value, where: whereAt(tokens, pos) },
      next: value.value.next,
    });
  }

  if (token === "let") {
    return parseLet(tokens, pos, depth, expr);
  }

  if (isCallStatement(tokens, pos)) {
    const call = expr(tokens, pos, depth);

    if (!call.ok) {
      return call;
    }

    return ok({
      statement: { kind: "expression", value: call.value.value },
      next: call.value.next + 1,
    });
  }

  if (token === "fn") {
    const declared = parseFunctionDecl(tokens, pos, [], expr, blockBody);

    if (!declared.ok) {
      return declared;
    }

    return ok({
      statement: { kind: "fn", decl: declared.value.decl },
      next: declared.value.next,
    });
  }

  if (isElementAssign(tokens, pos)) {
    return parseElementAssign(tokens, pos, depth, expr);
  }

  if (isDerefAssign(tokens, pos)) {
    return parseDerefAssign(tokens, pos, depth, expr);
  }

  if (isCompoundAssign(tokens, pos)) {
    return parseCompoundAssign(tokens, pos, depth, expr);
  }

  if (isThisCompound(tokens, pos)) {
    return parseCompoundAssign(tokens, pos + 2, depth, expr);
  }

  if (isThisAssign(tokens, pos)) {
    return parseAssign(tokens, pos + 2, depth, expr);
  }

  if (isFieldAssign(tokens, pos)) {
    return parseFieldAssign(tokens, pos, depth, expr);
  }

  return parseAssign(tokens, pos, depth, expr);
}

// True when a statement of any kind begins at pos.
function startsAnyStatement(tokens: Token[], pos: number): boolean {
  return startsStatement(tokens, pos) ||
    isElementAssign(tokens, pos) ||
    isDerefAssign(tokens, pos) ||
    isStatementBlock(tokens, pos) ||
    isIfStatement(tokens, pos);
}

function parseStatementList(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
): Result<StatementsParsed, TuffError> {
  const statements: Statement[] = [];
  let next = pos;

  while (startsAnyStatement(tokens, next)) {
    const parsed = parseOneStatement(
      tokens,
      next,
      depth,
      expr,
      parseStatementList,
    );

    if (!parsed.ok) {
      return parsed;
    }

    statements.push(parsed.value.statement);
    next = parsed.value.next;
  }

  return ok({ statements, next });
}

/**
 * The statements of a module at the top level, where a let may be marked out to export it.
 */
export interface ModuleStatements {
  /** The statements, in source order. */
  statements: Statement[];
  /** The names of the let statements marked out, in source order. */
  exports: string[];
  /** The index just after the last statement. */
  next: number;
}

/**
 * Parses the statements of a module from pos to the first token that starts no statement. Only top-level lets may be marked out.
 * @param tokens - The token list to parse.
 * @param pos - The index of the first statement.
 * @param expr - The expression rule used for values.
 * @returns The statements, the exported names, and the index after them, or the first error.
 */
export function moduleStatements(
  tokens: Token[],
  pos: number,
  expr: ExprRule,
): Result<ModuleStatements, TuffError> {
  const statements: Statement[] = [];
  const exports: string[] = [];
  let next = pos;

  while (textAt(tokens, next) === "out" || startsAnyStatement(tokens, next)) {
    const exported = textAt(tokens, next) === "out";
    const start = exported ? next + 1 : next;

    if (exported && textAt(tokens, start) !== "let") {
      return invalidAt(
        tokens,
        start,
        "'let' after 'out'",
        "Write out before a let statement, such as out let x = 1;.",
      );
    }

    const parsed = parseOneStatement(tokens, start, 0, expr, parseStatementList);

    if (!parsed.ok) {
      return parsed;
    }

    const { statement } = parsed.value;

    statements.push(statement);

    if (exported && statement.kind === "let") {
      exports.push(statement.name);
    }

    next = parsed.value.next;
  }

  return ok({ statements, exports, next });
}

/**
 * Parses a block body: any statements followed by the final expression.
 * @param tokens - The token list to parse.
 * @param pos - The index of the first token of the body.
 * @param depth - The number of groups enclosing this position.
 * @param expr - The expression rule used for values and the final expression.
 * @param emptyResult - The value a body gives when it ends without a final expression, or undefined when that is an error.
 * @returns The body as an expression, or a block when it has statements.
 */
export function blockBody(
  tokens: Token[],
  pos: number,
  depth: number,
  expr: ExprRule,
  emptyResult?: Expr,
): Parse {
  const list = parseStatementList(tokens, pos, depth, expr);

  if (!list.ok) {
    return list;
  }

  const { statements } = list.value;

  if (
    depth === 0 &&
    list.value.next === tokens.length &&
    statements.length > 0
  ) {
    return ok({
      value: {
        kind: "block",
        statements,
        result: { kind: "number", value: 0 },
      },
      next: list.value.next,
    });
  }

  if (emptyResult !== undefined && textAt(tokens, list.value.next) === "}" && statements.length > 0) {
    return ok({
      value: { kind: "block", statements, result: emptyResult },
      next: list.value.next,
    });
  }

  const result = expr(tokens, list.value.next, depth);

  if (!result.ok) {
    return result;
  }

  if (statements.length === 0) {
    return result;
  }

  return ok({
    value: { kind: "block", statements, result: result.value.value },
    next: result.value.next,
  });
}
