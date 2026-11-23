import { textAt, type Token } from "../lex/tokenizer.ts";
import { ok, type Result, type TuffError } from "../errors.ts";
import {
  INT_TYPES,
  type Annotation,
  type ScalarAnnotation,
} from "../ast.ts";
import { isDigits, isIdentifier } from "../lex/tokenizer.ts";
import {
  invalidAt,
} from "./parse-errors.ts";

/**
 * The scalar type a token names: a sized integer type or Bool.
 * @param text - The token text to test.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function scalarAnnotationAt(
  text: string | undefined,
): ScalarAnnotation | undefined {
  return text === "Bool"
    ? "Bool"
    : INT_TYPES.find((candidate) => candidate === text);
}

/**
 * Reports whether a token can name a struct: an identifier that starts with a capital letter.
 * @param text - The token to test.
 * @returns True when the token starts with A to Z and is a valid name.
 */
export function isStructName(text: string): boolean {
  return isIdentifier(text) && text.charAt(0) >= "A" && text.charAt(0) <= "Z";
}

/**
 * A parsed let annotation.
 */
/** A parsed let annotation. */
export interface AnnotationParsed {
  /** The type the annotation names. */
  annotation: Annotation;
  /** The index just after the annotation. */
  next: number;
}

// A function type such as &(I32, I32) => I32: scalar parameter types in parentheses, then a scalar result type.
/**
 * Parses a function type such as &(I32, I32) => I32.
 * @param tokens - The token list being parsed.
 * @param start - The index of the first token of the annotation.
 * @returns The result of the parse, or the first error, or a yes or no answer for a test.
 */
export function parseFunctionAnnotation(
  tokens: Token[],
  start: number,
): Result<AnnotationParsed, TuffError> {
  if (textAt(tokens, start + 1) !== "(") {
    return invalidAt(
      tokens,
      start + 1,
      "'(' after '&'",
      "Write a function type as &(Type, Type) => Type.",
    );
  }

  const params: ScalarAnnotation[] = [];
  let next = start + 2;

  if (textAt(tokens, next) !== ")") {
    let more = true;

    while (more) {
      const param = scalarAnnotationAt(textAt(tokens, next));

      if (param === undefined) {
        return invalidAt(
          tokens,
          next,
          "a sized integer type or Bool",
          "Write each parameter type of a function type as a sized integer or Bool.",
        );
      }

      params.push(param);
      next += 1;
      more = textAt(tokens, next) === ",";
      next = more ? next + 1 : next;
    }
  }

  if (textAt(tokens, next) !== ")") {
    return invalidAt(
      tokens,
      next,
      "')' after the parameter types",
      "Close the parameter types with ')'.",
    );
  }

  if (textAt(tokens, next + 1) !== "=>") {
    return invalidAt(
      tokens,
      next + 1,
      "'=>' before the result type",
      "Write the result type after '=>', such as &(I32) => I32.",
    );
  }

  const returns = scalarAnnotationAt(textAt(tokens, next + 2));

  if (returns === undefined) {
    return invalidAt(
      tokens,
      next + 2,
      "a sized integer type or Bool",
      "Write the result type of a function type as a sized integer or Bool.",
    );
  }

  return ok({
    annotation: { kind: "function", params, returns },
    next: next + 3,
  });
}

/**
 * Parses a type annotation: a scalar type, an array type [Type; length], or a struct name.
 * @param tokens - The token list being parsed.
 * @param start - The index of the first token of the annotation.
 * @returns The annotation and the index after it, or a structured error.
 */
export function parseAnnotation(
  tokens: Token[],
  start: number,
): Result<AnnotationParsed, TuffError> {
  if (textAt(tokens, start) === "&") {
    return parseFunctionAnnotation(tokens, start);
  }

  if (textAt(tokens, start) !== "[") {
    const scalar = scalarAnnotationAt(textAt(tokens, start));

    if (scalar !== undefined) {
      return ok({ annotation: scalar, next: start + 1 });
    }

    const name = textAt(tokens, start);

    if (isStructName(name)) {
      return ok({ annotation: { kind: "struct", name }, next: start + 1 });
    }

    return invalidAt(
      tokens,
      start,
      "a type such as U8, Bool, [Bool; 3], or a struct name",
      "Write a sized integer type, Bool, [Type; length], or a struct name that starts with a capital letter after ':'.",
    );
  }

  const element = scalarAnnotationAt(textAt(tokens, start + 1));

  if (element === undefined) {
    return invalidAt(
      tokens,
      start + 1,
      "an element type such as U8 or Bool",
      "Write a sized integer type or Bool as the element type.",
    );
  }

  if (textAt(tokens, start + 2) !== ";") {
    return invalidAt(
      tokens,
      start + 2,
      "';' after the element type",
      "Write the array type as [Type; length].",
    );
  }

  const length = textAt(tokens, start + 3);

  if (!isDigits(length)) {
    return invalidAt(
      tokens,
      start + 3,
      "the number of elements",
      "Write the number of elements after ';'.",
    );
  }

  if (textAt(tokens, start + 4) !== "]") {
    return invalidAt(
      tokens,
      start + 4,
      "']' after the length",
      "Close the array type with ']'.",
    );
  }

  return ok({
    annotation: { kind: "array", element, length: Number(length) },
    next: start + 5,
  });
}
