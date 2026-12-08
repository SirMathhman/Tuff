import { Ok } from "../../result.ts";
import type { ArrayShape, AstNode, IsTypeNode, TypePointerLevel } from "../../parser/ast.ts";
import type { BaseTypeName } from "../../type-names.ts";
import { emit } from "../core/context.ts";
import type { CheckContext } from "../core/context.ts";
import type { Checked } from "../core/shared.ts";
import {
  BOOL,
  isNarrowInteger,
  scalarForName,
  sameType,
  STRING_HANDLE,
  type Type,
} from "../core/types.ts";

/**
 * Tests whether a scalar type is the one a base name denotes; 'Int' is the
 * supertype of every integer width, and the floats match only their own
 * names.
 * @param type - The scalar type.
 * @param name - The base type name.
 * @returns True when the name covers the type.
 */
function isNamed(type: Type, name: BaseTypeName): boolean {
  return name === "Int" ? isNarrowInteger(type) : type.kind === scalarForName(name);
}

/**
 * Tests whether a static type matches an 'is' type name exactly: each pointer
 * level must agree with one reference layer, mutability included, and the base
 * name must name the innermost scalar. An array test additionally requires the
 * element type and length to agree; a '*Str' shape tests for string-handle
 * elements. A slice test walks every pointer level but the last as reference
 * layers; the innermost level names the slice's mutability and the base name
 * its element type, or a '*Str' element tests for string-handle elements.
 * @param type - The operand's static type.
 * @param pointers - The pointer levels written before the base name.
 * @param name - The base type name.
 * @param array - The declared array shape when the test writes '[name; length]'.
 * @param slice - Whether the test writes a slice shape '*[name]'.
 * @param handle - Whether the slice element is a string handle '*Str'.
 * @returns True when the type matches the name exactly.
 */
function matchesTypeName(
  type: Type,
  pointers: TypePointerLevel[],
  name: BaseTypeName,
  array?: ArrayShape,
  slice?: boolean,
  handle?: boolean,
): boolean {
  if (array !== undefined) {
    return (
      pointers.length === 0 &&
      type.kind === "array" &&
      (array.handle === true
        ? sameType(type.element, STRING_HANDLE)
        : isNamed(type.element, name)) &&
      type.length === array.length
    );
  }
  if (slice === true) {
    let current: Type = type;
    for (const level of pointers.slice(0, -1)) {
      if (current.kind !== "ref" || current.mutable !== level.mutable) return false;
      current = current.inner;
    }
    const innermost = pointers[pointers.length - 1]!;
    if (current.kind !== "slice" || current.mutable !== innermost.mutable) return false;
    return handle === true
      ? sameType(current.element, STRING_HANDLE)
      : isNamed(current.element, name);
  }
  let current: Type = type;
  for (const level of pointers) {
    if (current.kind !== "ref" || current.mutable !== level.mutable) return false;
    current = current.inner;
  }
  return isNamed(current, name);
}

/**
 * Checks an 'is' type test. The result is folded statically: the checker decides
 * it once and records it in the checked program's fold map, because runtime
 * values carry no type information.
 * @param context - The checking context.
 * @param node - The is-type node.
 * @param checkOperand - The core checker's comparison-operand callback.
 * @returns A bool value, or a diagnostic from the operand.
 */
export function checkIsType(
  context: CheckContext,
  node: IsTypeNode,
  checkOperand: (context: CheckContext, node: AstNode) => Checked,
): Checked {
  const operand = checkOperand(context, node.operand);
  if (!operand.ok) return operand;
  context.folded.set(
    node,
    matchesTypeName(
      operand.value.type,
      node.pointers,
      node.name,
      node.array,
      node.slice,
      node.handle,
    ),
  );
  // The operand was inspected without being moved; read through any temporary
  // it left so the fold cannot count as an unused move.
  const { temp } = operand.value;
  if (temp !== undefined) {
    emit(context, {
      kind: "access",
      place: { local: temp, derefs: 0 },
      write: false,
      span: node.span,
    });
  }
  return Ok({ type: BOOL });
}
