import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { DeclarationAnnotation } from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import type { CheckContext } from "./context.ts";
import { expandAliasAnnotation, fnType, sliceType, type Type, typeForAnnotation } from "./types.ts";
import { fail, failCoded } from "./shared.ts";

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
  if (annotation.typeArgs !== undefined) {
    const unresolved = rejectUnresolvedInstantiation(context, annotation, span);
    if (unresolved !== undefined) return unresolved;
    // The expansion consumed every parameter: the written arguments substitute
    // into the target, and the instantiated type resolves in their place.
    const expanded = expandAliasAnnotation(context.declarations.aliases, annotation);
    return resolveAnnotationType(context, expanded, span);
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
  return Ok({ kind: "struct", name: annotation.name });
}

/**
 * Rejects a declaration annotation whose generic alias use did not expand: a
 * bare or short instantiation of a generic alias, or type arguments written on
 * a name that declares no type parameters — a base type, a type parameter, a
 * struct, or a plain alias. Expansion consumes every fully-instantiated
 * generic alias before this runs, so anything still standing here names the
 * wrong number of arguments, or none at all. The messages match the resolver's,
 * so a signature, a struct field, and a let binding reject the same mistake
 * the same way.
 * @param context - The checking context holding the alias registry.
 * @param annotation - The expanded annotation to inspect.
 * @param span - Where the annotation is written, for diagnostics.
 * @returns The first diagnostic, or undefined when the annotation stands clean.
 */
export function rejectUnresolvedInstantiation(
  context: CheckContext,
  annotation: DeclarationAnnotation,
  span: SourceSpan,
): Result<never, Diagnostic> | undefined {
  const alias = context.declarations.aliases.get(annotation.name);
  const declared = alias?.typeParams ?? [];
  if (declared.length === 0) {
    if (annotation.typeArgs === undefined) return undefined;
    return failCoded(
      "type.arityMismatch",
      `'${annotation.name}' takes no type arguments`,
      `type arguments instantiate a generic name's type parameters, and '${annotation.name}' declares none`,
      "drop the '<...>', or name a generic type alias that declares them",
      span,
    );
  }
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
