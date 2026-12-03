import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import { declaredOf, type TypeAnnotation } from "../../ast/annotation";
import type { Expr, FieldDeclaration, StructLiteralExpr } from "../../ast/ast";
import { isArray, isDefinition, isScalarValue, isStruct, lookup, type Definition, type Env, type Evaluate, type StructValue, type Value } from "../runtime/env";
import { annotatedValue } from "../runtime/operators";
import { copyOf, defect, heldValue } from "./aggregate";
import { arrayValueOf } from "./array";

/**
 * Finds the struct declaration that a name refers to.
 * @param name The struct's name.
 * @param position Zero-based source index of the literal.
 * @param env The blocks being evaluated.
 * @returns Ok with the declaration, or Err if the name is not a struct declared in the blocks.
 */
function definitionOf(name: string, position: number, env: Env): Result<Definition, TuffError> {
  const binding = lookup(env, name);

  if (binding === undefined || !isDefinition(binding.value)) {
    return defect(position, `Name "${name}" is not a struct when a literal of it is evaluated.`, `Declare struct ${name} before the literal.`);
  }
  return { ok: true, value: binding.value };
}

/**
 * Evaluates a field whose type is a struct or an enum: a literal of that struct, a copy of a struct that a name or field holds,
 * or an enum variant, whether written directly or held by a name or field.
 * @param value The value given.
 * @param position Zero-based source index of the field's initialiser.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the literal's fields and variants.
 * @returns Ok with the value, or Err describing the failure.
 */
function nestedValue(value: Expr, position: number, env: Env, evaluate: Evaluate): Result<Value, TuffError> {
  if (value.kind === "structLiteral") return structLiteralValue(value, env, evaluate);
  if (value.kind === "variant") return evaluate(value);

  const held = heldValue(value, position, env);
  if (!held.ok) return held;
  if (isScalarValue(held.value)) return { ok: true, value: held.value };
  if (!isStruct(held.value)) return defect(position, "A struct field is given a value that is not a struct.", "Check the struct declaration.");
  return { ok: true, value: copyOf(held.value) };
}

/**
 * Evaluates one field of a struct literal to the value the field stores, converted to the field's declared type.
 * @param declaration The field as declared.
 * @param value The value given.
 * @param position Zero-based source index of the initialiser.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates scalar and element values.
 * @returns Ok with the stored value, or Err describing the failure.
 */
function fieldValue(declaration: FieldDeclaration, value: Expr, position: number, env: Env, evaluate: Evaluate): Result<Value, TuffError> {
  const annotation: TypeAnnotation = declaration.annotation;
  if (annotation.length !== undefined) return arrayValueOf(value, annotation, position, env, evaluate);
  if (declaredOf(annotation.name) === undefined) return nestedValue(value, position, env, evaluate);

  const scalar = evaluate(value);
  if (!scalar.ok) return scalar;
  return annotatedValue(annotation, scalar.value, position);
}

/**
 * Evaluates a struct literal: each field's value, converted to the field's declared type, in the struct's declared fields.
 * @param expr The struct literal.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates each field's value.
 * @returns Ok with the struct, or Err describing the failure.
 */
export function structLiteralValue(expr: StructLiteralExpr, env: Env, evaluate: Evaluate): Result<StructValue, TuffError> {
  const definition = definitionOf(expr.name, expr.position, env);
  if (!definition.ok) return definition;

  const fields = new Map<string, Value>();

  for (const init of expr.fields) {
    const declaration = definition.value.fields.find((field) => field.name === init.name);

    if (declaration === undefined) {
      return defect(init.position, `The struct ${expr.name} has no field "${init.name}".`, "Declare the field, or remove it from the literal.");
    }
    const value = fieldValue(declaration, init.value, init.position, env, evaluate);
    if (!value.ok) return value;
    fields.set(init.name, value.value);
  }
  return { ok: true, value: { kind: "struct", name: expr.name, fields, declaration: definition.value.declaration } };
}

/**
 * Evaluates a value that is an aggregate: an array or struct literal, or a copy of an array or struct that a name or field holds.
 * A scalar value gives undefined, so the caller evaluates it as a scalar.
 * @param value The value, which is not a reference or a call.
 * @param annotation The annotation of the declaration or parameter that stores it, if any.
 * @param position Zero-based source index of the declaration or argument.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the elements and fields of a literal.
 * @returns Ok with the aggregate, or undefined for a scalar, or Err describing the failure.
 */
export function aggregateDeclaration(value: Expr, annotation: TypeAnnotation | undefined, position: number, env: Env, evaluate: Evaluate): Result<Value | undefined, TuffError> {
  if (value.kind === "structLiteral") return structLiteralValue(value, env, evaluate);
  if (value.kind === "array") return arrayValueOf(value, annotation, position, env, evaluate);
  if (value.kind !== "name" && value.kind !== "field") return { ok: true, value: undefined };

  const held = heldValue(value, position, env);
  if (!held.ok) return held;
  if (isArray(held.value)) return arrayValueOf(value, annotation, position, env, evaluate);
  if (isStruct(held.value)) return { ok: true, value: copyOf(held.value) };
  return { ok: true, value: undefined };
}
