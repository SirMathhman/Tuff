import { fitAnnotation } from "./operators/promote.ts";
import {
  ok,
  type ErrorWhere,
  type Result,
  type TuffError,
} from "../errors.ts";
import {
  type FunctionDecl,
  type FunctionParam,
  type Expr,
} from "../ast.ts";
import {
  type FunctionValue,
  type Scope,
  type Value,
  isFunction,
  isVoid,
  escapes,
  typeName,
} from "./values.ts";
import { lookup, matchesScalar, matchesAnnotation, annotationName, outermost, structTableOf } from "./bindings.ts";
import { evaluateFunctionBody } from "./statements.ts";
import { MAX_CALL_DEPTH, callTooDeepAt, referenceEscapesAt, typeMismatchAt, undefinedNameAt } from "../error-builders.ts";
import { type EvalRule } from "./bindings.ts";

// The position of an element: a number inside an array of the given length.
// A let annotation matches a value of exactly its type: a sized integer of that type, or a boolean for Bool.
// An array annotation matches an array of exactly its length whose elements all match its element type.
// The struct and function declarations are kept on the outermost scope of the program.

/**
 * The function declarations a call may name: the table kept on the outermost scope.
 * @param scope - The value to use.
 * @returns The value, or the first error.
 */
export function functionsOf(scope: Scope | undefined): FunctionDecl[] {
  return outermost(scope)?.functions ?? [];
}

/**
 * Names an argument count for an error message.
 * @param count - The value to use.
 * @returns The value, or the first error.
 */
export function argumentCount(count: number): string {
  return count === 1 ? "1 argument" : `${count} arguments`;
}

// Binds each argument to its parameter, in a new scope chain above root. Each argument is evaluated in the caller's scope and must have its parameter's type.
/**
 * Binds each argument to its parameter in a new scope chain above the root, checking each argument's type.
 * @param params - The value to use.
 * @param args - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @param root - The value to use.
 * @returns The value, or the first error.
 */
export function bindArguments(
  params: FunctionParam[],
  args: Expr[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
  root: Scope,
): Result<Scope, TuffError> {
  return params.reduce<Result<Scope, TuffError>>((frame, param, index) => {
    const arg = args[index];

    // The caller checked the argument count, so every parameter has an argument.
    if (!frame.ok || arg === undefined) {
      return frame;
    }

    const value = evaluateRule(arg, scope);

    if (!value.ok) {
      return value;
    }

    const fitted = fitAnnotation(value.value, param.annotation, where);

    if (!fitted.ok) {
      return fitted;
    }

    if (!matchesAnnotation(fitted.value, param.annotation)) {
      return typeMismatchAt(
        where,
        annotationName(param.annotation),
        typeName(value.value),
      );
    }

    return ok({
      name: param.name,
      cell: { value: fitted.value, moved: false, annotation: param.annotation },
      mutable: false,
      parent: frame.value,
    });
  }, ok(root));
}

// A call runs the body in a scope that sees only its parameters, the program's structs, and the functions declared before it.
// A call names a let binding that holds a function value, or else a declared function.
/**
 * Evaluates a call: a let binding holding a function value, or else a declared function.
 * @param name - The value to use.
 * @param args - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateCall(
  name: string,
  args: Expr[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const bound = lookup(name, scope);

  if (bound !== undefined) {
    const callee = bound.cell.value;

    return isFunction(callee)
      ? invokeFunction(callee, args, where, scope, evaluateRule)
      : typeMismatchAt(where, "a function", typeName(callee));
  }

  const declared = functionsOf(scope);
  const index = declared.findIndex((decl) => decl.name === name);
  const decl = declared[index];

  if (decl === undefined) {
    return undefinedNameAt(where);
  }

  return invokeFunction(
    { kind: "function", decl, visible: declared.slice(0, index) },
    args,
    where,
    scope,
    evaluateRule,
  );
}

// &name for a declared function that no binding shadows: a function value, which cannot be borrowed writably.
/**
 * Evaluates &name for a declared function that no binding shadows.
 * @param name - The value to use.
 * @param mutable - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @returns The value, or the first error.
 */
export function functionReference(
  name: string,
  mutable: boolean,
  where: ErrorWhere,
  scope: Scope | undefined,
): Result<Value, TuffError> {
  const declared = functionsOf(scope);
  const index = declared.findIndex((decl) => decl.name === name);
  const decl = declared[index];

  if (decl === undefined) {
    return undefinedNameAt(where);
  }

  return mutable
    ? typeMismatchAt(where, "a binding", "a function")
    : ok({ kind: "function", decl, visible: declared.slice(0, index), result: outermost(scope)?.returnTypes?.get(decl.name) });
}

// The number of calls the scope is nested in: the nearest call's root scope that the scope sits under.
function callDepthOf(scope: Scope | undefined): number {
  let current = scope;

  while (current !== undefined && current.calls === undefined) {
    current = current.parent;
  }

  return current?.calls ?? 0;
}

// Runs a function value's body on the arguments. The body sees its parameters, the structs, and the functions the value was declared after, and for a function declared among statements, the bindings where it appears.
/**
 * Runs a function value's body on the arguments, then checks the result against its return type.
 * @param callee - The value to use.
 * @param args - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function invokeFunction(
  callee: FunctionValue,
  args: Expr[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const { decl } = callee;

  if (args.length !== decl.params.length) {
    return typeMismatchAt(where, argumentCount(decl.params.length), argumentCount(args.length));
  }

  const depth = callDepthOf(scope) + 1;

  if (depth > MAX_CALL_DEPTH) {
    return callTooDeepAt(where);
  }

  const root: Scope = { name: "", cell: { value: 0, moved: false }, mutable: false, structs: structTableOf(scope), functions: callee.visible, returnTypes: outermost(scope)?.returnTypes, parent: callee.captured, calls: depth };
  const frame = bindArguments(decl.params, args, where, scope, evaluateRule, root);

  if (!frame.ok) {
    return frame;
  }

  const result = decl.body.kind === "block" ? evaluateFunctionBody(decl.body.statements, decl.body.result, frame.value, evaluateRule) : evaluateRule(decl.body, frame.value);

  if (!result.ok) {
    return result;
  }

  if (escapes(result.value, scope)) {
    return referenceEscapesAt(where);
  }

  if (decl.returns === undefined) {
    return result;
  }

  if (decl.returns === "Void") {
    return isVoid(result.value) ? result : typeMismatchAt(where, "a Void", typeName(result.value));
  }

  const fitted = fitAnnotation(result.value, decl.returns, where);

  if (!fitted.ok) {
    return fitted;
  }

  if (matchesScalar(fitted.value, decl.returns)) {
    return ok(fitted.value);
  }

  return typeMismatchAt(where, annotationName(decl.returns), typeName(result.value));
}
