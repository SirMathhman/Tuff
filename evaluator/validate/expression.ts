import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type {
    CallExpr,
    DerefExpr,
    Expr,
    FieldExpr,
    IndexExpr,
    LiteralExpr,
    NameExpr,
    StructLiteralExpr
} from "../ast/ast.ts";
import { fits, rangeOf } from "../ast/numeric.ts";
import { aggregateAsValue, scalarType, undeclaredName } from "./base/collection-errors";
import { enumTypeAsValue } from "./base/enum-errors";
import { moduleAsValue } from "./base/module-errors";
import { arrayAsValue, literalOutOfRange } from "./base/errors";
import { functionAsScalar, functionTypeAsValue } from "./function/value-errors";
import { lookupDefinition, lookupEnum, lookupFunction, lookupModule, lookupStatic, type Scopes } from "./base/scope";
import { type ValueType } from "./types/type-model";
import { variantType } from "./collection/enum";
import { placeType } from "./collection/place";
import { callType, structLiteralType } from "./collection/value";
import { checkMatch } from "./match.ts";
import { checkBody } from "./statement.ts";
import { chainType, compareType, ifType, negateType, notType } from "./types/operator";
import { isType } from "./types/is";
import { thisScopes } from "./base/this-scope";
import { recordType } from "./base/this-scope";
import { kindOf } from "./types/describe";

/**
 * Finds the type of a literal, and checks that a suffixed literal holds a value its type can store.
 * @param expr The literal.
 * @returns Ok with the literal's type, or Err if its value is outside its suffix's range.
 */
function literalType(expr: LiteralExpr): Result<ValueType, TuffError> {
  if (typeof expr.value === "boolean") return { ok: true, value: "boolean" };
  const { value, type } = expr.value;

  if (!fits(type, value)) {
    const range = rangeOf(type);
    return literalOutOfRange(expr.position, value, type, range.min, range.max);
  }
  return { ok: true, value: type };
}

/**
 * Finds the type of a name read as a value.
 * @param expr The name read.
 * @param outer The enclosing blocks. A this read sees every one of them except for imported modules.
 * @returns Ok with the name's type, or Err if the name is undeclared or holds a reference.
 */
function nameType(expr: NameExpr, outer: Scopes): Result<ValueType, TuffError> {
  const scopes = thisScopes(outer, expr.scope);
  const struct = lookupDefinition(scopes, expr.name);
  if (struct !== undefined) return aggregateAsValue(struct, expr.position);
  if (lookupEnum(scopes, expr.name) !== undefined) return enumTypeAsValue(expr.name, expr.position);
  if (lookupModule(scopes, expr.name) !== undefined) return moduleAsValue(expr.name, expr.position);

  const binding = lookupStatic(scopes, expr.name);
  if (binding === undefined && lookupFunction(scopes, expr.name) !== undefined) return functionAsScalar(expr.name, expr.position);
  if (binding === undefined) return undeclaredName(expr.name, expr.position);

  if (binding.kind === "reference") {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" holds a reference, and a reference cannot be used as a value.`,
      context: `the name "${expr.name}" at position ${expr.position}`,
      why: "A reference is an alias, not a value, so it cannot be combined with other values.",
      fix: `Read the value it points to with *${expr.name}.`,
    });
  }
  return scalarType(binding.type, expr.position);
}

/**
 * Finds the type of a dereference `*name`, which reads the scalar that a reference points at.
 * @param expr The dereference.
 * @param scopes The enclosing blocks.
 * @returns Ok with the referenced scalar's type, or Err if the name is not a reference to a scalar.
 */
function derefType(expr: DerefExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const binding = lookupStatic(scopes, expr.name);

  if (binding === undefined) {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" is not declared.`,
      context: `the name "${expr.name}" at position ${expr.position}`,
      why: "A dereference needs a reference, and a reference must be declared before it is used.",
      fix: "Declare a reference first, such as let r = &x;, before dereferencing it.",
    });
  }

  if (binding.kind === "scalar") {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" holds a ${kindOf(binding.type)}, not a reference.`,
      context: `the "*" applied to "${expr.name}" at position ${expr.position}`,
      why: '"*" reads through a reference, and this name holds a value instead.',
      fix: `Remove the "*", or bind a reference to it with let r = &${expr.name};.`,
    });
  }

  if (binding.target.kind === "reference") {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" refers to a reference, and only a value can be read here.`,
      context: `the "*" applied to "${expr.name}" at position ${expr.position}`,
      why: "A reference points at a value, and a reference to a reference cannot be read as a value.",
      fix: "Point the reference at a binding that holds a value.",
    });
  }
  return scalarType(binding.target.type, expr.position);
}

/**
 * Finds the scalar type of a field or element read, which must not be an array or a struct.
 * @param expr The field or element read.
 * @param scopes The enclosing blocks.
 * @returns Ok with the scalar type, or Err if the place holds an array or a struct.
 */
function scalarPlace(expr: FieldExpr | IndexExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const place = placeType(expr, scopes, checkExpr);
  if (!place.ok) return place;
  return scalarType(place.value, expr.position);
}

/**
 * Checks a struct literal used as a value. The literal is checked in full, and then rejected, since a struct is not a single value.
 * @param expr The struct literal.
 * @param scopes The enclosing blocks.
 * @returns Err describing the literal, whether its fields are wrong or it is a struct used as a value.
 */
function structLiteralAsValue(expr: StructLiteralExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const literal = structLiteralType(expr, scopes, checkExpr);
  if (!literal.ok) return literal;
  return aggregateAsValue(literal.value, expr.position);
}

/**
 * Finds the scalar type of a call, which must not give an array or a struct.
 * @param expr The call.
 * @param scopes The enclosing blocks.
 * @returns Ok with the scalar type, or Err if the call gives an array, a struct or a reference.
 */
function callAsScalar(expr: CallExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const type = callType(expr, scopes, checkExpr);
  if (!type.ok) return type;
  return scalarType(type.value, expr.position);
}

/**
 * Checks an expression in its scopes and returns the type it produces. Every branch is checked, even one that never runs.
 * @param expr The expression.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok with the type, or Err describing the first failure in source order.
 */
export function checkExpr(expr: Expr, scopes: Scopes): Result<ValueType, TuffError> {
  switch (expr.kind) {
    case "literal":
      return literalType(expr);
    case "name":
      return nameType(expr, scopes);
    case "this":
      return aggregateAsValue(recordType(scopes), expr.position);
    case "deref":
      return derefType(expr, scopes);
    case "not":
      return notType(expr, scopes, checkExpr);
    case "negate":
      return negateType(expr, scopes, checkExpr);
    case "chain":
      return chainType(expr, scopes, checkExpr);
    case "is":
      return isType(expr, scopes, checkExpr);
    case "compare":
      return compareType(expr, scopes, checkExpr);
    case "block":
      return checkBody(expr.body, scopes, checkExpr);
    case "if":
      return ifType(expr, scopes, checkExpr);
    case "match":
      return checkMatch(expr, scopes, checkExpr);
    case "array":
      return arrayAsValue(expr.position);
    case "field":
    case "index":
      return scalarPlace(expr, scopes);
    case "structLiteral":
      return structLiteralAsValue(expr, scopes);
    case "call":
      return callAsScalar(expr, scopes);
    case "variant":
      return variantType(expr, scopes);
    case "fn":
      return functionTypeAsValue(expr.position);
  }
}

