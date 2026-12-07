import { Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { createDepthBudget } from "../depth.ts";
import { createContext, type FunctionSignature } from "./context.ts";
import { lowerFunction } from "./functions.ts";
import type { LiteralCore } from "./literals.ts";
import { failCoded } from "./shared.ts";
import { setInferring } from "./types.ts";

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
 * each body against a throwaway probe graph. Rounds repeat until every body
 * resolves or a round makes no progress; unresolved calls compare permissively
 * inside the window, and a real check runs only after every type is concrete.
 * @param signatures - Every declared function's signature.
 * @param core - The core checker callbacks for body checking.
 * @returns Success or the first diagnostic from an inferred or deferred body.
 */
export function inferReturnTypes(
  signatures: readonly FunctionSignature[],
  core: LiteralCore,
): Result<void, Diagnostic> {
  const pending = signatures.filter((sig) => sig.ret === undefined);
  if (pending.length === 0) return Ok(undefined);
  const probe = createContext(createDepthBudget());
  for (const sig of signatures) probe.functions.set(sig.node.name, sig);
  setInferring(true);
  try {
    let remaining = pending;
    while (remaining.length > 0) {
      const deferred: FunctionSignature[] = [];
      let progress = false;
      for (const sig of remaining) {
        resetRegion(sig);
        const attempted = lowerFunction(probe, sig, core);
        if (!attempted.ok) return attempted;
        if (sig.ret === undefined) deferred.push(sig);
        else progress = true;
      }
      if (!progress) return inferFailed(deferred);
      remaining = deferred;
    }
    // Every probe region is discarded: the real pass must lower each body fresh.
    for (const sig of pending) resetRegion(sig);
    return Ok(undefined);
  } finally {
    setInferring(false);
  }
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
    "every path through its body leads back to a call whose return type is itself unknown",
    "write ': Type' after the parameter list, or anchor the body with a value of fixed type",
    sig.node.span,
  );
}
