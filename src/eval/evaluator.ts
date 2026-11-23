import {
  ok,
  type Err,
  type ErrorWhere,
  type Result,
  type TuffError,
} from "../errors.ts";
import {
  INT_RANGES,
  type FunctionDecl,
  type FunctionParam,
  type CompareOp,
  type Expr,
  type Link,
  type LogicalOp,
  type RecordField,
} from "../ast.ts";
import {
  type FunctionValue,
  type Integer,
  type RecordValue,
  type Scope,
  type Value,
  copyValue,
  isFunction,
  isInteger,
  isRecord,
  isVoid,
  isReference,
  escapes,
  typeName,
  sameType,
  asNumber,
  asBoolean,
} from "./values.ts";
import { apply, applyInteger, numericCompare } from "./operators.ts";
import { lookup, findCell, matchesScalar, matchesAnnotation, annotationName, outermost, structTableOf } from "./bindings.ts";
import { evaluateBlock, evaluateFunctionBody } from "./statements.ts";
import { bitwiseOutOfRangeAt, missingFieldAt, undefinedStructAt, divisionByZeroAt, immutableAssignmentAt, fieldNotFoundAt, integerOutOfRangeAt, referenceEscapesAt, resultTooLargeAt, typeMismatchAt, undefinedNameAt, useAfterMoveAt } from "../error-builders.ts";
import { type EvalRule } from "./bindings.ts";
import { resolveSlot } from "./assignments.ts";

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

  if (Array.isArray(cell.value.value) || isRecord(cell.value.value)) {
    cell.value.moved = true;
  }

  return ok(cell.value.value);
}

// The position of an element: a number inside an array of the given length.
// A let annotation matches a value of exactly its type: a sized integer of that type, or a boolean for Bool.
// An array annotation matches an array of exactly its length whose elements all match its element type.
// The struct and function declarations are kept on the outermost scope of the program.

function functionsOf(scope: Scope | undefined): FunctionDecl[] {
  return outermost(scope)?.functions ?? [];
}

function argumentCount(count: number): string {
  return count === 1 ? "1 argument" : `${count} arguments`;
}

// Binds each argument to its parameter, in a new scope chain above root. Each argument is evaluated in the caller's scope and must have its parameter's type.
function bindArguments(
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

    if (!matchesAnnotation(value.value, param.annotation)) {
      return typeMismatchAt(
        where,
        annotationName(param.annotation),
        typeName(value.value),
      );
    }

    return ok({
      name: param.name,
      cell: { value: value.value, moved: false, annotation: param.annotation },
      mutable: false,
      parent: frame.value,
    });
  }, ok(root));
}

// A call runs the body in a scope that sees only its parameters, the program's structs, and the functions declared before it.
// A call names a let binding that holds a function value, or else a declared function.
function evaluateCall(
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
function functionReference(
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
    : ok({ kind: "function", decl, visible: declared.slice(0, index) });
}

// Runs a function value's body on the arguments. The body sees only its parameters, the structs, and the functions the value was declared after.
function invokeFunction(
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

  const root: Scope = { name: "", cell: { value: 0, moved: false }, mutable: false, structs: structTableOf(scope), functions: callee.visible };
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

  if (matchesScalar(result.value, decl.returns)) {
    return result;
  }

  return typeMismatchAt(where, annotationName(decl.returns), typeName(result.value));
}

// A constructor builds a record of a declared struct: every field once, each with its declared type.
function evaluateConstruct(
  name: string,
  fields: RecordField[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const decl = structTableOf(scope).get(name);

  if (decl === undefined) {
    return undefinedStructAt(where, name);
  }

  const record = evaluateRecord(fields, where, scope, evaluateRule);

  if (!record.ok) {
    return record;
  }

  const given = record.value.fields;
  const missing = decl.fields
    .filter((field) => !given.has(field.name))
    .map((field) => field.name);

  if (missing.length > 0) {
    return missingFieldAt(where, name, missing);
  }

  const extra = [...given.keys()].find(
    (field) => !decl.fields.some((declared) => declared.name === field),
  );

  if (extra !== undefined) {
    return fieldNotFoundAt(
      where,
      extra,
      decl.fields.map((field) => field.name),
    );
  }

  const wrong = decl.fields.flatMap((field) => {
    const value = given.get(field.name);

    return value !== undefined && !matchesAnnotation(value, field.annotation)
      ? [{ annotation: field.annotation, value }]
      : [];
  })[0];

  if (wrong !== undefined) {
    return typeMismatchAt(
      where,
      annotationName(wrong.annotation),
      typeName(wrong.value),
    );
  }

  return ok({ kind: "record", fields: given, struct: name });
}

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
function compareIntegers(
  op: CompareOp,
  left: Value,
  right: Value,
  where: ErrorWhere,
): Result<Value, TuffError> {
  if (!isInteger(left) || !isInteger(right) || left.type !== right.type) {
    return typeMismatchAt(where, typeName(left), typeName(right));
  }

  if (op === "==" || op === "!=") {
    const equal = left.value === right.value;

    return ok(op === "==" ? equal : !equal);
  }

  return ok(numericCompare(op, left.value, right.value));
}

function compare(
  op: CompareOp,
  left: Value,
  right: Value,
  where: ErrorWhere,
): Result<Value, TuffError> {
  if (isInteger(left) || isInteger(right)) {
    return compareIntegers(op, left, right, where);
  }

  if (typeof left === "object" || typeof right === "object") {
    return typeMismatchAt(
      where,
      "a number, boolean, or string",
      typeName(typeof left === "object" ? left : right),
    );
  }

  if (op === "==" || op === "!=") {
    if (typeof left !== typeof right) {
      return typeMismatchAt(where, typeName(left), typeName(right));
    }

    const equal = left === right;

    return ok(op === "==" ? equal : !equal);
  }

  const a = asNumber(left, where);

  if (!a.ok) {
    return a;
  }

  const b = asNumber(right, where);

  if (!b.ok) {
    return b;
  }

  return ok(numericCompare(op, a.value, b.value));
}

function evaluatePair(
  left: Expr,
  right: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<[Value, Value], TuffError> {
  const leftValue = evaluateRule(left, scope);

  if (!leftValue.ok) {
    return leftValue;
  }

  const rightValue = evaluateRule(right, scope);

  if (!rightValue.ok) {
    return rightValue;
  }

  return ok([leftValue.value, rightValue.value]);
}

function evaluateCompare(
  op: CompareOp,
  left: Expr,
  right: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const pair = evaluatePair(left, right, scope, evaluateRule);

  if (!pair.ok) {
    return pair;
  }

  return compare(op, pair.value[0], pair.value[1], where);
}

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
        return combineInteger(link, acc.value, right.value);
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
function evaluateArray(
  elements: Expr[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value[], TuffError> {
  return elements.reduce<Result<Value[], TuffError>>((acc, element) => {
    if (!acc.ok) {
      return acc;
    }

    const value = evaluateRule(element, scope);

    if (!value.ok) {
      return value;
    }

    if (escapes(value.value, scope)) {
      return referenceEscapesAt(where);
    }

    if (isVoid(value.value)) {
      return typeMismatchAt(where, "a value other than Void", "a Void");
    }

    const first = acc.value[0];

    if (first !== undefined && !sameType(first, value.value)) {
      return typeMismatchAt(where, typeName(first), typeName(value.value));
    }

    return ok([...acc.value, value.value]);
  }, ok([]));
}

// Runs check on the value of an indexed or field-read expression, or returns the error that reading it gave.
function withContainer<T>(
  target: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
  check: (container: Value) => Result<T, TuffError>,
): Result<T, TuffError> {
  const container = readContainer(target, scope, evaluateRule);

  return container.ok ? check(container.value) : container;
}

// The value of an indexed or field-read expression. A name is read without moving it.
function readContainer(
  target: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  return target.kind === "reference"
    ? readWithoutMoving(target.name, target.where, scope)
    : evaluateRule(target, scope);
}

// Indexing does not move the array. A nested array is copied on read, so the copy can be changed independently.
function evaluateIndex(
  target: Expr,
  index: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const container = readContainer(target, scope, evaluateRule);

  if (!container.ok) {
    return container;
  }

  if (!Array.isArray(container.value)) {
    return typeMismatchAt(where, "an array", typeName(container.value));
  }

  const slot = resolveSlot(
    index,
    container.value.length,
    where,
    scope,
    evaluateRule,
  );

  if (!slot.ok) {
    return slot;
  }

  const element = container.value[slot.value];

  return ok(Array.isArray(element) ? [...element] : (element ?? 0));
}

// A record literal evaluates its fields in order. A field may not hold a reference that would outlive its target.
function evaluateRecord(
  fields: RecordField[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<RecordValue, TuffError> {
  return fields.reduce<Result<RecordValue, TuffError>>(
    (acc, field) => {
      if (!acc.ok) {
        return acc;
      }

      const value = evaluateRule(field.value, scope);

      if (!value.ok) {
        return value;
      }

      if (isVoid(value.value)) {
        return typeMismatchAt(where, "a value other than Void", "a Void");
      }

      if (escapes(value.value, scope)) {
        return referenceEscapesAt(where);
      }

      return ok({
        kind: "record",
        fields: new Map<string, Value>([
          ...acc.value.fields,
          [field.name, value.value],
        ]),
      });
    },
    ok({ kind: "record", fields: new Map<string, Value>() }),
  );
}

// Reading a field copies any array in it, so the copy can change without touching the record.
function evaluateField(
  target: Expr,
  name: string,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  return withContainer(target, scope, evaluateRule, (container) => {
    if (!isRecord(container)) {
      return typeMismatchAt(where, "a record", typeName(container));
    }

    const field = container.fields.get(name);

    return field === undefined
      ? fieldNotFoundAt(where, name, [...container.fields.keys()])
      : ok(copyValue(field));
  });
}

// pt.x = value; replaces the record in its mut binding with a copy that has the new field value.

function readWithoutMoving(
  name: string,
  where: ErrorWhere,
  scope: Scope | undefined,
): Result<Value, TuffError> {
  const cell = findCell(name, where, scope);

  return cell.ok ? ok(cell.value.value) : cell;
}

function evaluateRef(
  name: string,
  mutable: boolean,
  where: ErrorWhere,
  scope: Scope | undefined,
): Result<Value, TuffError> {
  const found = lookup(name, scope);

  if (found === undefined) {
    return functionReference(name, mutable, where, scope);
  }

  if (mutable && !found.mutable) {
    return immutableAssignmentAt({ index: where.index, text: name });
  }

  return ok({ kind: "reference", target: found, mutable });
}

function evaluateDeref(
  operand: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const inner = evaluateRule(operand, scope);

  if (!inner.ok) {
    return inner;
  }

  if (!isReference(inner.value)) {
    return typeMismatchAt(where, "a reference", typeName(inner.value));
  }

  const target = inner.value.target;

  if (target.cell.moved) {
    return useAfterMoveAt({ index: where.index, text: target.name });
  }

  const value = target.cell.value;

  return ok(Array.isArray(value) ? [...value] : value);
}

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

  return ok({
    kind: "record",
    fields: new Map<string, Value>(bindings.map((binding) => [binding.name, copyValue(binding.cell.value)] as const)),
  });
}

// One rule per expression kind. The interface makes the table cover every kind.
interface KindRules {
  void: KindRule<"void">;
  this: KindRule<"this">;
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
  void: () => ok<Value>({ kind: "void" }),
  this: (expr, scope) => evaluateThis(expr.where, scope),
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
