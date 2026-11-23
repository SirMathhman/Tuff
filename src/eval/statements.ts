import { type AssignStatement, type Expr, type FieldAssignStatement, type Statement, type BranchStatement, type LetStatement, type ReturnStatement } from "../ast.ts";
import { type ErrorWhere, type Result, type TuffError, ok } from "../errors.ts";
import { structTableOf, matchesAnnotation, annotationName, lookup, acceptsValue, expectedName, findCell } from "./bindings.ts";
import { type Scope, type Value, typeName, escapes, asNumber, sameType, isRecord, isReference, isVoid } from "./values.ts";
import { typeMismatchAt, undeclaredTypeAt, referenceEscapesAt, undefinedNameAt, immutableAssignmentAt, indexOutOfRangeAt, useAfterMoveAt, fieldNotFoundAt, immutableFieldAt, returnOutsideFunctionAt } from "../error-builders.ts";

export type EvalRule = (
  expr: Expr,
  scope: Scope | undefined,
) => Result<Value, TuffError>;

// Runs a list of statements, returning the scope they leave behind.
/**
 * What a statement leaves behind: the scope to keep running in, or a return that ends the function body.
 */
type Flow = ContinueFlow | ReturnFlow;

/**
 * The statements ran to their end, and the scope they leave behind is the one to keep using.
 */
interface ContinueFlow {
  /** The discriminant: always "continue". */
  kind: "continue";
  /** The scope the statements leave behind. */
  scope: Scope | undefined;
}

/**
 * A return statement ran, so the rest of the function body does not.
 */
interface ReturnFlow {
  /** The discriminant: always "return". */
  kind: "return";
  /** The value the return statement gave. */
  value: Value;
  /** Where the return keyword appears. */
  where: ErrorWhere;
}

type StatementsRunner = (statements: Statement[], scope: Scope | undefined, evaluateRule: EvalRule) => Result<Flow, TuffError>;

// Runs the body while the condition is true. The body's bindings end with each pass, and its
// changes to outer mut names persist. The loop is iterative, so long loops do not deepen the call stack.
function runWhile(
  condition: Expr,
  body: Statement[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
  runBody: StatementsRunner,
): Result<Flow, TuffError> {
  while (true) {
    const test = evaluateRule(condition, scope);

    if (!test.ok) {
      return test;
    }

    if (typeof test.value !== "boolean") {
      return typeMismatchAt(where, "a boolean condition", typeName(test.value));
    }

    if (!test.value) {
      return ok(continueIn(scope));
    }

    const inner = runBody(body, scope, evaluateRule);

    if (!inner.ok || inner.value.kind === "return") {
      return inner;
    }
  }
}

function runStatements(
  statements: Statement[],
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Flow, TuffError> {
  return statements.reduce<Result<Flow, TuffError>>((acc, statement) => (acc.ok && acc.value.kind === "continue" ? runStatement(statement, acc.value.scope, evaluateRule, runStatements) : acc), ok(continueIn(scope)));
}

// Runs one statement. Statements that hold other statements receive runBody, the statement-list runner, as a parameter.
function runStatement(statement: Statement, scope: Scope | undefined, evaluateRule: EvalRule, runBody: StatementsRunner): Result<Flow, TuffError> {
  if (statement.kind === "assign") {
    return continuing(assign(statement, scope, evaluateRule));
  }

  if (statement.kind === "derefAssign") {
    return continuing(assignThroughReference(statement.name, statement.value, statement.where, scope, evaluateRule));
  }

  if (statement.kind === "element") {
    return continuing(assignElement(statement.name, statement.index, statement.value, statement.where, scope, evaluateRule));
  }

  if (statement.kind === "scope") {
    return runScope(statement.statements, scope, evaluateRule, runBody);
  }

  if (statement.kind === "branch") {
    return runBranch(statement, scope, evaluateRule, runBody);
  }

  if (statement.kind === "while") {
    return runWhile(statement.condition, statement.body, statement.where, scope, evaluateRule, runBody);
  }

  if (statement.kind === "fieldAssign") {
    return continuing(assignField(statement, scope, evaluateRule));
  }

  if (statement.kind === "return") {
    return runReturn(statement, scope, evaluateRule);
  }

  return continuing(declareLet(statement, scope, evaluateRule));
}

// A nested statement block runs in the current scope, and the bindings it declares end with it.
function runScope(statements: Statement[], scope: Scope | undefined, evaluateRule: EvalRule, runBody: StatementsRunner): Result<Flow, TuffError> {
  const inner = runBody(statements, scope, evaluateRule);

  return inner.ok && inner.value.kind === "continue" ? ok(continueIn(scope)) : inner;
}

// An if statement runs the branch its condition selects, in the current scope.
function runBranch(statement: BranchStatement, scope: Scope | undefined, evaluateRule: EvalRule, runBody: StatementsRunner): Result<Flow, TuffError> {
  const condition = evaluateRule(statement.condition, scope);

  if (!condition.ok) {
    return condition;
  }

  if (typeof condition.value !== "boolean") {
    return typeMismatchAt(statement.where, "a boolean condition", typeName(condition.value));
  }

  const chosen = runBody(condition.value ? statement.then : statement.otherwise, scope, evaluateRule);

  return chosen.ok && chosen.value.kind === "continue" ? ok(continueIn(scope)) : chosen;
}

// A let statement adds a binding whose value must match its annotation and must not hold a reference that would escape.
function declareLet(statement: LetStatement, scope: Scope | undefined, evaluateRule: EvalRule): Result<Scope | undefined, TuffError> {
  const value = evaluateRule(statement.value, scope);

  if (!value.ok) {
    return value;
  }


  if (statement.annotation !== undefined && typeof statement.annotation !== "string" && statement.annotation.kind === "struct" && !structTableOf(scope).has(statement.annotation.name)) {
    return undeclaredTypeAt(statement.where, statement.annotation.name);
  }

  if (statement.annotation !== undefined && !matchesAnnotation(value.value, statement.annotation)) {
    return typeMismatchAt(statement.where, annotationName(statement.annotation), typeName(value.value));
  }

  if (isVoid(value.value)) {
    return typeMismatchAt(statement.where, "a value other than Void", "a Void");
  }

  if (escapes(value.value, scope)) {
    return referenceEscapesAt(statement.where);
  }

  return ok({
    name: statement.name,
    cell: { value: value.value, moved: false, annotation: statement.annotation },
    mutable: statement.mutable,
    parent: scope,
  });
}


function assign(
  statement: AssignStatement,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const target = lookup(statement.name, scope);

  if (target === undefined) {
    return undefinedNameAt(statement.where);
  }

  if (!target.mutable) {
    return immutableAssignmentAt(statement.where);
  }

  const value = evaluateRule(statement.value, scope);

  if (!value.ok) {
    return value;
  }

  if (!acceptsValue(target.cell, value.value)) {
    return typeMismatchAt(
      statement.where,
      expectedName(target.cell),
      typeName(value.value),
    );
  }

  if (escapes(value.value, target)) {
    return referenceEscapesAt(statement.where);
  }

  target.cell.value = value.value;
  target.cell.moved = false;

  return ok(scope);
}

// The position of an element: a number inside an array of the given length.
/**
 * The position of an element: a number inside an array of the given length.
 * @param index - The index expression.
 * @param length - The number of elements in the array.
 * @param where - The token that indexes the array.
 * @param scope - The scope to evaluate the index in.
 * @param evaluateRule - The expression rule used for the index.
 * @returns The position, or an IndexOutOfRange error.
 */
export function resolveSlot(
  index: Expr,
  length: number,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<number, TuffError> {
  const position = evaluateRule(index, scope);

  if (!position.ok) {
    return position;
  }

  const slot = asNumber(position.value, where);

  if (!slot.ok) {
    return slot;
  }

  if (slot.value < 0 || slot.value >= length) {
    return indexOutOfRangeAt(where, slot.value, length);
  }

  return ok(slot.value);
}

function assignElement(
  name: string,
  index: Expr,
  value: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const target = lookup(name, scope);

  if (target === undefined) {
    return undefinedNameAt(where);
  }

  if (!target.mutable) {
    return immutableAssignmentAt(where);
  }

  if (target.cell.moved) {
    return useAfterMoveAt(where);
  }

  const array = target.cell.value;

  if (!Array.isArray(array)) {
    return typeMismatchAt(where, "an array", typeName(array));
  }

  const slot = resolveSlot(index, array.length, where, scope, evaluateRule);

  if (!slot.ok) {
    return slot;
  }

  const replacement = evaluateRule(value, scope);

  if (!replacement.ok) {
    return replacement;
  }

  const current = array[slot.value];

  if (current !== undefined && !sameType(current, replacement.value)) {
    return typeMismatchAt(
      where,
      typeName(current),
      typeName(replacement.value),
    );
  }

  if (escapes(replacement.value, target)) {
    return referenceEscapesAt(where);
  }

  array[slot.value] = replacement.value;

  return ok(scope);
}

// pt.x = value; replaces the record in its mut binding with a copy that has the new field value.
function assignField(
  statement: FieldAssignStatement,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const holder = lookup(statement.name, scope);

  if (holder === undefined) {
    return undefinedNameAt(statement.where);
  }

  if (!holder.mutable) {
    return immutableAssignmentAt(statement.where);
  }

  const cell = findCell(statement.name, statement.where, scope);

  if (!cell.ok) {
    return cell;
  }

  const record = cell.value.value;

  if (!isRecord(record)) {
    return typeMismatchAt(statement.where, "a record", typeName(record));
  }

  const old = record.fields.get(statement.field);

  if (old === undefined) {
    return fieldNotFoundAt(statement.where, statement.field, [
      ...record.fields.keys(),
    ]);
  }

  const declared =
    record.struct === undefined
      ? undefined
      : structTableOf(scope)
          .get(record.struct)
          ?.fields.find((field) => field.name === statement.field);

  if (declared === undefined || !declared.mutable) {
    return immutableFieldAt(statement.where, statement.field, record.struct);
  }

  const replacement = evaluateRule(statement.value, scope);

  if (!replacement.ok) {
    return replacement;
  }

  if (!sameType(old, replacement.value)) {
    return typeMismatchAt(
      statement.where,
      typeName(old),
      typeName(replacement.value),
    );
  }

  if (escapes(replacement.value, holder)) {
    return referenceEscapesAt(statement.where);
  }

  cell.value.value = {
    kind: "record",
    fields: new Map<string, Value>(record.fields).set(
      statement.field,
      replacement.value,
    ),
    struct: record.struct,
  };

  return ok(scope);
}

// *name = value; writes through a mutable reference held by name.
function assignThroughReference(
  name: string,
  value: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const holder = lookup(name, scope);

  if (holder === undefined) {
    return undefinedNameAt(where);
  }

  if (!isReference(holder.cell.value)) {
    return typeMismatchAt(where, "a reference", typeName(holder.cell.value));
  }

  const reference = holder.cell.value;

  if (!reference.mutable) {
    return immutableAssignmentAt({ index: where.index, text: name });
  }

  const replacement = evaluateRule(value, scope);

  if (!replacement.ok) {
    return replacement;
  }

  const target = reference.target;

  if (!acceptsValue(target.cell, replacement.value)) {
    return typeMismatchAt(
      where,
      expectedName(target.cell),
      typeName(replacement.value),
    );
  }

  if (escapes(replacement.value, target)) {
    return referenceEscapesAt(where);
  }

  target.cell.value = replacement.value;
  target.cell.moved = false;

  return ok(scope);
}

/**
 * Runs a block's statements, then evaluates its result in the scope they leave behind.
 * @param statements - The statements of the block.
 * @param result - The expression that gives the block its value.
 * @param scope - The scope the block starts in.
 * @param evaluateRule - The expression rule used for the result.
 * @returns The value of the result, or the first error.
 */
export function evaluateBlock(
  statements: Statement[],
  result: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const inner = runStatements(statements, scope, evaluateRule);

  if (!inner.ok) {
    return inner;
  }

  if (inner.value.kind === "return") {
    return returnOutsideFunctionAt(inner.value.where);
  }

  return evaluateRule(result, inner.value.scope);
}

// The scope a statement list leaves behind, when it did not return.
function continueIn(scope: Scope | undefined): ContinueFlow {
  return { kind: "continue", scope };
}

// A statement that only changes bindings: its scope is kept, and it never returns.
function continuing(result: Result<Scope | undefined, TuffError>): Result<Flow, TuffError> {
  return result.ok ? ok(continueIn(result.value)) : result;
}

// A return statement: its value is computed in the current scope, and the rest of the body is skipped.
function runReturn(statement: ReturnStatement, scope: Scope | undefined, evaluateRule: EvalRule): Result<Flow, TuffError> {
  const value = evaluateRule(statement.value, scope);

  if (!value.ok) {
    return value;
  }

  const flow: ReturnFlow = { kind: "return", value: value.value, where: statement.where };

  return ok(flow);
}

/**
 * Runs a function body: its statements, then its result, unless a return statement leaves the body first.
 * @param statements - The statements of the body.
 * @param result - The expression that gives the body its value when no return runs.
 * @param scope - The scope the body starts in.
 * @param evaluateRule - The expression rule used for the statements and the result.
 * @returns The value the body gives, or the first error.
 */
export function evaluateFunctionBody(statements: Statement[], result: Expr, scope: Scope | undefined, evaluateRule: EvalRule): Result<Value, TuffError> {
  const inner = runStatements(statements, scope, evaluateRule);

  if (!inner.ok) {
    return inner;
  }

  if (inner.value.kind === "return") {
    return ok(inner.value.value);
  }

  return evaluateRule(result, inner.value.scope);
}
