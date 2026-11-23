import { type Annotation, type Expr, type Statement } from "../ast.ts";
import { type ErrorWhere, type Result, type TuffError, ok } from "../errors.ts";
import { fieldNotFoundAt, immutableAssignmentAt, immutableFieldAt, returnOutsideFunctionAt, typeMismatchAt, undeclaredTypeAt, undefinedNameAt } from "../error-builders.ts";
import { type CheckRules, typeOf } from "./expressions.ts";
import { type Env, type Frame, bind, lookupFrame } from "./env.ts";
import { type SType, compatible, describeType, fromAnnotation, matchesAnnotationType } from "./types.ts";

/**
 * Checks a statement list: every statement is checked, including those in branches and loop bodies that do not run.
 * @param statements - The statements to check, in order.
 * @param env - The static environment the list starts in.
 * @returns The environment the list leaves behind, or the first static error.
 */
export function checkStatements(statements: Statement[], env: Env): Result<Env, TuffError> {
  return statements.reduce<Result<Env, TuffError>>((acc, statement) => (acc.ok ? checkStatement(statement, acc.value, RULES) : acc), ok(env));
}

const RULES: CheckRules = { statements: checkStatements };

function checkStatement(statement: Statement, env: Env, rules: CheckRules): Result<Env, TuffError> {
  if (statement.kind === "let") {
    return checkLet(statement.name, statement.mutable, statement.annotation, statement.value, statement.where, env, rules);
  }

  if (statement.kind === "assign") {
    return checkAssign(statement.name, statement.value, statement.where, env, rules);
  }

  if (statement.kind === "element") {
    return checkElement(statement.name, statement.index, statement.value, statement.where, env, rules);
  }

  if (statement.kind === "derefAssign") {
    return checkDerefAssign(statement.name, statement.value, statement.where, env, rules);
  }

  if (statement.kind === "fieldAssign") {
    return checkFieldAssign(statement.name, statement.field, statement.value, statement.where, env, rules);
  }

  if (statement.kind === "branch") {
    return checkBranch(statement.condition, statement.then, statement.otherwise, statement.where, env, rules);
  }

  if (statement.kind === "scope") {
    return checkBody(statement.statements, env, rules);
  }

  if (statement.kind === "while") {
    return checkWhile(statement.condition, statement.body, statement.where, env, rules);
  }

  return checkReturn(statement.value, statement.where, env, rules);
}

function checkLet(name: string, mutable: boolean, annotation: Annotation | undefined, value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  const inferred = typeOf(value, env, rules);

  if (!inferred.ok) {
    return inferred;
  }

  if (inferred.value.kind === "void") {
    return typeMismatchAt(where, "a value other than Void", "a Void");
  }

  if (annotation === undefined) {
    return ok(bind(env, name, inferred.value, mutable, false));
  }

  if (typeof annotation !== "string" && annotation.kind === "struct" && !env.structs.has(annotation.name)) {
    return undeclaredTypeAt(where, annotation.name);
  }

  const expected = fromAnnotation(annotation, env.structs);

  return matchesAnnotationType(inferred.value, expected) ? ok(bind(env, name, expected, mutable, true)) : typeMismatchAt(where, describeType(expected), describeType(inferred.value));
}

function checkAssign(name: string, value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  return withMutable(name, where, env, (frame) => {
    const actual = typeOf(value, env, rules);

    if (!actual.ok) {
      return actual;
    }

    return acceptsType(frame, actual.value) ? ok(env) : typeMismatchAt(where, describeType(frame.type), describeType(actual.value));
  });
}

function checkElement(name: string, index: Expr, value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  return withMutable(name, where, env, (frame) => checkElementWrite(frame.type, index, value, where, env, rules));
}

function checkElementWrite(holder: SType, index: Expr, value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {

  if (holder.kind !== "unknown" && holder.kind !== "array") {
    return typeMismatchAt(where, "an array", describeType(holder));
  }

  const position = checkNumber(index, where, env, rules);

  if (!position.ok) {
    return position;
  }

  const replacement = typeOf(value, env, rules);

  if (!replacement.ok) {
    return replacement;
  }

  if (holder.kind === "array" && !compatible(replacement.value, holder.element)) {
    return typeMismatchAt(where, describeType(holder.element), describeType(replacement.value));
  }

  return ok(env);
}

function checkDerefAssign(name: string, value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  const frame = lookupFrame(env, name);

  if (frame === undefined) {
    return undefinedNameAt(where);
  }

  const holder = frame.type;

  if (holder.kind !== "unknown" && holder.kind !== "reference") {
    return typeMismatchAt(where, "a reference", describeType(holder));
  }

  if (holder.kind === "reference" && !holder.mutable) {
    return immutableAssignmentAt({ index: where.index, text: name });
  }

  const replacement = typeOf(value, env, rules);

  if (!replacement.ok) {
    return replacement;
  }

  if (holder.kind === "reference" && !compatible(replacement.value, holder.target)) {
    return typeMismatchAt(where, describeType(holder.target), describeType(replacement.value));
  }

  return ok(env);
}

function checkFieldAssign(name: string, field: string, value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  return withMutable(name, where, env, (frame) => checkFieldWrite(frame.type, field, value, where, env, rules));
}

function checkFieldWrite(record: SType, field: string, value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {

  if (record.kind === "unknown") {
    const replacement = typeOf(value, env, rules);

    return replacement.ok ? ok(env) : replacement;
  }

  if (record.kind !== "record") {
    return typeMismatchAt(where, "a record", describeType(record));
  }

  const old = record.fields.get(field);

  if (old === undefined) {
    return fieldNotFoundAt(where, field, [...record.fields.keys()]);
  }

  const declared = record.struct === undefined ? undefined : env.structs.get(record.struct)?.fields.find((candidate) => candidate.name === field);

  if (declared === undefined || !declared.mutable) {
    return immutableFieldAt(where, field, record.struct);
  }

  const replacement = typeOf(value, env, rules);

  if (!replacement.ok) {
    return replacement;
  }

  return compatible(replacement.value, old) ? ok(env) : typeMismatchAt(where, describeType(old), describeType(replacement.value));
}

function checkBranch(condition: Expr, then: Statement[], otherwise: Statement[], where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  const test = checkCondition(condition, where, env, rules);

  if (!test.ok) {
    return test;
  }

  const taken = checkBody(then, env, rules);

  if (!taken.ok) {
    return taken;
  }

  return checkBody(otherwise, env, rules);
}

function checkWhile(condition: Expr, body: Statement[], where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  const test = checkCondition(condition, where, env, rules);

  return test.ok ? checkBody(body, env, rules) : test;
}

// A nested body runs in a scope of its own, so its bindings do not outlive it; the environment it started in is kept.
function checkBody(statements: Statement[], env: Env, rules: CheckRules): Result<Env, TuffError> {
  const inner = rules.statements(statements, env);

  return inner.ok ? ok(env) : inner;
}

function checkReturn(value: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<Env, TuffError> {
  const actual = typeOf(value, env, rules);

  if (!actual.ok) {
    return actual;
  }

  if (env.target.kind === "none") {
    return returnOutsideFunctionAt(where);
  }

  const returns = env.target.returns;

  if (returns === undefined) {
    return ok(env);
  }

  if (returns.kind === "void") {
    return actual.value.kind === "void" || actual.value.kind === "unknown" ? ok(env) : typeMismatchAt(where, "a Void", describeType(actual.value));
  }

  return compatible(actual.value, returns) ? ok(env) : typeMismatchAt(where, describeType(returns), describeType(actual.value));
}

// An annotated binding keeps its array length; an unannotated one only keeps its element type.
function acceptsType(frame: Frame, value: SType): boolean {
  return frame.annotated ? matchesAnnotationType(value, frame.type) : compatible(value, frame.type);
}

// Runs a write on a binding that must exist and be declared mut.
function withMutable(name: string, where: ErrorWhere, env: Env, write: (frame: Frame) => Result<Env, TuffError>): Result<Env, TuffError> {
  const frame = mutableFrame(name, where, env);

  return frame.ok ? write(frame.value) : frame;
}

// The binding a write targets: it must exist and be declared mut.
function mutableFrame(name: string, where: ErrorWhere, env: Env): Result<Frame, TuffError> {
  const frame = lookupFrame(env, name);

  if (frame === undefined) {
    return undefinedNameAt(where);
  }

  return frame.mutable ? ok(frame) : immutableAssignmentAt(where);
}

// A condition must be a boolean, or a type the checker cannot decide.
function checkCondition(condition: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<undefined, TuffError> {
  const test = typeOf(condition, env, rules);

  if (!test.ok) {
    return test;
  }

  return test.value.kind === "bool" || test.value.kind === "unknown" ? ok(undefined) : typeMismatchAt(where, "a boolean condition", describeType(test.value));
}

// An index must be a plain number, or a type the checker cannot decide.
function checkNumber(index: Expr, where: ErrorWhere, env: Env, rules: CheckRules): Result<undefined, TuffError> {
  const position = typeOf(index, env, rules);

  if (!position.ok) {
    return position;
  }

  return position.value.kind === "number" || position.value.kind === "unknown" ? ok(undefined) : typeMismatchAt(where, "a number", describeType(position.value));
}
