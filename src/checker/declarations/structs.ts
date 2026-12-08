import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  ArithmeticOperator,
  AstNode,
  DeclarationAnnotation,
  FieldAccessNode,
  ProgramNode,
  StructDeclNode,
  StructLiteralNode,
} from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import { emit, type CheckContext, type StructFieldInfo } from "../core/context.ts";
import { walkDeclarations } from "./functions.ts";
import {
  bare,
  expandAliasAnnotation,
  fnType,
  isNumeric,
  isStringHandle,
  scalarForName,
  sliceType,
  typeName,
  typeForAnnotation,
  conditioned,
  UNIT,
  type StructType,
  type Type,
} from "../core/types.ts";
import { rejectAnnotationConditions } from "../proofs/ranges.ts";
import { fail, isBuiltinArgs, type Checked, type PlaceValue } from "../core/shared.ts";
import { checkAssigned, type LiteralCore } from "../expressions/literals.ts";
import { INTEGER_TYPES } from "../core/types.ts";

/** A field access resolved to its struct's field and the place written through. */
interface FieldTarget {
  /** The storage the base expression names. */
  place: PlaceValue;
  /** The struct's static type. */
  struct: StructType;
  /** The field being read or written. */
  field: StructFieldInfo;
}

/** The fields a plain field write needs from its statement node. */
export interface FieldWrite {
  /** The field place being written. */
  target: FieldAccessNode;
  /** The value to store. */
  value: AstNode;
  /** The source range of the whole statement. */
  span: SourceSpan;
}

/** The fields a compound field write needs from its statement node. */
export interface FieldCompound extends FieldWrite {
  /** The compound assignment operator. */
  operator: ArithmeticOperator;
}

/**
 * Renders a list of names for diagnostics, quoting each.
 * @param names - The field names to render.
 * @returns A comma-separated list of single-quoted names.
 */
function quotedList(names: readonly string[]): string {
  return names.map((name) => `'${name}'`).join(", ");
}

/**
 * Declares one struct in the flat namespace, rejecting a name that collides
 * with a base type name, a duplicate name, a type alias, and any field whose
 * demanded type cannot be a struct field yet. Each field's annotation is
 * expanded through the alias registry first, so a scalar alias declares a
 * scalar field exactly as the type it names would.
 * @param context - The checking context receiving the signature.
 * @param node - The declaration node.
 * @returns Success or the first diagnostic.
 */
function declareStruct(context: CheckContext, node: StructDeclNode): Result<void, Diagnostic> {
  if (isBaseTypeName(node.name)) {
    return fail(
      `Struct '${node.name}' cannot use a base type name`,
      "struct names share one flat namespace with the language's base type names",
      `rename the struct to something other than '${node.name}'`,
      node.span,
    );
  }
  const existing = context.declarations.structs.get(node.name);
  if (existing !== undefined) {
    return fail(
      `Struct '${node.name}' is declared twice`,
      "struct names form one flat namespace, so two declarations collide",
      "rename one of the structs or delete the duplicate",
      node.span,
    );
  }
  if (context.declarations.aliases.has(node.name)) {
    return fail(
      `Struct '${node.name}' collides with a type alias of the same name`,
      "struct names and alias names resolve in the same annotation position, so one word cannot name both",
      "rename the struct or the alias",
      node.span,
    );
  }
  const fields = new Map<string, StructFieldInfo>();
  for (const field of node.fields) {
    const written = field.annotation;
    const expanded = expandAliasAnnotation(context.declarations.aliases, written);
    if (
      expanded.pointers.length > 0 ||
      expanded.array !== undefined ||
      expanded.tuple !== undefined ||
      expanded.fn !== undefined
    ) {
      return fail(
        `Struct '${node.name}' cannot declare field '${field.name}' with this type`,
        "struct fields hold plain scalar values; references, arrays, tuples, function types, and other structs are not supported as fields yet",
        `declare it as '${field.name} : I32' or another scalar type`,
        field.span,
      );
    }
    if (!isBaseTypeName(expanded.name)) {
      return fail(
        `Struct '${node.name}' cannot declare field '${field.name}' with struct type '${written.name}'`,
        "a struct field holding another struct would nest storage the field model does not support yet",
        `declare it with a scalar type, or keep '${written.name}' separate`,
        field.span,
      );
    }
    if (fields.has(field.name)) {
      return fail(
        `Struct '${node.name}' declares field '${field.name}' twice`,
        "each field name appears once per struct",
        "remove one of the duplicate fields",
        field.span,
      );
    }
    const unsound = rejectAnnotationConditions(expanded);
    if (unsound) return unsound;
    const scalar = { kind: scalarForName(expanded.name) };
    fields.set(field.name, {
      name: field.name,
      type: conditioned(scalar, expanded.refinements),
      mutable: field.mutable,
    });
  }
  context.declarations.structs.set(node.name, { node, fields });
  return Ok(undefined);
}

/**
 * Collects every struct declaration in a program into the context's flat
 * name namespace, so annotations and literals resolve regardless of order.
 * @param context - The checking context receiving the signatures.
 * @param program - The parsed program.
 * @returns Success or the first declaration diagnostic.
 */
export function collectStructs(
  context: CheckContext,
  program: ProgramNode,
): Result<void, Diagnostic> {
  // The function walker collects declarations of the other kind.
  return walkDeclarations(context, program, (node) =>
    node.kind === "structDecl" ? declareStruct(context, node) : Ok(undefined),
  );
}

/**
 * Resolves the element annotations of a tuple annotation into element types.
 * Each element resolves like a whole annotation, so tuples nest and hold
 * scalars, arrays, nested tuples, and structs; references are rejected because
 * a tuple holds element values, not paths into storage.
 * @param context - The checking context holding the struct registry.
 * @param elements - The written element annotations.
 * @param span - Where the annotation is used, for diagnostics.
 * @returns The resolved element types or a diagnostic.
 */
function resolveTupleElements(
  context: CheckContext,
  elements: readonly DeclarationAnnotation[],
  span: SourceSpan,
): Result<Type[], Diagnostic> {
  const resolved: Type[] = [];
  for (const [index, element] of elements.entries()) {
    if (element.pointers.length > 0) {
      return fail(
        `Element ${index} of the tuple cannot be a reference`,
        "a tuple holds element values, not paths into storage, so a reference element would alias storage the language copies",
        "use a scalar, array, nested tuple, or struct element instead",
        span,
      );
    }
    if (element.tuple !== undefined) {
      const inner = resolveTupleElements(context, element.tuple, span);
      if (!inner.ok) return inner;
      resolved.push({ kind: "tuple", elements: inner.value });
      continue;
    }
    const inner = resolveAnnotationType(context, element, span);
    if (!inner.ok) return inner;
    resolved.push(inner.value);
  }
  return Ok(resolved);
}

/**
 * Resolves a declaration annotation to its static type. Base names build their
 * scalar, reference, or array shape as usual; a type parameter of the function
 * being lowered stands as the symbolic kind; a type alias name resolves the
 * annotation it names, which may itself name another alias; a pointer chain
 * before '[element]' denotes a slice whose element resolves the same way; a
 * bare struct name denotes the declared struct value; a parenthesized element
 * list denotes a tuple whose elements resolve the same way; a group followed
 * by '=>' denotes a function type whose parameters and result resolve the same
 * way.
 * @param context - The checking context holding the struct and alias registries
 * and the lowering function's type-parameter scope.
 * @param annotation - The written annotation.
 * @param span - Where the annotation is used, for diagnostics.
 * @returns The resolved type or an unknown-type diagnostic.
 */
export function resolveAnnotationType(
  context: CheckContext,
  annotation: DeclarationAnnotation,
  span: SourceSpan,
): Result<Type, Diagnostic> {
  if (annotation.slice !== undefined) {
    const element = resolveAnnotationType(context, annotation.slice, span);
    if (!element.ok) return element;
    return Ok(sliceType(annotation.pointers, element.value));
  }
  if (annotation.tuple !== undefined) {
    const elements = resolveTupleElements(context, annotation.tuple, span);
    return elements.ok ? Ok({ kind: "tuple", elements: elements.value }) : elements;
  }
  if (annotation.fn !== undefined) {
    const params: Type[] = [];
    for (const param of annotation.fn.params) {
      const resolved = resolveAnnotationType(context, param, span);
      if (!resolved.ok) return resolved;
      params.push(resolved.value);
    }
    const ret = resolveAnnotationType(context, annotation.fn.ret, span);
    if (!ret.ok) return ret;
    return Ok(fnType(params, ret.value));
  }
  if (isBaseTypeName(annotation.name)) {
    // A base name never resolves against the struct registry.
    const { pointers, name, array, refinements } = annotation;
    return Ok(typeForAnnotation(pointers, name, array, refinements));
  }
  if (context.position.typeParams.includes(annotation.name)) {
    // A type parameter of the function being lowered stands as the symbolic
    // kind: call sites substitute the type arguments they name.
    const { pointers, name, array, refinements } = annotation;
    return Ok(typeForAnnotation(pointers, name, array, refinements));
  }
  const alias = context.declarations.aliases.get(annotation.name);
  if (alias !== undefined) {
    // A pure alias is its target: resolve the annotation it names, which may
    // itself name another alias. Collection proved the registry acyclic, so
    // this recursion ends.
    return resolveAnnotationType(context, alias.annotation, span);
  }
  const sig = context.declarations.structs.get(annotation.name);
  if (sig === undefined) {
    return fail(
      `Unknown type '${annotation.name}'`,
      "no base type, struct, or type alias of that name exists in the program",
      "use a base type name like 'I32', a declared struct, or a type alias",
      span,
    );
  }
  return Ok({ kind: "struct", name: annotation.name });
}

/**
 * Checks a struct literal against the declared struct: the name must exist,
 * every entry must name a declared field exactly once, and each value adopts
 * the field's demanded width like any assignment.
 * @param core - The core checker callbacks.
 * @param context - The checking context holding the struct registry.
 * @param node - The struct literal.
 * @returns The struct-typed value or a diagnostic.
 */
export function checkStructLiteral(
  core: LiteralCore,
  context: CheckContext,
  node: StructLiteralNode,
): Checked {
  const sig = context.declarations.structs.get(node.name);
  if (sig === undefined) {
    return fail(
      `Unknown struct '${node.name}'`,
      "no 'struct' declaration of that name exists anywhere in the program",
      `declare it as 'struct ${node.name} { x : I32, ... }'`,
      node.span,
    );
  }
  const written = new Set<string>();
  for (const entry of node.entries) {
    if (written.has(entry.name)) {
      return fail(
        `Struct literal for '${node.name}' writes '${entry.name}' twice`,
        "each field is written exactly once",
        `remove one of the duplicate '${entry.name}' entries`,
        entry.span,
      );
    }
    written.add(entry.name);
    const field = sig.fields.get(entry.name);
    if (field === undefined) {
      return fail(
        `Struct '${node.name}' has no field '${entry.name}'`,
        `its declared fields are ${quotedList([...sig.fields.keys()])}`,
        `write only its declared fields inside '${node.name} { ... }'`,
        entry.span,
      );
    }
    const checked = checkAssigned(
      core,
      context,
      entry.value,
      field.type,
      `Value written to '${node.name}.${entry.name}'`,
    );
    if (!checked.ok) return checked;
  }
  const missing = [...sig.fields.keys()].filter((name) => !written.has(name));
  if (missing.length > 0) {
    return fail(
      `Struct literal for '${node.name}' does not write ${quotedList(missing)}`,
      "a struct value holds every declared field",
      `add an entry for each missing field inside '${node.name} { ... }'`,
      node.span,
    );
  }
  return Ok({ type: { kind: "struct", name: node.name } });
}

/**
 * Resolves the struct a field access reads through, then its named field,
 * from a base place the caller already resolved through the shared place path.
 * @param base - The resolved base place.
 * @param context - The checking context holding the struct registry.
 * @param node - The field access expression.
 * @returns The base place, struct type, and field info, or a diagnostic.
 */
function resolveField(
  base: PlaceValue,
  context: CheckContext,
  node: FieldAccessNode,
): Result<FieldTarget, Diagnostic> {
  if (base.type.kind !== "struct") {
    const described =
      node.target.kind === "variableRef"
        ? `variable '${node.target.name}'`
        : "the field-accessed expression";
    return fail(
      "Only structs have fields",
      `${described} has type ${typeName(base.type)}, not a struct`,
      "read a field from a struct value, e.g. 'pt.x' where 'let pt = Point { x: 1, y: 2 }'",
      node.span,
    );
  }
  const sig = context.declarations.structs.get(base.type.name)!;
  const field = sig.fields.get(node.field);
  if (field === undefined) {
    return fail(
      `Struct '${sig.node.name}' has no field '${node.field}'`,
      `its declared fields are ${quotedList([...sig.fields.keys()])}`,
      `read one of its declared fields instead`,
      node.span,
    );
  }
  return Ok({ place: base, struct: base.type, field });
}

/**
 * Checks a field read 'pt.x': the base resolves through the shared place path,
 * so every base shape decides its meaning once. A string handle supports only
 * '.length', the count of its Unicode code points as a USize; a slice base's
 * '.length' steps through the borrowed cell its storage holds; otherwise the
 * base must hold a struct value with the named field, and reading copies
 * nothing beyond the scalar itself. Each base shape records the storage fact
 * emission needs.
 * @param core - The core checker callbacks.
 * @param context - The checking context holding the struct registry.
 * @param node - The field access expression.
 * @returns The field's value or a diagnostic.
 */
export function checkFieldRead(
  core: LiteralCore,
  context: CheckContext,
  node: FieldAccessNode,
): Checked {
  const base = core.checkPlace(context, node.target);
  if (!base.ok) return base;
  if (
    node.field === "length" &&
    (base.value.type.kind === "array" || base.value.type.kind === "slice")
  ) {
    // Reading the length is an access to the storage, so a live '&mut' to it
    // conflicts with the read and cannot change the length a guard relied on.
    emit(context, { kind: "access", place: base.value.place, write: false, span: node.span });
    // A slice base's storage is a borrowed array's cell, so emission steps
    // through it once; the builtin 'args' stores the bare argv array.
    if (base.value.type.kind === "slice" && !isBuiltinArgs(context, base.value)) {
      context.borrowedBases.add(node.target);
    }
    return Ok({ type: INTEGER_TYPES.USize });
  }
  if (isStringHandle(base.value.type)) {
    if (node.field === "length") {
      context.stringBases.add(node.target);
      return Ok({ type: INTEGER_TYPES.USize });
    }
    return fail(
      `String has no member '${node.field}'`,
      "a string value only supports reading 'length', its count of Unicode code points",
      "read '.length' instead",
      node.span,
    );
  }
  const resolved = resolveField(base.value, context, node);
  if (!resolved.ok) return resolved;
  emit(context, {
    kind: "access",
    place: resolved.value.place.place,
    write: false,
    span: node.span,
  });
  return Ok({ type: resolved.value.field.type });
}

/**
 * Prepares a field write: the base resolves through the shared place path and
 * must be a struct in writable storage whose named field is declared 'mut'.
 * @param core - The core checker callbacks.
 * @param context - The checking context holding the struct registry.
 * @param target - The field place being written.
 * @returns The resolved place, struct type, and field info, or a diagnostic.
 */
function prepareWrite(
  core: LiteralCore,
  context: CheckContext,
  target: FieldAccessNode,
): Result<FieldTarget, Diagnostic> {
  const base = core.checkPlace(context, target.target);
  if (!base.ok) return base;
  if (isStringHandle(base.value.type)) {
    return fail(
      "Cannot write through a string handle",
      "a string value has no writable members; only '.length' can be read from one",
      "assign a new string to the variable instead, e.g. 's = \"hi\"'",
      target.span,
    );
  }
  const resolved = resolveField(base.value, context, target);
  if (!resolved.ok) return resolved;
  if (!resolved.value.place.writable) {
    const named = target.target.kind === "variableRef" ? target.target.name : undefined;
    return fail(
      named === undefined
        ? "Cannot assign to a field of an immutable value"
        : `Cannot assign to a field of immutable variable '${named}'`,
      "field writes need a variable declared 'mut', or a path whose every reference is '&mut'",
      named === undefined
        ? "write into a 'let mut' struct instead"
        : `declare it as 'let mut ${named}'`,
      target.span,
    );
  }
  const structName = resolved.value.struct.name;
  if (!resolved.value.field.mutable) {
    return fail(
      `Field '${resolved.value.field.name}' of '${structName}' is not mutable`,
      "only fields declared with 'mut' in the struct definition can be written",
      `declare it as 'struct ${structName} { mut ${resolved.value.field.name} : ... }'`,
      target.span,
    );
  }
  return resolved;
}

/**
 * Checks a field write 'pt.x = value'. A write needs mutability on both the
 * variable and the field, and the value adopts the field's width.
 * @param core - The core checker callbacks.
 * @param context - The checking context holding the struct registry.
 * @param node - The field assignment statement.
 * @returns No value, or a diagnostic.
 */
export function checkFieldAssign(
  core: LiteralCore,
  context: CheckContext,
  node: FieldWrite,
): Checked {
  const prepared = prepareWrite(core, context, node.target);
  if (!prepared.ok) return prepared;
  const value = checkAssigned(
    core,
    context,
    node.value,
    prepared.value.field.type,
    "Value written to the field",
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
 * Checks a compound field write 'pt.x += value'. Only numeric fields may be
 * updated, mutability follows the field's 'mut', and the value adopts the width.
 * @param core - The core checker callbacks.
 * @param context - The checking context holding the struct registry.
 * @param node - The compound assignment's field fields.
 * @returns No value, or a diagnostic.
 */
export function checkFieldCompoundAssign(
  core: LiteralCore,
  context: CheckContext,
  node: FieldCompound,
): Checked {
  const prepared = prepareWrite(core, context, node.target);
  if (!prepared.ok) return prepared;
  const field = prepared.value.field;
  if (!isNumeric(field.type)) {
    return fail(
      "Compound assignment requires numeric operands",
      `the field's type is ${typeName(field.type)}`,
      "use '+=' only on numeric fields",
      node.span,
    );
  }
  const value = checkAssigned(
    core,
    context,
    node.value,
    bare(field.type),
    `Right side of '${node.operator}='`,
  );
  if (!value.ok) return value;
  emit(context, {
    kind: "access",
    place: prepared.value.place.place,
    write: true,
    span: node.span,
  });
  return Ok({ type: field.type, range: value.value.range });
}
