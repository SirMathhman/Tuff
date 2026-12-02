import type { ArrayNode, Expr, ReferenceNode, Stmt } from "./ast.ts";
import type { ProjectError } from "./errors.ts";
import { chainExited, inScope, spendStep, suppressed, unknownVariable, withSkipping, type Evaluator, type LoopFrame } from "./evalState.ts";
import { kindName, replaceElement, replaceWhole, type Operand } from "./operations.ts";
import { err, ok, type Result } from "./result.ts";
import { findBinding, isArrayValue, isReference, type Element, type Reference, type Value } from "./scope.ts";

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
      return binding(e, statement.name, statement.mutable, statement.init);
    case "assign":
      return assignment(e, statement.name, statement.throughReference, statement.indexes, statement.value);
    case "break":
      return breakStatement(e, statement.value);
    case "block":
      return inScope(e, () => runStatements(e, statement.statements));
    case "if":
      return ifStatement(e, statement.condition, statement.then, statement.otherwise);
    case "while":
      return whileStatement(e, statement.condition, statement.body);
  }
}

// Declares the name in the current scope with the value of its initializer.
export function binding(e: Evaluator, name: string, mutable: boolean, init: ArrayNode | ReferenceNode | Expr): Result<void, ProjectError> {
  const value = initialValue(e, init);
  if (!value.ok) return value;
  e.scope.bindings.set(name, { value: value.value, mutable });
  return ok(undefined);
}

// Declares the name in the current scope with the value of its initializer.

export function initialValue(e: Evaluator, init: ArrayNode | ReferenceNode | Expr): Result<Value, ProjectError> {
  if (init.kind === "reference") return reference(e, init);
  if (init.kind === "array") return e.rules.array(e, init);
  return e.rules.expr(e, init);
}

// Declares the name in the current scope with the value of its initializer.
// Points at the variable NAME, which must be an integer or boolean, and may be written through only with '&mut'.
export function reference(e: Evaluator, node: ReferenceNode): Result<Reference, ProjectError> {
  const found = findBinding(e.scope, node.name);
  if (found === undefined) return unknownVariable(node.name, "evalStatements.ts: reference");
  if (isReference(found.binding.value)) {
    return err({
      what: `cannot take a reference to ${JSON.stringify(node.name)}, which is itself a reference`,
      where: "evalStatements.ts: reference",
      why: "References point directly at integer variables, so a reference to a reference is not supported.",
      how: "Take the reference to the integer variable itself, then read it with '*' where needed.",
    });
  }
  if (isArrayValue(found.binding.value)) {
    return err({
      what: `cannot take a reference to ${JSON.stringify(node.name)}, which is an array`,
      where: "evalStatements.ts: reference",
      why: "References point at integer variables, and an array is not an integer.",
      how: `Read an element with an index, e.g. ${node.name}[0].`,
    });
  }
  if (node.mutable && !found.binding.mutable) {
    return err({
      what: `cannot take a mutable reference to immutable variable ${JSON.stringify(node.name)}`,
      where: "evalStatements.ts: reference",
      why: "A '&mut' reference allows writes to the variable, so the variable must have been declared with 'let mut'.",
      how: `Declare it with 'let mut ${node.name} = ...;' before taking '&mut ${node.name}', or use '&${node.name}' to read it only.`,
    });
  }
  return ok({ scope: found.scope, name: node.name, mutable: node.mutable });
}

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
export function assignment(
  e: Evaluator,
  name: string,
  throughReference: boolean,
  indexNodes: readonly Expr[],
  valueNode: ArrayNode | Expr,
): Result<void, ProjectError> {
  const indexes: Operand[] = [];
  for (const indexNode of indexNodes) {
    const index = e.rules.expr(e, indexNode);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  const value: Result<Element, ProjectError> = valueNode.kind === "array" ? e.rules.array(e, valueNode) : e.rules.expr(e, valueNode);
  if (!value.ok) return value;
  return throughReference ? assignThrough(e, name, value.value) : assignVariable(e, name, indexes, value.value);
}

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
export function assignThrough(e: Evaluator, name: string, value: Element): Result<void, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(name, "evalStatements.ts: assignThrough");
  const pointer = found.binding.value;
  if (!isReference(pointer)) {
    return err({
      what: `cannot assign through '*' to ${JSON.stringify(name)}, which is not a reference`,
      where: "evalStatements.ts: assignThrough",
      why: "'*' writes through a reference, and this variable holds an integer or a boolean.",
      how: `Assign to ${name} directly if it is declared with 'let mut', or declare it as 'let ${name} = &mut <variable>;'.`,
    });
  }
  if (!pointer.mutable) {
    return err({
      what: `cannot assign through immutable reference ${JSON.stringify(name)}`,
      where: "evalStatements.ts: assignThrough",
      why: "A reference made with '&' allows reading only, so writing through it would change a value the reference was not granted.",
      how: `Declare the reference as 'let ${name} = &mut <variable>;' if it must write.`,
    });
  }
  const target = pointer.scope.bindings.get(pointer.name)?.value;
  const plainOrWide = typeof value === "number" || typeof value === "bigint";
  if (!plainOrWide || (typeof value !== typeof target && (typeof value === "bigint" || typeof target === "bigint"))) {
    return err({
      what: `cannot assign ${kindName(value)} through reference ${JSON.stringify(name)}`,
      where: "evalStatements.ts: assignThrough",
      why: "A reference points at an integer variable, so only an integer of the same kind as that variable can be stored through it.",
      how: "Assign an integer through the reference, or assign the value to a variable of its own kind directly.",
    });
  }
  if (!suppressed(e)) pointer.scope.bindings.set(pointer.name, { value, mutable: true });
  return ok(undefined);
}

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
export function assignVariable(e: Evaluator, name: string, indexes: readonly Operand[], value: Element): Result<void, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) {
    return err({
      what: `unknown variable ${JSON.stringify(name)}`,
      where: "evalStatements.ts: assignment",
      why: "Only a variable that has been declared with 'let mut' can be assigned, and no such binding exists.",
      how: `Declare it first with 'let mut ${name} = <expression>;' in this block or an enclosing one.`,
    });
  }
  if (!found.binding.mutable) {
    return err({
      what: `cannot assign to immutable variable ${JSON.stringify(name)}`,
      where: "evalStatements.ts: assignment",
      why: "A variable declared with 'let' keeps its first value, so assigning to it would change a value that was fixed.",
      how: `Declare it with 'let mut ${name} = ...;' instead if it must change.`,
    });
  }
  const updated = indexes.length === 0
    ? replaceWhole(name, found.binding.value, value)
    : replaceElement(name, found.binding.value, indexes, value);
  if (!updated.ok) return updated;
  if (!suppressed(e)) found.scope.bindings.set(name, { value: updated.value, mutable: true });
  return ok(undefined);
}

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
// Runs the taken branch and checks the other with its effects skipped. An else is optional.
export function ifStatement(e: Evaluator, conditionNode: Expr, thenNode: Stmt, elseNode: Stmt | undefined): Result<void, ProjectError> {
  const condition = e.rules.expr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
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

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
// Runs the taken branch and checks the other with its effects skipped. An else is optional.
// Repeats the body while the condition holds, checking the condition before every pass. A 'break;' ends it.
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

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
// Runs the taken branch and checks the other with its effects skipped. An else is optional.
// Repeats the body while the condition holds, checking the condition before every pass. A 'break;' ends it.
// One pass of a while: its condition, then its body, which is skipped when the condition fails. Returns the condition.
export function whilePass(e: Evaluator, conditionNode: Expr, body: Stmt): Result<boolean, ProjectError> {
  const step = spendStep(e);
  if (!step.ok) return step;
  const condition = e.rules.expr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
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
