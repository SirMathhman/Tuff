import {
  ok,
  type Err,
  type ErrorWhere,
  type Result,
  type TuffError,
} from "../errors.ts";
import {
  INT_RANGES,
  type Expr,
  type FieldCallNode,
  type Link,
  type LogicalOp,
  type Annotation,
  type IntType,
} from "../ast.ts";
import {
  type Integer,
  type Scope,
  type Value,
  type Cell,
  isFunction,
  isInteger,
  isRecord,
  isStatementFunction,
  typeName,
  asNumber,
  asBoolean,
  isVoid,
  matchesType,
} from "./values.ts";
import { apply, applyInteger } from "./operators/operators.ts";
import { findCell, matchesAnnotation, outermost, structTableOf } from "./bindings.ts";
import { evaluateBlock } from "./statements.ts";
import { bitwiseOutOfRangeAt, divisionByZeroAt, integerOutOfRangeAt, resultTooLargeAt, typeMismatchAt, undeclaredTypeAt, useAfterMoveAt } from "../error-builders.ts";
import { type EvalRule } from "./bindings.ts";
import { evaluateCall, invokeFunction } from "./calls.ts";
import { evaluateConstruct, evaluateArray, evaluateIndex, evaluateRecord, evaluateField, readWithoutMoving } from "./containers.ts";
import { fitAnnotation, promotePlainNumber } from "./operators/promote.ts";
import { evaluateCompare } from "./operators/compare.ts";
import { evaluateRef, evaluateDeref } from "./references.ts";

// Runs a list of statements, returning the scope they leave behind.

function isInt32(value: number): boolean {
  return value >= -2147483648 && value <= 2147483647;
}

// Bitwise operators work on 32-bit signed integers; a shift amount must be from 0 to 31.
function bitwiseProblem(
  op: Link["op"],
  left: number,
  right: number,
  where: ErrorWhere,
): Err<TuffError> | undefined {
  if (op === "<<" || op === ">>") {
    if (!isInt32(left)) {
      return bitwiseOutOfRangeAt(where, left, "a 32-bit signed integer");
    }

    return right < 0 || right > 31
      ? bitwiseOutOfRangeAt(where, right, "a shift from 0 to 31")
      : undefined;
  }

  if (op === "|" || op === "&") {
    if (!isInt32(left) || !isInt32(right)) {
      return bitwiseOutOfRangeAt(
        where,
        isInt32(left) ? right : left,
        "a 32-bit signed integer",
      );
    }
  }

  return undefined;
}

// Both operands are sized integers of one type. Division truncates toward zero, and a shift amount is from 0 to 31.
function combineInteger(
  link: Link,
  left: Value,
  right: Value,
): Result<Value, TuffError> {
  if (!isInteger(left) || !isInteger(right) || left.type !== right.type) {
    return typeMismatchAt(link.where, typeName(left), typeName(right));
  }

  if (link.op === "/" && right.value === 0n) {
    return divisionByZeroAt(link.where, `A ${left.type}`);
  }

  if (
    (link.op === "<<" || link.op === ">>") &&
    (right.value < 0n || right.value > 31n)
  ) {
    return bitwiseOutOfRangeAt(
      link.where,
      Number(right.value),
      "a shift from 0 to 31",
    );
  }

  const value = applyInteger(link.op, left.value, right.value);
  const range = INT_RANGES[left.type];

  return value >= range.min && value <= range.max
    ? ok({ kind: "integer", type: left.type, value })
    : integerOutOfRangeAt(link.where, value, left.type, range.min, range.max);
}

// Negation needs a signed type, since an unsigned value has no negative to produce.
function negateInteger(
  value: Integer,
  where: ErrorWhere,
): Result<Value, TuffError> {
  const range = INT_RANGES[value.type];

  if (range.min === 0n) {
    return typeMismatchAt(
      where,
      "a number or a signed integer",
      typeName(value),
    );
  }

  const negated = -value.value;

  return negated >= range.min && negated <= range.max
    ? ok({ kind: "integer", type: value.type, value: negated })
    : integerOutOfRangeAt(where, negated, value.type, range.min, range.max);
}

// The cell of a name that is declared and not moved.
// Using a whole array by name moves it: a second use is an error until the name is assigned again.
function readWhole(
  name: string,
  where: ErrorWhere,
  scope: Scope | undefined,
): Result<Value, TuffError> {
  const cell = findCell(name, where, scope);

  if (!cell.ok) {
    return cell;
  }

  if (isStatementFunction(cell.value.value)) {
    return typeMismatchAt(where, "a value", "a function declared among statements");
  }

  if (Array.isArray(cell.value.value) || isRecord(cell.value.value)) {
    cell.value.moved = true;
  }

  return ok(cell.value.value);
}

// The position of an element: a number inside an array of the given length.
// A let annotation matches a value of exactly its type: a sized integer of that type, or a boolean for Bool.
// An array annotation matches an array of exactly its length whose elements all match its element type.
// The struct and function declarations are kept on the outermost scope of the program.
// Binds each argument to its parameter, in a new scope chain above root. Each argument is evaluated in the caller's scope and must have its parameter's type.
// A call runs the body in a scope that sees only its parameters, the program's structs, and the functions declared before it.
// A call names a let binding that holds a function value, or else a declared function.
// &name for a declared function that no binding shadows: a function value, which cannot be borrowed writably.
// Runs a function value's body on the arguments. The body sees only its parameters, the structs, and the functions the value was declared after.
// A constructor builds a record of a declared struct: every field once, each with its declared type.
// A binding with an annotation keeps it, so an assignment must match the annotation, not just the old element type.
// Runs the body while the condition is true. The body's bindings end with each pass, and its
// changes to outer mut names persist. The loop is iterative, so long loops do not deepen the call stack.

function evaluateUnary(
  operand: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
  apply: (value: Value) => Result<Value, TuffError>,
): Result<Value, TuffError> {
  const inner = evaluateRule(operand, scope);

  if (!inner.ok) {
    return inner;
  }

  return apply(inner.value);
}

function evaluateNegate(
  operand: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  return evaluateUnary(operand, scope, evaluateRule, (value) => {
    if (isInteger(value)) {
      return negateInteger(value, where);
    }

    const number = asNumber(value, where);

    return number.ok ? ok(-number.value) : number;
  });
}

function evaluateIf(
  condition: Expr,
  then: Expr,
  otherwise: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const test = evaluateRule(condition, scope);

  if (!test.ok) {
    return test;
  }

  if (typeof test.value !== "boolean") {
    return typeMismatchAt(where, "a boolean condition", typeName(test.value));
  }

  return evaluateRule(test.value ? then : otherwise, scope);
}

function evaluateNot(
  operand: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  return evaluateUnary(operand, scope, evaluateRule, (value) => {
    const boolean = asBoolean(value, where);

    return boolean.ok ? ok(!boolean.value) : boolean;
  });
}

function evaluateLogical(
  op: LogicalOp,
  left: Expr,
  right: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const leftValue = evaluateRule(left, scope);

  if (!leftValue.ok) {
    return leftValue;
  }

  const leftBoolean = asBoolean(leftValue.value, where);

  if (!leftBoolean.ok) {
    return leftBoolean;
  }

  const decided = op === "&&" ? !leftBoolean.value : leftBoolean.value;

  if (decided) {
    return ok(leftBoolean.value);
  }

  const rightValue = evaluateRule(right, scope);

  if (!rightValue.ok) {
    return rightValue;
  }

  return asBoolean(rightValue.value, where);
}

// Sized integers compare only with a value of their own type.

function evaluateChain(
  first: Expr,
  links: Link[],
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  return links.reduce<Result<Value, TuffError>>(
    (acc, link) => {
      if (!acc.ok) {
        return acc;
      }

      const right = evaluateRule(link.operand, scope);

      if (!right.ok) {
        return right;
      }

      if (isInteger(acc.value) || isInteger(right.value)) {
        const promoted = promotePlainNumber(acc.value, right.value, link.where);

        return promoted.ok ? combineInteger(link, promoted.value[0], promoted.value[1]) : promoted;
      }

      const left = asNumber(acc.value, link.where);

      if (!left.ok) {
        return left;
      }

      const rightNumber = asNumber(right.value, link.where);

      if (!rightNumber.ok) {
        return rightNumber;
      }

      if (link.op === "/" && rightNumber.value === 0) {
        return divisionByZeroAt(link.where, "A number");
      }

      const bitwise = bitwiseProblem(
        link.op,
        left.value,
        rightNumber.value,
        link.where,
      );

      if (bitwise !== undefined) {
        return bitwise;
      }

      const value = apply(link.op, left.value, rightNumber.value);

      return Number.isSafeInteger(value)
        ? ok(value)
        : resultTooLargeAt(link.where);
    },
    evaluateRule(first, scope),
  );
}

// Each element must have the type of the first element, so an array has one element type.
// Runs check on the value of an indexed or field-read expression, or returns the error that reading it gave.
// The value of an indexed or field-read expression. A name is read without moving it.
// Indexing does not move the array. A nested array is copied on read, so the copy can be changed independently.
// A record literal evaluates its fields in order. A field may not hold a reference that would outlive its target.
// Reading a field copies any array in it, so the copy can change without touching the record.
// pt.x = value; replaces the record in its mut binding with a copy that has the new field value.
// *name = value; writes through a mutable reference held by name.
// A rule receives the node of one expression kind and the scope, and evaluates its children with evaluate.
interface HasKind<K extends string> {
  kind: K;
}

type KindRule<K extends Expr["kind"]> = (
  expr: Extract<Expr, HasKind<K>>,
  scope: Scope | undefined,
) => Result<Value, TuffError>;

// The bindings visible from scope, innermost first, with an inner binding hiding an outer one of the same name.
function visibleBindings(scope: Scope | undefined): Scope[] {
  const found: Scope[] = [];
  const names = new Set<string>();
  let current = scope;

  while (current !== undefined) {
    if (current.name !== "" && !names.has(current.name)) {
      names.add(current.name);
      found.push(current);
    }

    current = current.parent;
  }

  return found;
}

// this is a read-only record of the visible bindings. Reading it copies arrays and moves nothing, so a moved binding is a UseAfterMove error.
function evaluateThis(where: ErrorWhere, scope: Scope | undefined): Result<Value, TuffError> {
  const bindings = visibleBindings(scope);
  const moved = bindings.find((binding) => binding.cell.moved);

  if (moved !== undefined) {
    return useAfterMoveAt({ index: where.index, text: moved.name });
  }

  // The fields are the bindings' own cells, so a field read sees later changes to the binding.
  return ok({
    kind: "record",
    fields: new Map<string, Cell>(bindings.map((binding) => [binding.name, binding.cell] as const)),
  });
}

// A call of a function held in a record field: the field is read, then the function runs on the arguments.
function evaluateFieldCall(expr: FieldCallNode, scope: Scope | undefined): Result<Value, TuffError> {
  const callee = evaluateField(expr.target, expr.name, expr.where, scope, evaluate);

  if (!callee.ok) {
    return callee;
  }

  return isFunction(callee.value)
    ? invokeFunction(callee.value, expr.args, expr.where, scope, evaluate)
    : typeMismatchAt(expr.where, "a function", typeName(callee.value));
}

// A type test: the struct name must be declared, a Void value is not a type, and otherwise the answer is whether the value matches.
function evaluateIs(value: Expr, annotation: Annotation, where: ErrorWhere, scope: Scope | undefined, evaluateRule: EvalRule): Result<Value, TuffError> {
  const named = typeof annotation !== "string" && annotation.kind === "struct" && !structTableOf(scope).has(annotation.name) ? annotation.name : undefined;
  const result = named === undefined ? undefined : outermost(scope)?.returnTypes?.get(named);

  if (named !== undefined && result === undefined) {
    return undeclaredTypeAt(where, named);
  }

  // A type test only looks at its operand, so a name is read without moving it.
  const operand = value.kind === "reference" ? readWithoutMoving(value.name, value.where, scope) : evaluateRule(value, scope);

  if (!operand.ok) {
    return operand;
  }

  if (isVoid(operand.value)) {
    return typeMismatchAt(where, "a value other than Void", "a Void");
  }

  if (result !== undefined) {
    return ok(matchesType(operand.value, result));
  }

  const fitted = fitAnnotation(operand.value, annotation, where);

  return ok(fitted.ok && matchesAnnotation(fitted.value, annotation));
}

// One rule per expression kind. The interface makes the table cover every kind.
interface KindRules {
  is: KindRule<"is">;
  void: KindRule<"void">;
  this: KindRule<"this">;
  fieldCall: KindRule<"fieldCall">;
  call: KindRule<"call">;
  construct: KindRule<"construct">;
  number: KindRule<"number">;
  boolean: KindRule<"boolean">;
  string: KindRule<"string">;
  int: KindRule<"int">;
  record: KindRule<"record">;
  field: KindRule<"field">;
  negate: KindRule<"negate">;
  reference: KindRule<"reference">;
  ref: KindRule<"ref">;
  deref: KindRule<"deref">;
  array: KindRule<"array">;
  index: KindRule<"index">;
  if: KindRule<"if">;
  not: KindRule<"not">;
  logical: KindRule<"logical">;
  compare: KindRule<"compare">;
  block: KindRule<"block">;
  chain: KindRule<"chain">;
}

const RULES: KindRules = {
  is: (expr, scope) => evaluateIs(expr.value, expr.annotation, expr.where, scope, evaluate),
  void: () => ok<Value>({ kind: "void" }),
  this: (expr, scope) => evaluateThis(expr.where, scope),
  fieldCall: (expr, scope) => evaluateFieldCall(expr, scope),
  call: (expr, scope) =>
    evaluateCall(expr.name, expr.args, expr.where, scope, evaluate),
  number: (expr) => ok(expr.value),
  boolean: (expr) => ok(expr.value),
  string: (expr) => ok(expr.value),
  int: (expr) => ok({ kind: "integer", type: expr.type, value: expr.value }),
  record: (expr, scope) =>
    evaluateRecord(expr.fields, expr.where, scope, evaluate),
  construct: (expr, scope) =>
    evaluateConstruct(expr.name, expr.fields, expr.where, scope, evaluate),
  field: (expr, scope) =>
    evaluateField(expr.target, expr.name, expr.where, scope, evaluate),
  negate: (expr, scope) =>
    evaluateNegate(expr.operand, expr.where, scope, evaluate),
  reference: (expr, scope) => readWhole(expr.name, expr.where, scope),
  ref: (expr, scope) => evaluateRef(expr.name, expr.mutable, expr.where, scope),
  deref: (expr, scope) =>
    evaluateDeref(expr.operand, expr.where, scope, evaluate),
  array: (expr, scope) => {
    const elements = evaluateArray(expr.elements, expr.where, scope, evaluate);

    return elements.ok ? ok(elements.value) : elements;
  },
  index: (expr, scope) =>
    evaluateIndex(expr.target, expr.index, expr.where, scope, evaluate),
  if: (expr, scope) =>
    evaluateIf(
      expr.condition,
      expr.then,
      expr.otherwise,
      expr.where,
      scope,
      evaluate,
    ),
  not: (expr, scope) => evaluateNot(expr.operand, expr.where, scope, evaluate),
  logical: (expr, scope) =>
    evaluateLogical(
      expr.op,
      expr.left,
      expr.right,
      expr.where,
      scope,
      evaluate,
    ),
  compare: (expr, scope) =>
    evaluateCompare(
      expr.op,
      expr.left,
      expr.right,
      expr.where,
      scope,
      evaluate,
    ),
  block: (expr, scope) =>
    evaluateBlock(expr.statements, expr.result, scope, evaluate),
  chain: (expr, scope) =>
    evaluateChain(expr.first, expr.links, scope, evaluate),
};

/**
 * Computes the value of a parsed expression, reporting undeclared names, invalid assignments, type mismatches, bad indexes, moved arrays, and values that leave the safe integer range.
 * @param expr - The expression tree produced by the parser.
 * @param scope - The let bindings visible to the expression, innermost first.
 * @returns The computed value, a number, boolean, string, or array, or a structured error.
 */
export function evaluate(expr: Expr, scope?: Scope): Result<Value, TuffError> {
  const rule = RULES[expr.kind] as (
    expr: Expr,
    scope: Scope | undefined,
  ) => Result<Value, TuffError>;

  return rule(expr, scope);
}
