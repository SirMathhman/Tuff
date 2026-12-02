import type { ArrayNode, Expr, ReferenceNode, TypeMap } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { integerFits } from "../shared/operations";
import { err, ok, type Result } from "../shared/result";
import { resolveNames } from "../shared/resolve";
import { isArrayType, isStructType, sameTy, tyText, type FnSig, type StructMember, type StructType, type Ty, type TypeName } from "../shared/types";

// The type of an expression: a known type, or undefined for an untyped integer or a value that is not typed.
export type Typed = Ty | undefined;

// The type of an expression: a known type, or undefined for an untyped integer or a value that is not typed.
// The scopes mirror the evaluator's: one for the program, and one for each block, branch and loop pass.
// The entry point into the expression rules, which live in typecheck.ts. Statement rules reach expressions through it,
// so typeStatements.ts never imports typecheck.ts. The expected type is set only for an annotated initializer.
// A name in a scope: its type, and whether that type is the I32 default of an unannotated binding.
export type Binding = { readonly type: Typed; readonly defaulted: boolean };

// A function as the checker sees it: its parameter types, and its return type, which is inferred from the body when the
// declaration does not write one. The return type is undefined when it cannot be known statically.
export type { FnSig } from "../shared/types";

// A function whose body is being checked. When its return type names it, the struct is the one its first 'this' builds,
// and every later 'this' in the body must have the same fields.
// 'depth' is the number of scopes that enclose the body, so a scope below it is outside the function.
// 'bodyScope' is the scope of the body's block, or of the parameters when the body is not a block, which 'NAME.this' names.
// 'passMembers' holds the members the 'this' values of the current pass have seen, so they must agree.
export type FnFrame = {
  readonly name: string;
  readonly namesItself: boolean;
  struct: StructType | undefined;
  passMembers: readonly StructMember[] | undefined;
  readonly depth: number;
  readonly bodyScope: number;
  readonly sig: FnSig;
};

// Records that the innermost function writes the scope at 'index', when that scope is outside the function's body.
export function noteOuterWrite(c: Checker, index: number): void {
  const frame = c.fnFrames[c.fnFrames.length - 1];
  if (frame === undefined || index >= frame.depth) return;
  frame.sig.writesOuter = Math.min(frame.sig.writesOuter ?? index, index);
}

// The index of the innermost scope that declares the name, if any.
export function scopeIndexOf(c: Checker, name: string): number | undefined {
  for (let index = c.scopes.length - 1; index >= 0; index--) {
    if (c.scopes[index]?.has(name)) return index;
  }
  return undefined;
}

export type Checker = {
  readonly scopes: Map<string, Binding>[];
  // The functions declared in each scope, in step with scopes.
  readonly fnScopes: Map<string, FnSig>[];
  // The struct declarations in each scope, in step with scopes.
  readonly structScopes: Map<string, StructType>[];
  // The functions whose bodies are being checked, innermost last. A bare 'this' belongs to the last one.
  readonly fnFrames: FnFrame[];
  readonly types: TypeMap;
  // The values that flow out of each enclosing loop or while, so a loop's type is the join of its breaks.
  readonly loops: Branch[][];
  readonly rules: { readonly expr: (c: Checker, node: Expr, expected?: TypeName) => Result<Typed, ProjectError> };
};

export function inScope<T>(c: Checker, run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  c.scopes.push(new Map());
  c.fnScopes.push(new Map());
  c.structScopes.push(new Map());
  const result = run();
  c.scopes.pop();
  c.fnScopes.pop();
  c.structScopes.pop();
  return result;
}

// Declares a struct in the innermost scope.
export function bindStruct(c: Checker, name: string, type: StructType): void {
  c.structScopes[c.structScopes.length - 1]?.set(name, type);
}

export function lookupStruct(c: Checker, name: string): StructType | undefined {
  for (let index = c.structScopes.length - 1; index >= 0; index--) {
    const struct = c.structScopes[index]?.get(name);
    if (struct !== undefined) return struct;
  }
  return undefined;
}

// Resolves the names written in a type to the structs declared before it. A struct name not declared is an error.
export function resolveTy(c: Checker, ty: Ty): Result<Ty, ProjectError> {
  return resolveNames(ty, (name) => lookupStruct(c, name), "typeState.ts: resolveTy");
}

// Declares a function in the innermost scope. Its signature is set before its body is checked, so it can call itself.
export function bindFn(c: Checker, name: string, sig: FnSig): void {
  c.fnScopes[c.fnScopes.length - 1]?.set(name, sig);
}

export function lookupFn(c: Checker, name: string): FnSig | undefined {
  for (let index = c.fnScopes.length - 1; index >= 0; index--) {
    const sig = c.fnScopes[index]?.get(name);
    if (sig !== undefined) return sig;
  }
  return undefined;
}

export function lookupBinding(c: Checker, name: string): Binding | undefined {
  for (let index = c.scopes.length - 1; index >= 0; index--) {
    const binding = c.scopes[index]?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

export function lookup(c: Checker, name: string): Typed {
  return lookupBinding(c, name)?.type;
}

export function bindName(c: Checker, name: string, type: Typed, defaulted = false): void {
  c.scopes[c.scopes.length - 1]?.set(name, { type, defaulted });
}

export function typeError(what: string, why: string, how: string): Result<never, ProjectError> {
  return err({ code: "type", what, where: "typecheck.ts: check", why, how });
}

// A value that flows into a joined result: the node it comes from, and its type.
export type Branch = { readonly node: Expr | ArrayNode | ReferenceNode; readonly type: Typed };

// The kind of a value whose type is unknown, when it is an untyped integer literal, must match the expected type. Returns the
// kind that mismatches, or undefined when there is no mismatch to report.
export function kindMismatch(node: Expr | ArrayNode | ReferenceNode, expected: Ty): string | undefined {
  const kind = knownKind({ node, type: undefined });
  if (kind === undefined) return undefined;
  const expectedKind = typeof expected === "string" ? (expected === "Bool" ? "a boolean" : "an integer") : isArrayType(expected) ? "an array" : isStructType(expected) ? "a struct" : "a reference";
  return kind === expectedKind ? undefined : kind;
}

// An integer value, such as an untyped literal or a case pattern, must fit the type it meets. A Bool or no type is not checked here.
export function checkValueFits(value: number | bigint, type: TypeName | undefined, where: string): Result<void, ProjectError> {
  if (type === undefined || type === "Bool" || integerFits(value, type)) return ok(undefined);
  return err({
    code: "range",
    what: `integer ${value} does not fit in ${type}`,
    where,
    why: `An untyped integer takes the type of the value it meets, so it must fit ${type}.`,
    how: `Use a value that fits ${type}, or give the other value a wider type.`,
  });
}

// An untyped integer literal next to a typed value must fit that type.
export function checkLiteralFits(node: Expr | ArrayNode | ReferenceNode, type: TypeName): Result<void, ProjectError> {
  if (node.kind !== "literal" || typeof node.value === "boolean") return ok(undefined);
  return checkValueFits(node.value, type, "typecheck.ts: checkLiteralFits");
}


// The kind of a value the checker can name: a boolean, an integer, an array or a reference. An untyped integer literal
// is an integer; any other untyped value has no known kind.
export function knownKind(branch: Branch): string | undefined {
  if (branch.type === undefined) {
    return branch.node.kind === "literal" && typeof branch.node.value !== "boolean" ? "an integer" : undefined;
  }
  const ty = branch.type;
  if (typeof ty === "string") return ty === "Bool" ? "a boolean" : "an integer";
  if (isStructType(ty)) return "a struct";
  return isArrayType(ty) ? "an array" : "a reference";
}

// Joins values that all flow into one result, such as the branches of an if or the breaks of a loop. Two different
// scalar types are an error. A Bool, an array or a reference mixed with another type is left to the run time, and
// an untyped branch adopts the common type once its literal (if any) is checked against it.
export function joinBranches(branches: readonly Branch[], what: string): Result<Typed, ProjectError> {
  let firstKind: string | undefined;
  for (const branch of branches) {
    const kind = knownKind(branch);
    if (kind === undefined) continue;
    if (firstKind === undefined) {
      firstKind = kind;
    } else if (kind !== firstKind) {
      return err({
        code: "type",
        what: `the ${what} have different kinds: ${firstKind} and ${kind}`,
        where: "typeState.ts: joinBranches",
        why: "A boolean, an integer, an array and a reference are different kinds, so they cannot share one result.",
        how: "Make every value the same kind.",
      });
    }
  }
  let common: Ty | undefined;
  for (const branch of branches) {
    if (branch.type === undefined) continue;
    if (common === undefined) {
      common = branch.type;
    } else if (!sameTy(common, branch.type)) {
      if (typeof common === "string" && typeof branch.type === "string" && common !== "Bool" && branch.type !== "Bool") {
        return err({
          code: "type",
          what: `the ${what} have different types ${tyText(common)} and ${tyText(branch.type)}`,
          where: "typeState.ts: joinBranches",
          why: "Values that flow into one result must share a type, so the result has one known type.",
          how: `Make every value the type ${tyText(common)}, or convert one of them with a literal of the other type.`,
        });
      }
      return ok(undefined);
    }
  }
  if (common === undefined) return ok(undefined);
  const untyped = branches.some((branch) => branch.type === undefined);
  if (untyped && (typeof common !== "string" || common === "Bool")) return ok(undefined);
  for (const branch of branches) {
    if (branch.type === undefined && typeof common === "string") {
      const fits = checkLiteralFits(branch.node, common);
      if (!fits.ok) return fits;
    }
  }
  return ok(common);
}
