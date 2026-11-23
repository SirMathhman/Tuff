import { textAt, type Token } from "../../lex/tokenizer.ts";
import {
  ok,
} from "../../errors.ts";
import {
  type CompareOp,
  type Link,
  type LogicalOp,
} from "../../ast.ts";
import {
  whereAt,
  type Parse,
  type ParseRules,
} from "../parse-errors.ts";
import { parseFactor } from "./primary.ts";
import { parseAnnotation } from "../annotations.ts";

// Grammar, implemented by the functions below:
//   program   := body
//   body      := statement* expr
//   statement := "let" "mut"? name "=" expr ";" | name "=" expr ";" | "{" statement* "}"
//   expr      := or
//   or        := and ("||" and)*
//   and       := comparison ("&&" comparison)*
//   comparison := sum (cmp sum)?
//   sum       := term (("+" | "-") term)*
//   term      := factor (("*" | "/") factor)*
//   factor    := "-" primary | "!" factor | primary
//   primary   := number | "true" | "false" | name | "(" expr ")" | "{" body "}"
//              | "if" "(" expr ")" expr "else" comparison
// A name starts with a letter or underscore and continues with letters,
// digits, or underscores; "let" and "mut" are reserved. The parser builds an
// AST; the evaluator computes its value. Rules that would close a cycle receive
// the rules they need as a parameter (ParseRules), so no function calls a rule
// by name in a cycle.

function operatorAt(
  token: string | undefined,
  allowed: Link["op"][],
): Link["op"] | undefined {
  return allowed.find((candidate) => candidate === token);
}

function parseChain(
  tokens: Token[],
  pos: number,
  allowed: Link["op"][],
  operand: (next: number) => Parse,
): Parse {
  const first = operand(pos);

  if (!first.ok) {
    return first;
  }

  const links: Link[] = [];
  let next = first.value.next;
  let op = operatorAt(textAt(tokens, next), allowed);

  while (op !== undefined) {
    const right = operand(next + 1);

    if (!right.ok) {
      return right;
    }

    links.push({
      op,
      operand: right.value.value,
      where: whereAt(tokens, next),
    });
    next = right.value.next;
    op = operatorAt(textAt(tokens, next), allowed);
  }

  return ok({
    value:
      links.length === 0
        ? first.value.value
        : { kind: "chain", first: first.value.value, links },
    next,
  });
}

// Decodes backslash escapes in the body of a string; undefined for an unknown escape.
// A call such as add(3I32, 4I32): a name, then comma-separated argument expressions in parentheses.
// A primary followed by any number of index suffixes, as in grid[0][1].
// A record literal starts with "{", a field name, and ":", which no block can begin with.
// { name : value, name : value }: each field name is used once. Returns the fields and the index after "}".
// A borrow of a declared name: &name, or &mut name for a writable reference.
// A sized literal such as 100U8 at pos. A minus sign folds into a signed literal, so -128I8 is in range,
// but a minus before an unsigned literal stays a unary operator, which rejects unsigned values.

function parseTerm(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  return parseChain(tokens, pos, ["*", "/"], (next) =>
    parseFactor(tokens, next, depth, rules),
  );
}

function parseShift(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  return parseChain(tokens, pos, ["<<", ">>"], (next) =>
    parseSum(tokens, next, depth, rules),
  );
}

function parseSum(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  return parseChain(tokens, pos, ["+", "-"], (next) =>
    parseTerm(tokens, next, depth, rules),
  );
}

const COMPARISONS: CompareOp[] = ["<", "<=", ">", ">=", "==", "!="];

function comparisonAt(token: string | undefined): CompareOp | undefined {
  return COMPARISONS.find((candidate) => candidate === token);
}

/**
 * Parses a comparison: a sum, optionally followed by one comparison operator and a sum.
 * @param tokens - The token list to parse.
 * @param pos - The index of the first token of the expression.
 * @param depth - The number of groups enclosing this position.
 * @param rules - The rules this parse needs from above.
 * @returns The expression tree and the index of the next unread token, or an error.
 */
function parseComparison(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  const left = parseShift(tokens, pos, depth, rules);

  if (!left.ok) {
    return left;
  }

  if (textAt(tokens, left.value.next) === "is") {
    const annotation = parseAnnotation(tokens, left.value.next + 1);

    if (!annotation.ok) {
      return annotation;
    }

    return ok({
      value: {
        kind: "is",
        value: left.value.value,
        annotation: annotation.value.annotation,
        where: whereAt(tokens, left.value.next),
      },
      next: annotation.value.next,
    });
  }

  const op = comparisonAt(textAt(tokens, left.value.next));

  if (op === undefined) {
    return left;
  }

  const right = parseShift(tokens, left.value.next + 1, depth, rules);

  if (!right.ok) {
    return right;
  }

  return ok({
    value: {
      kind: "compare",
      op,
      left: left.value.value,
      right: right.value.value,
      where: whereAt(tokens, left.value.next),
    },
    next: right.value.next,
  });
}

/**
 * Parses a left-associative chain of one logical operator over a lower-precedence operand.
 * @param tokens - The token list to parse.
 * @param pos - The index of the first token of the chain.
 * @param operator - The logical operator that separates the operands.
 * @param operand - The rule for one operand.
 * @returns The expression tree and the index of the next unread token, or an error.
 */
function parseLogical(
  tokens: Token[],
  pos: number,
  operator: LogicalOp,
  operand: (next: number) => Parse,
): Parse {
  const first = operand(pos);

  if (!first.ok) {
    return first;
  }

  let left = first.value.value;
  let next = first.value.next;

  while (textAt(tokens, next) === operator) {
    const right = operand(next + 1);

    if (!right.ok) {
      return right;
    }

    left = {
      kind: "logical",
      op: operator,
      left,
      right: right.value.value,
      where: whereAt(tokens, next),
    };
    next = right.value.next;
  }

  return ok({ value: left, next });
}

function parseBitAnd(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  return parseChain(tokens, pos, ["&"], (next) =>
    parseComparison(tokens, next, depth, rules),
  );
}

function parseBitOr(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  return parseChain(tokens, pos, ["|"], (next) =>
    parseBitAnd(tokens, next, depth, rules),
  );
}

function parseAnd(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  return parseLogical(tokens, pos, "&&", (next) =>
    parseBitOr(tokens, next, depth, rules),
  );
}

/**
 * Parses a full expression: disjunctions of conjunctions of comparisons.
 * @param tokens - The token list to parse.
 * @param pos - The index of the first token of the expression.
 * @param depth - The number of groups enclosing this position.
 * @returns The expression tree and the index of the next unread token, or an error.
 */
export function parseExpr(tokens: Token[], pos: number, depth: number): Parse {
  const rules: ParseRules = { expr: parseExpr, comparison: parseComparison };

  return parseLogical(tokens, pos, "||", (next) =>
    parseAnd(tokens, next, depth, rules),
  );
}
