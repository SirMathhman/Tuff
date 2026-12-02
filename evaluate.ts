import type { ArrayNode, Expr, LoopBody, MatchCase, ReferenceNode, Stmt, ValueBlock } from "./ast.ts";
import type { ProjectError } from "./errors.ts";
import {
  checkedInteger,
  compare,
  integerOperands,
  kindName,
  kindOf,
  multiplicative,
  outOfBounds,
  replaceElement,
  replaceWhole,
  requireBoolean,
  requireIndex,
  requireInteger,
  type Operand,
} from "./operations.ts";
import { andThen, err, map, ok, type Result } from "./result.ts";
import {
  findBinding,
  isArrayValue,
  isReference,
  newScope,
  type ArrayValue,
  type Element,
  type Reference,
  type Scope,
  type Value,
} from "./scope.ts";

// Every pass through a loop body, in any loop and at any nesting depth, uses one step of this shared budget.
// Once it is spent, the next pass is reported as an error, so nested loops cannot multiply the work.
const MAX_LOOP_STEPS = 100000;

const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// A loop or while that is running. Each pass through a loop body fills breakValues, and a 'break' that
// actually runs sets exited, which ends the loop once the pass finishes. A loop yields the value of its
// break (exit); a while has no value and its breaks carry none.
type LoopFrame = {
  breakValues: Operand[];
  exited: boolean;
  exit: Operand | undefined;
  readonly outer: LoopFrame | undefined;
};

// The state of one evaluation, passed to every rule.
type Evaluator = {
  scope: Scope;
  // True while evaluating an operand whose effects are not performed: its writes and breaks are checked but skipped.
  skipping: boolean;
  // The innermost running loop, or undefined outside every loop.
  loop: LoopFrame | undefined;
  // Loop passes performed so far, counted against MAX_LOOP_STEPS.
  steps: number;
};

// Runs a program: its statements, then its final expression. A boolean result is 1 for true and 0 for false.
export function evaluateProgram(program: ValueBlock): Result<number, ProjectError> {
  const e: Evaluator = { scope: newScope(undefined), skipping: false, loop: undefined, steps: 0 };
  const list = runStatements(e, program.statements);
  if (!list.ok) return list;
  const result = evaluateExpr(e, program.result);
  if (!result.ok) return result;
  return ok(Number(result.value));
}

// Runs an operand with the skipping flag set when its effects must not be performed; the flag is restored afterwards.
function withSkipping<T>(e: Evaluator, skip: boolean, run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  const previous = e.skipping;
  e.skipping = previous || skip;
  const result = run();
  e.skipping = previous;
  return result;
}

// Runs a body in a fresh scope, so its bindings are visible only inside it.
function inScope<T>(e: Evaluator, run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  const outer = e.scope;
  e.scope = newScope(outer);
  const result = run();
  e.scope = outer;
  return result;
}

function evaluateExpr(e: Evaluator, node: Expr): Result<Operand, ProjectError> {
  switch (node.kind) {
    case "literal":
      return ok(node.value);
    case "variable":
      return lookup(e, node.name);
    case "index":
      return indexRead(e, node.name, node.indexes);
    case "dereference":
      return dereference(e, node.name);
    case "unary":
      return unary(e, node.operator, node.operand);
    case "binary":
      return binary(e, node.operator, node.left, node.right);
    case "logical":
      return logical(e, node.operator, node.left, node.right);
    case "block":
      return inScope(e, (): Result<Operand, ProjectError> => {
        const list = runStatements(e, node.block.statements);
        if (!list.ok) return list;
        return evaluateExpr(e, node.block.result);
      });
    case "if":
      return ifExpression(e, node.condition, node.then, node.otherwise);
    case "match":
      return matchExpression(e, node.subject, node.cases);
    case "loop":
      return loopExpression(e, node.body);
    case "missing":
      return err(node.error);
  }
}

function unary(e: Evaluator, operator: "-" | "!", operandNode: Expr): Result<Operand, ProjectError> {
  const operand = evaluateExpr(e, operandNode);
  if (!operand.ok) return operand;
  if (operator === "-") return andThen(requireInteger(operand.value, "-"), (n) => checkedInteger(-n));
  return map(requireBoolean(operand.value, "!"), (b) => !b);
}

// Comparisons, then '+', '-', '*', '/' and '%'. Both operands are evaluated before either is checked.
function binary(e: Evaluator, operator: string, leftNode: Expr, rightNode: Expr): Result<Operand, ProjectError> {
  const left = evaluateExpr(e, leftNode);
  if (!left.ok) return left;
  const right = evaluateExpr(e, rightNode);
  if (!right.ok) return right;
  if (COMPARISON_OPERATORS.has(operator)) return compare(left.value, right.value, operator);
  const operands = integerOperands(left.value, right.value, operator);
  if (!operands.ok) return operands;
  const [a, b] = operands.value;
  if (operator === "+") return checkedInteger(a + b);
  if (operator === "-") return checkedInteger(a - b);
  return multiplicative(a, b, operator);
}

// '&&' and '||' short-circuit: the right operand is checked but its effects are skipped when the left decides.
function logical(e: Evaluator, operator: "&&" | "||", leftNode: Expr, rightNode: Expr): Result<Operand, ProjectError> {
  const left = evaluateExpr(e, leftNode);
  if (!left.ok) return left;
  const leftBool = requireBoolean(left.value, operator);
  if (!leftBool.ok) return leftBool;
  const skip = operator === "||" ? leftBool.value : !leftBool.value;
  const right = withSkipping(e, skip, () => evaluateExpr(e, rightNode));
  if (!right.ok) return right;
  const rightBool = requireBoolean(right.value, operator);
  if (!rightBool.ok) return rightBool;
  return ok(operator === "||" ? leftBool.value || rightBool.value : leftBool.value && rightBool.value);
}

// The taken branch is performed; the other is checked and skipped. Both must produce one kind.
function ifExpression(e: Evaluator, conditionNode: Expr, thenNode: Expr, elseNode: Expr): Result<Operand, ProjectError> {
  const condition = evaluateExpr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      what: `the condition of 'if' is the integer ${taken}, not a boolean`,
      where: "evaluate.ts: ifExpression",
      why: "An if chooses a branch by a boolean condition, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const thenBranch = withSkipping(e, !taken, () => evaluateExpr(e, thenNode));
  if (!thenBranch.ok) return thenBranch;
  const elseBranch = withSkipping(e, taken, () => evaluateExpr(e, elseNode));
  if (!elseBranch.ok) return elseBranch;
  if (typeof thenBranch.value !== typeof elseBranch.value) {
    return err({
      what: `the branches of 'if' produce different kinds: ${kindName(thenBranch.value)} and ${kindName(elseBranch.value)}`,
      where: "evaluate.ts: ifExpression",
      why: "Both branches must produce the same kind, so the value of the if has one known kind.",
      how: "Make both branches integers or both booleans.",
    });
  }
  return ok(taken ? thenBranch.value : elseBranch.value);
}

// The first case whose pattern equals the scrutinee is taken. Later cases are checked but skipped.
function matchExpression(e: Evaluator, subjectNode: Expr, cases: readonly MatchCase[]): Result<Operand, ProjectError> {
  const scrutinee = evaluateExpr(e, subjectNode);
  if (!scrutinee.ok) return scrutinee;
  const subject = scrutinee.value;
  const covered = new Set<Operand>();
  let wildcard = false;
  let chosen: Operand | undefined;
  let kindOfCases: Operand | undefined;
  for (const { pattern: label, body: bodyNode } of cases) {
    const matches = label === "_" || label === subject;
    if (label !== "_" && typeof label !== typeof subject) {
      return err({
        what: `cannot match ${kindName(subject)} ${subject} against ${kindName(label)} ${label} in 'case'`,
        where: "evaluate.ts: matchExpression",
        why: "A case pattern must have the same kind as the value of the match, and an integer never equals a boolean.",
        how: "Use patterns of the same kind as the matched value.",
      });
    }
    const taken = matches && chosen === undefined;
    const body = withSkipping(e, !taken, () => evaluateExpr(e, bodyNode));
    if (!body.ok) return body;
    if (kindOfCases !== undefined && typeof body.value !== typeof kindOfCases) {
      return err({
        what: `the cases of 'match' produce different kinds: ${kindName(kindOfCases)} and ${kindName(body.value)}`,
        where: "evaluate.ts: matchExpression",
        why: "Every case must produce the same kind, so the value of the match has one known kind.",
        how: "Make all cases integers or all booleans.",
      });
    }
    kindOfCases ??= body.value;
    if (taken) chosen = body.value;
    if (label === "_") wildcard = true;
    else covered.add(label);
  }
  const exhaustive = wildcard || (typeof subject === "boolean" && covered.has(true) && covered.has(false));
  if (!exhaustive || chosen === undefined) {
    return err({
      what: "the cases of 'match' do not cover every value of the matched value",
      where: "evaluate.ts: matchExpression",
      why: "A match must have a case for every value, and an integer is covered only by '_', while a boolean is covered by 'true' and 'false' or by '_'.",
      how: "Add a 'case _ => value;' or, for a boolean, add the missing 'case true' or 'case false'.",
    });
  }
  return ok(chosen);
}

// Writes are not performed while skipping, or after a 'break' in the current or an enclosing loop has run.
function suppressed(e: Evaluator): boolean {
  return e.skipping || chainExited(e.loop);
}

function chainExited(frame: LoopFrame | undefined): boolean {
  for (let current = frame; current !== undefined; current = current.outer) {
    if (current.exited) return true;
  }
  return false;
}

// Runs the loop body once per pass. A loop that is skipped, or that is nested in a broken loop, runs once.
function loopExpression(e: Evaluator, body: LoopBody): Result<Operand, ProjectError> {
  const frame: LoopFrame = { breakValues: [], exited: false, exit: undefined, outer: e.loop };
  e.loop = frame;
  let result = loopPass(e, frame, body);
  if (result.ok && frame.breakValues.length === 0) {
    result = err({
      what: "loop has no break, so it never produces a value",
      where: "evaluate.ts: loopExpression",
      why: "A loop yields the value of its break, and a loop without one could only run until the iteration limit.",
      how: "Add 'break <value>;' to the body of the loop.",
    });
  }
  while (result.ok && !e.skipping && !chainExited(frame)) {
    result = loopPass(e, frame, body);
  }
  e.loop = frame.outer;
  if (!result.ok) return result;
  const [first] = frame.breakValues;
  if (first === undefined) {
    return err({ what: "loop has no break", where: "evaluate.ts: loopExpression", why: "A loop yields the value of its break.", how: "Add 'break <value>;' to the body of the loop." });
  }
  if (frame.breakValues.some((value) => typeof value !== typeof first)) {
    return err({
      what: "the breaks of 'loop' produce different kinds",
      where: "evaluate.ts: loopExpression",
      why: "A loop has one value, so every break must produce the same kind.",
      how: "Make every break produce an integer, or every break produce a boolean.",
    });
  }
  return ok(frame.exit ?? first);
}

// Counts one loop pass against the shared budget, which every loop and while statement draws on.
function spendStep(e: Evaluator): Result<void, ProjectError> {
  if (e.steps >= MAX_LOOP_STEPS) {
    return err({
      what: `loop steps exceed the budget of ${MAX_LOOP_STEPS} passes for the whole program`,
      where: "evaluate.ts: spendStep",
      why: "A loop that never reaches a break would run forever, so the interpreter stops all loops together after a fixed number of passes.",
      how: "Make the loops reach a break sooner, or reduce how many times they run.",
    });
  }
  e.steps++;
  return ok(undefined);
}

// One pass through the loop body, in a fresh scope. The value of a trailing expression is discarded.
function loopPass(e: Evaluator, frame: LoopFrame, body: LoopBody): Result<void, ProjectError> {
  const step = spendStep(e);
  if (!step.ok) return step;
  frame.breakValues.length = 0;
  return inScope(e, (): Result<void, ProjectError> => {
    const list = runStatements(e, body.statements);
    if (!list.ok || body.trailing === undefined) return list;
    const trailing = evaluateExpr(e, body.trailing);
    return trailing.ok ? ok(undefined) : trailing;
  });
}

function runStatements(e: Evaluator, statements: readonly Stmt[]): Result<void, ProjectError> {
  for (const statement of statements) {
    const result = runStatement(e, statement);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

function runStatement(e: Evaluator, statement: Stmt): Result<void, ProjectError> {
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
function binding(e: Evaluator, name: string, mutable: boolean, init: ArrayNode | ReferenceNode | Expr): Result<void, ProjectError> {
  const value = initialValue(e, init);
  if (!value.ok) return value;
  e.scope.bindings.set(name, { value: value.value, mutable });
  return ok(undefined);
}

function initialValue(e: Evaluator, init: ArrayNode | ReferenceNode | Expr): Result<Value, ProjectError> {
  if (init.kind === "reference") return reference(e, init);
  if (init.kind === "array") return evaluateArray(e, init);
  return evaluateExpr(e, init);
}

// Points at the variable NAME, which must be an integer or boolean, and may be written through only with '&mut'.
function reference(e: Evaluator, node: ReferenceNode): Result<Reference, ProjectError> {
  const found = findBinding(e.scope, node.name);
  if (found === undefined) return unknownVariable(node.name, "evaluate.ts: reference");
  if (isReference(found.binding.value)) {
    return err({
      what: `cannot take a reference to ${JSON.stringify(node.name)}, which is itself a reference`,
      where: "evaluate.ts: reference",
      why: "References point directly at integer variables, so a reference to a reference is not supported.",
      how: "Take the reference to the integer variable itself, then read it with '*' where needed.",
    });
  }
  if (isArrayValue(found.binding.value)) {
    return err({
      what: `cannot take a reference to ${JSON.stringify(node.name)}, which is an array`,
      where: "evaluate.ts: reference",
      why: "References point at integer variables, and an array is not an integer.",
      how: `Read an element with an index, e.g. ${node.name}[0].`,
    });
  }
  if (node.mutable && !found.binding.mutable) {
    return err({
      what: `cannot take a mutable reference to immutable variable ${JSON.stringify(node.name)}`,
      where: "evaluate.ts: reference",
      why: "A '&mut' reference allows writes to the variable, so the variable must have been declared with 'let mut'.",
      how: `Declare it with 'let mut ${node.name} = ...;' before taking '&mut ${node.name}', or use '&${node.name}' to read it only.`,
    });
  }
  return ok({ scope: found.scope, name: node.name, mutable: node.mutable });
}

// Evaluates the elements in order; all elements must share one kind.
function evaluateArray(e: Evaluator, node: ArrayNode): Result<ArrayValue, ProjectError> {
  const elements: Element[] = [];
  for (const element of node.elements) {
    const value: Result<Element, ProjectError> = element.kind === "array" ? evaluateArray(e, element) : evaluateExpr(e, element);
    if (!value.ok) return value;
    const first = elements[0];
    if (first !== undefined && kindOf(first) !== kindOf(value.value)) {
      return err({
        what: `array elements have different kinds: ${kindName(first)} and ${kindName(value.value)}`,
        where: "evaluate.ts: evaluateArray",
        why: "An array holds one kind of element, so an integer, a boolean and a nested array cannot share it.",
        how: "Make every element the same kind.",
      });
    }
    elements.push(value.value);
  }
  return ok(elements);
}

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
function assignment(
  e: Evaluator,
  name: string,
  throughReference: boolean,
  indexNodes: readonly Expr[],
  valueNode: ArrayNode | Expr,
): Result<void, ProjectError> {
  const indexes: Operand[] = [];
  for (const indexNode of indexNodes) {
    const index = evaluateExpr(e, indexNode);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  const value: Result<Element, ProjectError> = valueNode.kind === "array" ? evaluateArray(e, valueNode) : evaluateExpr(e, valueNode);
  if (!value.ok) return value;
  return throughReference ? assignThrough(e, name, value.value) : assignVariable(e, name, indexes, value.value);
}

// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
function assignThrough(e: Evaluator, name: string, value: Element): Result<void, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(name, "evaluate.ts: assignThrough");
  const pointer = found.binding.value;
  if (!isReference(pointer)) {
    return err({
      what: `cannot assign through '*' to ${JSON.stringify(name)}, which is not a reference`,
      where: "evaluate.ts: assignThrough",
      why: "'*' writes through a reference, and this variable holds an integer or a boolean.",
      how: `Assign to ${name} directly if it is declared with 'let mut', or declare it as 'let ${name} = &mut <variable>;'.`,
    });
  }
  if (!pointer.mutable) {
    return err({
      what: `cannot assign through immutable reference ${JSON.stringify(name)}`,
      where: "evaluate.ts: assignThrough",
      why: "A reference made with '&' allows reading only, so writing through it would change a value the reference was not granted.",
      how: `Declare the reference as 'let ${name} = &mut <variable>;' if it must write.`,
    });
  }
  if (typeof value !== "number") {
    return err({
      what: `cannot assign ${kindName(value)} through reference ${JSON.stringify(name)}`,
      where: "evaluate.ts: assignThrough",
      why: "A reference points at an integer variable, so only an integer can be stored through it.",
      how: "Assign an integer through the reference, or assign the value to a variable of its own kind directly.",
    });
  }
  if (!suppressed(e)) pointer.scope.bindings.set(pointer.name, { value, mutable: true });
  return ok(undefined);
}

// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
function assignVariable(e: Evaluator, name: string, indexes: readonly Operand[], value: Element): Result<void, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) {
    return err({
      what: `unknown variable ${JSON.stringify(name)}`,
      where: "evaluate.ts: assignment",
      why: "Only a variable that has been declared with 'let mut' can be assigned, and no such binding exists.",
      how: `Declare it first with 'let mut ${name} = <expression>;' in this block or an enclosing one.`,
    });
  }
  if (!found.binding.mutable) {
    return err({
      what: `cannot assign to immutable variable ${JSON.stringify(name)}`,
      where: "evaluate.ts: assignment",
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

// Runs the taken branch and checks the other with its effects skipped. An else is optional.
function ifStatement(e: Evaluator, conditionNode: Expr, thenNode: Stmt, elseNode: Stmt | undefined): Result<void, ProjectError> {
  const condition = evaluateExpr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      what: `the condition of 'if' is the integer ${taken}, not a boolean`,
      where: "evaluate.ts: ifStatement",
      why: "An if chooses a branch by a boolean condition, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const thenResult = withSkipping(e, !taken, () => inScope(e, () => runStatement(e, thenNode)));
  if (!thenResult.ok) return thenResult;
  if (elseNode === undefined) return ok(undefined);
  return withSkipping(e, taken, () => inScope(e, () => runStatement(e, elseNode)));
}

// Repeats the body while the condition holds, checking the condition before every pass. A 'break;' ends it.
function whileStatement(e: Evaluator, conditionNode: Expr, body: Stmt): Result<void, ProjectError> {
  const frame: LoopFrame = { breakValues: [], exited: false, exit: undefined, outer: e.loop };
  e.loop = frame;
  let result = whilePass(e, conditionNode, body);
  while (result.ok && result.value && !e.skipping && !chainExited(frame)) {
    result = whilePass(e, conditionNode, body);
  }
  e.loop = frame.outer;
  return result.ok ? ok(undefined) : result;
}

// One pass of a while: its condition, then its body, which is skipped when the condition fails. Returns the condition.
function whilePass(e: Evaluator, conditionNode: Expr, body: Stmt): Result<boolean, ProjectError> {
  const step = spendStep(e);
  if (!step.ok) return step;
  const condition = evaluateExpr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      what: `the condition of 'while' is the integer ${taken}, not a boolean`,
      where: "evaluate.ts: whilePass",
      why: "A while repeats while its condition is true, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const bodyResult = withSkipping(e, !taken, () => inScope(e, () => runStatement(e, body)));
  if (!bodyResult.ok) return bodyResult;
  return ok(taken);
}

// 'break value;' in a loop, or 'break;' in a while. The loop ends after this pass when the break actually runs.
function breakStatement(e: Evaluator, valueNode: Expr | undefined): Result<void, ProjectError> {
  const frame = e.loop;
  if (frame === undefined) {
    return err({
      what: "'break' outside of a loop",
      where: "evaluate.ts: breakStatement",
      why: "'break' ends the innermost loop, so it has no meaning where no loop is running.",
      how: "Move the 'break' into the body of a 'loop' or 'while', or remove it.",
    });
  }
  if (valueNode === undefined) {
    if (!suppressed(e)) frame.exited = true;
    return ok(undefined);
  }
  const value = evaluateExpr(e, valueNode);
  if (!value.ok) return value;
  frame.breakValues.push(value.value);
  if (!suppressed(e)) {
    frame.exited = true;
    frame.exit = value.value;
  }
  return ok(undefined);
}

// Reads an element, following one index after another, e.g. m[1][0].
function indexRead(e: Evaluator, name: string, indexNodes: readonly Expr[]): Result<Operand, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(name, "evaluate.ts: indexRead");
  let current: Value = found.binding.value;
  for (const indexNode of indexNodes) {
    const index = evaluateExpr(e, indexNode);
    if (!index.ok) return index;
    if (!isArrayValue(current)) {
      return err({
        what: `cannot index ${JSON.stringify(name)}, which is ${kindName(current)}`,
        where: "evaluate.ts: indexRead",
        why: "Only an array can be indexed, and this value is an integer, a boolean or a reference.",
        how: `Index an array variable, or use ${name} directly.`,
      });
    }
    const position = requireIndex(index.value, name);
    if (!position.ok) return position;
    if (position.value < 0 || position.value >= current.length) {
      return outOfBounds(position.value, current.length, name, "evaluate.ts: indexRead");
    }
    const element = current[position.value];
    if (element === undefined) return outOfBounds(position.value, current.length, name, "evaluate.ts: indexRead");
    current = element;
  }
  if (typeof current === "object") {
    return err({
      what: `${JSON.stringify(name)} indexes an array, not a value`,
      where: "evaluate.ts: indexRead",
      why: "An array can be read only one element at a time, so the index must reach an integer or a boolean.",
      how: `Add another index to reach an element, e.g. ${name}[0][0].`,
    });
  }
  return ok(current);
}

// Reads the integer that the reference variable NAME points at, at the time of reading.
function dereference(e: Evaluator, name: string): Result<number, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(name, "evaluate.ts: dereference");
  const pointer = found.binding.value;
  if (!isReference(pointer)) {
    return err({
      what: `cannot dereference ${JSON.stringify(name)}, which is not a reference`,
      where: "evaluate.ts: dereference",
      why: "'*' only reads through a reference, and this variable holds an integer or a boolean.",
      how: `Use ${name} directly, or declare it as 'let ${name} = &<variable>;'.`,
    });
  }
  const referenced = pointer.scope.bindings.get(pointer.name)?.value;
  if (typeof referenced !== "number") {
    return err({
      what: `cannot dereference ${JSON.stringify(name)} into a reference`,
      where: "evaluate.ts: dereference",
      why: "The value a reference points at must be an integer to be used as one.",
      how: "Point the reference at an integer variable.",
    });
  }
  return ok(referenced);
}

function lookup(e: Evaluator, name: string): Result<Operand, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(name, "evaluate.ts: lookup");
  const value = found.binding.value;
  if (isReference(value)) {
    return err({
      what: `reference ${JSON.stringify(name)} used as a value`,
      where: "evaluate.ts: lookup",
      why: "A reference is not an integer or a boolean, so it cannot be used in arithmetic or as the result.",
      how: `Read the variable it points at with '*${name}'.`,
    });
  }
  if (isArrayValue(value)) {
    return err({
      what: `array ${JSON.stringify(name)} used as a value`,
      where: "evaluate.ts: lookup",
      why: "An array is not an integer or a boolean, so it cannot be used in arithmetic or as the result.",
      how: `Read an element with an index, e.g. ${name}[0].`,
    });
  }
  return ok(value);
}

function unknownVariable(name: string, where: string): Result<never, ProjectError> {
  return err({
    what: `unknown variable ${JSON.stringify(name)}`,
    where,
    why: "A variable can be used only after it is declared in the current block or an enclosing one, and no such binding exists.",
    how: `Declare it first with 'let ${name} = <expression>;' in this block or an enclosing one.`,
  });
}
