import type { Scopes } from "./scope";

/**
 * Reports whether the innermost declaration of a name is a function whose result type is being inferred.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns True if a call of the name would be a recursive call.
 */
export function isPending(scopes: Scopes, name: string): boolean {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const entry = scopes[i]?.get(name);
    if (entry !== undefined) return entry.kind === "pending";
  }
  return false;
}
