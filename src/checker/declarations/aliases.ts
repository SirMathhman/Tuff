import { Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { DeclarationAnnotation, ProgramNode, TypeAliasDeclNode } from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import type { CheckContext } from "../core/context.ts";
import { fail } from "../core/shared.ts";
import { expandAliasAnnotation } from "../core/types.ts";
import { rejectAnnotationConditions } from "../proofs/ranges.ts";
import { walkDeclarations } from "./functions.ts";
import { resolveAnnotationType } from "../core/annotations.ts";

/**
 * Declares one type alias in the flat namespace, rejecting a name that
 * collides with a base type name or another alias. A struct collision is
 * caught on the struct side: aliases are collected first, so every struct
 * declaration checks this registry for its own name.
 * @param context - The checking context receiving the alias.
 * @param node - The declaration node.
 * @returns Success or the first collision diagnostic.
 */
function declareAlias(context: CheckContext, node: TypeAliasDeclNode): Result<void, Diagnostic> {
  if (isBaseTypeName(node.name)) {
    return fail(
      `Type alias '${node.name}' cannot use a base type name`,
      "alias names share one flat namespace with the language's base type names",
      `rename the alias to something other than '${node.name}'`,
      node.span,
    );
  }
  if (context.declarations.aliases.has(node.name)) {
    return fail(
      `Type alias '${node.name}' is declared twice`,
      "alias names form one flat namespace, so two declarations collide",
      "rename one of the aliases or delete the duplicate",
      node.span,
    );
  }
  context.declarations.aliases.set(node.name, node);
  return Ok(undefined);
}

/**
 * Collects every annotation name an alias's definition references, at any
 * nesting depth and inside any instantiation's type arguments. Every
 * annotation shape funnels its element names through the same name field or
 * through nested annotations, so one walk sees them all.
 * @param annotation - The alias's written annotation.
 * @param names - The accumulator receiving each name found.
 */
function collectAnnotationNames(annotation: DeclarationAnnotation, names: Set<string>): void {
  names.add(annotation.name);
  for (const arg of annotation.typeArgs ?? []) names.add(arg);
  if (annotation.slice !== undefined) collectAnnotationNames(annotation.slice, names);
  if (annotation.tuple !== undefined) {
    for (const element of annotation.tuple) collectAnnotationNames(element, names);
  }
  if (annotation.fn !== undefined) {
    for (const param of annotation.fn.params) collectAnnotationNames(param, names);
    collectAnnotationNames(annotation.fn.ret, names);
  }
}

/**
 * Finds the alias whose definition closes a cycle: the walk colors every
 * alias it enters, and landing on a gray alias means that alias already sits
 * under the current path, so the gray one is the recursive one.
 * @param context - The checking context holding the alias registry.
 * @returns The recursive alias's declaration, or undefined when none is cyclic.
 */
function findRecursiveAlias(context: CheckContext): TypeAliasDeclNode | undefined {
  const color = new Map<string, number>();
  const visit = (name: string): string | undefined => {
    color.set(name, 1);
    const decl = context.declarations.aliases.get(name)!;
    const refs = new Set<string>();
    collectAnnotationNames(decl.annotation, refs);
    for (const ref of refs) {
      if (!context.declarations.aliases.has(ref)) continue;
      const seen = color.get(ref) ?? 0;
      if (seen === 1) return ref;
      if (seen === 0) {
        const found = visit(ref);
        if (found !== undefined) return found;
      }
    }
    color.set(name, 2);
    return undefined;
  };
  for (const name of context.declarations.aliases.keys()) {
    if ((color.get(name) ?? 0) === 0) {
      const cycle = visit(name);
      if (cycle !== undefined) return context.declarations.aliases.get(cycle);
    }
  }
  return undefined;
}

/**
 * Collects every type alias declaration in a program into the context's flat
 * name namespace and proves the registry acyclic, so annotations can name an
 * alias regardless of order and expansion can follow any chain to its end.
 * @param context - The checking context receiving the aliases.
 * @param program - The parsed program.
 * @returns Success or the first declaration diagnostic.
 */
export function collectTypeAliases(
  context: CheckContext,
  program: ProgramNode,
): Result<void, Diagnostic> {
  // The function walker collects declarations of the other kinds.
  const declared = walkDeclarations(context, program, (node) =>
    node.kind === "typeAlias" ? declareAlias(context, node) : Ok(undefined),
  );
  if (!declared.ok) return declared;
  const recursive = findRecursiveAlias(context);
  if (recursive !== undefined) {
    return fail(
      `Type alias '${recursive.name}' is recursive`,
      "its definition passes through itself, so expanding the alias never ends",
      "remove the self-reference or name an existing type",
      recursive.span,
    );
  }
  return Ok(undefined);
}

/**
 * Validates every alias definition against the complete registries: its
 * conditions must be sound, and its annotation must resolve — a struct-name
 * target resolves because structs are collected first. An unsound condition
 * or an unknown name is reported at the alias, not at each later use. The
 * written annotation is expanded first, so a condition at any hop is judged
 * on the type the alias actually names. A generic target resolves with the
 * alias's own type parameters in scope, standing as the symbolic kind; the
 * window is restored after each alias, so a target never sees an enclosing
 * declaration's parameters.
 * @param context - The checking context holding the alias registry.
 * @returns Success or the first diagnostic.
 */
export function validateTypeAliases(context: CheckContext): Result<void, Diagnostic> {
  for (const decl of context.declarations.aliases.values()) {
    const expanded = expandAliasAnnotation(context.declarations.aliases, decl.annotation);
    const unsound = rejectAnnotationConditions(expanded);
    if (unsound) return unsound;
    const own = decl.typeParams ?? [];
    const outer = context.position.typeParams;
    if (own.length > 0) context.position.typeParams = [...outer, ...own];
    const resolved = resolveAnnotationType(context, expanded, decl.span);
    context.position.typeParams = outer;
    if (!resolved.ok) return resolved;
  }
  return Ok(undefined);
}
