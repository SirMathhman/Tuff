import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { ArithmeticOperator, ArrayLiteralNode, AstNode, IndexNode } from "../../parser/ast.ts";
import { emit, type CheckContext } from "../core/context.ts";
import type { Place } from "../core/ir.ts";
import {
  NUMBER,
  isNumeric,
  STRING_HANDLE,
  typeName,
  UNIT,
  type ArrayType,
  type Type,
} from "../core/types.ts";
import { fail, failCoded, type Checked, type PlaceValue } from "../core/shared.ts";
import { checkAssigned, collectDemands, incompatibleWidths, type LiteralCore } from "./literals.ts";

/** A write target resolved to the array it touches and the place it writes through. */
interface IndexedTarget {
  /** The storage the base expression names. */
  place: PlaceValue;
  /** The array's static type. */
  array: ArrayType;
}

/** The fields a plain indexed write needs from its statement node. */
export interface IndexedWrite {
  /** The indexed place being written. */
  target: IndexNode;
  /** The value to store. */
  value: AstNode;
  /** The source range of the whole statement. */
  span: SourceSpan;
}

/** The fields a compound indexed write needs from its statement node. */
export interface IndexedCompound extends IndexedWrite {
  /** The compound assignment operator. */
  operator: ArithmeticOperator;
}

/**
 * Resolves the array an index expression names. The base itself may be any
 * expression, since indexing reads storage rather than moving a value.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The index expression.
 * @returns The base place and the array type, or a diagnostic.
 */
function resolveArray(
  core: LiteralCore,
  context: CheckContext,
  node: IndexNode,
): Result<IndexedTarget, Diagnostic> {
  const base = core.checkPlace(context, node.target);
  if (!base.ok) return base;
  if (base.value.type.kind !== "array") {
    const described =
      node.target.kind === "variableRef"
        ? `variable '${node.target.name}'`
        : "the indexed expression";
    return fail(
      "Only arrays can be indexed",
      `${described} has type ${typeName(base.value.type)}, not an array`,
      "index an array, e.g. 'xs[0]' where 'let xs = [1, 2, 3]' or 'let xs : [Int; 3]'",
      node.span,
    );
  }
  return Ok({ place: base.value, array: base.value.type });
}

/**
 * Rejects a literal index that falls outside a statically known array length.
 * Computed indices are left for the runtime bounds check.
 * @param node - The index expression.
 * @param array - The array being indexed.
 * @returns Success or the out-of-range diagnostic.
 */
function staticBounds(node: IndexNode, array: ArrayType): Result<void, Diagnostic> {
  const index = node.index;
  if (index.kind !== "literal") return Ok(undefined);
  if (index.value >= 0 && index.value < array.length) return Ok(undefined);
  return failCoded(
    "type.indexOutOfBounds",
    `Index ${index.value} is out of range for ${typeName(array)}`,
    `this array holds ${array.length} element${array.length === 1 ? "" : "s"}, so valid indices run from 0 to ${array.length - 1}`,
    "use an index within that range",
    index.span,
  );
}

/**
 * Checks every element of an initializer against one shared element type, so
 * unsuffixed literals and pure arithmetic adopt its width like scalars do.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param elements - The elements to check.
 * @param element - The shared element type.
 * @param role - What each element is, for diagnostics.
 * @returns Success or the first element's diagnostic.
 */
function checkElements(
  core: LiteralCore,
  context: CheckContext,
  elements: readonly AstNode[],
  element: Type,
  role: string,
): Result<void, Diagnostic> {
  for (const item of elements) {
    const checked = checkAssigned(core, context, item, element, role);
    if (!checked.ok) return checked;
  }
  return Ok(undefined);
}

/**
 * Checks an array literal written without an annotation. The element type comes
 * from the widths its elements demand — defaulting to the string handle when
 * every element is a string literal, and to 'Int' otherwise — and the length is
 * the element count.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The array literal.
 * @returns The array value or a diagnostic.
 */
export function checkArrayLiteral(
  core: LiteralCore,
  context: CheckContext,
  node: ArrayLiteralNode,
): Checked {
  // The parser guarantees at least one element, so the length is always known.
  const [first, second] = collectDemands(context, node.elements);
  if (first !== undefined && second !== undefined) {
    return incompatibleWidths(first, second, node.span);
  }
  // A demand is always a suffixed-width scalar or absent, never a reference;
  // with no demand, literal strings fix the element type to the string handle.
  const element: Type =
    first !== undefined
      ? first
      : node.elements.every((item) => item.kind === "stringLiteral")
        ? STRING_HANDLE
        : NUMBER;
  const checked = checkElements(
    core,
    context,
    node.elements,
    element,
    "Element of an array literal",
  );
  if (!checked.ok) return checked;
  return Ok({ type: { kind: "array", element, length: node.elements.length } });
}

/**
 * Checks an annotated declaration's array initializer. A literal must hold
 * exactly the annotated length; any other expression must have the exact array
 * type, copying the whole array when read.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The array literal initializer.
 * @param target - The annotated array type.
 * @param role - What the initializer is, for diagnostics.
 * @returns The array value or a diagnostic.
 */
export function checkArrayInitializer(
  core: LiteralCore,
  context: CheckContext,
  node: ArrayLiteralNode,
  target: ArrayType,
  role: string,
): Checked {
  if (node.elements.length !== target.length) {
    return failCoded(
      "type.arrayLengthMismatch",
      `${role} holds ${node.elements.length} element${node.elements.length === 1 ? "" : "s"}, but the annotation declares ${typeName(target)}`,
      "an annotated array's length is fixed, so its initializer must hold exactly that many elements",
      `write ${target.length} elements, or change the annotation's length`,
      node.span,
    );
  }
  const checked = checkElements(core, context, node.elements, target.element, role);
  if (!checked.ok) return checked;
  return Ok({ type: target });
}

/**
 * Prepares an indexed write: the base must be an array, the place writable, and
 * a literal index must fall within the statically known length.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param target - The index expression being written.
 * @returns The resolved place and array type, or a diagnostic.
 */
function prepareWrite(
  core: LiteralCore,
  context: CheckContext,
  target: IndexNode,
): Result<IndexedTarget, Diagnostic> {
  const resolved = resolveArray(core, context, target);
  if (!resolved.ok) return resolved;
  if (!resolved.value.place.writable) {
    const named = target.target.kind === "variableRef" ? target.target.name : undefined;
    return fail(
      named === undefined
        ? "Cannot assign to an element of an immutable value"
        : `Cannot assign to an element of immutable variable '${named}'`,
      "indexed writes need a variable declared 'mut', or a path whose every reference is '&mut'",
      named === undefined
        ? "write into a 'let mut' array instead"
        : `declare it as 'let mut ${named}'`,
      target.span,
    );
  }
  const bounds = staticBounds(target, resolved.value.array);
  return bounds.ok ? resolved : bounds;
}

/**
 * Checks an indexed write 'xs[i] = value'. Mutability follows the variable's
 * 'mut', and the value adopts the element width like any assignment.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The indexed assignment statement.
 * @returns No value, or a diagnostic.
 */
export function checkIndexAssign(
  core: LiteralCore,
  context: CheckContext,
  node: IndexedWrite,
): Checked {
  const prepared = prepareWrite(core, context, node.target);
  if (!prepared.ok) return prepared;
  const value = checkAssigned(
    core,
    context,
    node.value,
    prepared.value.array.element,
    "Value written to the element",
  );
  if (!value.ok) return value;
  emit(context, {
    kind: "access",
    place: prepared.value.place.place,
    write: true,
    span: node.span,
  });
  return Ok({ type: UNIT });
}

/**
 * Checks a compound assignment to an element 'xs[i] += value'. Only numeric
 * elements may be updated, and the value adopts the element width.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The compound assignment's index fields.
 * @returns No value, or a diagnostic.
 */
export function checkIndexCompoundAssign(
  core: LiteralCore,
  context: CheckContext,
  node: IndexedCompound,
): Checked {
  const prepared = prepareWrite(core, context, node.target);
  if (!prepared.ok) return prepared;
  const array = prepared.value.array;
  if (!isNumeric(array.element)) {
    return fail(
      "Compound assignment requires numeric operands",
      `the array's element type is ${typeName(array.element)}`,
      "use '+=' only on numeric elements",
      node.span,
    );
  }
  const value = checkAssigned(
    core,
    context,
    node.value,
    array.element,
    `Right side of '${node.operator}='`,
  );
  if (!value.ok) return value;
  emit(context, {
    kind: "access",
    place: prepared.value.place.place,
    write: true,
    span: node.span,
  });
  return Ok({ type: UNIT });
}

/**
 * Checks an indexed read 'xs[i]'. A literal index is bounds-checked statically;
 * a computed one defers to the runtime check. The array itself is never moved.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The index expression.
 * @returns The element value or a diagnostic.
 */
export function checkIndexRead(core: LiteralCore, context: CheckContext, node: IndexNode): Checked {
  const resolved = resolveArray(core, context, node);
  if (!resolved.ok) return resolved;
  const bounds = staticBounds(node, resolved.value.array);
  if (!bounds.ok) return bounds;
  const index = core.checkNode(context, node.index);
  if (!index.ok) return index;
  if (!isNumeric(index.value.type)) {
    return failCoded(
      "type.mismatch",
      `Array index has type ${typeName(index.value.type)}, not a number`,
      "an index counts positions, so it must be a number",
      "index with an integer expression",
      node.index.span,
    );
  }
  const place: Place = resolved.value.place.place;
  emit(context, { kind: "access", place, write: false, span: node.span });
  return Ok({ type: resolved.value.array.element });
}
