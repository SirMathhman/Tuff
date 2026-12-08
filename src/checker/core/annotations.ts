import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { DeclarationAnnotation } from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import type { CheckContext } from "./context.ts";
import { fnType, sliceType, type Type, typeForAnnotation } from "./types.ts";
import { fail } from "./shared.ts";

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
