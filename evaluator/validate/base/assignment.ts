import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import type { AssignStatement, AssignThroughStatement, Expr, RefExpr } from "../../ast/ast";
import { commonType } from "../../ast/numeric";
import { enumOperator } from "./enum-errors";
import { aggregateAsValue } from "./collection-errors";
import { functionTypeAsValue } from "../function/value-errors";
import { noSharedType } from "./errors";
import {
    lookupStatic,
    type CheckExpr,
    type CheckTyped,
    type ReferenceBinding,
    type ScalarBinding,
    type Scopes,
    type StaticBinding
} from "./scope";
import { isEnumType, isFunctionType, sameType, type FunctionType, type Type, type ValueType } from "../types/type-model";
import { typeName } from "../types/describe";

/**
 * Finds the binding that a `&name` or `&mut name` points at, and checks that a mutable reference names a let mut.
 * @param ref The reference expression.
 * @param scopes The enclosing blocks.
 * @returns Ok with the target binding, or Err describing the failure.
 */
export function referenceTarget(ref: RefExpr, scopes: Scopes): Result<StaticBinding, TuffError> {
  const binding = lookupStatic(scopes, ref.name);

  if (binding === undefined) {
    return invalidSource(ref.position, {
      message: `Name "${ref.name}" is not declared.`,
      context: `the name "${ref.name}" at position ${ref.position}`,
      why: "A reference can point only at a binding that a let declaration has already created.",
      fix: `Declare it with "let ${ref.name} = ...;" before referencing it.`,
    });
  }

  if (ref.mutable && !binding.mutable) {
    return invalidSource(ref.position, {
      message: `Name "${ref.name}" is immutable, so it cannot be borrowed with &mut.`,
      context: `the "&mut ${ref.name}" at position ${ref.position}`,
      why: "A mutable reference lets its holder change the value, which only a let mut binding allows.",
      fix: `Declare it with "let mut ${ref.name} = ...;" to allow &mut.`,
    });
  }
  return { ok: true, value: binding };
}

/**
 * Reports whether a value may be stored in a binding of a type. A binding keeps the type of its declaration, so a value
 * must have that type, except that an Int converts to any number type.
 * @param target The binding's type.
 * @param value The stored value's type.
 * @returns True if the value may be stored.
 */
export function storable(target: Type, value: ValueType): boolean {
  if (isEnumType(target) || isEnumType(value)) return sameType(target, value);
  if (typeof target === "object") return false;
  if (target === "boolean" || value === "boolean") return target === value;
  return value === target || value === "Int";
}

/**
 * Reports a value whose type cannot be stored in a binding of another type.
 * @param name The name being assigned.
 * @param target The binding's type.
 * @param value The stored value's type.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the mismatch.
 */
export function notStorable(name: string, target: Type, value: Type, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `Name "${name}" holds a ${typeName(target)}, so it cannot be assigned a ${typeName(value)}.`,
    context: `the assignment to "${name}" at position ${position}`,
    why: "A name's type is fixed by its declaration, so an assignment must supply that type, or a plain number that converts to it.",
    fix: `Assign a ${typeName(target)} to "${name}", or declare a new name for the ${typeName(value)}.`,
  });
}

/**
 * Reports a compound assignment on a name that holds a boolean, since only numbers can be combined.
 * @param statement The compound assignment.
 * @param op The compound operator.
 * @returns A failed Result describing the error.
 */
function compoundOfBoolean(statement: AssignStatement, op: string): Result<never, TuffError> {
  return invalidSource(statement.position, {
    message: `Name "${statement.name}" holds a boolean, so "${op}=" cannot combine with it.`,
    context: `the "${op}=" on "${statement.name}" at position ${statement.position}`,
    why: `"${op}=" combines a number with the name, and a boolean is not a number.`,
    fix: `Assign a boolean with "${statement.name} = ...;", or use "${op}=" only on a name that holds a number.`,
  });
}

/**
 * Reports a compound assignment whose value is a boolean, since only a number can be combined.
 * @param statement The compound assignment.
 * @param op The compound operator.
 * @returns A failed Result describing the error.
 */
function compoundOfNonNumber(statement: AssignStatement, op: string): Result<never, TuffError> {
  return invalidSource(statement.position, {
    message: `"${op}=" on "${statement.name}" combines a boolean, but it can only combine a number.`,
    context: `the "${op}=" on "${statement.name}" at position ${statement.position}`,
    why: `"${op}=" combines its value with the name, so the value after it must be a number.`,
    fix: `Write a number after "${statement.name} ${op}=", such as ${statement.name} ${op}= 1;.`,
  });
}

/**
 * Returns the value combined by a compound assignment. The parser builds `name op operand`, so the operand is the second operand of its one link.
 * @param value The assigned value.
 * @returns The operand, or the whole value if it is not a chain.
 */
function compoundOperand(value: Expr): Expr {
  if (value.kind === "chain" && value.links[0]) return value.links[0].operand;
  return value;
}

/**
 * Returns the operator of a compound assignment from the chain expression the parser built.
 * @param value The assigned value.
 * @returns The operator, or "+" if the value is not a chain.
 */
function compoundOp(value: Expr): "+" | "-" | "*" | "/" {
  if (value.kind === "chain" && value.links[0]) return value.links[0].op;
  return "+";
}

/**
 * Checks a compound assignment: the name must hold a number, the value combined must be a number, and the result must keep the name's type.
 * @param statement The compound assignment.
 * @param binding The scalar the name holds, already known to be mutable.
 * @param scopes The enclosing blocks.
 * @param check Checks the value combined.
 * @returns Ok if the assignment is valid, or Err describing the failure.
 */
function checkCompound(statement: AssignStatement, binding: ScalarBinding, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  const op = compoundOp(statement.value);
  if (isEnumType(binding.type)) return enumOperator(`${op}=`, binding.type.name, statement.position);
  if (isFunctionType(binding.type)) return functionTypeAsValue(statement.position);
  if (typeof binding.type === "object") return aggregateAsValue(binding.type, statement.position);
  if (binding.type === "boolean") return compoundOfBoolean(statement, op);
  const operand = check(compoundOperand(statement.value), scopes);
  if (!operand.ok) return operand;
  if (isEnumType(operand.value)) return enumOperator(`${op}=`, operand.value.name, statement.position);
  if (operand.value === "boolean") return compoundOfNonNumber(statement, op);

  const result = commonType(binding.type, operand.value);
  if (result === undefined) return noSharedType(binding.type, operand.value, statement.position, `${op}=`);
  if (result !== binding.type) return notStorable(statement.name, binding.type, result, statement.position);
  return { ok: true, value: null };
}

/**
 * Checks an assignment `name = value;` or `name += value;` to a let mut binding.
 * @param statement The assignment.
 * @param scopes The enclosing blocks.
 * @param check Checks the assigned value.
 * @param typed Gives the full type of the assigned value, which may be a function.
 * @returns Ok if the assignment is valid, or Err describing the failure.
 */
export function checkAssign(statement: AssignStatement, scopes: Scopes, check: CheckExpr, typed: CheckTyped): Result<null, TuffError> {
  const binding = lookupStatic(scopes, statement.name);

  if (binding === undefined) {
    return invalidSource(statement.position, {
      message: `Name "${statement.name}" is not declared.`,
      context: `the assignment to "${statement.name}" at position ${statement.position}`,
      why: "Only a name that a let declaration has bound can be assigned.",
      fix: `Declare it with "let mut ${statement.name} = ...;" in this block or an enclosing one before assigning to it.`,
    });
  }

  if (!binding.mutable) {
    return invalidSource(statement.position, {
      message: `Name "${statement.name}" is immutable, so it cannot be assigned.`,
      context: `the assignment to "${statement.name}" at position ${statement.position}`,
      why: "Only a let mut binding may change after its declaration.",
      fix: `Declare it with "let mut ${statement.name} = ...;" to allow assignment.`,
    });
  }

  if (binding.kind === "reference") {
    return invalidSource(statement.position, {
      message: `Name "${statement.name}" holds a reference, so a plain assignment cannot replace it with a value.`,
      context: `the assignment to "${statement.name}" at position ${statement.position}`,
      why: "Assigning to the name would replace the reference, which is not allowed; the reference's target is changed through *.",
      fix: `Assign through the reference with *${statement.name} = ...;, or declare a new name for the value.`,
    });
  }

  if (statement.compound) return checkCompound(statement, binding, scopes, check);
  if (isFunctionType(binding.type)) return assignedFunction(statement, binding.type, scopes, typed);

  const value = check(statement.value, scopes);
  if (!value.ok) return value;
  if (!storable(binding.type, value.value)) return notStorable(statement.name, binding.type, value.value, statement.position);
  return { ok: true, value: null };
}

/**
 * Checks an assignment of a function value to a let mut name that holds a function of the same function type.
 * @param statement The assignment.
 * @param target The function type the name holds.
 * @param scopes The enclosing blocks.
 * @param typed Gives the type of the assigned value, which may be a function name.
 * @returns Ok if the value has the target's function type, or Err describing the mismatch.
 */
function assignedFunction(statement: AssignStatement, target: FunctionType, scopes: Scopes, typed: CheckTyped): Result<null, TuffError> {
  const value = typed(statement.value, scopes);
  if (!value.ok) return value;
  if (sameType(target, value.value)) return { ok: true, value: null };
  return notStorable(statement.name, target, value.value, statement.position);
}

/**
 * Finds the reference that `*name` names, and checks that the reference may be used for a write.
 * @param statement The assignment through the reference.
 * @param scopes The enclosing blocks.
 * @returns Ok with the reference binding, or Err describing why it cannot be written through.
 */
function writableReference(statement: AssignThroughStatement, scopes: Scopes): Result<ReferenceBinding, TuffError> {
  const binding = lookupStatic(scopes, statement.name);

  if (binding === undefined) {
    return invalidSource(statement.position, {
      message: `Name "${statement.name}" is not declared.`,
      context: `the name "${statement.name}" at position ${statement.position}`,
      why: "A dereference needs a reference, and a reference must be declared before it is used.",
      fix: "Declare a reference first, such as let r = &x;, before dereferencing it.",
    });
  }

  if (binding.kind === "scalar") {
    return invalidSource(statement.position, {
      message: `Name "${statement.name}" holds a ${typeName(binding.type)}, not a reference.`,
      context: `the "*" applied to "${statement.name}" at position ${statement.position}`,
      why: '"*" assigns through a reference, and this name holds a value instead.',
      fix: `Assign to "${statement.name}" directly, such as ${statement.name} = 1;, or bind a reference with let r = &mut ${statement.name};.`,
    });
  }

  if (!binding.refMutable) {
    return invalidSource(statement.position, {
      message: `Reference "${statement.name}" is shared (&), so it cannot be assigned through.`,
      context: `the assignment "*${statement.name} = ..." at position ${statement.position}`,
      why: "A shared reference only allows reading, so writing through it could change a value that others rely on.",
      fix: "Create the reference with &mut, such as let r = &mut x;, where x is declared with let mut.",
    });
  }
  return { ok: true, value: binding };
}

/**
 * Checks an assignment through a mutable reference, `*name = value;`.
 * @param statement The assignment through the reference.
 * @param scopes The enclosing blocks.
 * @param check Checks the assigned value.
 * @returns Ok if the assignment is valid, or Err describing the failure.
 */
export function checkAssignThrough(statement: AssignThroughStatement, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  const reference = writableReference(statement, scopes);
  if (!reference.ok) return reference;
  const at = `the assignment "*${statement.name} = ..." at position ${statement.position}`;

  const value = check(statement.value, scopes);
  if (!value.ok) return value;
  const target = reference.value.target;

  if (target.kind === "reference") {
    return invalidSource(statement.position, {
      message: `Reference "${statement.name}" points at another reference, so a value cannot be assigned through it.`,
      context: at,
      why: "Writing through a reference changes a value, and a reference is not a value.",
      fix: "Point the reference at a binding that holds a value.",
    });
  }


  if (!storable(target.type, value.value)) {
    return invalidSource(statement.position, {
      message: `Reference "${statement.name}" points at a ${typeName(target.type)}, so it cannot be assigned a ${typeName(value.value)}.`,
      context: at,
      why: "The target keeps the type of its declaration, so the assigned value must match it, or be a plain number that converts to it.",
      fix: `Assign a ${typeName(target.type)} through "${statement.name}", or point the reference at a ${typeName(value.value)}.`,
    });
  }
  return { ok: true, value: null };
}

