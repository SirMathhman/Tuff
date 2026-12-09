import { Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { VariableDeclNode } from "../../parser/ast.ts";
import { emit, newLocal, type CheckContext } from "../core/context.ts";
import { fail, type Checked } from "../core/shared.ts";
import { UNIT, conditionsOf, expandAliasAnnotation, type Type } from "../core/types.ts";
import { checkAssigned, type LiteralCore } from "../expressions/literals.ts";
import {
  constantStringValue,
  constantValue,
  rejectUnprovenStringLength,
} from "../proofs/constants.ts";
import { rejectAnnotationConditions } from "../proofs/ranges.ts";
import { resolveAnnotationType } from "../core/annotations.ts";
import type { RefOrigin } from "../core/ir.ts";

/**
 * Resolves the type a declaration demands of its initializer, if any. The
 * written annotation is expanded through the alias registry first, so a
 * condition at any hop holds on the demanded type.
 * @param context - The checking context.
 * @param node - The declaration node.
 * @returns The demanded type, carrying any written condition, or a diagnostic.
 */
function demandedType(
  context: CheckContext,
  node: VariableDeclNode,
): Result<Type | undefined, Diagnostic> {
  if (node.annotation !== undefined) {
    // Expanding first keeps the condition checks and the resolution reading
    // the same annotation: one that names an alias lands on its target with
    // every hop's conditions merged, never on the alias name itself.
    const expanded = expandAliasAnnotation(context.declarations.aliases, node.annotation);
    // The resolver rejects a length suffix everywhere but here: the binding
    // reads it itself, and the resolution sees the bare '*Str' the handle is.
    const resolvable =
      expanded.strLength === undefined ? expanded : { ...expanded, strLength: undefined };
    const resolved = resolveAnnotationType(context, resolvable, node.span);
    if (!resolved.ok) return resolved;
    return rejectAnnotationConditions(expanded) ?? resolved;
  }
  if (node.init.kind !== "arrayLiteral") return Ok(undefined);
  // The pre-pass recorded a later annotated declaration reading through this
  // array, so the literal adopts the demanded element width like an
  // annotation would; its length still comes from the element count.
  const element = context.declarations.arrayDemands.get(node.init);
  const length = node.init.elements.length;
  return Ok(element && { kind: "array", element, length });
}

/**
 * Resolves the frame a declared reference or slice belongs to: storage created
 * inside a function body or an anonymous function body dies when that call
 * returns, so such a declaration is local; anything else belongs to the
 * caller's frame.
 * @param context - The checking context, for the depth it stands at.
 * @param type - The declared type.
 * @param origin - The origin the initializer recorded, when it has one.
 * @returns The frame the storage belongs to, or undefined for any other type.
 */
function declaredOrigin(
  context: CheckContext,
  type: Type,
  origin: RefOrigin | undefined,
): RefOrigin | undefined {
  if (type.kind !== "ref" && type.kind !== "slice") return undefined;
  const insideACall = context.position.fnDepth > 0 || context.position.lambdaScopes.length > 0;
  return origin ?? (insideACall ? "local" : "caller");
}

/**
 * Checks a variable declaration. Redeclaring a name shadows it. An annotation
 * after ':' is the demanded type: unsuffixed literals and arithmetic adopt its
 * width, and every other initializer must have exactly that type.
 * @param context - The checking context.
 * @param node - The declaration node.
 * @param core - The core checker callbacks.
 * @returns No value, or a diagnostic.
 */
export function checkDeclaration(
  context: CheckContext,
  node: VariableDeclNode,
  core: LiteralCore,
): Checked {
  const target = demandedType(context, node);
  if (!target.ok) return target;
  const role = `Initializer of '${node.name}'`;
  const init =
    target.value === undefined
      ? core.checkNode(context, node.init)
      : checkAssigned(core, context, node.init, target.value, role);
  if (!init.ok) return init;
  // A '*Str[N]' annotation demands the initializer's length: the binding
  // records it, and every write to the binding re-proves it.
  const strLength = node.annotation?.strLength;
  if (strLength !== undefined) {
    const unproven = rejectUnprovenStringLength(
      context,
      node.init,
      strLength,
      `Initializer of '${node.name}'`,
    );
    if (unproven !== undefined) return unproven;
  }
  const { temp } = init.value;
  // A conditioned annotation is the variable's type; the initializer's is bare.
  const type =
    target.value && conditionsOf(target.value).length > 0 ? target.value : init.value.type;
  if (type.kind === "unit") {
    return fail(
      `Variable '${node.name}' is initialized with no value`,
      "a block or if used as a value must end in an expression without ';'",
      "remove the ';' after the final expression",
      node.init.span,
    );
  }
  const local = newLocal(context, node.name);
  const origin = declaredOrigin(context, type, init.value.origin);
  // An immutable variable can never be reassigned, so a constant initializer
  // stays constant and later reads can fold through it — its number and its
  // string alike, the length proof reading the string one through.
  const constant = node.mutable ? undefined : constantValue(context, node.init);
  const constantString = node.mutable ? undefined : constantStringValue(context, node.init);
  context.scope.names.set(node.name, {
    local,
    type,
    mutable: node.mutable,
    ...(origin === undefined ? {} : { origin }),
    ...(constant === undefined ? {} : { constant }),
    ...(constantString === undefined ? {} : { constantString }),
    ...(strLength === undefined ? {} : { strLength }),
  });
  context.scope.locals.push(local);
  emit(context, { kind: "store", dest: { local, derefs: 0 }, src: temp, span: node.span });
  return Ok({ type: UNIT });
}
