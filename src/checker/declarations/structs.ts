import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  ArithmeticOperator,
  AstNode,
  FieldAccessNode,
  ProgramNode,
  StructDeclNode,
  StructLiteralNode,
} from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import { rejectUnresolvedInstantiation, resolveAnnotationType } from "../core/annotations.ts";
import { emit, type CheckContext, type StructFieldInfo } from "../core/context.ts";
import { walkDeclarations } from "./functions.ts";
import {
  bare,
  expandAliasAnnotation,
  instantiateField,
  isNumeric,
  isStringHandle,
  typeName,
  typeForAnnotation,
  UNIT,
  type StructType,
  type Type,
} from "../core/types.ts";
import { rejectAnnotationConditions } from "../proofs/ranges.ts";
import { fail, failCoded, isBuiltinArgs, type Checked, type PlaceValue } from "../core/shared.ts";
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
  const typeParams = new Set(node.typeParams ?? []);
  const fields = new Map<string, StructFieldInfo>();
  for (const field of node.fields) {
    const written = field.annotation;
    const expanded = expandAliasAnnotation(context.declarations.aliases, written);
    // An instantiation that did not expand is rejected here, before the shape
    // and struct gates can misname it. The field's struct gate owns struct
    // names.
    const unresolved = rejectUnresolvedInstantiation(context, expanded, field.span, typeParams);
    if (unresolved !== undefined) return unresolved;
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
    // A field may stand in one of the struct's type parameters: it holds
    // whatever the instantiation's argument names, so the gate passes it.
    if (!isBaseTypeName(expanded.name) && !typeParams.has(expanded.name)) {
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
    // A base name builds its scalar with its conditions; a type parameter
    // stands as the symbolic kind the instantiation substitutes.
    fields.set(field.name, {
      name: field.name,
      type: typeForAnnotation([], expanded.name, undefined, expanded.refinements),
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
  // A generic struct is instantiated explicitly: every parameter is named,
  // each argument resolves like a whole annotation, and the entries adopt the
  // field types the arguments substitute into. A plain struct takes none.
  const declared = sig.node.typeParams ?? [];
  let typeArgs: Type[] | undefined;
  if (declared.length === 0 && node.typeArgs !== undefined) {
    return failCoded(
      "type.arityMismatch",
      `'${node.name}' takes no type arguments`,
      `type arguments instantiate a generic name's type parameters, and '${node.name}' declares none`,
      "drop the '<...>' — only a generic struct declares type parameters",
      node.span,
    );
  }
  if (declared.length > 0) {
    const writtenArgs = node.typeArgs;
    if (writtenArgs === undefined) {
      return failCoded(
        "type.arityMismatch",
        `Struct '${node.name}' is generic — supply ${declared.length} type argument${declared.length === 1 ? "" : "s"}`,
        "every instantiation of a generic struct names its type arguments: none are inferred",
        `write '${node.name}<...>' before the '{', naming one type argument per declared parameter`,
        node.span,
      );
    }
    if (writtenArgs.length !== declared.length) {
      const expected = declared.length;
      return failCoded(
        "type.arityMismatch",
        `Struct '${node.name}' expects ${expected} type argument${expected === 1 ? "" : "s"}, got ${writtenArgs.length}`,
        "each type parameter needs exactly one type argument",
        `write '${node.name}' with ${expected} type argument${expected === 1 ? "" : "s"}`,
        node.span,
      );
    }
    typeArgs = [];
    for (const arg of writtenArgs) {
      const resolved = resolveAnnotationType(context, { pointers: [], name: arg }, node.span);
      if (!resolved.ok) return resolved;
      if (resolved.value.kind === "struct") {
        return failCoded(
          "type.structUnsupported",
          `Struct '${node.name}' cannot be instantiated with struct '${arg}'`,
          "a field standing in a type parameter would hold another struct, and struct fields hold plain scalar values — the field model does not support nested struct storage yet",
          "instantiate with a scalar type, or pass and return individual fields instead, like 'pt.x'",
          node.span,
        );
      }
      typeArgs.push(resolved.value);
    }
  }
  const written = new Set<string>();
  // Diagnostics quote the literal as written: 'Pair<I32> { ... }' when the
  // name carries type arguments.
  const shape =
    node.typeArgs === undefined ? node.name : `${node.name}<${node.typeArgs.join(", ")}>`;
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
        `write only its declared fields inside '${shape} { ... }'`,
        entry.span,
      );
    }
    const checked = checkAssigned(
      core,
      context,
      entry.value,
      instantiateField(field.type, declared, typeArgs),
      `Value written to '${node.name}.${entry.name}'`,
    );
    if (!checked.ok) return checked;
  }
  const missing = [...sig.fields.keys()].filter((name) => !written.has(name));
  if (missing.length > 0) {
    return fail(
      `Struct literal for '${node.name}' does not write ${quotedList(missing)}`,
      "a struct value holds every declared field",
      `add an entry for each missing field inside '${shape} { ... }'`,
      node.span,
    );
  }
  return Ok({
    type:
      typeArgs === undefined
        ? { kind: "struct", name: node.name }
        : { kind: "struct", name: node.name, typeArgs },
  });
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
  // A generic struct's fields stand in the struct's type parameters; the
  // instantiation's arguments substitute them into the field's type.
  const instantiated = instantiateField(field.type, sig.node.typeParams ?? [], base.type.typeArgs);
  return Ok({ place: base, struct: base.type, field: { ...field, type: instantiated } });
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
