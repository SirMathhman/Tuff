import type { ArrayNode, Expr, ReferenceNode, Stmt, ValueNode } from "../shared/ast";
import { unknownName, type ProjectError } from "../shared/errors";
import { checkDefault, checkType, copyCost, kindName, replaceElement, replaceField, replaceWhole } from "../shared/operations";
import { resolveNames } from "../shared/resolve";
import { err, ok, type Result } from "../shared/result";
import { findBinding, findFunction, findStruct, isArrayValue, isReference, isStructValue, type Element, type Reference, type Scope, type Value } from "../shared/scope";
import { isStructType, type Operand, type Ty } from "../shared/types";
import { chainExited, inScope, spendStep, spendSteps, suppressed, unknownVariable, withSkipping, type Evaluator, type LoopFrame } from "./evalState";

export function runStatements(e: Evaluator, statements: readonly Stmt[]): Result<void, ProjectError> {
  for (const statement of statements) {
    const result = runStatement(e, statement);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

export function runStatement(e: Evaluator, statement: Stmt): Result<void, ProjectError> {
  switch (statement.kind) {
    case "let":
      return binding(e, statement.name, statement.mutable, statement.annotation, statement.init, e.types.get(statement));
    case "assign":
      return assignment(e, statement.name, statement.throughReference, statement.indexes, statement.fields, statement.value, e.types.get(statement));
    case "struct":
      return declareStruct(e, statement);
    case "break":
      return breakStatement(e, statement.value);
    case "block":
      return inScope(e, () => runStatements(e, statement.statements));
    case "if":
      return ifStatement(e, statement.condition, statement.then, statement.otherwise);
    case "while":
      return whileStatement(e, statement.condition, statement.body);
    case "fn":
      return declareFn(e, statement);
  }
}

export function binding(
  e: Evaluator,
  name: string,
  mutable: boolean,
  annotation: Ty | undefined,
  init: ArrayNode | ReferenceNode | Expr,
  defaulted: Ty | undefined,
): Result<void, ProjectError> {
  const value = initialValue(e, init);
  if (!value.ok) return value;
  const resolved = annotation === undefined ? undefined : resolveType(e.scope, annotation);
  if (resolved !== undefined && !resolved.ok) return resolved;
  if (resolved !== undefined) {
    const fit = checkType(value.value, resolved.value, "evalStatements.ts: binding");
    if (!fit.ok) return fit;
  }
  // An unannotated binding takes its default type: its integers must fit it, and booleans and references pass.
  if (annotation === undefined && defaulted !== undefined) {
    const fit = checkDefault(value.value, defaulted, "evalStatements.ts: binding");
    if (!fit.ok) return fit;
  }
  e.scope.bindings.set(name, { value: value.value, mutable });
  return ok(undefined);
}

// The expressions whose value is a struct: a struct literal, a bare 'this', a field read, or a call whose result has fields read.
function isStructNode(node: ValueNode): boolean {
  return node.kind === "structLiteral" || node.kind === "field" || node.kind === "this" || node.kind === "outerThis" || node.kind === "if" || node.kind === "methodCall" || (node.kind === "call" && node.fields.length > 0);
}

export function initialValue(e: Evaluator, init: ArrayNode | ReferenceNode | Expr): Result<Value, ProjectError> {
  if (init.kind === "reference") return reference(e, init);
  if (isStructNode(init)) return e.rules.struct(e, init);
  const struct = structVariable(e, init);
  if (struct !== undefined) return struct;
  if (init.kind === "array") return e.rules.array(e, init);
  if (init.kind === "call") return e.rules.call(e, init.name, init.args);
  return e.rules.expr(e, init);
}

// The value of an argument or a function body. A variable is read as it is, so a reference variable passes on its reference.
export function argumentValue(e: Evaluator, node: ValueNode): Result<Value, ProjectError> {
  if (node.kind === "array") return e.rules.array(e, node);
  if (isStructNode(node)) return e.rules.struct(e, node);
  if (node.kind === "reference") return reference(e, node);
  if (node.kind === "call") return e.rules.call(e, node.name, node.args);
  if (node.kind === "block") {
    return inScope(e, (): Result<Value, ProjectError> => {
      const list = runStatements(e, node.block.statements);
      if (!list.ok) return list;
      return argumentValue(e, node.block.result);
    });
  }
  if (node.kind === "variable") {
    const found = findBinding(e.scope, node.name);
    if (found === undefined) return unknownVariable(e, node.name, "evalStatements.ts: argumentValue");
    return ok(found.binding.value);
  }
  return e.rules.expr(e, node);
}

// A function declaration binds its name in the current scope, with the scope it is declared in as its closure. A return
// type that names the function is replaced by the struct type the checker recorded for it.
export function declareFn(e: Evaluator, statement: Extract<Stmt, { kind: "fn" }>): Result<void, ProjectError> {
  const returnType = e.types.get(statement) ?? statement.returnType;
  e.scope.functions.set(statement.name, { params: statement.params, returnType, body: statement.body, scope: e.scope });
  return ok(undefined);
}

// A call's value, as a value to store: a reference cannot be stored in a variable this way.
export function storableValue(value: Result<Value, ProjectError>): Result<Element, ProjectError> {
  if (!value.ok) return value;
  if (isReference(value.value)) {
    return err({
      code: "type",
      what: "a call that yields a reference cannot be assigned to a variable",
      where: "evalStatements.ts: storableValue",
      why: "A reference is stored by a let binding, not by an assignment, so it cannot replace a variable's value.",
      how: "Bind the call's result with let instead.",
    });
  }
  return ok(value.value);
}

// Declares the name in the current scope with the value of its initializer.
// Points at the variable NAME, which must be an integer or boolean, and may be written through only with '&mut'.
export function reference(e: Evaluator, node: ReferenceNode): Result<Reference, ProjectError> {
  const found = findBinding(e.scope, node.name);
  if (found === undefined) return unknownVariable(e, node.name, "evalStatements.ts: reference");
  if (isReference(found.binding.value)) {
    return err({
      code: "type",
      what: `cannot take a reference to ${JSON.stringify(node.name)}, which is itself a reference`,
      where: "evalStatements.ts: reference",
      why: "References point directly at integer variables, so a reference to a reference is not supported.",
      how: "Take the reference to the integer variable itself, then read it with '*' where needed.",
    });
  }
  if (isArrayValue(found.binding.value)) {
    return err({
      code: "type",
      what: `cannot take a reference to ${JSON.stringify(node.name)}, which is an array`,
      where: "evalStatements.ts: reference",
      why: "References point at integer variables, and an array is not an integer.",
      how: `Read an element with an index, e.g. ${node.name}[0].`,
    });
  }
  if (node.mutable && !found.binding.mutable) {
    return err({
      code: "type",
      what: `cannot take a mutable reference to immutable variable ${JSON.stringify(node.name)}`,
      where: "evalStatements.ts: reference",
      why: "A '&mut' reference allows writes to the variable, so the variable must have been declared with 'let mut'.",
      how: `Declare it with 'let mut ${node.name} = ...;' before taking '&mut ${node.name}', or use '&${node.name}' to read it only.`,
    });
  }
  return ok({ scope: found.scope, name: node.name, mutable: node.mutable });
}

export function assignment(
  e: Evaluator,
  name: string,
  throughReference: boolean,
  indexNodes: readonly Expr[],
  fieldNames: readonly string[],
  valueNode: ArrayNode | Expr,
  target: Ty | undefined,
): Result<void, ProjectError> {
  const indexes: Operand[] = [];
  for (const indexNode of indexNodes) {
    const index = e.rules.expr(e, indexNode);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  const struct = structVariable(e, valueNode);
  const value: Result<Element, ProjectError> = valueNode.kind === "array"
    ? e.rules.array(e, valueNode)
    : isStructNode(valueNode)
      ? storableValue(e.rules.struct(e, valueNode))
      : valueNode.kind === "call"
        ? storableValue(e.rules.call(e, valueNode.name, valueNode.args))
        : struct !== undefined
          ? storableValue(struct)
          : e.rules.expr(e, valueNode);
  if (!value.ok) return value;
  // The store reports a kind mismatch first, then the checked type is applied to the stored value.
  const stored = throughReference ? assignThrough(e, name, value.value) : assignVariable(e, name, indexes, value.value, fieldNames);
  if (!stored.ok) return stored;
  if (target !== undefined) {
    const fit = checkType(value.value, target, "evalStatements.ts: assignment");
    if (!fit.ok) return fit;
  }
  return ok(undefined);
}

export function assignThrough(e: Evaluator, name: string, value: Element): Result<void, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(e, name, "evalStatements.ts: assignThrough");
  const pointer = found.binding.value;
  if (!isReference(pointer)) {
    return err({
      code: "type",
      what: `cannot assign through '*' to ${JSON.stringify(name)}, which is not a reference`,
      where: "evalStatements.ts: assignThrough",
      why: "'*' writes through a reference, and this variable holds an integer or a boolean.",
      how: `Assign to ${name} directly if it is declared with 'let mut', or declare it as 'let ${name} = &mut <variable>;'.`,
    });
  }
  if (!pointer.mutable) {
    return err({
      code: "type",
      what: `cannot assign through immutable reference ${JSON.stringify(name)}`,
      where: "evalStatements.ts: assignThrough",
      why: "A reference made with '&' allows reading only, so writing through it would change a value the reference was not granted.",
      how: `Declare the reference as 'let ${name} = &mut <variable>;' if it must write.`,
    });
  }
  const target = pointer.scope.bindings.get(pointer.name)?.value;
  // A value is stored only through a reference of its own kind: an integer for an integer target, a boolean for a Bool.
  const scalar = typeof value === "number" || typeof value === "bigint" || typeof value === "boolean";
  if (!scalar || typeof value !== typeof target) {
    return err({
      code: "type",
      what: `cannot assign ${kindName(value)} through reference ${JSON.stringify(name)}`,
      where: "evalStatements.ts: assignThrough",
      why: "A reference points at an integer or boolean variable, so only a value of the same kind as that variable can be stored through it.",
      how: "Assign an integer through the reference, or assign the value to a variable of its own kind directly.",
    });
  }
  if (!suppressed(e)) pointer.scope.bindings.set(pointer.name, { value, mutable: true });
  return ok(undefined);
}

export function assignVariable(e: Evaluator, name: string, indexes: readonly Operand[], value: Element, fieldNames: readonly string[] = []): Result<void, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) {
    return err(unknownName(name, "evalStatements.ts: assignment", { isFunction: findFunction(e.scope, name) !== undefined, declare: "let mut" }));
  }
  if (!found.binding.mutable) {
    return err({
      code: "type",
      what: `cannot assign to immutable variable ${JSON.stringify(name)}`,
      where: "evalStatements.ts: assignment",
      why: "A variable declared with 'let' keeps its first value, so assigning to it would change a value that was fixed.",
      how: `Declare it with 'let mut ${name} = ...;' instead if it must change.`,
    });
  }
  if (indexes.length > 0) {
    const charged = spendSteps(e, copyCost(found.binding.value, indexes));
    if (!charged.ok) return charged;
  }
  const updated = fieldNames.length > 0
    ? replaceField(name, found.binding.value, fieldNames, value)
    : indexes.length === 0
      ? replaceWhole(name, found.binding.value, value)
      : replaceElement(name, found.binding.value, indexes, value);
  if (!updated.ok) return updated;
  if (!suppressed(e)) found.scope.bindings.set(name, { value: updated.value, mutable: true });
  return ok(undefined);
}

export function ifStatement(e: Evaluator, conditionNode: Expr, thenNode: Stmt, elseNode: Stmt | undefined): Result<void, ProjectError> {
  const condition = e.rules.expr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      code: "type",
      what: `the condition of 'if' is the integer ${taken}, not a boolean`,
      where: "evalStatements.ts: ifStatement",
      why: "An if chooses a branch by a boolean condition, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const thenResult = withSkipping(e, !taken, () => inScope(e, () => runStatement(e, thenNode)));
  if (!thenResult.ok) return thenResult;
  if (elseNode === undefined) return ok(undefined);
  return withSkipping(e, taken, () => inScope(e, () => runStatement(e, elseNode)));
}

export function whileStatement(e: Evaluator, conditionNode: Expr, body: Stmt): Result<void, ProjectError> {
  const frame: LoopFrame = { breakValues: [], exited: false, exit: undefined, outer: e.loop };
  e.loop = frame;
  let result = whilePass(e, conditionNode, body);
  while (result.ok && result.value && !e.skipping && !chainExited(frame)) {
    result = whilePass(e, conditionNode, body);
  }
  e.loop = frame.outer;
  return result.ok ? ok(undefined) : result;
}

export function whilePass(e: Evaluator, conditionNode: Expr, body: Stmt): Result<boolean, ProjectError> {
  const step = spendStep(e);
  if (!step.ok) return step;
  const condition = e.rules.expr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      code: "type",
      what: `the condition of 'while' is the integer ${taken}, not a boolean`,
      where: "evalStatements.ts: whilePass",
      why: "A while repeats while its condition is true, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const bodyResult = withSkipping(e, !taken, () => inScope(e, () => runStatement(e, body)));
  if (!bodyResult.ok) return bodyResult;
  return ok(taken);
}

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
// Runs the taken branch and checks the other with its effects skipped. An else is optional.
// Repeats the body while the condition holds, checking the condition before every pass. A 'break;' ends it.
// One pass of a while: its condition, then its body, which is skipped when the condition fails. Returns the condition.
// 'break value;' in a loop, or 'break;' in a while. The loop ends after this pass when the break actually runs.
export function breakStatement(e: Evaluator, valueNode: Expr | undefined): Result<void, ProjectError> {
  const frame = e.loop;
  if (frame === undefined) {
    return err({
      code: "syntax",
      what: "'break' outside of a loop",
      where: "evalStatements.ts: breakStatement",
      why: "'break' ends the innermost loop, so it has no meaning where no loop is running.",
      how: "Move the 'break' into the body of a 'loop' or 'while', or remove it.",
    });
  }
  if (valueNode === undefined) {
    if (!suppressed(e)) frame.exited = true;
    return ok(undefined);
  }
  const value = e.rules.expr(e, valueNode);
  if (!value.ok) return value;
  frame.breakValues.push(value.value);
  if (!suppressed(e)) {
    frame.exited = true;
    frame.exit = value.value;
  }
  return ok(undefined);
}

// A type as the program sees it: a struct name is resolved to the struct declared in scope, and an array's element too.
export function resolveType(scope: Scope, ty: Ty): Result<Ty, ProjectError> {
  return resolveNames(ty, (name) => findStruct(scope, name), "evalStatements.ts: resolveType");
}

// A struct declaration: its field types are resolved in the scope, and the struct is bound there.
export function declareStruct(e: Evaluator, statement: Extract<Stmt, { kind: "struct" }>): Result<void, ProjectError> {
  // The checker has built the declaration and recorded it for this statement; the evaluator binds that same object.
  const declared = e.types.get(statement);
  if (declared === undefined || !isStructType(declared)) {
    return err({
      code: "type",
      what: `struct ${JSON.stringify(statement.name)} was not checked before it ran`,
      where: "evalStatements.ts: declareStruct",
      why: "Every struct declaration is checked before the program runs, which records its declaration for the evaluator.",
      how: "Run the program through interpretTuff, which checks it first.",
    });
  }
  e.scope.structs.set(statement.name, declared);
  return ok(undefined);
}

// A variable that holds a struct is read as that struct, so a struct can be bound or assigned from another variable.
// Other variables are read by the expression rules, as before.
function structVariable(e: Evaluator, node: Expr | ArrayNode | ReferenceNode): Result<Value, ProjectError> | undefined {
  if (node.kind !== "variable") return undefined;
  const found = findBinding(e.scope, node.name);
  if (found === undefined || !isStructValue(found.binding.value)) return undefined;
  return ok(found.binding.value);
}
