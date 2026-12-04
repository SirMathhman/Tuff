import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { AssignPlaceStatement, Expr, FieldExpr, IndexExpr, NameExpr } from "../../ast/ast";
import { notStorable, storable } from "../base/assignment";
import { aggregateAssignment, fieldOfNonStruct, immutableField, immutableName, referenceAsPlace, undeclaredName, unknownField } from "../base/collection-errors";
import {
    notAnArray
} from "../base/errors";
import { moduleAssignment, moduleAsValue, unknownExport } from "../base/module-errors";
import { lookupModule, lookupStatic, type CheckExpr, type CheckTyped, type ModuleBinding, type Scopes } from "../base/scope";
import { isArrayType, isFunctionType, isStructType, sameType, type FunctionType, type Type } from "../types/type-model";
import { checkIndex } from "./array";
import { thisScopes } from "../base/this-scope";

/**
 * Describes a place as written, for messages: a name, or a name with its fields and elements, such as pt.arr[...].
 * @param expr The place.
 * @returns The place's text.
 */
export function describePlace(expr: Expr): string {
  if (expr.kind === "name") return expr.name;
  if (expr.kind === "field") return `${describePlace(expr.base)}.${expr.name}`;
  if (expr.kind === "index") return `${describePlace(expr.base)}[...]`;
  if (expr.kind === "call") return `${expr.name}()`;
  return "value";
}

/**
 * Finds the type of a name read as a place: the type its declaration fixes.
 * @param expr The name.
 * @param outer The enclosing blocks. A this read sees every one of them except for imported modules.
 * @returns Ok with the type, or Err if the name is undeclared or holds a reference.
 */
function namePlace(expr: NameExpr, outer: Scopes): Result<Type, TuffError> {
  const scopes = thisScopes(outer, expr.scope);
  if (lookupModule(scopes, expr.name) !== undefined) return moduleAsValue(expr.name, expr.position);
  const binding = lookupStatic(scopes, expr.name);
  if (binding === undefined) return undeclaredName(expr.name, expr.position);
  if (binding.kind === "reference") return referenceAsPlace(expr.name, expr.position);
  return { ok: true, value: binding.type };
}

/**
 * Finds the module that a field read names, as in lib.x where lib is a module.
 * @param expr The field read.
 * @param scopes The enclosing blocks.
 * @returns The module, or undefined if the base is not a name bound to a module.
 */
function moduleOf(expr: FieldExpr, scopes: Scopes): ModuleBinding | undefined {
  return expr.base.kind === "name" ? lookupModule(thisScopes(scopes, expr.base.scope), expr.base.name) : undefined;
}

/**
 * Finds the type of an export read from a module, `module.name`.
 * @param expr The field read.
 * @param module The module read.
 * @returns Ok with the export's type, or Err if the module does not export the name.
 */
function exportPlace(expr: FieldExpr, module: ModuleBinding): Result<Type, TuffError> {
  const type = module.exports.get(expr.name);
  if (type === undefined) return unknownExport(describePlace(expr.base), expr.name, expr.position);
  return { ok: true, value: type };
}

/**
 * Finds the type of a field read, `base.name`: the type the struct declares for the field.
 * @param expr The field read.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the field's type, or Err if the base is not a struct or has no such field.
 */
function fieldPlace(expr: FieldExpr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  const module = moduleOf(expr, scopes);
  if (module !== undefined) return exportPlace(expr, module);

  const base = placeType(expr.base, scopes, check);
  if (!base.ok) return base;
  if (!isStructType(base.value)) return fieldOfNonStruct(describePlace(expr.base), base.value, expr.position);

  const field = base.value.fields.get(expr.name);
  if (field === undefined) return unknownField(base.value.name, expr.name, expr.position);
  return { ok: true, value: field.type };
}

/**
 * Finds the type of an element read, `base[index]`: the element type of the array, after checking the index.
 * @param expr The element read.
 * @param scopes The enclosing blocks.
 * @param check Checks the index.
 * @returns Ok with the element's type, or Err if the base is not an array or the index is invalid.
 */
function elementPlace(expr: IndexExpr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  const base = placeType(expr.base, scopes, check);
  if (!base.ok) return base;
  if (!isArrayType(base.value)) return notAnArray(describePlace(expr.base), base.value, expr.position);

  const index = checkIndex(expr.index, base.value.length, expr.position, scopes, check);
  if (!index.ok) return index;
  return { ok: true, value: base.value.element };
}

/**
 * Finds the type of a place that can be read or assigned: a name, a field of a struct, or an element of an array. Any other
 * expression is checked as a scalar.
 * @param expr The place.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions and indexes.
 * @returns Ok with the place's type, or Err describing the first failure.
 */
export function placeType(expr: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (expr.kind === "name") return namePlace(expr, scopes);
  if (expr.kind === "field") return fieldPlace(expr, scopes, check);
  if (expr.kind === "index") return elementPlace(expr, scopes, check);
  return check(expr, scopes);
}

/**
 * Checks that a place may be assigned: its name is let mut, and every field on the way to it is marked mut.
 * @param expr The place.
 * @param scopes The enclosing blocks.
 * @param check Checks indexes.
 * @returns Ok if the place is mutable, or Err naming the first immutable part.
 */
function checkMutablePlace(expr: Expr, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  if (expr.kind === "name") {
    const binding = lookupStatic(scopes, expr.name);
    if (binding === undefined || !binding.mutable) return immutableName(expr.name, expr.position);
    return { ok: true, value: null };
  }
  if (expr.kind === "index") return checkMutablePlace(expr.base, scopes, check);
  if (expr.kind !== "field") return { ok: true, value: null };

  const base = placeType(expr.base, scopes, check);
  if (!base.ok) return base;

  if (isStructType(base.value)) {
    const field = base.value.fields.get(expr.name);
    if (field !== undefined && !field.mutable) return immutableField(base.value.name, expr.name, expr.position);
  }
  return checkMutablePlace(expr.base, scopes, check);
}

/**
 * Checks an assignment of a function value to a field or element whose type is a function type.
 * @param subject The place as written, for the message.
 * @param target The function type the place holds.
 * @param statement The assignment.
 * @param scopes The enclosing blocks.
 * @param typed Gives the full type of the assigned value.
 * @returns Ok if the value has the target's function type, or Err describing the mismatch.
 */
function functionAssignment(subject: string, target: FunctionType, statement: AssignPlaceStatement, scopes: Scopes, typed: CheckTyped): Result<null, TuffError> {
  const value = typed(statement.value, scopes);
  if (!value.ok) return value;
  if (sameType(target, value.value)) return { ok: true, value: null };
  return notStorable(subject, target, value.value, statement.position);
}

/**
 * Checks an assignment to a field or an element, `place = value;`: the place must be mutable, and the value must be storable in it.
 * @param statement The assignment.
 * @param scopes The enclosing blocks.
 * @param check Checks indexes and the assigned value.
 * @param typed Gives the full type of the assigned value, which may be a function.
 * @returns Ok if the assignment is valid, or Err describing the failure.
 */
export function checkAssignPlace(statement: AssignPlaceStatement, scopes: Scopes, check: CheckExpr, typed: CheckTyped): Result<null, TuffError> {
  if (statement.target.kind === "field" && moduleOf(statement.target, scopes) !== undefined) {
    return moduleAssignment(describePlace(statement.target), statement.position);
  }
  const target = placeType(statement.target, scopes, check);
  if (!target.ok) return target;
  const subject = describePlace(statement.target);

  const mutable = checkMutablePlace(statement.target, scopes, check);
  if (!mutable.ok) return mutable;
  if (isArrayType(target.value) || isStructType(target.value)) return aggregateAssignment(subject, target.value, statement.position);
  if (isFunctionType(target.value)) return functionAssignment(subject, target.value, statement, scopes, typed);

  const value = check(statement.value, scopes);
  if (!value.ok) return value;
  if (!storable(target.value, value.value)) return notStorable(subject, target.value, value.value, statement.position);
  return { ok: true, value: null };
}
