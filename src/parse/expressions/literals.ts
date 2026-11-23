import { textAt, type Token } from "../../lex/tokenizer.ts";
import {
  ok,
  type Result,
  type TuffError,
} from "../../errors.ts";
import {
  INT_RANGES,
  type Expr,
  type RecordField,
} from "../../ast.ts";
import { intLiteralType, isIdentifier } from "../../lex/tokenizer.ts";
import {
  whereAt,
  invalidAt,
  nestingTooDeepAt,
  MAX_NESTING_DEPTH,
  type Parse,
  type ParseRules,
} from "../parse-errors.ts";
import { parseCondition } from "./conditions.ts";
import { emptyArrayAt, integerOutOfRangeAt } from "../../error-builders.ts";

export const ESCAPES: [string, string][] = [
  ["\\", "\\"],
  ["'", "'"],
  ["n", "\n"],
  ["t", "\t"],
];

// Decodes backslash escapes in the body of a string; undefined for an unknown escape.
/**
 * Decodes the backslash escapes of a quoted literal's body.
 * @param body - The characters between the quotes of a literal.
 * @returns The decoded text, or undefined when an escape is unknown.
 */
export function decodeEscapes(body: string): string | undefined {
  let text = "";
  let index = 0;

  while (index < body.length) {
    if (body.charAt(index) !== "\\") {
      text += body.charAt(index);
      index += 1;
    } else {
      const escaped = ESCAPES.find(([code]) => code === body.charAt(index + 1));

      if (escaped === undefined) {
        return undefined;
      }

      text += escaped[1];
      index += 2;
    }
  }

  return text;
}

/**
 * Parses a closed quoted literal into a string node.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @returns The string node, or an error.
 */
export function parseString(tokens: Token[], pos: number): Parse {
  const text = decodeEscapes(textAt(tokens, pos).slice(1, -1));

  if (text === undefined) {
    return invalidAt(
      tokens,
      pos,
      "a valid escape: \\\\, \\', \\n, or \\t",
      "Use only \\\\, \\', \\n, or \\t inside a string.",
    );
  }

  if ([...text].length !== 1) {
    return invalidAt(
      tokens,
      pos,
      "a string of exactly one character",
      "Put exactly one character between the quotes.",
    );
  }

  return ok({ value: { kind: "string", value: text }, next: pos + 1 });
}

/**
 * Parses an if expression: a parenthesized condition, a then branch, and an else comparison.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @param depth - The number of groups enclosing this position.
 * @param rules - The rules this parser needs from above.
 * @returns The if node, or the first error.
 */
export function parseIf(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  if (depth >= MAX_NESTING_DEPTH) {
    return nestingTooDeepAt(tokens, pos);
  }

  const condition = parseCondition(tokens, pos, depth, rules.expr);

  if (!condition.ok) {
    return condition;
  }

  const then = rules.expr(tokens, condition.value.next, depth + 1);

  if (!then.ok) {
    return then;
  }

  if (textAt(tokens, then.value.next) !== "else") {
    return invalidAt(
      tokens,
      then.value.next,
      "'else' after the then branch",
      "Every if needs an else branch.",
    );
  }

  const otherwise = rules.comparison(
    tokens,
    then.value.next + 1,
    depth + 1,
    rules,
  );

  if (!otherwise.ok) {
    return otherwise;
  }

  return ok({
    value: {
      kind: "if",
      condition: condition.value.value,
      then: then.value.value,
      otherwise: otherwise.value.value,
      where: whereAt(tokens, pos),
    },
    next: otherwise.value.next,
  });
}

/**
 * Parses an array literal: comma-separated elements inside brackets.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @param depth - The number of groups enclosing this position.
 * @param rules - The rules this parser needs from above.
 * @returns The array node, or the first error.
 */
export function parseArray(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  if (depth >= MAX_NESTING_DEPTH) {
    return nestingTooDeepAt(tokens, pos);
  }

  if (textAt(tokens, pos + 1) === "]") {
    return emptyArrayAt(whereAt(tokens, pos));
  }

  const elements: Expr[] = [];
  let next = pos + 1;
  let more = true;

  while (more) {
    const element = rules.expr(tokens, next, depth + 1);

    if (!element.ok) {
      return element;
    }

    elements.push(element.value.value);
    next = element.value.next;
    more = textAt(tokens, next) === ",";
    next = more ? next + 1 : next;
  }

  if (textAt(tokens, next) !== "]") {
    return invalidAt(
      tokens,
      next,
      "']' to close the array",
      "Close the array with ']'.",
    );
  }

  return ok({
    value: { kind: "array", elements, where: whereAt(tokens, pos) },
    next: next + 1,
  });
}

// A call such as add(3I32, 4I32): a name, then comma-separated argument expressions in parentheses.
/**
 * Parses a call: a name, then comma-separated argument expressions inside parentheses.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @param depth - The number of groups enclosing this position.
 * @param rules - The rules this parser needs from above.
 * @returns The call node, or the first error.
 */
export function parseCall(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Parse {
  if (depth >= MAX_NESTING_DEPTH) {
    return nestingTooDeepAt(tokens, pos);
  }

  const args = parseArguments(tokens, pos + 1, depth, rules);

  if (!args.ok) {
    return args;
  }

  return ok({
    value: {
      kind: "call",
      name: textAt(tokens, pos),
      args: args.value.args,
      where: whereAt(tokens, pos),
    },
    next: args.value.next + 1,
  });
}

/** The arguments of a call, and the index of the ")" that closes them. */
export interface ArgumentsParsed {
  /** The argument expressions, in order. */
  args: Expr[];
  /** The index of the closing ")". */
  next: number;
}

/**
 * Parses an argument list from its "(" through its closing ")".
 * @param tokens - The token list being parsed.
 * @param open - The index of the "(" token.
 * @param depth - The number of groups enclosing this position.
 * @param rules - The expression rules.
 * @returns The arguments and the index of the closing ")", or the first error.
 */
export function parseArguments(
  tokens: Token[],
  open: number,
  depth: number,
  rules: ParseRules,
): Result<ArgumentsParsed, TuffError> {
  const args: Expr[] = [];
  let next = open + 1;

  if (textAt(tokens, next) !== ")") {
    let more = true;

    while (more) {
      const arg = rules.expr(tokens, next, depth + 1);

      if (!arg.ok) {
        return arg;
      }

      args.push(arg.value.value);
      next = arg.value.next;
      more = textAt(tokens, next) === ",";
      next = more ? next + 1 : next;
    }
  }

  if (textAt(tokens, next) !== ")") {
    return invalidAt(
      tokens,
      next,
      "')' to close the call",
      "Close the argument list with ')'.",
    );
  }

  return ok({ args, next });
}

// A record literal starts with "{", a field name, and ":", which no block can begin with.
/**
 * Reports whether a brace opens a record literal, which is a brace followed by a name and a colon.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @returns True when the brace opens a record literal.
 */
export function isRecordLiteral(tokens: Token[], pos: number): boolean {
  return (
    textAt(tokens, pos) === "{" &&
    isIdentifier(textAt(tokens, pos + 1)) &&
    textAt(tokens, pos + 2) === ":"
  );
}

// { name : value, name : value }: each field name is used once. Returns the fields and the index after "}".
/** The fields of a record literal, and the index just after its closing brace. */
export interface FieldsParsed {
  /** The fields, in source order. */
    fields: RecordField[];
  /** The index just after the closing brace. */
    next: number;
}

/**
 * Parses the fields of a record literal, from the opening brace through the closing brace.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @param depth - The number of groups enclosing this position.
 * @param rules - The rules this parser needs from above.
 * @returns The fields and the index after the closing brace, or the first error.
 */
export function parseFields(
  tokens: Token[],
  pos: number,
  depth: number,
  rules: ParseRules,
): Result<FieldsParsed, TuffError> {
  if (depth >= MAX_NESTING_DEPTH) {
    return nestingTooDeepAt(tokens, pos);
  }

  const fields: RecordField[] = [];
  let next = pos + 1;

  while (true) {
    const name = textAt(tokens, next);

    if (!isIdentifier(name)) {
      return invalidAt(
        tokens,
        next,
        "a field name",
        "Write a field as name : value.",
      );
    }

    if (textAt(tokens, next + 1) !== ":") {
      return invalidAt(
        tokens,
        next + 1,
        "':' after the field name",
        "Write each field as name : value.",
      );
    }

    if (fields.some((field) => field.name === name)) {
      return invalidAt(
        tokens,
        next,
        "a field name not used before in this record",
        "Give each field a different name.",
      );
    }

    const value = rules.expr(tokens, next + 2, depth + 1);

    if (!value.ok) {
      return value;
    }

    fields.push({ name, value: value.value.value });
    next = value.value.next;

    if (textAt(tokens, next) === "}") {
      return ok({ fields, next: next + 1 });
    }

    if (textAt(tokens, next) !== ",") {
      return invalidAt(
        tokens,
        next,
        "',' or '}' after the field",
        "Separate fields with ',' and close the record with '}'.",
      );
    }

    next += 1;
  }
}

// A borrow of a declared name: &name, or &mut name for a writable reference.
/**
 * Parses a borrow: &name for a read-only reference, or &mut name for a writable one.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @returns The reference node, or an error.
 */
export function parseRef(tokens: Token[], pos: number): Parse {
  const mutable = textAt(tokens, pos + 1) === "mut";
  const nameIndex = mutable ? pos + 2 : pos + 1;
  const name = textAt(tokens, nameIndex);

  if (!isIdentifier(name)) {
    return invalidAt(
      tokens,
      nameIndex,
      "a name after '&'",
      "Write the name of the value to borrow after '&'.",
    );
  }

  return ok({
    value: { kind: "ref", name, mutable, where: whereAt(tokens, pos) },
    next: nameIndex + 1,
  });
}

// A sized literal such as 100U8 at pos. A minus sign folds into a signed literal, so -128I8 is in range,
// but a minus before an unsigned literal stays a unary operator, which rejects unsigned values.
/**
 * Parses a sized integer literal, optionally negated.
 * @param tokens - The token list being parsed.
 * @param pos - The index of the first token of the literal.
 * @param negative - True when a minus sign comes before the literal.
 * @returns The literal node, or undefined when the token is not a sized literal.
 */
export function literalAt(
  tokens: Token[],
  pos: number,
  negative: boolean,
): Parse | undefined {
  const token = textAt(tokens, pos);
  const type = intLiteralType(token);

  if (type === undefined) {
    return undefined;
  }

  const range = INT_RANGES[type];

  if (negative && range.min === 0n) {
    return undefined;
  }

  const magnitude = BigInt(token.slice(0, -type.length));
  const value = negative ? -magnitude : magnitude;

  if (value < range.min || value > range.max) {
    return integerOutOfRangeAt(
      whereAt(tokens, pos),
      value,
      type,
      range.min,
      range.max,
    );
  }

  return ok({ value: { kind: "int", type, value }, next: pos + 1 });
}
