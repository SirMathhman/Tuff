import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { CallArg, CallExpr, Expr, FunctionDeclaration, LetStatement, StructLiteralExpr } from "../../ast/ast";
import { referenceTarget } from "../base/assignment";
import { duplicateField, missingFields, undeclaredName, unknownField } from "../base/collection-errors";
import { annotationMismatch } from "../base/errors";
import {
    arityMismatch,
    notAFunction,
    referenceAnnotationOnValue,
    referenceArgumentMissing,
    referenceResultAsValue,
    referenceToReference,
    referenceTypeMismatch,
    sharedArgumentForMutable,
    valueArgumentReference,
} from "../base/function-errors";
import {
    lookupDefinition,
    lookupFunction,
    lookupStatic,
    type CheckExpr,
    type Scopes,
    type StaticBinding,
    type StaticScope,
} from "../base/scope";
import { type FunctionBinding, type SignatureType } from "../types/type-model";
import { isArrayType, isFunctionType, isStructType, sameType, type StructType, type Type } from "../types/type-model";
import { unknownType } from "../types/errors";
import { accepts, fitScalar, resolveAnnotation } from "../types/resolve";
import { fittedArray } from "./array-fit";
import { inferredArray } from "./array";
import { checkFunctionDeclaration } from "../function/declaration";
import { fittedFunction, functionBinding, functionValueType, namedCalleeOf, namedLiteralOf } from "./function-value";
import { callLabel } from "../../ast/call-label.ts";
import { placeType } from "./place";
import { recordType, thisScopes } from "../base/this-scope";
import { invokedNotAFunction, noMethod, recursiveInferred } from "../base/function-errors";
import { isPending } from "../base/pending";

/**
 * Checks a function written as a value, whose body is fitted to the result type its context expects, if one is given.
 * @param expr The function.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @param expectedResult The result type the context expects, if any.
 * @returns Ok with the function type, or Err describing the failure.
 */
function functionExpression(expr: FunctionDeclaration, scopes: Scopes, check: CheckExpr, expectedResult?: Type): Result<Type, TuffError> {
  const own: StaticScope = new Map();
  const typed = (inner: Expr, innerScopes: Scopes): Result<Type, TuffError> => checkValue(inner, innerScopes, check);
  const declared = checkFunctionDeclaration(expr, own, [...scopes, own], check, typed, fitValue, expectedResult);
  if (!declared.ok) return declared;
  return functionValueType(expr.name === "" ? "the function" : expr.name, declared.value, expr.position);
}

/**
 * Checks the value of a declaration or a struct field that is not annotated by a scalar: an array literal takes its inferred type,
 * a struct literal its struct's type, a name or field holding an array or struct gives that type, and any other expression gives
 * its scalar type.
 * @param expr The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the value's type, or Err describing the failure.
 */
export function checkValue(expr: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (expr.kind === "fn") return functionExpression(expr, scopes, check);
  if (expr.kind === "array") return inferredArray(expr, scopes, (inner, innerScopes) => checkValue(inner, innerScopes, check));
  if (expr.kind === "structLiteral") return structLiteralType(expr, scopes, check);
  if (expr.kind === "field" || expr.kind === "index") return placeType(expr, scopes, check);
  if (expr.kind === "call") return callType(expr, scopes, check);
  if (expr.kind === "this") return { ok: true, value: recordType(scopes) };

  if (expr.kind === "name") {
    const fn = lookupFunction(thisScopes(scopes, expr.scope), expr.name);
    if (fn !== undefined) return functionValueType(expr.name, fn, expr.position);
    const binding = lookupStatic(thisScopes(scopes, expr.scope), expr.name);
    if (binding?.kind === "scalar" && typeof binding.type === "object") return { ok: true, value: binding.type };
  }
  return check(expr, scopes);
}


/**
 * Checks a value against an annotated struct type: it must be a literal of that struct, or a name or field holding that struct.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The annotated struct type.
 * @param value The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the annotated type, or Err describing the failure.
 */
function annotatedStruct(name: string, position: number, annotated: StructType, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  const found = checkValue(value, scopes, check);
  if (!found.ok) return found;
  if (isStructType(found.value) && found.value.name === annotated.name) return { ok: true, value: annotated };
  return annotationMismatch(name, annotated, found.value, position);
}

/**
 * Checks a value against a type that a declaration or a struct field gives it.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The type given.
 * @param value The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the type, or Err if the value does not fit it.
 */
export function fitValue(name: string, position: number, annotated: Type, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (isArrayType(annotated)) return fittedArray(name, position, annotated, value, scopes, check, (inner, innerScopes) => checkValue(inner, innerScopes, check));
  if (isStructType(annotated)) return annotatedStruct(name, position, annotated, value, scopes, check);

  if (isFunctionType(annotated)) {
    const found = value.kind === "fn" ? functionExpression(value, scopes, check, annotated.result) : checkValue(value, scopes, check);
    return fittedFunction(name, position, annotated, found, namedLiteralOf(value, scopes));
  }

  const found = check(value, scopes);
  if (!found.ok) return found;
  return fitScalar(name, annotated, value, found.value, position);
}

/**
 * Checks a struct literal: its name must be a declared struct, and it must give every field of that struct exactly once.
 * @param expr The struct literal.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the struct's type, or Err describing the first failure.
 */
export function structLiteralType(expr: StructLiteralExpr, scopes: Scopes, check: CheckExpr): Result<StructType, TuffError> {
  const struct = lookupDefinition(scopes, expr.name);
  if (struct === undefined) return unknownType(expr.name, expr.position);

  const given = new Set<string>();

  for (const init of expr.fields) {
    const field = struct.fields.get(init.name);
    if (field === undefined) return unknownField(struct.name, init.name, init.position);
    if (given.has(init.name)) return duplicateField(struct.name, init.name, init.position);
    given.add(init.name);

    const fitted = fitValue(init.name, init.position, field.type, init.value, scopes, check);
    if (!fitted.ok) return fitted;
  }

  const missing = [...struct.fields.keys()].filter((name) => !given.has(name));
  if (missing.length > 0) return missingFields(struct.name, missing, expr.position);
  return { ok: true, value: struct };
}

/**
 * Finds the type a let declaration gives its name: the annotated type when there is one, otherwise the value's own type.
 * @param statement The let statement.
 * @param value The declared value, which is not a reference.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the name's type, or Err if the value does not fit the annotation.
 */
export function declaredType(statement: LetStatement, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  const annotation = statement.annotation;
  if (annotation === undefined) return checkValue(value, scopes, check);
  if (annotation.reference !== undefined) return referenceAnnotationOnValue(statement.name, annotation.position);

  const annotated = resolveAnnotation(annotation, scopes);
  if (!annotated.ok) return annotated;
  return fitValue(statement.name, statement.position, annotated.value, value, scopes, check);
}

/** The result of checking a call: its type and, for a reference result, the binding that the reference points at. */
export interface CallResult {
  /** The type of the result, or of the value a reference result points at. */
  type: Type;
  /** For a reference result, whether it is shared (&) or mutable (&mut). Absent for a value. */
  reference?: "shared" | "mutable";
  /** For a reference result, the binding the reference points at, which is the binding of the argument it was given. */
  target?: StaticBinding;
}

/**
 * Checks one argument against its parameter. A value parameter takes a value that fits its type. A reference parameter takes a
 * reference of the same type, with the mutability it asks for, and gives the binding the reference points at.
 * @param param The parameter.
 * @param arg The argument.
 * @param call The call, for positions.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the binding a reference parameter points at, or undefined for a value, or Err describing the failure.
 */
function argumentBinding(param: SignatureType, arg: CallArg, call: CallExpr, scopes: Scopes, check: CheckExpr): Result<StaticBinding | undefined, TuffError> {
  if (param.reference === undefined) {
    if (arg.kind === "ref") return valueArgumentReference(param.name, call.position);
    const fitted = fitValue(param.name, call.position, param.type, arg, scopes, check);
    if (!fitted.ok) return fitted;
    return { ok: true, value: undefined };
  }

  if (arg.kind !== "ref") return referenceArgumentMissing(param.name, call.position);
  if (param.reference === "mutable" && !arg.mutable) return sharedArgumentForMutable(param.name, call.position);
  const target = referenceTarget(arg, scopes);
  if (!target.ok) return target;
  if (target.value.kind === "reference") return referenceToReference(param.name, arg.name, arg.position);
  if (!referenceFits(param, target.value.type)) return referenceTypeMismatch(param.name, param.type, arg.name, target.value.type, arg.position);
  return { ok: true, value: target.value };
}

/**
 * Reports whether a reference parameter may point at a binding of a type. A shared reference accepts a number type that holds the
 * binding's type, and an untyped Int binding is accepted by any number type, as a value is. A mutable reference needs the same type,
 * so that a write through it keeps the binding's range.
 * @param param The reference parameter.
 * @param target The type of the binding the argument names.
 * @returns True if the binding may be passed to the parameter.
 */
function referenceFits(param: SignatureType, target: Type): boolean {
  if (param.reference === "shared" && typeof param.type === "string" && typeof target === "string") return accepts(param.type, target);
  return sameType(param.type, target);
}

/**
 * Finds the function a call calls: the function a named call names, or the function value that the call before it returns.
 * @param expr The call.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the function's signature, undefined if a named call names no function, or Err if the callee is not a function.
 */
function calleeOf(expr: CallExpr, scopes: Scopes, check: CheckExpr): Result<FunctionBinding | undefined, TuffError> {
  if (expr.callee === undefined) return { ok: true, value: namedCalleeOf(expr, scopes) };
  const found = checkValue(expr.callee, scopes, check);
  if (!found.ok) return found;
  if (!isFunctionType(found.value)) return invokedNotAFunction(found.value, expr.position);
  return { ok: true, value: functionBinding(found.value) };
}

/**
 * Checks a call: the callee must be a declared function, the arguments must match its parameters in number and kind, and the
 * result is the function's result type.
 * @param expr The call.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the result, or Err describing the first failure.
 */
export function checkCall(expr: CallExpr, scopes: Scopes, check: CheckExpr): Result<CallResult, TuffError> {
  const found = calleeOf(expr, scopes, check);
  if (!found.ok) return found;
  const callee = found.value;

  if (callee === undefined) {
    if (expr.receiver !== undefined) return noMethod(expr.name, expr.receiver.name, expr.position);
    if (isPending(scopes, expr.name)) return recursiveInferred(expr.name, expr.position);
    return lookupStatic(scopes, expr.name) === undefined ? undeclaredName(expr.name, expr.position) : notAFunction(expr.name, expr.position);
  }
  if (expr.args.length !== callee.params.length) return arityMismatch(callLabel(expr), callee.params.length, expr.args.length, expr.position);

  const targets: (StaticBinding | undefined)[] = [];

  for (const [index, param] of callee.params.entries()) {
    const arg = expr.args[index];
    if (arg === undefined) return arityMismatch(callLabel(expr), callee.params.length, expr.args.length, expr.position);
    const target = argumentBinding(param, arg, expr, scopes, check);
    if (!target.ok) return target;
    targets.push(target.value);
  }

  if (callee.result.reference === undefined) return { ok: true, value: { type: callee.result.type } };
  const target = callee.resultParam === undefined ? undefined : targets[callee.resultParam];
  return { ok: true, value: { type: callee.result.type, reference: callee.result.reference, target } };
}

/**
 * Finds the type of a call used as a value. A reference result cannot be used as a value, so it is reported here.
 * @param expr The call.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the result's type, or Err describing the failure.
 */
export function callType(expr: CallExpr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  const called = checkCall(expr, scopes, check);
  if (!called.ok) return called;
  if (called.value.reference !== undefined) return referenceResultAsValue(expr.name, expr.position);
  return { ok: true, value: called.value.type };
}
