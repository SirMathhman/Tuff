import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { ArithmeticOperator, ArrayLiteralNode, AstNode, IndexNode } from "../../parser/ast.ts";
import { emit, type CheckContext } from "../core/context.ts";
import type { Place } from "../core/ir.ts";
import {
  bare,
  CHAR,
  DEFAULT_FLOAT,
  DEFAULT_INTEGER,
  INTEGER_TYPES,
  isNumeric,
  STRING_HANDLE,
  typeName,
  UNIT,
  type ArrayType,
  type SliceType,
  type Type,
} from "../core/types.ts";
import { fail, failCoded, isBuiltinArgs, type Checked, type PlaceValue } from "../core/shared.ts";
import { rejectUnprovenIndex } from "../proofs/indices.ts";
import {
  checkAdopted,
  checkAssigned,
  collectDemands,
  hasFloatLiteral,
  incompatibleWidths,
  type LiteralCore,
} from "./literals.ts";

/** A write target resolved to the array or slice it touches and the place it writes through. */
interface IndexedTarget {
  /** The storage the base expression names. */
  place: PlaceValue;
  /** The array or slice being indexed. */
  target: ArrayType | SliceType;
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
 * Resolves the array or slice an index expression names. The base itself may be
 * any expression, since indexing reads storage rather than moving a value. A
 * slice carries no length, so only arrays bounds-check statically. A slice
 * base's storage is a borrowed array's cell, so the base is recorded as one
 * emission steps through; the builtin 'args' is excluded because its storage
 * is the bare argv array.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The index expression.
 * @returns The base place and the indexed target's type, or a diagnostic.
 */
function resolveIndexed(
  core: LiteralCore,
  context: CheckContext,
  node: IndexNode,
): Result<IndexedTarget, Diagnostic> {
  const base = core.checkPlace(context, node.target);
  if (!base.ok) return base;
  const kind = base.value.type.kind;
  if (kind !== "array" && kind !== "slice") {
    const described =
      node.target.kind === "variableRef"
        ? `variable '${node.target.name}'`
        : "the indexed expression";
    return fail(
      "Only arrays and slices can be indexed",
      `${described} has type ${typeName(base.value.type)}, not an array or slice`,
      "index an array, e.g. 'xs[0]' where 'let xs = [1, 2, 3]' or 'let xs : [I32; 3]'",
      node.span,
    );
  }
  if (kind === "slice" && !isBuiltinArgs(context, base.value)) {
    context.borrowedBases.add(node.target);
  }
  return Ok({ place: base.value, target: base.value.type });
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
 * every element is a string literal, to Char when every element is a char
 * literal, to the default float when any element is float-form, and to 'I32'
 * otherwise — and the length is the element count.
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
  // with no demand, literal strings fix the element type to the string handle,
  // every char literal fixes it to Char, and any float-form element fixes it
  // to the default float.
  const element: Type =
    first !== undefined
      ? first
      : node.elements.every((item) => item.kind === "stringLiteral")
        ? STRING_HANDLE
        : node.elements.every((item) => item.kind === "charLiteral")
          ? CHAR
          : node.elements.some((item) => hasFloatLiteral(item))
            ? DEFAULT_FLOAT
            : DEFAULT_INTEGER;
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
 * Prepares an indexed write: the base must be an array or slice, writable, and
 * a literal index on an array must fall within the statically known length. A
 * slice's writability lives in its type: only a '*mut [T]' slice writes through.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param target - The index expression being written.
 * @returns The resolved place and indexed target's type, or a diagnostic.
 */
function prepareWrite(
  core: LiteralCore,
  context: CheckContext,
  target: IndexNode,
): Result<IndexedTarget, Diagnostic> {
  const resolved = resolveIndexed(core, context, target);
  if (!resolved.ok) return resolved;
  const { place, target: indexed } = resolved.value;
  const writable = indexed.kind === "slice" ? indexed.mutable : place.writable;
  if (!writable) {
    if (indexed.kind === "slice") {
      return fail(
        "Cannot assign through an immutable slice",
        "a '*[T]' slice borrows the array for reading; only a '*mut [T]' slice permits writes",
        "create the slice over a 'let mut' array with '&mut' and annotate it '*mut [T]'",
        target.span,
      );
    }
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
  const bounds = indexed.kind === "array" ? staticBounds(target, indexed) : Ok(undefined);
  return bounds.ok ? resolved : bounds;
}

/**
 * Checks the index expression of a read or write: it must be a number, and it
 * must be proven inside the indexed array or slice.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The index expression.
 * @param indexed - The array or slice being indexed.
 * @returns The index value or a diagnostic.
 */
function checkIndex(
  core: LiteralCore,
  context: CheckContext,
  node: IndexNode,
  indexed: Type,
): Checked {
  const index = checkAdopted(core, context, node.index, INTEGER_TYPES.USize, "Array index");
  if (!index.ok) return index;
  return rejectUnprovenIndex(context, node, index.value.range, indexed) ?? index;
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
    prepared.value.target.element,
    "Value written to the element",
  );
  if (!value.ok) return value;
  // The value runs before the index, so the index is proven after it.
  const index = checkIndex(core, context, node.target, prepared.value.target);
  if (!index.ok) return index;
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
  const indexed = prepared.value.target;
  if (!isNumeric(indexed.element)) {
    return fail(
      "Compound assignment requires numeric operands",
      `the ${indexed.kind}'s element type is ${typeName(indexed.element)}`,
      "use '+=' only on numeric elements",
      node.span,
    );
  }
  const value = checkAssigned(
    core,
    context,
    node.value,
    bare(indexed.element),
    `Right side of '${node.operator}='`,
  );
  if (!value.ok) return value;
  const index = checkIndex(core, context, node.target, prepared.value.target);
  if (!index.ok) return index;
  emit(context, {
    kind: "access",
    place: prepared.value.place.place,
    write: true,
    span: node.span,
  });
  return Ok({ type: indexed.element, range: value.value.range });
}

/**
 * Checks an indexed read 'xs[i]'. A literal index on an array is bounds-checked
 * statically; a computed index, and every slice index, defers to the runtime
 * check. The indexed storage itself is never moved.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The index expression.
 * @returns The element value or a diagnostic.
 */
export function checkIndexRead(core: LiteralCore, context: CheckContext, node: IndexNode): Checked {
  const resolved = resolveIndexed(core, context, node);
  if (!resolved.ok) return resolved;
  const indexed = resolved.value.target;
  const bounds = indexed.kind === "array" ? staticBounds(node, indexed) : Ok(undefined);
  if (!bounds.ok) return bounds;
  const index = checkIndex(core, context, node, indexed);
  if (!index.ok) return index;
  const place: Place = resolved.value.place.place;
  emit(context, { kind: "access", place, write: false, span: node.span });
  return Ok({ type: indexed.element });
}
