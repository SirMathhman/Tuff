import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  ArithmeticOperator,
  AstNode,
  TupleAccessNode,
  TupleLiteralNode,
} from "../../parser/ast.ts";
import { emit, type CheckContext } from "../core/context.ts";
import type { Place } from "../core/ir.ts";
import { bare, isNumeric, typeName, UNIT, type TupleType, type Type } from "../core/types.ts";
import { fail, failCoded, type Checked, type PlaceValue } from "../core/shared.ts";
import { checkArrayInitializer } from "./arrays.ts";
import { checkAssigned, type LiteralCore } from "./literals.ts";

/** A tuple access resolved to the tuple it reads and the place written through. */
interface TupleTarget {
  /** The storage the base expression names. */
  place: PlaceValue;
  /** The tuple's static type. */
  tuple: TupleType;
}

/** The fields a plain element write needs from its statement node. */
export interface TupleWrite {
  /** The element place being written. */
  target: TupleAccessNode;
  /** The value to store. */
  value: AstNode;
  /** The source range of the whole statement. */
  span: SourceSpan;
}

/** The fields a compound element write needs from its statement node. */
export interface TupleCompound extends TupleWrite {
  /** The compound assignment operator. */
  operator: ArithmeticOperator;
}

/**
 * Resolves the tuple an element access names. The base itself may be any
 * expression, since an element read names storage rather than moving a value.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The element access.
 * @returns The base place and the tuple type, or a diagnostic.
 */
function resolveTuple(
  core: LiteralCore,
  context: CheckContext,
  node: TupleAccessNode,
): Result<TupleTarget, Diagnostic> {
  const base = core.checkPlace(context, node.target);
  if (!base.ok) return base;
  if (base.value.type.kind !== "tuple") {
    const described =
      node.target.kind === "variableRef"
        ? `variable '${node.target.name}'`
        : "the accessed expression";
    return fail(
      "Only tuples hold elements written as '.0'",
      `${described} has type ${typeName(base.value.type)}, not a tuple`,
      "read an element of a tuple, e.g. 't.0' where 'let t : (I32, I32) = (3, 4)'",
      node.span,
    );
  }
  return Ok({ place: base.value, tuple: base.value.type });
}

/**
 * Checks a tuple element index against the statically known element count.
 * The parser writes every index directly, so no runtime check is needed.
 * @param node - The element access.
 * @param tuple - The tuple being read.
 * @returns Success or the out-of-range diagnostic.
 */
function staticBounds(node: TupleAccessNode, tuple: TupleType): Result<void, Diagnostic> {
  const { index } = node;
  if (index >= 0 && index < tuple.elements.length) return Ok(undefined);
  return failCoded(
    "type.indexOutOfBounds",
    `Tuple index ${index} is out of range for ${typeName(tuple)}`,
    `this tuple holds ${tuple.elements.length} elements, so valid indices run from 0 to ${tuple.elements.length - 1}`,
    "use an index within that range",
    node.span,
  );
}

/**
 * Rejects a tuple literal whose inferred element is a reference or a slice.
 * Elements hold values — scalars, arrays, nested tuples, and structs — not
 * paths into storage, which a tuple's element-wise copy would alias.
 * @param element - The element expression.
 * @param type - The element's inferred type.
 * @returns Success or the diagnostic.
 */
function rejectRefElement(element: AstNode, type: Type): Result<void, Diagnostic> {
  if (type.kind !== "ref" && type.kind !== "slice") return Ok(undefined);
  const plural = type.kind === "slice" ? "slices" : "references";
  const article = type.kind === "slice" ? "slice" : "reference";
  return fail(
    `Tuple elements cannot be ${plural}`,
    `the element ${element.kind === "variableRef" ? `'${element.name}'` : "expression"} has ${article} type ${typeName(type)}, and a tuple holds element values, not paths into storage`,
    "write the element value directly, or store it in its own variable",
    element.span,
  );
}

/**
 * Checks one element of an annotated initializer against its element type. A
 * nested tuple or array literal checks its own elements against the annotated
 * type's elements, so unsuffixed literals adopt a width at any depth; every
 * other shape follows the ordinary assignment rules.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param element - The element expression.
 * @param target - The element's annotated type.
 * @param role - What the element is, for diagnostics.
 * @returns The checked element or a diagnostic.
 */
function checkElement(
  core: LiteralCore,
  context: CheckContext,
  element: AstNode,
  target: Type,
  role: string,
): Checked {
  if (target.kind === "tuple" && element.kind === "tupleLiteral") {
    return checkTupleInitializer(core, context, element, target, role);
  }
  if (target.kind === "array" && element.kind === "arrayLiteral") {
    return checkArrayInitializer(core, context, element, target, role);
  }
  return checkAssigned(core, context, element, target, role);
}

/**
 * Checks an annotated declaration's tuple initializer. The literal must hold
 * exactly the annotated element count, and each element adopts its element's
 * demanded width like any assignment.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The tuple literal initializer.
 * @param target - The annotated tuple type.
 * @param role - What the initializer is, for diagnostics.
 * @returns The tuple value or a diagnostic.
 */
export function checkTupleInitializer(
  core: LiteralCore,
  context: CheckContext,
  node: TupleLiteralNode,
  target: TupleType,
  role: string,
): Checked {
  if (node.elements.length !== target.elements.length) {
    return failCoded(
      "type.tupleLengthMismatch",
      `${role} holds ${node.elements.length} element${node.elements.length === 1 ? "" : "s"}, but the annotation declares ${typeName(target)}`,
      "a tuple's length is fixed by its annotation, so its initializer must hold exactly that many elements",
      `write ${target.elements.length} elements, or change the annotation`,
      node.span,
    );
  }
  for (const [index, element] of node.elements.entries()) {
    const checked = checkElement(
      core,
      context,
      element,
      target.elements[index]!,
      `Element ${index} of ${role}`,
    );
    if (!checked.ok) return checked;
  }
  return Ok({ type: target });
}

/**
 * Checks a tuple literal written without an annotation. Every element infers
 * its own type — tuple elements are heterogeneous, so no width is shared
 * across them the way an array's elements share one.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The tuple literal.
 * @returns The tuple value or a diagnostic.
 */
export function checkTupleLiteral(
  core: LiteralCore,
  context: CheckContext,
  node: TupleLiteralNode,
): Checked {
  // The parser guarantees at least two elements, so the tuple type is known.
  const elements = [];
  for (const element of node.elements) {
    const checked = core.checkNode(context, element);
    if (!checked.ok) return checked;
    const rejected = rejectRefElement(element, checked.value.type);
    if (!rejected.ok) return rejected;
    elements.push(checked.value.type);
  }
  return Ok({ type: { kind: "tuple", elements } });
}

/**
 * Prepares an element write: the base must be a tuple in writable storage, and
 * the index must fall within the statically known element count.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param target - The element place being written.
 * @returns The resolved place and tuple type, or a diagnostic.
 */
function prepareWrite(
  core: LiteralCore,
  context: CheckContext,
  target: TupleAccessNode,
): Result<TupleTarget, Diagnostic> {
  const resolved = resolveTuple(core, context, target);
  if (!resolved.ok) return resolved;
  if (target.target.kind === "tupleAccess") {
    return fail(
      "Nested element writes are not supported yet",
      "element addressing does not live in the flow graph, so a nested read copies its element and a write through the copy would be silently lost",
      "write the whole element instead, e.g. 't.0 = (1, 2)'",
      target.span,
    );
  }
  // The lambda holds a read-only copy of the captured tuple; writing it would
  // change the copy every call shares.
  if (resolved.value.place.captured === true) {
    const named = target.target.kind === "variableRef" ? target.target.name : undefined;
    return fail(
      named === undefined
        ? "Cannot assign to an element of a captured variable"
        : `Cannot assign to an element of captured variable '${named}'`,
      "the lambda holds a copy of its value taken when the function was created, and writing it would change the copy every call shares",
      "assign outside the lambda, or pass the new value in as a parameter",
      target.span,
    );
  }
  if (!resolved.value.place.writable) {
    const named = target.target.kind === "variableRef" ? target.target.name : undefined;
    return fail(
      named === undefined
        ? "Cannot assign to an element of an immutable tuple"
        : `Cannot assign to an element of immutable variable '${named}'`,
      "element writes need a variable declared 'mut'",
      named === undefined
        ? "write into a 'let mut' tuple instead"
        : `declare it as 'let mut ${named}'`,
      target.span,
    );
  }
  const bounds = staticBounds(target, resolved.value.tuple);
  return bounds.ok ? resolved : bounds;
}

/**
 * Checks an element write 't.0 = value'. Mutability follows the variable's
 * 'mut', and the value adopts the element's width like any assignment.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The element assignment statement.
 * @returns No value, or a diagnostic.
 */
export function checkTupleAssign(
  core: LiteralCore,
  context: CheckContext,
  node: TupleWrite,
): Checked {
  const prepared = prepareWrite(core, context, node.target);
  if (!prepared.ok) return prepared;
  const value = checkElement(
    core,
    context,
    node.value,
    prepared.value.tuple.elements[node.target.index]!,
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
 * Checks a compound element write 't.0 += value'. Only numeric elements may be
 * updated, mutability follows the variable's 'mut', and the value adopts the
 * element's width.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The compound assignment's element fields.
 * @returns No value, or a diagnostic.
 */
export function checkTupleCompoundAssign(
  core: LiteralCore,
  context: CheckContext,
  node: TupleCompound,
): Checked {
  const prepared = prepareWrite(core, context, node.target);
  if (!prepared.ok) return prepared;
  const element = prepared.value.tuple.elements[node.target.index]!;
  if (!isNumeric(element)) {
    return fail(
      "Compound assignment requires numeric operands",
      `the tuple's element type is ${typeName(element)}`,
      "use '+=' only on numeric elements",
      node.span,
    );
  }
  const value = checkAssigned(
    core,
    context,
    node.value,
    bare(element),
    `Right side of '${node.operator}='`,
  );
  if (!value.ok) return value;
  emit(context, {
    kind: "access",
    place: prepared.value.place.place,
    write: true,
    span: node.span,
  });
  return Ok({ type: element, range: value.value.range });
}

/**
 * Checks an element read 't.0'. The index is written directly, so it is always
 * bounds-checked statically; the tuple itself is never moved.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The element access.
 * @returns The element value or a diagnostic.
 */
export function checkTupleRead(
  core: LiteralCore,
  context: CheckContext,
  node: TupleAccessNode,
): Checked {
  const resolved = resolveTuple(core, context, node);
  if (!resolved.ok) return resolved;
  const bounds = staticBounds(node, resolved.value.tuple);
  if (!bounds.ok) return bounds;
  const place: Place = resolved.value.place.place;
  emit(context, { kind: "access", place, write: false, span: node.span });
  return Ok({ type: resolved.value.tuple.elements[node.index]! });
}
