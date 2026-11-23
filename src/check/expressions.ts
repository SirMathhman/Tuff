import { type Annotation, type CompareOp, type Expr, type FieldCallNode, type Link, type RecordField, type Statement } from "../ast.ts";
import { type ErrorWhere, type Result, type TuffError, ok } from "../errors.ts";
import { fieldNotFoundAt, immutableAssignmentAt, missingFieldAt, typeMismatchAt, undeclaredTypeAt, undefinedNameAt, undefinedStructAt } from "../error-builders.ts";
import { type Env, lookupFrame, visibleFrames, withTarget } from "./env.ts";
import { type FunctionType, UNKNOWN, compatible, describeType, fieldTypes, fromAnnotation, isUnsigned, matchesAnnotationType, scalarType, signatureOf, type SType } from "../types.ts";

/**
 * The statement-list check a block uses. It is passed in rather than imported, so the expression rules and the statement rules never call each other by name.
 */
export interface CheckRules {
  /** Checks a statement list in an environment, and returns the environment the list leaves behind. */
  statements: (statements: Statement[], env: Env) => Result<Env, TuffError>;
  /** Checks a nested statement list, such as a block expression's, whose plain-number bindings may be assigned inside it. */
  nested: (statements: Statement[], env: Env) => Result<Env, TuffError>;
}

const STATEMENT_FUNCTION = "a function declared among statements";

/**
 * Finds the static type of an expression, reporting every static error inside it, including errors in branches that do not run.
 * @param expr - The expression to check.
 * @param env - The static environment the expression is checked in.
 * @param rules - The statement-list check a block uses.
 * @returns The static type, which is unknown when it depends on running the program, or the first static error.
 */
export function typeOf(expr: Expr, env: Env, rules: CheckRules): Result<SType, TuffError> {
  if (expr.kind === "number") {
    return ok({ kind: "number" });
  }

  if (expr.kind === "int") {
    return ok(scalarType(expr.type));
  }

  if (expr.kind === "boolean") {
    return ok({ kind: "bool" });
  }

  if (expr.kind === "string") {
    return ok({ kind: "string" });
  }

  if (expr.kind === "void") {
    return ok({ kind: "void" });
  }

  if (expr.kind === "this") {
    return ok({ kind: "record", struct: undefined, fields: new Map<string, SType>(visibleFrames(env).map((frame) => [frame.name, frame.type] as const)) });
  }

  return typeOfComposite(expr, env, rules);
}

function typeOfComposite(expr: Expr, env: Env, rules: CheckRules): Result<SType, TuffError> {
  if (expr.kind === "fieldCall") {
    return fieldCallType(expr, env, rules);
  }

  if (expr.kind === "reference") {
    const frame = lookupFrame(env, expr.name);

    if (frame === undefined) {
      return undefinedNameAt(expr.where);
    }

    return frame.callOnly ? typeMismatchAt(expr.where, "a value", STATEMENT_FUNCTION) : ok(frame.type);
  }

  if (expr.kind === "ref") {
    return borrowType(expr.name, expr.mutable, expr.where, env);
  }

  if (expr.kind === "deref") {
    return derefType(expr.operand, expr.where, env, rules);
  }

  if (expr.kind === "negate") {
    return negateType(expr.operand, expr.where, env, rules);
  }

  if (expr.kind === "not") {
    return notType(expr.operand, expr.where, env, rules);
  }

  if (expr.kind === "chain") {
    return expr.links.reduce<Result<SType, TuffError>>((acc, link) => {
      if (!acc.ok) {
        return acc;
      }

      const right = typeOf(link.operand, env, rules);

      return right.ok ? combineTypes(link, acc.value, right.value) : right;
    }, typeOf(expr.first, env, rules));
  }

  return typeOfStructured(expr, env, rules);
}

function typeOfStructured(expr: Expr, env: Env, rules: CheckRules): Result<SType, TuffError> {
  if (expr.kind === "logical") {
    return logicalType(expr.left, expr.right, expr.where, env, rules);
  }

  if (expr.kind === "compare") {
    return compareType(expr.op, expr.left, expr.right, expr.where, env, rules);
  }

  if (expr.kind === "if") {
    return ifType(expr.condition, expr.then, expr.otherwise, expr.where, env, rules);
  }

  if (expr.kind === "block") {
    const inner = rules.nested(expr.statements, withTarget(env, { kind: "none" }));

    return inner.ok ? typeOf(expr.result, inner.value, rules) : inner;
  }

  if (expr.kind === "array") {
    return arrayType(expr.elements, expr.where, env, rules);
  }

  if (expr.kind === "index") {
    return indexType(expr.target, expr.index, expr.where, env, rules);
  }

  if (expr.kind === "record") {
    const given = fieldValueTypes(expr.fields, env, rules);

    return given.ok ? ok({ kind: "record", struct: undefined, fields: given.value }) : given;
  }

  if (expr.kind === "construct") {
    return constructType(expr.name, expr.fields, expr.where, env, rules);
  }

  if (expr.kind === "field") {
    return fieldType(expr.target, expr.name, expr.where, env, rules);
  }

  if (expr.kind === "is") {
    return isType(expr.value, expr.annotation, expr.where, env, rules);
  }

  if (expr.kind === "call") {
    return callType(expr.name, expr.args, expr.where, env, rules);
  }

  return ok(UNKNOWN);
}

function borrowType(name: string, mutable: boolean, where: ErrorWhere, env: Env): Result<SType, TuffError> {
  const frame = lookupFrame(env, name);

  if (frame !== undefined) {
    if (frame.callOnly) {
      return typeMismatchAt(where, "a binding", STATEMENT_FUNCTION);
    }

    if (mutable && !frame.mutable) {
      return immutableAssignmentAt({ index: where.index, text: name });
    }

    return ok({ kind: "reference", target: frame.type, mutable, depth: frame.depth });
  }

  const decl = env.functions.find((candidate) => candidate.name === name);

  if (decl === undefined) {
    return undefinedNameAt(where);
  }

  return mutable ? typeMismatchAt(where, "a binding", "a function") : ok(signatureOf(decl, env.structs, env.returnTypes.get(decl.name)));
}

function derefType(operand: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const inner = typeOf(operand, env, rules);

  if (!inner.ok || inner.value.kind === "unknown") {
    return inner.ok ? ok(UNKNOWN) : inner;
  }

  return inner.value.kind === "reference" ? ok(inner.value.target) : typeMismatchAt(where, "a reference", describeType(inner.value));
}

function negateType(operand: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const inner = typeOf(operand, env, rules);

  if (!inner.ok) {
    return inner;
  }

  const type = inner.value;

  if (type.kind === "unknown" || type.kind === "number") {
    return ok(type);
  }

  if (type.kind === "int") {
    return isUnsigned(type.type) ? typeMismatchAt(where, "a number or a signed integer", describeType(type)) : ok(type);
  }

  return typeMismatchAt(where, "a number", describeType(type));
}

function notType(operand: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const inner = typeOf(operand, env, rules);

  if (!inner.ok) {
    return inner;
  }

  return isBoolOrUnknown(inner.value) ? ok({ kind: "bool" }) : typeMismatchAt(where, "a boolean", describeType(inner.value));
}

function combineTypes(link: Link, left: SType, right: SType): Result<SType, TuffError> {
  if (left.kind === "unknown" || right.kind === "unknown") {
    return ok(UNKNOWN);
  }

  if (left.kind === "int" || right.kind === "int") {
    if (left.kind === "int" && (right.kind === "number" || (right.kind === "int" && right.type === left.type))) {
      return ok(left);
    }

    if (right.kind === "int" && left.kind === "number") {
      return ok(right);
    }

    return typeMismatchAt(link.where, describeType(left), describeType(right));
  }

  if (left.kind !== "number") {
    return typeMismatchAt(link.where, "a number", describeType(left));
  }

  if (right.kind !== "number") {
    return typeMismatchAt(link.where, "a number", describeType(right));
  }

  return ok({ kind: "number" });
}

function logicalType(left: Expr, right: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const pair = typesOfPair(left, right, env, rules);

  if (!pair.ok) {
    return pair;
  }

  const [leftType, rightType] = pair.value;

  if (!isBoolOrUnknown(leftType)) {
    return typeMismatchAt(where, "a boolean", describeType(leftType));
  }

  if (!isBoolOrUnknown(rightType)) {
    return typeMismatchAt(where, "a boolean", describeType(rightType));
  }

  return ok({ kind: "bool" });
}

// Finds the static types of two operands, left first.
function typesOfPair(left: Expr, right: Expr, env: Env, rules: CheckRules): Result<[SType, SType], TuffError> {
  const leftType = typeOf(left, env, rules);

  if (!leftType.ok) {
    return leftType;
  }

  const rightType = typeOf(right, env, rules);

  return rightType.ok ? ok([leftType.value, rightType.value]) : rightType;
}

function compareType(op: CompareOp, left: Expr, right: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const pair = typesOfPair(left, right, env, rules);

  return pair.ok ? comparable(op, pair.value[0], pair.value[1], where) : pair;
}

function comparable(op: CompareOp, left: SType, right: SType, where: ErrorWhere): Result<SType, TuffError> {
  if (left.kind === "unknown" || right.kind === "unknown") {
    return ok({ kind: "bool" });
  }

  if (left.kind === "int" || right.kind === "int") {
    return left.kind === "int" && right.kind === "int" && left.type === right.type ? ok({ kind: "bool" }) : typeMismatchAt(where, describeType(left), describeType(right));
  }

  const object = [left, right].find(isObjectType);

  if (object !== undefined) {
    return typeMismatchAt(where, "a number, boolean, or string", describeType(object));
  }

  if (op === "==" || op === "!=") {
    return left.kind === right.kind ? ok({ kind: "bool" }) : typeMismatchAt(where, describeType(left), describeType(right));
  }

  if (left.kind !== "number") {
    return typeMismatchAt(where, "a number", describeType(left));
  }

  return right.kind === "number" ? ok({ kind: "bool" }) : typeMismatchAt(where, "a number", describeType(right));
}

function ifType(condition: Expr, then: Expr, otherwise: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const test = typeOf(condition, env, rules);

  if (!test.ok) {
    return test;
  }

  if (!isBoolOrUnknown(test.value)) {
    return typeMismatchAt(where, "a boolean condition", describeType(test.value));
  }

  const thenType = typeOf(then, env, rules);

  if (!thenType.ok) {
    return thenType;
  }

  const otherType = typeOf(otherwise, env, rules);

  if (!otherType.ok) {
    return otherType;
  }

  const known = thenType.value.kind !== "unknown" && otherType.value.kind !== "unknown" && compatible(thenType.value, otherType.value);

  return ok(known ? thenType.value : UNKNOWN);
}

function arrayType(elements: Expr[], where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const types = elements.reduce<Result<SType[], TuffError>>((acc, element) => {
    if (!acc.ok) {
      return acc;
    }

    const type = typeOf(element, env, rules);

    if (!type.ok) {
      return type;
    }

    const first = acc.value[0];

    if (first !== undefined && !compatible(first, type.value)) {
      return typeMismatchAt(where, describeType(first), describeType(type.value));
    }

    return ok([...acc.value, type.value]);
  }, ok([]));

  return types.ok ? ok({ kind: "array", element: types.value[0] ?? UNKNOWN, length: types.value.length }) : types;
}

function indexType(target: Expr, index: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const container = typeOf(target, env, rules);

  if (!container.ok) {
    return container;
  }

  const position = typeOf(index, env, rules);

  if (!position.ok) {
    return position;
  }

  if (position.value.kind !== "unknown" && position.value.kind !== "number") {
    return typeMismatchAt(where, "a number", describeType(position.value));
  }

  if (container.value.kind === "unknown") {
    return ok(UNKNOWN);
  }

  return container.value.kind === "array" ? ok(container.value.element) : typeMismatchAt(where, "an array", describeType(container.value));
}

function constructType(name: string, fields: RecordField[], where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const decl = env.structs.get(name);

  if (decl === undefined) {
    return undefinedStructAt(where, name);
  }

  const given = fieldValueTypes(fields, env, rules);

  if (!given.ok) {
    return given;
  }

  const missing = decl.fields.filter((field) => !given.value.has(field.name)).map((field) => field.name);

  if (missing.length > 0) {
    return missingFieldAt(where, name, missing);
  }

  const extra = [...given.value.keys()].find((key) => !decl.fields.some((field) => field.name === key));

  if (extra !== undefined) {
    return fieldNotFoundAt(where, extra, decl.fields.map((field) => field.name));
  }

  const wrong = decl.fields.find((field) => {
    const value = given.value.get(field.name);

    return value !== undefined && !matchesAnnotationType(value, fromAnnotation(field.annotation, env.structs));
  });

  if (wrong !== undefined) {
    const expected = fromAnnotation(wrong.annotation, env.structs);

    return typeMismatchAt(where, describeType(expected), describeType(given.value.get(wrong.name) ?? UNKNOWN));
  }

  return ok({ kind: "record", struct: name, fields: fieldTypes(decl, env.structs) });
}

function fieldType(target: Expr, name: string, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const record = typeOf(target, env, rules);

  if (!record.ok || record.value.kind === "unknown") {
    return record.ok ? ok(UNKNOWN) : record;
  }

  if (record.value.kind !== "record") {
    return typeMismatchAt(where, "a record", describeType(record.value));
  }

  const field = record.value.fields.get(name);

  return field === undefined ? fieldNotFoundAt(where, name, [...record.value.fields.keys()]) : ok(field);
}

// A call of a function held in a record field: the field must be a function type, and the arguments must match it.
function fieldCallType(expr: FieldCallNode, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const target = typeOf(expr.target, env, rules);

  if (!target.ok) {
    return target;
  }

  if (target.value.kind === "unknown") {
    return checkArguments(expr.args, env, rules);
  }

  if (target.value.kind !== "record") {
    return typeMismatchAt(expr.where, "a record", describeType(target.value));
  }

  const field = target.value.fields.get(expr.name);

  if (field === undefined) {
    return fieldNotFoundAt(expr.where, expr.name, [...target.value.fields.keys()]);
  }

  return field.kind === "function" ? checkCall(field, expr.args, expr.where, env, rules) : typeMismatchAt(expr.where, "a function", describeType(field));
}

function callType(name: string, args: Expr[], where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const frame = lookupFrame(env, name);

  if (frame !== undefined) {
    if (frame.type.kind === "function") {
      return checkCall(frame.type, args, where, env, rules);
    }

    return frame.type.kind === "unknown" ? checkArguments(args, env, rules) : typeMismatchAt(where, "a function", describeType(frame.type));
  }

  const decl = env.functions.find((candidate) => candidate.name === name);

  return decl === undefined ? undefinedNameAt(where) : checkCall(signatureOf(decl, env.structs, env.returnTypes.get(decl.name)), args, where, env, rules);
}

function checkCall(signature: FunctionType, args: Expr[], where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  if (args.length !== signature.params.length) {
    return typeMismatchAt(where, argumentCount(signature.params.length), argumentCount(args.length));
  }

  const checked = args.reduce<Result<undefined, TuffError>>((acc, arg, index) => {
    if (!acc.ok) {
      return acc;
    }

    const actual = typeOf(arg, env, rules);
    const expected = signature.params[index];

    if (!actual.ok) {
      return actual;
    }

    return expected === undefined || matchesAnnotationType(actual.value, expected) ? ok(undefined) : typeMismatchAt(where, describeType(expected), describeType(actual.value));
  }, ok(undefined));

  return checked.ok ? ok(signature.returns ?? UNKNOWN) : checked;
}

function checkArguments(args: Expr[], env: Env, rules: CheckRules): Result<SType, TuffError> {
  return args.reduce<Result<SType, TuffError>>((acc, arg) => {
    if (!acc.ok) {
      return acc;
    }

    const type = typeOf(arg, env, rules);

    return type.ok ? ok(UNKNOWN) : type;
  }, ok(UNKNOWN));
}

function fieldValueTypes(fields: RecordField[], env: Env, rules: CheckRules): Result<Map<string, SType>, TuffError> {
  return fields.reduce<Result<Map<string, SType>, TuffError>>((acc, field) => {
    if (!acc.ok) {
      return acc;
    }

    const type = typeOf(field.value, env, rules);

    return type.ok ? ok(new Map(acc.value).set(field.name, type.value)) : type;
  }, ok(new Map<string, SType>()));
}

function isBoolOrUnknown(type: SType): boolean {
  return type.kind === "bool" || type.kind === "unknown";
}

function isObjectType(type: SType): boolean {
  return type.kind === "array" || type.kind === "record" || type.kind === "reference" || type.kind === "function" || type.kind === "void";
}

function argumentCount(count: number): string {
  return count === 1 ? "1 argument" : `${count} arguments`;
}

// A type test: a declared struct name, or a function name standing for its result type. A Void operand is a TypeMismatch.
function isType(value: Expr, annotation: Annotation, where: ErrorWhere, env: Env, rules: CheckRules): Result<SType, TuffError> {
  const named = typeof annotation !== "string" && annotation.kind === "struct" && !env.structs.has(annotation.name) ? annotation.name : undefined;

  if (named !== undefined && !env.functions.some((decl) => decl.name === named)) {
    return undeclaredTypeAt(where, named);
  }

  const operand = typeOf(value, env, rules);

  if (!operand.ok) {
    return operand;
  }

  if (operand.value.kind === "void") {
    return typeMismatchAt(where, "a value other than Void", "a Void");
  }

  const result = named === undefined ? undefined : env.returnTypes.get(named);

  if (named !== undefined && (result === undefined || result.kind === "unknown" || result.kind === "function")) {
    return typeMismatchAt(where, "a function with a known result type that is not a function", named);
  }

  return ok({ kind: "bool" });
}
