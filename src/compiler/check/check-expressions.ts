import type {
  ArrayLiteral,
  BinaryExpression,
  BlockExpression,
  Expression,
  IfExpression,
  NamedViewExpression,
  Statement,
  StructField,
  StructLiteral,
  StructLiteralField,
  UnaryExpression,
} from "../ast.ts";
import type { CheckResult, ElementKind } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { isQualified } from "../namespace.ts";
import { checkAnnotationWithHead } from "../annotations.ts";
import { lookup } from "../scopes.ts";
import {
  checkEqualityOperands,
  checkIfBranches,
  checkIfCondition,
  checkOperandKinds,
  elementKind,
  fail,
  foldableValue,
  INTEGER_RANGES,
  tagOf,
} from "../kinds.ts";
import {
  containsTypeParam,
  instantiateStructTypeParams,
  substituteTypeParams,
} from "./generics.ts";
import {
  checkIndexExpression,
  checkMemberExpression,
} from "./check-access.ts";
import { checkAssignExpression, useOfMoved } from "./check-assignments.ts";
import { checkCallExpression } from "./check-calls.ts";
import type { ExpressionDispatcher } from "./check-patterns.ts";
import {
  checkIsExpression,
  checkMatchExpression,
  checkPatternIs,
} from "./check-patterns.ts";
import {
  checkBorrowExpression,
  checkDerefExpression,
} from "./check-references.ts";

// The statement checker and the function registrar, supplied by checker.ts
// so the block-expression dependency never imports it: the expression
// checker reaches the statement checker through this parameter, keeping the
// file-level import graph a DAG (checker → check-expressions only).
type StatementChecker = (
  statement: Statement,
  scopes: Map<string, Binding>[],
  structs: StructTable
) => CheckResult<ValueType>;

type FunctionRegistrar = (
  statements: Statement[],
  scopes: Map<string, Binding>[]
) => CheckResult<undefined>;

// The checker context: the factory's two injected parameters plus the
// dispatcher it builds, threaded through the per-kind helpers that
// recurse through the dispatcher or check a block's statements, and
// through the pattern checks, which recurse through the dispatcher
// alone. The helpers hold no other state — scopes and structs travel
// as parameters — so the context is the whole of what the factory's
// closure used to carry.
interface CheckerContext {
  checkStatement: StatementChecker;
  registerFunctions: FunctionRegistrar;
  dispatch: ExpressionDispatcher;
}

// X.this: an object's record — wherever the name resolves, bare or
// qualified, inside a member or outside it — or, for a function name,
// the view bare this reads inside the body of the function named X:
// the program's view for a top-level function, its stamped chain view
// for one nested beyond the top level. The view form's name must
// resolve to a function declaration: a let is no declaration even when
// it holds a function value, so the binding's declaration must carry
// the written name itself. The object form's binding carries the
// object declaration. The resolved declaration rides the node — the
// emitter reads its view list, the record's out bindings, or the
// object's getter call after every stamp is written, so a reference
// checked before its declaration's body still emits the declaration's
// view or record.
function checkNamedView(
  expression: NamedViewExpression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const binding = lookup(expression.name, scopes);
  // An object's name reads its record: the record form is the one rule
  // wherever the name resolves — the one cached instance, inside a
  // member or outside it — and a qualified name joins, the object's
  // qualified name being a name that resolves like any other.
  const objectDecl = binding?.objectDecl;
  if (objectDecl !== undefined) {
    expression.viewOf = objectDecl;
    return { isOk: true, value: undefined };
  }
  if (isQualified(expression.name)) {
    return fail(
      `The Tuff program asks for the view of '${expression.name}' through ${expression.name}.this, which is not a view form`,
      `The ${expression.name}.this form names the view bare this reads inside the body of the function X declares, and X is a function declared by its bare name; '${expression.name}' is a qualified name — a namespaced function's body reads the program's view, which bare this and global.this reach`,
      `Read the view through bare this or global.this inside the function, or name a function declared by a bare name in the X.this form`
    );
  }
  if (binding === undefined) {
    return fail(
      `The Tuff program refers to an undefined name: '${expression.name}'`,
      "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
      "Declare the name with let before using it, or replace it with a name that resolves"
    );
  }
  const decl = binding.functionDecl;
  if (decl === undefined || decl.name !== expression.name) {
    return fail(
      `The Tuff program asks for the view of '${expression.name}' through ${expression.name}.this, which is not a function`,
      `The ${expression.name}.this form names the view bare this reads inside the body of the function named ${expression.name}; '${expression.name}' resolves to no function declaration — a let, even one holding a function value, is no declaration — and only a function's scope has a view`,
      `Name a declared function in the ${expression.name}.this form, or read a view another way: bare this for the enclosing function's, global.this for the program's`
    );
  }
  expression.viewOf = decl;
  return { isOk: true, value: undefined };
}

// The read-before-assignment failure: a let declaration written without
// an initializer holds no value until its first assignment initializes
// it, so every read of it standing before any assignment is this
// defect.
function readBeforeAssigned(name: string): CheckResult<never> {
  return fail(
    `The Tuff program reads '${name}' before any assignment initializes it`,
    `A let declaration written without an initializer holds no value until its first assignment — the assignment is what initializes it — and this read of '${name}' stands before any assignment to it`,
    `Assign '${name}' before reading it, or give the declaration an initializer`
  );
}

/**
 * Creates the expression checker, wired to checker.ts's statement checker
 * and function registrar. The block-expression bridge: a block expression's
 * statements are checked by the statement checker and its function
 * declarations are hoisted by the registrar, both reached through the
 * factory's parameters rather than an import. The parameters ride a
 * checker context built once and threaded through the per-kind helpers;
 * the context also carries the dispatcher the pattern checks recurse
 * through — the closure the factory returns, closing over the context —
 * so the factory holds no state of its own.
 * @param checkStatement - checks a single statement in a scope
 * @param registerFunctions - hoists a statement list's function declarations
 * @returns the expression dispatcher
 */
export function createExpressionChecker(
  checkStatement: StatementChecker,
  registerFunctions: FunctionRegistrar
) {
  const ctx: CheckerContext = {
    checkStatement: checkStatement,
    registerFunctions: registerFunctions,
    // The dispatcher the pattern checks recurse through: the factory's
    // returned checkExpression, closing over the context it stands in —
    // the self-reference defers to the first call, after the context is
    // built.
    dispatch: (
      expression: Expression,
      scopes: Map<string, Binding>[],
      structs: StructTable
    ) => checkExpression(expression, scopes, structs, ctx),
  };
  return { checkExpression: ctx.dispatch };
}

// The kind dispatcher: each expression kind has a helper of its own; the
// literal kinds carry no defect the checker can see.
function checkExpression(
  expression: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.kind === "assign") {
    return checkAssignExpression(
      expression,
      scopes,
      structs,
      ctx.dispatch
    );
  }
  if (expression.kind === "borrow") {
    return checkBorrowExpression(expression, scopes, structs, ctx.dispatch);
  }
  if (expression.kind === "deref") {
    return checkDerefExpression(expression, scopes, structs, ctx.dispatch);
  }
  if (expression.kind === "blockExpr") {
    return checkBlockExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "identifier") {
    // The bare this reads the program's live top-level scope object —
    // the view the emission builds — never a binding: a let, parameter,
    // or fn named this does not read through it. The view is a value
    // the checker cannot type, so it suits every kind like any other
    // untypeable operand.
    if (expression.name === "this") return { isOk: true, value: undefined };
    const binding = lookup(expression.name, scopes);
    if (binding === undefined) {
      return fail(
        `The Tuff program refers to an undefined name: '${expression.name}'`,
        "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
        "Declare the name with let before using it, or replace it with a name that resolves"
      );
    }
    // A binding that moved its array or struct into another name holds
    // nothing: every read of it is the use-after-move defect.
    if (binding.movedInto !== undefined) {
      return useOfMoved(expression.name, binding.movedInto, "uses");
    }
    // A declaration written without an initializer holds no value until
    // its first assignment initializes it: every read standing before
    // any assignment is the read-before-assignment defect.
    if (!binding.initialized) {
      return readBeforeAssigned(expression.name);
    }
    // A function name reads as a plain value: a function value carries
    // no tag and is not a reference, so its value type is undefined.
    return { isOk: true, value: binding.type };
  }
  if (expression.kind === "namedView") {
    return checkNamedView(expression, scopes);
  }
  if (expression.kind === "unary") {
    return checkUnaryExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "binary") {
    return checkBinaryExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "call") {
    return checkCallExpression(expression, scopes, structs, ctx.dispatch);
  }
  if (expression.kind === "member") {
    return checkMemberExpression(expression, scopes, structs, ctx.dispatch);
  }
  if (expression.kind === "index") {
    return checkIndexExpression(expression, scopes, structs, ctx.dispatch);
  }
  if (expression.kind === "array") {
    return checkArrayExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "structLiteral") {
    return checkStructLiteralExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "if") {
    return checkIfExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "match") {
    return checkMatchExpression(expression, scopes, structs, ctx.dispatch);
  }
  if (expression.kind === "is") {
    return checkIsExpression(expression, scopes, structs, ctx.dispatch);
  }
  return { isOk: true, value: undefined };
}

// A block in expression position: its value is its final expression's.
function checkBlockExpression(
  expression: BlockExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.statements.length === 0) {
    return fail(
      "The Tuff block does not end in an expression",
      "A block's value is its final expression's value; this block is empty and has no value",
      "End the block with an expression"
    );
  }
  const last = expression.statements[expression.statements.length - 1];
  if (last === undefined || last.kind !== "expr") {
    return fail(
      "The Tuff block does not end in an expression",
      "A block's value is its final expression's value; this block ends in something else",
      "End the block with an expression"
    );
  }
  scopes.push(new Map());
  // Hoisting: a function declared inside this block is in scope for every
  // statement in the block, including the ones that come before it.
  const registered = ctx.registerFunctions(expression.statements, scopes);
  if (!registered.isOk) {
    scopes.pop();
    return registered;
  }
  let valueType: ValueType = undefined;
  for (const statement of expression.statements) {
    const checked =
      statement === last
        ? checkExpression(statement.expression, scopes, structs, ctx)
        : ctx.checkStatement(statement, scopes, structs);
    if (!checked.isOk) {
      scopes.pop();
      return checked;
    }
    if (statement === last) valueType = checked.value;
  }
  scopes.pop();
  return { isOk: true, value: valueType };
}

// A unary operator: the operand is walked, and !, +, - check its kind
// against the operator table.
function checkUnaryExpression(
  expression: UnaryExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const operand = checkExpression(expression.operand, scopes, structs, ctx);
  if (!operand.isOk) return operand;
  const kinds = checkOperandKinds(expression.op, [expression.operand]);
  if (!kinds.isOk) return kinds;
  const overflow = checkLiteralOverflow(expression);
  if (!overflow.isOk) return overflow;
  return { isOk: true, value: undefined };
}

// A binary operation: both operands are walked, equality requires their
// known kinds to match, and the operator checks their kinds against the
// operator table.
function checkBinaryExpression(
  expression: BinaryExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const left = checkExpression(expression.left, scopes, structs, ctx);
  if (!left.isOk) return left;
  const right = checkExpression(expression.right, scopes, structs, ctx);
  if (!right.isOk) return right;
  const equality = checkEqualityOperands(
    expression.op,
    expression.left,
    expression.right
  );
  if (!equality.isOk) return equality;
  const kinds = checkOperandKinds(expression.op, [
    expression.left,
    expression.right,
  ]);
  if (!kinds.isOk) return kinds;
  const overflow = checkLiteralOverflow(expression);
  if (!overflow.isOk) return overflow;
  return { isOk: true, value: undefined };
}

// Tagged literal arithmetic is checked at compile time: when an arithmetic
// expression evaluates entirely from literals and its merged tag is a
// specific type, the folded value must be an integer inside that type's
// range. The generic Int tag has no range, and untagged arithmetic has
// nothing to check.
function checkLiteralOverflow(
  expression: Expression
): CheckResult<undefined> {
  const value = foldableValue(expression);
  if (value === undefined) return { isOk: true, value: undefined };
  const tag = tagOf(expression);
  if (tag === undefined || tag === "Int") {
    return { isOk: true, value: undefined };
  }
  const [min, max] = INTEGER_RANGES[tag];
  if (Number.isInteger(value) && value >= min && value <= max) {
    return { isOk: true, value: undefined };
  }
  const an = tag.startsWith("I");
  return fail(
    `The Tuff program's literal arithmetic evaluates to ${value}, which ${an ? "an" : "a"} ${tag} value cannot be`,
    `${an ? "An" : "A"} ${tag} value is an integer from ${min} to ${max}; this expression evaluates from literals alone, so its value is known at compile time, and it is ${value}`,
    "Give the operands a wider type's suffix, or use operands whose result fits the type"
  );
}

// An array literal: every element is walked, and the literal must be
// homogeneous.
function checkArrayExpression(
  expression: ArrayLiteral,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  for (const element of expression.elements) {
    const checked = checkExpression(element, scopes, structs, ctx);
    if (!checked.isOk) return checked;
  }
  // Tuff arrays are homogeneous: every element must share one type.
  let firstKind: ElementKind | undefined;
  for (const element of expression.elements) {
    const kind = elementKind(element);
    if (kind === undefined) continue;
    if (firstKind === undefined) {
      firstKind = kind;
    } else if (kind !== firstKind) {
      return fail(
        `The Tuff array literal mixes element types: ${firstKind} and ${kind}`,
        "Tuff arrays are homogeneous — every element of an array must have the same type",
        "Give every element the same type, or split the values into separate arrays"
      );
    }
  }
  return { isOk: true, value: undefined };
}

// A struct literal: every field value is walked first (first-defect
// policy), keeping each value's type for the annotation check below; then
// the field list is matched against the struct declaration — no unknown
// field, no field initialized twice, no declared field left out — and
// each value is checked against its field's instantiated type with the
// same rules a let annotation applies. A generic struct's literal first
// instantiates the declaration's type parameters — from its own type
// arguments or by inference from the field initializers — and stamps
// the instantiation on the literal, so a binding it initializes carries
// it to its member reads.
function checkStructLiteralExpression(
  expression: StructLiteral,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const valueTypes: ValueType[] = [];
  for (const field of expression.fields) {
    const checked = checkExpression(field.value, scopes, structs, ctx);
    if (!checked.isOk) return checked;
    valueTypes.push(checked.value);
  }
  const decl = structs.get(expression.name);
  if (decl === undefined) {
    // prepareStructs already rejected unknown names; this is unreachable.
    return fail(
      `The Tuff program constructs the unknown struct '${expression.name}'`,
      "A struct literal's name must name a struct declared in the program; this one names none",
      "Declare the struct, or construct a value of a declared type"
    );
  }
  for (let i = 0; i < expression.fields.length; i++) {
    const field = expression.fields[i] as StructLiteralField;
    if (!decl.fields.some((declared) => declared.name === field.name)) {
      return fail(
        `The Tuff program initializes the unknown field '${field.name}' of struct '${decl.name}'`,
        `A struct literal may initialize only the fields its struct declares; '${decl.name}' declares no field '${field.name}'`,
        `Initialize only the fields '${decl.name}' declares, or declare the field in the struct`
      );
    }
    const twice = expression.fields.some(
      (other, j) => j !== i && other.name === field.name
    );
    if (twice) {
      return fail(
        `The Tuff program initializes the field '${field.name}' of struct '${decl.name}' twice`,
        "A struct literal initializes each field at most once; this literal initializes one twice",
        "Initialize each field once"
      );
    }
  }
  for (const declared of decl.fields) {
    if (!expression.fields.some((field) => field.name === declared.name)) {
      return fail(
        `The Tuff program's struct literal is missing the field '${declared.name}' of struct '${decl.name}'`,
        `A struct literal must initialize every field its struct declares; this literal omits '${decl.name}''s field '${declared.name}'`,
        `Initialize the field, or remove it from the '${decl.name}' declaration`
      );
    }
  }
  const instantiation = instantiateStructTypeParams(
    expression,
    decl,
    scopes,
    structs
  );
  if (!instantiation.isOk) return instantiation;
  const { given, unresolved } = instantiation.value;
  if (given.length > 0) {
    expression.instantiatedTypeArgs = given;
  }
  for (let i = 0; i < expression.fields.length; i++) {
    const field = expression.fields[i] as StructLiteralField;
    const declared = decl.fields.find(
      (declaredField) => declaredField.name === field.name
    ) as StructField;
    const fieldType = substituteTypeParams(
      declared.type,
      decl.typeParams,
      given
    );
    // A type parameter no initializer resolved leaves its field
    // unchecked, like any other untypeable position.
    if (containsTypeParam(fieldType, unresolved)) continue;
    const checked = checkAnnotationWithHead(
      `The Tuff program initializes the field '${field.name}' of struct '${decl.name}'`,
      fieldType,
      field.value,
      valueTypes[i],
      scopes
    );
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

// An if expression: the three parts are walked first (first-defect
// policy), then the kind rules in kinds.ts check the condition and the
// branches. A pattern is-check's condition takes checkPatternIs's
// orchestrated path instead — the pattern's names bind in the then
// branch's scope, which the plain walk does not push.
function checkIfExpression(
  expression: IfExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const conditionExpr = expression.condition;
  if (conditionExpr.kind === "is" && conditionExpr.pattern !== undefined) {
    return checkPatternIs(
      expression,
      conditionExpr,
      conditionExpr.pattern,
      scopes,
      structs,
      ctx.dispatch
    );
  }
  const condition = checkExpression(conditionExpr, scopes, structs, ctx);
  if (!condition.isOk) return condition;
  const then = checkExpression(expression.then, scopes, structs, ctx);
  if (!then.isOk) return then;
  const alternative = checkExpression(expression.alternative, scopes, structs, ctx);
  if (!alternative.isOk) return alternative;
  const conditionChecked = checkIfCondition(expression.condition);
  if (!conditionChecked.isOk) return conditionChecked;
  const branchesChecked = checkIfBranches(
    expression.then,
    expression.alternative
  );
  if (!branchesChecked.isOk) return branchesChecked;
  return { isOk: true, value: undefined };
}
