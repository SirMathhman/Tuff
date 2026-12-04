import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { TypeAnnotation } from "../ast/annotation.ts";
import type { Body, CallArg, CallExpr, Expr, FunctionDeclaration, FunctionParam, Operand } from "../ast/ast.ts";
import { RECORD_NAME } from "../ast/atoms.ts";
import { callLabel } from "../ast/call-label.ts";
import { callBudgetExhausted, callDepthExceeded, MAX_CALL_DEPTH, MAX_ITERATIONS, type RunState } from "./budget.ts";
import { recordValue } from "./collection/aggregate";
import { isFunction, isReference, isScalarValue, isStruct, lookup, type Env, type FunctionValue, type Scope, type Value } from "./runtime/env";
import { annotatedValue } from "./runtime/operators";

/** The evaluators a call needs from the rest of the interpreter, so this module does not import the evaluator that imports it. */
export interface Evaluators {
  /** Evaluates an expression to a single scalar. */
  scalar: (expr: Expr, env: Env, run: RunState) => Result<Operand, TuffError>;
  /** Evaluates an aggregate, an array or struct, or gives undefined for a scalar. */
  aggregate: (expr: Expr, annotation: TypeAnnotation | undefined, position: number, env: Env, run: RunState) => Result<Value | undefined, TuffError>;
  /** Evaluates a braced block whose final expression is stored as a value, so that an array or struct result is kept whole. */
  body: (body: Body, annotation: TypeAnnotation | undefined, position: number, env: Env, run: RunState) => Result<Value, TuffError>;
}

/**
 * Reports an inconsistency in a call that the validator should have ruled out.
 * @param position Zero-based source index of the call.
 * @param message What went wrong.
 * @returns A failed Result describing the interpreter defect.
 */
function callDefect(position: number, message: string): Result<never, TuffError> {
  return internalError(position, {
    message,
    context: `the call at position ${position}`,
    why: "The validator checks every call's arguments and result before evaluation, so this state should not be reachable.",
    fix: "Check the call's arguments against the function's parameters, and the function's result against its declared type.",
  });
}

/**
 * Evaluates the value a declaration or a parameter stores: an aggregate, a call's result, or a scalar converted to its annotated type.
 * @param expr The value expression.
 * @param annotation The annotation of the storing declaration or parameter, if any.
 * @param position Zero-based source index of the declaration, parameter or call.
 * @param env The blocks being evaluated.
 * @param run The loop and call budget shared by the run.
 * @param evaluators Evaluates scalars and aggregates.
 * @returns Ok with the value, or Err describing the failure.
 */
export function storedValue(
  expr: Expr,
  annotation: TypeAnnotation | undefined,
  position: number,
  env: Env,
  run: RunState,
  evaluators: Evaluators,
): Result<Value, TuffError> {
  if (expr.kind === "this") return { ok: true, value: recordValue(env) };
  if (expr.kind === "block") return evaluators.body(expr.body, annotation, position, env, run);

  if (expr.kind === "call") {
    const called = callFunction(expr, env, run, evaluators);
    if (!called.ok || !isScalarValue(called.value)) return called;
    return annotatedValue(annotation, called.value, position);
  }

  const aggregate = evaluators.aggregate(expr, annotation, position, env, run);
  if (!aggregate.ok) return aggregate;
  if (aggregate.value !== undefined) return { ok: true, value: aggregate.value };

  const scalar = evaluators.scalar(expr, env, run);
  if (!scalar.ok) return scalar;
  return annotatedValue(annotation, scalar.value, position);
}

/**
 * Gives the value an argument stores in its parameter: a reference to the caller's binding for a reference parameter, or a copy
 * of the argument's value for any other parameter.
 * @param param The parameter.
 * @param arg The argument.
 * @param position Zero-based source index of the call.
 * @param env The caller's blocks.
 * @param run The loop and call budget shared by the run.
 * @param evaluators Evaluates the argument.
 * @returns Ok with the value the parameter holds, or Err describing the failure.
 */
function argumentValue(param: FunctionParam, arg: CallArg, position: number, env: Env, run: RunState, evaluators: Evaluators): Result<Value, TuffError> {
  const reference = param.annotation.reference;

  if (reference !== undefined) {
    if (arg.kind !== "ref") return callDefect(position, `The argument for "${param.name}" is not a reference.`);
    const target = lookup(env, arg.name);
    if (target === undefined) return callDefect(position, `Name "${arg.name}" is not bound when the call is evaluated.`);
    return { ok: true, value: { kind: "reference", target, mutable: reference === "mutable" } };
  }

  if (arg.kind === "ref") return callDefect(position, `The argument for "${param.name}" is a reference, but the parameter takes a value.`);
  return storedValue(arg, param.annotation, position, env, run, evaluators);
}

/**
 * Gives the value a function call produces, from its body in the function's blocks and the parameters.
 * @param declaration The function declaration.
 * @param env The function's blocks: the blocks it captured, then a scope holding its parameters.
 * @param run The loop and call budget shared by the run.
 * @param evaluators Evaluates the body.
 * @returns Ok with the result, or Err describing the failure.
 */
function resultOf(declaration: FunctionDeclaration, env: Env, run: RunState, evaluators: Evaluators): Result<Value, TuffError> {
  if (declaration.returnType?.reference === undefined) {
    return storedValue(declaration.body, declaration.returnType, declaration.position, env, run, evaluators);
  }

  if (declaration.body.kind !== "name") return callDefect(declaration.position, `The function "${declaration.name}" returns a reference from a body that is not a name.`);
  const binding = lookup(env, declaration.body.name);

  if (binding === undefined || !isReference(binding.value)) {
    return callDefect(declaration.position, `The function "${declaration.name}" returns a name that does not hold a reference.`);
  }
  return { ok: true, value: binding.value };
}

/**
 * Finds the function that a call names: a function in the blocks, or a function of the record for a method call.
 * @param expr The call.
 * @param env The caller's blocks.
 * @returns The function, or undefined if the call names no function.
 */
function calleeOf(expr: CallExpr, env: Env): FunctionValue | undefined {
  if (expr.receiver === undefined) {
    const binding = lookup(env, expr.name);
    return binding !== undefined && isFunction(binding.value) ? binding.value : undefined;
  }
  const record = lookup(env, expr.receiver.name)?.value;
  return record !== undefined && isStruct(record) ? record.functions?.get(expr.name) : undefined;
}

/**
 * Finds the function a call calls: the function a named call names, or the function value that the call before it returns.
 * @param expr The call.
 * @param env The caller's blocks.
 * @param run The loop and call budget shared by the run.
 * @param evaluators Evaluates the callee call.
 * @returns Ok with the function, undefined if a named call names no function, or Err describing the failure.
 */
function calleeOfCall(expr: CallExpr, env: Env, run: RunState, evaluators: Evaluators): Result<FunctionValue | undefined, TuffError> {
  if (expr.callee === undefined) return { ok: true, value: calleeOf(expr, env) };
  const value = storedValue(expr.callee, undefined, expr.position, env, run, evaluators);
  if (!value.ok) return value;
  return { ok: true, value: isFunction(value.value) ? value.value : undefined };
}

/**
 * Calls a declared function: each argument is stored in its parameter, then the body is evaluated in the blocks the function captured.
 * @param expr The call.
 * @param env The caller's blocks.
 * @param run The loop and call budget shared by the run.
 * @param evaluators Evaluates arguments and the body.
 * @returns Ok with the function's result, or Err describing the failure.
 */
export function callFunction(expr: CallExpr, env: Env, run: RunState, evaluators: Evaluators): Result<Value, TuffError> {
  const found = calleeOfCall(expr, env, run, evaluators);
  if (!found.ok) return found;
  const callee = found.value;
  if (callee === undefined) return callDefect(expr.position, `Name "${callLabel(expr)}" is not a function when it is called.`);
  if (run.depth >= MAX_CALL_DEPTH) return callDepthExceeded(expr.position, expr.name);
  if (run.iterations >= MAX_ITERATIONS) return callBudgetExhausted(expr.position, expr.name);
  run.iterations++;

  const declaration = callee.declaration;
  const scope: Scope = new Map();

  for (const [index, param] of declaration.params.entries()) {
    const arg = expr.args[index];
    if (arg === undefined) return callDefect(expr.position, `The call to "${callLabel(expr)}" gives no argument for "${param.name}".`);
    const value = argumentValue(param, arg, expr.position, env, run, evaluators);
    if (!value.ok) return value;
    scope.set(param.name, { value: value.value });
  }

  run.depth++;
  const result = resultOf(declaration, [...callee.captured, scope], run, evaluators);
  run.depth--;

  if (result.ok && isStruct(result.value) && result.value.name === RECORD_NAME) {
    return { ok: true, value: { ...result.value, origin: declaration } };
  }
  return result;
}

/**
 * Calls a function in a context that needs a single scalar.
 * @param expr The call.
 * @param env The caller's blocks.
 * @param run The loop and call budget shared by the run.
 * @param evaluators Evaluates arguments and the body.
 * @returns Ok with the scalar result, or Err describing the failure.
 */
export function callScalar(expr: CallExpr, env: Env, run: RunState, evaluators: Evaluators): Result<Operand, TuffError> {
  const called = callFunction(expr, env, run, evaluators);
  if (!called.ok) return called;
  if (!isScalarValue(called.value)) return callDefect(expr.position, `The call to "${callLabel(expr)}" gives an array or struct where a single value is needed.`);
  return { ok: true, value: called.value };
}

/**
 * Creates a function value for a function written as a value. Such a function has no name, so it sees only the blocks that enclose
 * the expression.
 * @param declaration The function written.
 * @param env The blocks enclosing the expression.
 * @returns The function value.
 */
export function functionLiteral(declaration: FunctionDeclaration, env: Env): FunctionValue {
  return { kind: "function", declaration, captured: [...env] };
}
