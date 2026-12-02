import type { ValueNode } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { checkType } from "../shared/operations";
import { err, ok, type Result } from "../shared/result";
import { findFunction, isReference, isWithin, newScope, type Element, type FunctionDef, type StructValue, type Value } from "../shared/scope";
import { isArrayType, isStructType, type Ty } from "../shared/types";
import { MAX_CALL_DEPTH, spendStep, type Evaluator } from "./evalState";
import { argumentValue, resolveType } from "./evalStatements";

// Runs a call's body in its own frame: its scope, outside any loop, one level deeper. The caller's state is restored after.
function inCallFrame<T>(e: Evaluator, scope: Evaluator["scope"], run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  const saved = { scope: e.scope, loop: e.loop, depth: e.depth };
  e.scope = scope;
  e.loop = undefined;
  e.depth++;
  const result = run();
  e.scope = saved.scope;
  e.loop = saved.loop;
  e.depth = saved.depth;
  return result;
}

// A call: binds the arguments to the parameters in a new scope on top of the function's closure, runs the body there,
// and checks the result. Each call costs one step and one level of depth. A reference returned must not point into the
// call's own scope, since that scope ends with the call.
export function callFunction(e: Evaluator, name: string, args: readonly ValueNode[]): Result<Value, ProjectError> {
  const fn = findFunction(e.scope, name);
  if (fn === undefined) {
    return err({
      code: "name",
      what: `unknown function ${JSON.stringify(name)}`,
      where: "evaluate.ts: callFunction",
      why: "A call may refer only to a function declared earlier in the same scope or an enclosing one, and no such function exists.",
      how: "Declare the function with 'fn' before calling it.",
    });
  }
  if (args.length !== fn.params.length) {
    return err({
      code: "type",
      what: `the call to ${JSON.stringify(name)} gives ${args.length} arguments, but it takes ${fn.params.length}`,
      where: "evaluate.ts: callFunction",
      why: "A call passes exactly one argument for each parameter of the function.",
      how: `Pass ${fn.params.length} arguments.`,
    });
  }
  // The arguments are evaluated in the caller's scope, before the call begins.
  const values: Value[] = [];
  for (const arg of args) {
    const value = argumentValue(e, arg);
    if (!value.ok) return value;
    values.push(value.value);
  }
  return callValues(e, name, fn, values);
}

// A method call on a struct value: runs the member NAME, which is a function of the block that the value's 'this' came from.
export function callMember(e: Evaluator, receiver: StructValue, name: string, args: readonly ValueNode[]): Result<Value, ProjectError> {
  const member = receiver.type.members.find((candidate) => candidate.name === name);
  if (member === undefined) {
    return err({
      code: "name",
      what: `struct ${receiver.type.struct} has no function ${JSON.stringify(name)}`,
      where: "evaluate.ts: callMember",
      why: "A method call calls a function declared in the block of the struct's 'this'.",
      how: "Call a function the struct declares.",
    });
  }
  if (args.length !== member.sig.params.length) {
    return err({
      code: "type",
      what: `the call to ${JSON.stringify(name)} gives ${args.length} arguments, but it takes ${member.sig.params.length}`,
      where: "evaluate.ts: callMember",
      why: "A call passes exactly one argument for each parameter of the function.",
      how: `Pass ${member.sig.params.length} arguments.`,
    });
  }
  const values: Value[] = [];
  for (const arg of args) {
    const value = argumentValue(e, arg);
    if (!value.ok) return value;
    values.push(value.value);
  }
  const fn = receiver.block?.functions.get(name);
  if (fn !== undefined) return callValues(e, name, fn, values);
  // A struct from a skipped call has no scope, and a skipped call runs nothing, so it stands in with the return type.
  if (e.skipping) return skippedResult(name, member.sig.returnType, values);
  return err({
    code: "name",
    what: `the function ${JSON.stringify(name)} of struct ${receiver.type.struct} is not in scope`,
    where: "evaluate.ts: callMember",
    why: "A struct made by 'this' keeps the block it came from, so its functions are in scope.",
    how: "Check the program before evaluating it.",
  });
}

// Runs a function on its evaluated arguments: a skipped call stands in, and a call that runs binds the parameters, runs
// the body in a new scope, and checks the result.
function callValues(e: Evaluator, name: string, fn: FunctionDef, values: Value[]): Result<Value, ProjectError> {
  // A call in a skipped operand, such as the untaken branch of an if, is not run: running it could recurse without end.
  // Its arguments were checked above, and it yields a stand-in of its return type.
  if (e.skipping) return skippedResult(name, fn.returnType, values);
  if (e.depth >= MAX_CALL_DEPTH) {
    return err({
      code: "limit",
      what: `calls nest deeper than ${MAX_CALL_DEPTH} levels`,
      where: "evaluate.ts: callFunction",
      why: "Each call adds one level of nesting, and past this limit the recursion would exhaust the call stack.",
      how: "Reduce the depth of the recursion.",
    });
  }
  const step = spendStep(e);
  if (!step.ok) return step;
  const callScope = newScope(fn.scope);
  callScope.owner = { name, block: fn.body.kind === "block" };
  for (let index = 0; index < values.length; index++) {
    const param = fn.params[index];
    const value = values[index];
    if (param === undefined || value === undefined) continue;
    const paramType = resolveType(fn.scope, param.type);
    if (!paramType.ok) return paramType;
    const fit = checkType(value, paramType.value, "evaluate.ts: callFunction");
    if (!fit.ok) return fit;
    callScope.bindings.set(param.name, { value, mutable: false });
  }
  const result = inCallFrame(e, callScope, () => argumentValue(e, fn.body));
  if (!result.ok) return result;
  const value = result.value;
  if (isReference(value) && isWithin(value.scope, callScope)) {
    return err({
      code: "type",
      what: `the call to ${JSON.stringify(name)} returns a reference to a value of its own call`,
      where: "evaluate.ts: callFunction",
      why: "A reference into a call's own scope would outlive the call, since that scope ends when the call returns.",
      how: "Return a reference to a variable declared outside the call.",
    });
  }
  if (fn.returnType !== undefined) {
    const returnType = resolveType(fn.scope, fn.returnType);
    if (!returnType.ok) return returnType;
    const fit = checkType(value, returnType.value, "evaluate.ts: callFunction");
    if (!fit.ok) return fit;
  }
  return ok(value);
}

// The stand-in a skipped call yields: a zero of the return type, or a reference the call was passed.
function skippedResult(name: string, returnType: Ty | undefined, values: readonly Value[]): Result<Value, ProjectError> {
  if (returnType === undefined) return ok(0);
  const zero = zeroOf(returnType, values);
  if (zero === undefined) {
    return err({
      code: "type",
      what: `the call to ${JSON.stringify(name)} returns a reference that no argument supplies`,
      where: "evaluate.ts: skippedResult",
      why: "A call in an operand that is not run still needs a value of its return type, and a reference return needs a reference argument to stand in.",
      how: "Pass a reference argument to the call, or move it out of the operand that is not run.",
    });
  }
  return ok(zero);
}

// A zero value of a type, or undefined when the type is a reference and no reference is among the values.
function zeroOf(type: Ty, values: readonly Value[]): Value | undefined {
  if (typeof type === "string") return type === "Bool" ? false : 0;
  if (isArrayType(type)) {
    const elements: Element[] = [];
    for (let index = 0; index < type.length; index++) {
      const element = zeroOf(type.element, values);
      if (element === undefined || isReference(element)) return undefined;
      elements.push(element);
    }
    return elements;
  }
  if (isStructType(type)) {
    const fields: Record<string, Value> = {};
    for (const field of type.fields) {
      const zero = zeroOf(field.type, values);
      if (zero === undefined) return undefined;
      fields[field.name] = zero;
    }
    return { type, values: fields };
  }
  return values.find((value) => isReference(value));
}
