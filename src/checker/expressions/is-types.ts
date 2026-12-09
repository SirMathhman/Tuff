import { Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type {
  ArrayShape,
  AstNode,
  IsTypeNode,
  Refinement,
  TypePointerLevel,
} from "../../parser/ast.ts";
import type { BaseTypeName } from "../../type-names.ts";
import { emit } from "../core/context.ts";
import type { CheckContext } from "../core/context.ts";
import { failCoded, type Checked, type Value } from "../core/shared.ts";
import {
  BOOL,
  isNarrowInteger,
  scalarForName,
  sameType,
  STRING_HANDLE,
  type Type,
} from "../core/types.ts";
import { constantValue } from "../proofs/constants.ts";
import { contains, evaluatedRange, satisfies } from "../proofs/ranges.ts";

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
 * Decides a literal type test 'e is 100U8'. The operand's width must be the
 * literal's — any other type fails the test — and its value must be provably
 * the literal. A constant operand folds directly; otherwise the operand's range
 * must pin the value to the literal or rule it out. A value neither proven nor
 * ruled out is a static error, because the checker folds the test once and
 * runtime values carry no types.
 * @param context - The checking context.
 * @param node - The is-type node, carrying the demanded value and width name.
 * @param value - The operand's checked value.
 * @returns The folded bool, or a diagnostic when the value is not provable.
 */
function checkLiteralTest(
  context: CheckContext,
  node: IsTypeNode,
  value: Value,
): Result<boolean, Diagnostic> {
  const literal = node.literal!;
  const demanded = literal.value;
  // A literal type demands the exact width; the value rides the name.
  if (!isNamed(value.type, node.name)) return Ok(false);
  // A constant operand — a literal, folded arithmetic, or an immutable binding
  // whose initializer folded — compares directly against the demanded value.
  const constant = constantValue(context, node.operand);
  if (constant !== undefined) return Ok(constant === demanded);
  // Otherwise the operand's range must prove the value or rule it out.
  const range = evaluatedRange(context, node.operand, value.type);
  if (range !== undefined) {
    const condition: Refinement = { operator: "==", value: demanded, span: literal.span };
    if (satisfies(range, condition)) return Ok(true);
    if (!contains(range, demanded)) return Ok(false);
  }
  return failCoded(
    "type.refinement",
    `The operand of 'is ${demanded}${node.name}' is not proven to be that value`,
    "the operand is not a constant and no guard pins its value, so the checker cannot fold the test",
    `guard the operand with an equality check, e.g. 'if (x == ${demanded}) { ... }', or test the width alone with 'is ${node.name}'`,
    node.span,
  );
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
  const matched =
    node.literal === undefined
      ? Ok(
          matchesTypeName(
            operand.value.type,
            node.pointers,
            node.name,
            node.array,
            node.slice,
            node.handle,
          ),
        )
      : checkLiteralTest(context, node, operand.value);
  if (!matched.ok) return matched;
  context.folded.set(node, matched.value);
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
