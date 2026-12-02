import type { Expr, TypeMap } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import type { TypeName } from "../shared/operations";
import { err, type Result } from "../shared/result";

// The type of an expression: a known type, or undefined for an untyped integer or a value that is not typed.
export type Typed = TypeName | undefined;

// The type of an expression: a known type, or undefined for an untyped integer or a value that is not typed.
// The scopes mirror the evaluator's: one for the program, and one for each block, branch and loop pass.
// The entry point into the expression rules, which live in typecheck.ts. Statement rules reach expressions through it,
// so typeStatements.ts never imports typecheck.ts. The expected type is set only for an annotated initializer.
export type Checker = {
  readonly scopes: Map<string, Typed>[];
  readonly types: TypeMap;
  readonly rules: { readonly expr: (c: Checker, node: Expr, expected?: TypeName) => Result<Typed, ProjectError> };
};

export function inScope<T>(c: Checker, run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  c.scopes.push(new Map());
  const result = run();
  c.scopes.pop();
  return result;
}

export function lookup(c: Checker, name: string): Typed {
  for (let index = c.scopes.length - 1; index >= 0; index--) {
    const scope = c.scopes[index];
    if (scope?.has(name)) return scope.get(name);
  }
  return undefined;
}

export function bindName(c: Checker, name: string, type: Typed): void {
  c.scopes[c.scopes.length - 1]?.set(name, type);
}

export function typeError(what: string, why: string, how: string): Result<never, ProjectError> {
  return err({ code: "type", what, where: "typecheck.ts: check", why, how });
}
