import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { DeclarationAnnotation } from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import type { CheckContext } from "./context.ts";
import {
  expandAliasAnnotation,
  fnType,
  sliceType,
  type StructType,
  type Type,
  typeForAnnotation,
} from "./types.ts";
import { fail, failCoded } from "./shared.ts";

/** The empty owned-parameters set: the default for a caller with no
 * declaration scope of its own. */
const NO_PARAMS: ReadonlySet<string> = new Set();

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
 * Resolves a declaration annotation to its static type, rejecting the '*Str[N]'
 * length suffix everywhere but a variable binding: the suffix stands on the one
 * position a write path proves it, and every other surface would silently read
 * the annotation as a bare '*Str'. The let path strips the suffix before
 * resolving; signature and field gates reject it on their own sides. Nested
 * annotations resolve through here too, so a suffix nested in a slice element
 * or a function type rejects the same way.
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
  if (annotation.strLength !== undefined) {
    return failCoded(
      "type.strLengthUnsupported",
      "'*Str[N]' is only valid on a variable binding",
      "a length fact is proven where a value enters a 'let' binding or is assigned back to one; parameters, results, elements, and other surfaces have no proof path, so the suffix would read as a bare '*Str'",
      "write '*Str' in this position, and check '.length' where the string is made",
      span,
    );
  }
  return resolveAnnotationShape(context, annotation, span);
}

/**
 * Resolves a declaration annotation to its static type. Base names build their
 * scalar, reference, or array shape as usual; a type parameter of the function
 * being lowered stands as the symbolic kind; a type alias name resolves the
 * annotation it names, which may itself name another alias; written type
 * arguments instantiate a generic alias by substituting them into its target;
 * a pointer chain before '[element]' denotes a slice whose element resolves the
 * same way; a bare struct name denotes the declared struct value; a
 * parenthesized element list denotes a tuple whose elements resolve the same
 * way; a group followed by '=>' denotes a function type whose parameters and
 * result resolve the same way.
 * @param context - The checking context holding the struct and alias registries
 * and the lowering function's type-parameter scope.
 * @param annotation - The written annotation.
 * @param span - Where the annotation is used, for diagnostics.
 * @returns The resolved type or an unknown-type diagnostic.
 */
function resolveAnnotationShape(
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
  if (annotation.typeArgs !== undefined) {
    return resolveTypeArgsAnnotation(context, annotation, span);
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
    const declared = alias.typeParams ?? [];
    if (declared.length > 0) {
      return failCoded(
        "type.arityMismatch",
        `Type alias '${annotation.name}' is generic — supply ${declared.length} type argument${declared.length === 1 ? "" : "s"}`,
        "every use of a generic type alias names its type arguments: none are inferred",
        `write '${annotation.name}<...>' naming one type argument per declared parameter`,
        span,
      );
    }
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
  const declared = sig.node.typeParams ?? [];
  if (declared.length > 0) {
    return failCoded(
      "type.arityMismatch",
      `Struct '${annotation.name}' is generic — supply ${declared.length} type argument${declared.length === 1 ? "" : "s"}`,
      "every use of a generic struct names its type arguments: none are inferred",
      `write '${annotation.name}<...>' naming one type argument per declared parameter`,
      span,
    );
  }
  return Ok({ kind: "struct", name: annotation.name });
}

/**
 * Resolves an annotation written with type arguments: a struct name
 * instantiates directly, and any other name rejects an unresolved use or
 * expands through its alias chain — the written arguments substitute into the
 * target, and the instantiated type resolves in their place.
 * @param context - The checking context holding the registries.
 * @param annotation - The annotation carrying type arguments.
 * @param span - Where the annotation is used, for diagnostics.
 * @returns The resolved type or a diagnostic.
 */
function resolveTypeArgsAnnotation(
  context: CheckContext,
  annotation: DeclarationAnnotation,
  span: SourceSpan,
): Result<Type, Diagnostic> {
  // A struct name instantiates directly: the arguments become the value's
  // type arguments, and field reads substitute them into field types.
  if (context.declarations.structs.has(annotation.name)) {
    return resolveStructInstantiation(context, annotation.name, annotation.typeArgs, span);
  }
  const unresolved = rejectUnresolvedInstantiation(context, annotation, span);
  if (unresolved !== undefined) return unresolved;
  // The expansion consumed every parameter: the written arguments substitute
  // into the target, and the instantiated type resolves in their place.
  const expanded = expandAliasAnnotation(context.declarations.aliases, annotation);
  return resolveAnnotationType(context, expanded, span);
}

/**
 * Names the kind an instantiation argument must not be: a field standing in a
 * type parameter may hold only a scalar or the enclosing function's type
 * parameter, and the runtime's field model asserts nothing else arrives.
 * @param type - The argument's resolved type.
 * @returns A readable kind phrase for the rejection, or undefined when the
 * kind may stand in a field.
 */
function nonScalarArgumentKind(type: Type): string | undefined {
  switch (type.kind) {
    case "ref":
      return "a reference";
    case "slice":
      return "a slice";
    case "array":
      return "an array";
    case "tuple":
      return "a tuple";
    case "fn":
      return "a function type";
    case "struct":
      return "struct";
    default:
      return undefined;
  }
}

/**
 * Resolves a generic struct instantiation: the written type arguments must
 * name every declared parameter exactly once, each resolves like a whole
 * annotation, and the value carries them so field reads substitute them into
 * the field's declared type. An argument resolving to any kind but a scalar
 * or the enclosing function's type parameter is rejected here, for a field
 * may hold nothing else.
 * @param context - The checking context holding the struct registry.
 * @param name - The struct's declared name.
 * @param written - The type-argument names, undefined for a bare use or a
 * plain struct's literal.
 * @param span - Where the instantiation is used, for diagnostics.
 * @returns The instantiated struct type or a diagnostic.
 */
export function resolveStructInstantiation(
  context: CheckContext,
  name: string,
  written: readonly string[] | undefined,
  span: SourceSpan,
): Result<StructType, Diagnostic> {
  const sig = context.declarations.structs.get(name)!;
  const declared = sig.node.typeParams ?? [];
  if (declared.length === 0) {
    if (written === undefined) return Ok({ kind: "struct", name });
    return failCoded(
      "type.arityMismatch",
      `'${name}' takes no type arguments`,
      `type arguments instantiate a generic name's type parameters, and '${name}' declares none`,
      "drop the '<...>' — only a generic struct declares type parameters",
      span,
    );
  }
  if (written === undefined) {
    const expected = declared.length;
    return failCoded(
      "type.arityMismatch",
      `Struct '${name}' is generic — supply ${expected} type argument${expected === 1 ? "" : "s"}`,
      "every instantiation of a generic struct names its type arguments: none are inferred",
      `write '${name}<...>' before the '{', naming one type argument per declared parameter`,
      span,
    );
  }
  if (written.length !== declared.length) {
    const expected = declared.length;
    return failCoded(
      "type.arityMismatch",
      `Struct '${name}' expects ${expected} type argument${expected === 1 ? "" : "s"}, got ${written.length}`,
      "each type parameter needs exactly one type argument",
      `write '${name}' with ${expected} type argument${expected === 1 ? "" : "s"}`,
      span,
    );
  }
  const typeArgs: Type[] = [];
  for (const arg of written) {
    const resolved = resolveAnnotationType(context, { pointers: [], name: arg }, span);
    if (!resolved.ok) return resolved;
    const kindWord = nonScalarArgumentKind(resolved.value);
    if (kindWord !== undefined) {
      return failCoded(
        "type.structUnsupported",
        `Struct '${name}' cannot be instantiated with ${kindWord} '${arg}'`,
        "a field standing in a type parameter would hold it, and struct fields hold plain scalar values — the field model does not support nested storage yet",
        "instantiate with a scalar type, or pass and return individual fields instead, like 'pt.x'",
        span,
      );
    }
    typeArgs.push(resolved.value);
  }
  return Ok({ kind: "struct", name, typeArgs });
}

/**
 * Rejects a declaration annotation whose generic alias use did not expand: a
 * bare or short instantiation of a generic alias, or type arguments written on
 * a name that declares no type parameters — a base name or the declaration's
 * own type parameters.
 * Expansion consumes every fully-instantiated generic alias before this runs,
 * so anything still standing here names the wrong number of arguments, or none
 * at all. A struct or unknown name passes untouched: the signature's struct
 * gate or the field's struct gate owns those rejections with the boundary
 * rule, generic or not. The messages match the resolver's, so a signature, a
 * struct field, and a let binding reject the same mistake the same way.
 * @param context - The checking context holding the registries.
 * @param annotation - The expanded annotation to inspect.
 * @param span - Where the annotation is written, for diagnostics.
 * @param ownedParams - The declaring function's or struct's own type
 * parameters; the lowering window's are checked in addition.
 * @returns The first diagnostic, or undefined when the annotation stands clean.
 */
export function rejectUnresolvedInstantiation(
  context: CheckContext,
  annotation: DeclarationAnnotation,
  span: SourceSpan,
  ownedParams: ReadonlySet<string> = NO_PARAMS,
): Result<never, Diagnostic> | undefined {
  const alias = context.declarations.aliases.get(annotation.name);
  if (alias !== undefined) {
    const declared = alias.typeParams ?? [];
    if (declared.length > 0) {
      const written = annotation.typeArgs;
      const expected = declared.length;
      if (written === undefined) {
        return failCoded(
          "type.arityMismatch",
          `Type alias '${annotation.name}' is generic — supply ${expected} type argument${expected === 1 ? "" : "s"}`,
          "every use of a generic type alias names its type arguments: none are inferred",
          `write '${annotation.name}<...>' naming one type argument per declared parameter`,
          span,
        );
      }
      if (written.length !== expected) {
        return failCoded(
          "type.arityMismatch",
          `Type alias '${annotation.name}' expects ${expected} type argument${expected === 1 ? "" : "s"}, got ${written.length}`,
          "each type parameter needs exactly one type argument",
          `write '${annotation.name}' with ${expected} type argument${expected === 1 ? "" : "s"}`,
          span,
        );
      }
      return undefined;
    }
  } else if (
    !isBaseTypeName(annotation.name) &&
    !ownedParams.has(annotation.name) &&
    !context.position.typeParams.includes(annotation.name)
  ) {
    // A struct or unknown name belongs to the caller's own gate: a
    // signature's struct gate or a field's struct gate rejects those names
    // with the boundary rule, generic or not — supplying arguments would not
    // make one acceptable.
    return undefined;
  }
  if (annotation.typeArgs === undefined) return undefined;
  return failCoded(
    "type.arityMismatch",
    `'${annotation.name}' takes no type arguments`,
    `type arguments instantiate a generic name's type parameters, and '${annotation.name}' declares none`,
    "drop the '<...>', or name a generic type alias that declares them",
    span,
  );
}
