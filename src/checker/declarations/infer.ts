import { Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import {
  createContext,
  type FunctionSignature,
  type StructSignature,
  type VariableInfo,
} from "../core/context.ts";
import type { ArrayLiteralNode, TypeAliasDeclNode } from "../../parser/ast.ts";
import { lowerFunction } from "./functions.ts";
import type { LiteralCore } from "../expressions/literals.ts";
import type { Type } from "../core/types.ts";
import { failCoded, isDeferring } from "../core/shared.ts";

/**
 * Discards the region one inference attempt lowered into a probe graph, so a
 * later round rebuilds it cleanly. A resolved return type is kept.
 * @param sig - The signature whose probe region should be rebuilt.
 */
function resetRegion(sig: FunctionSignature): void {
  sig.entry = undefined;
  sig.exit = undefined;
  sig.paramLocals = undefined;
  sig.resultLocal = undefined;
  sig.lowered = false;
}

/**
 * Infers the omitted return type of every unannotated function by lowering
 * each body against a throwaway probe graph marked as inferring. Rounds repeat
 * until every body resolves or a round makes no progress; positions blocked on
 * a placeholder defer instead of failing, and a real check runs only after
 * every type is concrete. Every touched signature's probe region is discarded,
 * including regions probing lowered on behalf of annotated callees.
 * @param signatures - Every declared function's signature.
 * @param core - The core checker callbacks for body checking.
 * @param structs - The program's declared struct registry, copied into the probe.
 * @param aliases - The program's declared type aliases, copied into the probe so
 * a body that names an alias in an annotation infers like any other.
 * @param arrayDemands - The collected element demands, shared into the probe so
 * an unannotated array literal inside a body adopts its width during inference
 * exactly as it does in the real check.
 * @param builtinArgs - The builtin 'args' variable, shared into the probe so a
 * body that reads it infers like any other.
 * @returns Success or the first diagnostic from an inferred or deferred body.
 */
export function inferReturnTypes(
  signatures: readonly FunctionSignature[],
  core: LiteralCore,
  structs: ReadonlyMap<string, StructSignature>,
  aliases: ReadonlyMap<string, TypeAliasDeclNode>,
  arrayDemands: Map<ArrayLiteralNode, Type>,
  builtinArgs?: VariableInfo,
): Result<void, Diagnostic> {
  const pending = signatures.filter((sig) => sig.ret === undefined);
  if (pending.length === 0) return Ok(undefined);
  const probe = createContext();
  probe.position.inferring = true;
  // The probe graph is discarded, so the builtin's local id may name the real
  // graph's local; instructions built against it never reach a checked program.
  probe.declarations.builtinArgs = builtinArgs;
  probe.declarations.arrayDemands = arrayDemands;
  for (const sig of signatures) probe.declarations.functions.set(sig.node.name, sig);
  // Bodies may name structs in annotations, so the probe sees the same registry.
  for (const [name, decl] of structs) probe.declarations.structs.set(name, decl);
  // Bodies may name aliases in annotations, so the probe sees that registry too.
  for (const [name, decl] of aliases) probe.declarations.aliases.set(name, decl);
  let remaining = pending;
  while (remaining.length > 0) {
    const deferred: FunctionSignature[] = [];
    let progress = false;
    for (const sig of remaining) {
      resetRegion(sig);
      const attempted = lowerFunction(probe, sig, core);
      // A deferral is not a failure: the body waits for its callees to pin.
      if (!attempted.ok && !isDeferring(attempted.error)) return attempted;
      if (attempted.ok && sig.ret !== undefined) progress = true;
      else deferred.push(sig);
    }
    if (!progress) return inferFailed(deferred);
    remaining = deferred;
  }
  // Every probe region is discarded, annotated callees included: the real pass
  // must lower each body fresh against the real flow graph.
  for (const sig of signatures) resetRegion(sig);
  return Ok(undefined);
}

/**
 * Builds the diagnostic for functions whose return types never resolve.
 * @param deferred - The functions left without a type after the last round.
 * @returns A failed result naming the first such function.
 */
function inferFailed(deferred: readonly FunctionSignature[]): Result<never, Diagnostic> {
  const sig = deferred[0]!;
  return failCoded(
    "type.returnTypeUnknown",
    `Cannot infer the return type of '${sig.node.name}'`,
    "no part of its body pins down a type, so every path depends on calls that are themselves unresolved",
    "write ': Type' after the parameter list, or anchor the body with a value of fixed type",
    sig.node.span,
  );
}
