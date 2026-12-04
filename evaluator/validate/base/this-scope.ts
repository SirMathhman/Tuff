import { RECORD_NAME, type NameScope } from "../../ast/atoms";
import { type Scopes, type StaticScope } from "./scope";
import { type FunctionBinding } from "../types/type-model";
import { type StructField, type StructType } from "../types/type-model";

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

/**
 * Gives the type of a bare this: a struct whose fields are the names that the innermost block declares as values, each of its type
 * and none of them assignable. Names of structs, enums, functions, modules and references are not fields.
 * @param scopes The enclosing blocks, outermost first. The innermost one is the block that holds the this.
 * @returns The record's struct type.
 */
export function recordType(scopes: Scopes): StructType {
  const innermost: StaticScope = scopes[scopes.length - 1] ?? new Map();
  const fields = new Map<string, StructField>();
  const functions = new Map<string, FunctionBinding>();

  for (const [name, entry] of innermost) {
    if (entry.kind === "scalar") fields.set(name, { type: entry.type, mutable: false });
    if (entry.kind === "function") functions.set(name, entry);
  }
  return { kind: "struct", name: RECORD_NAME, fields, functions };
}
