import type { ArrayNode, Expr, LoopBody, MatchCase, TypeMap, ValueBlock, ValueNode } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import {
    additive, checkType, compare,
    integerOperands,
    kindName,
    kindOf,
    multiplicative, negate, outOfBounds,
    requireBoolean,
    requireIndex,
    requireInteger
} from "../shared/operations";
import { andThen, err, map, ok, type Result } from "../shared/result";
import {
    findBinding,
    isArrayValue,
    isReference,
    isStructValue,
    newScope,
    bodyScope,
    type ArrayValue,
    type Element,
    type Scope,
    type Value
} from "../shared/scope";
import { walkFields } from "../shared/fields";
import { isStructType, type Operand } from "../shared/types";
import { findStruct } from "../shared/scope";
import { chainExited, inScope, spendStep, spendSteps, unknownVariable, withSkipping, type Evaluator, type LoopFrame } from "./evalState";
import { callFunction, callMember } from "./calls";
import { argumentValue } from "./evalStatements";
import { runStatements } from "./evalStatements";

// Every pass through a loop body, in any loop and at any nesting depth, uses one step of this shared budget.
// Once it is spent, the next pass is reported as an error, so nested loops cannot multiply the work.
const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// A loop or while that is running. Each pass through a loop body fills breakValues, and a 'break' that
// actually runs sets exited, which ends the loop once the pass finishes. A loop yields the value of its
// break (exit); a while has no value and its breaks carry none.
// The state of one evaluation, passed to every rule.
// A typed arithmetic result must fit its type. The checker recorded the type of each node that needs this check.
function checkedNode(e: Evaluator, node: Expr, result: Result<Operand, ProjectError>): Result<Operand, ProjectError> {
  if (!result.ok) return result;
  const type = e.types.get(node);
  if (type === undefined) return result;
  const fit = checkType(result.value, type, "evaluate.ts: checkedNode");
  return fit.ok ? result : fit;
}

// Runs a program: its statements, then its final expression. A boolean result is 1 for true and 0 for false.
export function evaluateProgram(program: ValueBlock, types: TypeMap): Result<number | bigint, ProjectError> {
  const e: Evaluator = {
    scope: newScope(undefined),
    skipping: false,
    loop: undefined,
    steps: 0,
    types,
    depth: 0,
    rules: { expr: evaluateExpr, array: evaluateArray, call: callFunction, struct: structValueOf },
  };
  const list = runStatements(e, program.statements);
  if (!list.ok) return list;
  const result = evaluateExpr(e, program.result);
  if (!result.ok) return result;
  if (typeof result.value === "boolean") return ok(result.value ? 1 : 0);
  return ok(result.value);
}

// Runs an operand with the skipping flag set when its effects must not be performed; the flag is restored afterwards.
// Runs a body in a fresh scope, so its bindings are visible only inside it.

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
      return checkedNode(e, node, unary(e, node.operator, node.operand));
    case "binary":
      return checkedNode(e, node, binary(e, node.operator, node.left, node.right));
    case "logical":
      return logical(e, node.operator, node.left, node.right);
    case "block":
      return inScope(e, (): Result<Operand, ProjectError> => {
        const list = runStatements(e, node.block.statements);
        if (!list.ok) return list;
        return evaluateExpr(e, node.block.result);
      });
    case "if":
      return checkedNode(e, node, ifExpression(e, node.condition, node.then, node.otherwise, (branchNode) => evaluateExpr(e, branchNode)));
    case "match":
      return checkedNode(e, node, matchExpression(e, node.subject, node.cases));
    case "loop":
      return checkedNode(e, node, loopExpression(e, node.body));
    case "call":
    case "methodCall": {
      const value = node.kind === "call" && node.fields.length === 0 ? e.rules.call(e, node.name, node.args) : e.rules.struct(e, node);
      if (!value.ok) return value;
      if (typeof value.value === "object") {
        return err({
          code: "type",
          what: `the call to ${JSON.stringify(node.name)} yields ${kindName(value.value)}, which is not an integer or a boolean here`,
          where: "evaluate.ts: evaluateExpr",
          why: "A reference or an array can be used only where a value of its kind is expected, such as a let binding or an argument.",
          how: "Bind the call's result with let, or use an integer or boolean.",
        });
      }
      return ok(value.value);
    }
    case "field":
    case "structLiteral":
    case "this":
    case "outerThis": {
      const value = e.rules.struct(e, node);
      if (!value.ok) return value;
      if (typeof value.value === "object") {
        return err({
          code: "type",
          what: `a struct or an array is not an integer or a boolean here`,
          where: "evaluate.ts: evaluateExpr",
          why: "A struct or an array can be used only where a value of its kind is expected, such as a let binding or an argument.",
          how: "Read an integer or boolean field, or bind the struct with let.",
        });
      }
      return ok(value.value);
    }
    case "missing":
      return err(node.error);
  }
}

function unary(e: Evaluator, operator: "-" | "!", operandNode: Expr): Result<Operand, ProjectError> {
  const operand = evaluateExpr(e, operandNode);
  if (!operand.ok) return operand;
  if (operator === "-") return andThen(requireInteger(operand.value, "-"), negate);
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
  if (operator === "+" || operator === "-") return additive(a, b, operator);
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
// The branches are evaluated by 'branch', so an if yields an integer or boolean through evaluateExpr, or any value through argumentValue.
function ifExpression<T extends Value>(e: Evaluator, conditionNode: Expr, thenNode: Expr, elseNode: Expr, branch: (node: Expr) => Result<T, ProjectError>): Result<T, ProjectError> {
  const condition = evaluateExpr(e, conditionNode);
  if (!condition.ok) return condition;
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      code: "type",
      what: `the condition of 'if' is the integer ${taken}, not a boolean`,
      where: "evaluate.ts: ifExpression",
      why: "An if chooses a branch by a boolean condition, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const thenBranch = withSkipping(e, !taken, () => branch(thenNode));
  if (!thenBranch.ok) return thenBranch;
  const elseBranch = withSkipping(e, taken, () => branch(elseNode));
  if (!elseBranch.ok) return elseBranch;
  if (kindName(thenBranch.value) !== kindName(elseBranch.value)) {
    return err({
      code: "type",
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
        code: "type",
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
        code: "type",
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
      code: "type",
      what: "the cases of 'match' do not cover every value of the matched value",
      where: "evaluate.ts: matchExpression",
      why: "A match must have a case for every value, and an integer is covered only by '_', while a boolean is covered by 'true' and 'false' or by '_'.",
      how: "Add a 'case _ => value;' or, for a boolean, add the missing 'case true' or 'case false'.",
    });
  }
  return ok(chosen);
}

// Writes are not performed while skipping, or after a 'break' in the current or an enclosing loop has run.
// Runs the loop body once per pass. A loop that is skipped, or that is nested in a broken loop, runs once.
function loopExpression(e: Evaluator, body: LoopBody): Result<Operand, ProjectError> {
  const frame: LoopFrame = { breakValues: [], exited: false, exit: undefined, outer: e.loop };
  e.loop = frame;
  let result = loopPass(e, frame, body);
  if (result.ok && frame.breakValues.length === 0) {
    result = err({
      code: "syntax",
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
    return err({ code: "syntax", what: "loop has no break", where: "evaluate.ts: loopExpression", why: "A loop yields the value of its break.", how: "Add 'break <value>;' to the body of the loop." });
  }
  if (frame.breakValues.some((value) => typeof value !== typeof first)) {
    return err({
      code: "type",
      what: "the breaks of 'loop' produce different kinds",
      where: "evaluate.ts: loopExpression",
      why: "A loop has one value, so every break must produce the same kind.",
      how: "Make every break produce an integer, or every break produce a boolean.",
    });
  }
  return ok(frame.exit ?? first);
}

// Counts one loop pass against the shared budget, which every loop and while statement draws on.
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

// Declares the name in the current scope with the value of its initializer.
// Points at the variable NAME, which must be an integer or boolean, and may be written through only with '&mut'.
// Evaluates the elements in order; all elements must share one kind.
function evaluateArray(e: Evaluator, node: ArrayNode): Result<ArrayValue, ProjectError> {
  const elements: Element[] = [];
  for (const element of node.elements) {
    const value: Result<Element, ProjectError> = element.kind === "array" ? evaluateArray(e, element) : evaluateExpr(e, element);
    if (!value.ok) return value;
    const first = elements[0];
    if (first !== undefined && kindOf(first) !== kindOf(value.value)) {
      return err({
        code: "type",
        what: `array elements have different kinds: ${kindName(first)} and ${kindName(value.value)}`,
        where: "evaluate.ts: evaluateArray",
        why: "An array holds one kind of element, so an integer, a boolean and a nested array cannot share it.",
        how: "Make every element the same kind.",
      });
    }
    elements.push(value.value);
  }
  const charged = spendSteps(e, elements.length);
  if (!charged.ok) return charged;
  return ok(elements);
}

// Evaluates the indexes, then the value, and stores it: through a reference, or into a variable or element.
// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
// Runs the taken branch and checks the other with its effects skipped. An else is optional.
// Repeats the body while the condition holds, checking the condition before every pass. A 'break;' ends it.
// One pass of a while: its condition, then its body, which is skipped when the condition fails. Returns the condition.
// 'break value;' in a loop, or 'break;' in a while. The loop ends after this pass when the break actually runs.
// Reads an element, following one index after another, e.g. m[1][0].
function indexRead(e: Evaluator, name: string, indexNodes: readonly Expr[]): Result<Operand, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(e, name, "evaluate.ts: indexRead");
  let current: Value = found.binding.value;
  for (const indexNode of indexNodes) {
    const index = evaluateExpr(e, indexNode);
    if (!index.ok) return index;
    if (!isArrayValue(current)) {
      return err({
        code: "type",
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
      code: "type",
      what: `${JSON.stringify(name)} indexes an array, not a value`,
      where: "evaluate.ts: indexRead",
      why: "An array can be read only one element at a time, so the index must reach an integer or a boolean.",
      how: `Add another index to reach an element, e.g. ${name}[0][0].`,
    });
  }
  return ok(current);
}

// Reads the integer that the reference variable NAME points at, at the time of reading.
function dereference(e: Evaluator, name: string): Result<Operand, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(e, name, "evaluate.ts: dereference");
  const pointer = found.binding.value;
  if (!isReference(pointer)) {
    return err({
      code: "type",
      what: `cannot dereference ${JSON.stringify(name)}, which is not a reference`,
      where: "evaluate.ts: dereference",
      why: "'*' only reads through a reference, and this variable holds an integer or a boolean.",
      how: `Use ${name} directly, or declare it as 'let ${name} = &<variable>;'.`,
    });
  }
  const referenced = pointer.scope.bindings.get(pointer.name)?.value;
  if (referenced === undefined || typeof referenced === "object") {
    return err({
      code: "type",
      what: `cannot dereference ${JSON.stringify(name)} into a reference`,
      where: "evaluate.ts: dereference",
      why: "The value a reference points at must be an integer or a boolean to be read through '*'.",
      how: "Point the reference at an integer or boolean variable.",
    });
  }
  return ok(referenced);
}

function lookup(e: Evaluator, name: string): Result<Operand, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(e, name, "evaluate.ts: lookup");
  const value = found.binding.value;
  if (isStructValue(value)) {
    return err({
      code: "type",
      what: `struct ${JSON.stringify(name)} used as a value`,
      where: "evaluate.ts: lookup",
      why: "A struct is not an integer or a boolean, so it cannot be used in arithmetic or as the result.",
      how: `Read one of its fields, e.g. ${name}.field.`,
    });
  }
  if (isReference(value)) {
    return err({
      code: "type",
      what: `reference ${JSON.stringify(name)} used as a value`,
      where: "evaluate.ts: lookup",
      why: "A reference is not an integer or a boolean, so it cannot be used in arithmetic or as the result.",
      how: `Read the variable it points at with '*${name}'.`,
    });
  }
  if (isArrayValue(value)) {
    return err({
      code: "type",
      what: `array ${JSON.stringify(name)} used as a value`,
      where: "evaluate.ts: lookup",
      why: "An array is not an integer or a boolean, so it cannot be used in arithmetic or as the result.",
      how: `Read an element with an index, e.g. ${name}[0].`,
    });
  }
  return ok(value);
}

// A struct literal, or a field read. Both yield a value of any kind, so a struct can be bound, passed and returned.
function structValueOf(e: Evaluator, node: ValueNode): Result<Value, ProjectError> {
  if (node.kind === "variable") return readField(e, node.name, []);
  if (node.kind === "field") return readField(e, node.name, node.fields);
  if (node.kind === "structLiteral") return buildStruct(e, node.name, node.fields);
  if (node.kind === "this") return thisValue(e, node, e.scope);
  if (node.kind === "outerThis") return outerThisValue(e, node, node.name);
  if (node.kind === "methodCall") return methodCallValue(e, node);
  if (node.kind === "if") {
    // An if is checked against its recorded type like any other arithmetic or if result, so its struct is checked too.
    const chosen = ifExpression(e, node.condition, node.then, node.otherwise, (branchNode) => argumentValue(e, branchNode));
    if (!chosen.ok) return chosen;
    const type = e.types.get(node);
    if (type === undefined) return chosen;
    const fit = checkType(chosen.value, type, "evaluate.ts: structValueOf");
    return fit.ok ? chosen : fit;
  }
  if (node.kind === "call") {
    const called = e.rules.call(e, node.name, node.args);
    if (!called.ok) return called;
    return walkValueFields(called.value, node.fields);
  }
  return err({
    code: "type",
    what: "an expression that is not a struct was read as one",
    where: "evaluate.ts: structValueOf",
    why: "Only a struct literal or a field read yields a struct value.",
    how: "Use a struct literal or a field read here.",
  });
}

// Follows the fields from a variable, one after another.
function readField(e: Evaluator, name: string, fields: readonly string[]): Result<Value, ProjectError> {
  const found = findBinding(e.scope, name);
  if (found === undefined) return unknownVariable(e, name, "evaluate.ts: readField");
  return walkValueFields(found.binding.value, fields);
}

// Follows the fields from a value, one after another, reading each field of a struct value.
function walkValueFields(start: Value, fields: readonly string[]): Result<Value, ProjectError> {
  return walkFields(start, fields, (value: Value, field: string): Result<Value, ProjectError> => {
    if (!isStructValue(value)) {
      return err({
        code: "type",
        what: `cannot read field ${JSON.stringify(field)} of ${kindName(value)}`,
        where: "evaluate.ts: readField",
        why: "Only a struct has fields, so a field can be read only from a struct value.",
        how: "Read a field of a struct.",
      });
    }
    const next = value.values[field];
    if (next === undefined) {
      return err({
        code: "name",
        what: `struct ${value.type.struct} has no field ${JSON.stringify(field)}`,
        where: "evaluate.ts: readField",
        why: "A field can be read only if the struct declares it.",
        how: "Read a field the struct declares.",
      });
    }
    return ok(next);
  });
}

// A bare 'this': a struct of the bindings of the current block, typed as the checker recorded. Each binding must hold the
// type recorded for it, which the checker has already established, so a mismatch is reported here as a type error.
function thisValue(e: Evaluator, node: Expr, block: Scope): Result<Value, ProjectError> {
  const type = e.types.get(node);
  if (type === undefined || !isStructType(type)) {
    return err({
      code: "type",
      what: "'this' has no recorded struct type",
      where: "evaluate.ts: thisValue",
      why: "The checker records the struct of each bare 'this' before the program runs.",
      how: "Check the program before evaluating it.",
    });
  }
  const values: Record<string, Value> = {};
  for (const field of type.fields) {
    const binding = block.bindings.get(field.name);
    if (binding === undefined) {
      return err({
        code: "name",
        what: `the binding ${JSON.stringify(field.name)} of 'this' is not in the block`,
        where: "evaluate.ts: thisValue",
        why: "A bare 'this' holds the bindings declared in its block before it, so each one must be in scope.",
        how: "Check the program before evaluating it.",
      });
    }
    const fit = checkType(binding.value, field.type, "evaluate.ts: thisValue");
    if (!fit.ok) return fit;
    values[field.name] = binding.value;
  }
  return ok({ type, values, block });
}

// 'NAME.this': the struct of the body of the function NAME, found as the scope of the innermost call of NAME that encloses
// this point. A block body is the scope directly inside the call's parameter scope; otherwise the body is that scope.
function outerThisValue(e: Evaluator, node: Expr, name: string): Result<Value, ProjectError> {
  let previous: Scope | undefined;
  for (let scope: Scope | undefined = e.scope; scope !== undefined; scope = scope.parent) {
    if (scope.owner?.name === name) {
      return thisValue(e, node, bodyScope(scope.owner.block, scope, previous ?? scope));
    }
    previous = scope;
  }
  return err({
    code: "name",
    what: `'${name}.this' is used outside the body of ${name}`,
    where: "evaluate.ts: outerThisValue",
    why: "'NAME.this' names the struct of the body of the function NAME, so it is valid only inside that body.",
    how: "Use 'NAME.this' inside the body of the function NAME.",
  });
}

// A method call: the receiver yields a struct, and the member of that name runs in the block the struct came from.
function methodCallValue(e: Evaluator, node: Extract<Expr, { kind: "methodCall" }>): Result<Value, ProjectError> {
  const receiver = structValueOf(e, node.receiver);
  if (!receiver.ok) return receiver;
  if (!isStructValue(receiver.value)) {
    return err({
      code: "type",
      what: `cannot call ${JSON.stringify(node.name)} on ${kindName(receiver.value)}`,
      where: "evaluate.ts: methodCallValue",
      why: "Only a struct made by 'this' has member functions.",
      how: "Call a member of a struct made by 'this'.",
    });
  }
  return callMember(e, receiver.value, node.name, node.args);
}

// Builds a struct from its name and the value of each field, given in any order. Each value is checked against the
// field's type, and every field must be given once.
function buildStruct(e: Evaluator, name: string, fields: readonly { readonly name: string; readonly value: ValueNode }[]): Result<Value, ProjectError> {
  const struct = findStruct(e.scope, name);
  if (struct === undefined) {
    return err({
      code: "name",
      what: `unknown struct ${JSON.stringify(name)}`,
      where: "evaluate.ts: buildStruct",
      why: "A struct literal names a struct declared before it is used.",
      how: `Declare struct ${name} before building it.`,
    });
  }
  const values: Record<string, Value> = {};
  const given = new Set<string>();
  for (const field of fields) {
    const declared = struct.fields.find((candidate) => candidate.name === field.name);
    if (declared === undefined) {
      return err({
        code: "type",
        what: `struct ${name} has no field ${JSON.stringify(field.name)}`,
        where: "evaluate.ts: buildStruct",
        why: "A literal gives only the fields the struct declares.",
        how: "Remove the field, or declare it in the struct.",
      });
    }
    if (given.has(field.name)) {
      return err({
        code: "type",
        what: `field ${JSON.stringify(field.name)} is given twice in the literal of ${name}`,
        where: "evaluate.ts: buildStruct",
        why: "Each field is given once, so the value of a field is unambiguous.",
        how: "Remove one of the two values.",
      });
    }
    const value = argumentValue(e, field.value);
    if (!value.ok) return value;
    const fit = checkType(value.value, declared.type, "evaluate.ts: buildStruct");
    if (!fit.ok) return fit;
    given.add(field.name);
    values[field.name] = value.value;
  }
  for (const declared of struct.fields) {
    if (!given.has(declared.name)) {
      return err({
        code: "type",
        what: `the literal of ${name} lacks the field ${JSON.stringify(declared.name)}`,
        where: "evaluate.ts: buildStruct",
        why: "A struct literal gives every field of the struct.",
        how: `Give a value for ${declared.name}.`,
      });
    }
  }
  return ok({ type: struct, values });
}
