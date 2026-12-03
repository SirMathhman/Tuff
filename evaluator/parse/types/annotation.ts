import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { TypeAnnotation } from "../../ast/annotation.ts";
import { describeFound, type Cursor } from "../base/cursor";

/**
 * Parses an optional type annotation, a colon followed by a type name, which sits between a declared name and its `=`.
 * @param cursor The read position, after the declared name.
 * @returns Ok with the annotation, or undefined if there is no colon, or Err if the type written is malformed.
 */
export function annotation(cursor: Cursor): Result<TypeAnnotation | undefined, TuffError> {
  if (cursor.tokens[cursor.index]?.kind !== "colon") return { ok: true, value: undefined };
  cursor.index++;
  const reference = referenceMarker(cursor);
  const value = valueType(cursor);
  if (!value.ok || reference === undefined) return value;
  return { ok: true, value: { ...value.value, reference } };
}

/**
 * Reads an optional reference marker, `&` or `&mut`, before a type.
 * @param cursor The read position, at the token after the colon.
 * @returns "shared" for `&`, "mutable" for `&mut`, or undefined if no marker is written. The cursor moves past the marker.
 */
function referenceMarker(cursor: Cursor): "shared" | "mutable" | undefined {
  if (cursor.tokens[cursor.index]?.kind !== "ampersand") return undefined;
  cursor.index++;
  if (cursor.tokens[cursor.index]?.kind !== "mut") return "shared";
  cursor.index++;
  return "mutable";
}

/**
 * Parses a value type: an array type, or a type name.
 * @param cursor The read position, after any reference marker.
 * @returns Ok with the annotation, or Err if the type written is malformed.
 */
export function valueType(cursor: Cursor): Result<TypeAnnotation, TuffError> {
  if (cursor.tokens[cursor.index]?.kind === "bracket") return arrayAnnotation(cursor);

  const typeToken = cursor.tokens[cursor.index];

  if (typeToken?.kind !== "identifier") {
    return invalidSource(typeToken?.position ?? cursor.sourceLength, {
      message: 'Expected a type after ":", such as U8, Bool or a struct name.',
      context: `${describeFound(typeToken)} where a type should follow ":"`,
      why: "A type annotation names the type of a value, which is a number type, Bool, an array type or a struct.",
      fix: "Write a type name after the colon, such as U8, Bool or Point.",
    });
  }
  cursor.index++;
  return { ok: true, value: { name: typeToken.name, position: typeToken.position } };
}

/**
 * Parses an array type after its colon, `[Type; length]`, such as [I32; 3].
 * @param cursor The read position, at the opening bracket.
 * @returns Ok with the annotation, or Err if the element type, separator, length or closing bracket is malformed.
 */
function arrayAnnotation(cursor: Cursor): Result<TypeAnnotation, TuffError> {
  const open = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  const typeToken = cursor.tokens[cursor.index + 1];
  const separator = cursor.tokens[cursor.index + 2];
  const lengthToken = cursor.tokens[cursor.index + 3];
  const close = cursor.tokens[cursor.index + 4];

  if (typeToken?.kind !== "identifier") {
    return invalidSource(typeToken?.position ?? open, {
      message: 'Expected an element type after "[" in an array type, such as [I32; 3].',
      context: `${describeFound(typeToken)} where the element type should follow "["`,
      why: "An array type names the type of its elements, which must be a number type, Bool or a struct.",
      fix: "Write a type name after the opening bracket, such as [U8; 4].",
    });
  }

  if (separator?.kind !== "semicolon") {
    return invalidSource(separator?.position ?? open, {
      message: 'Expected ";" after the element type in an array type.',
      context: `${describeFound(separator)} where ";" should follow the element type`,
      why: "An array type gives its element type and its length, separated by a semicolon.",
      fix: "Write a semicolon and the length after the element type, such as [I32; 3].",
    });
  }

  if (lengthToken?.kind !== "number" || lengthToken.suffix !== undefined) {
    return invalidSource(lengthToken?.position ?? open, {
      message: "Expected the length of an array type, written as a plain number.",
      context: `${describeFound(lengthToken)} where the length should be`,
      why: "The length is the count of elements, a plain number without a type suffix.",
      fix: "Write the length as a plain number, such as [I32; 3].",
    });
  }

  if (close?.kind !== "bracket" || close.bracket !== "]") {
    return invalidSource(close?.position ?? open, {
      message: 'Expected "]" to close the array type.',
      context: `${describeFound(close)} where "]" should close the array type`,
      why: "An array type is enclosed in square brackets, so the closing bracket is required after the length.",
      fix: 'Write "]" after the length, such as [I32; 3].',
    });
  }
  cursor.index += 5;
  return { ok: true, value: { name: typeToken.name, position: typeToken.position, length: lengthToken.value } };
}
