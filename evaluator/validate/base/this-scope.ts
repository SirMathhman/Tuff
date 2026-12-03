import type { NameScope } from "../../ast/atoms";
import type { Scopes } from "./scope";

/**
 * Narrows the blocks that a name read searches. A this read sees every name in scope except an imported module, which a module read
 * must name directly, so the blocks it sees have their module bindings removed.
 * @param scopes The enclosing blocks, outermost first.
 * @param scope How the read is written.
 * @returns The blocks to search.
 */
export function thisScopes(scopes: Scopes, scope: NameScope): Scopes {
  if (scope === "visible") return scopes;
  return scopes.map((block) => new Map(Array.from(block).filter(([, binding]) => binding.kind !== "module")));
}
