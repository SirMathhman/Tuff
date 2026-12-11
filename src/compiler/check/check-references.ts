import type { BorrowExpression, DerefExpression } from "../ast.ts";
import type { CheckResult } from "../kinds.ts";
import { fail } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import { lookup } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { thisIsNotAVariable, useOfMoved } from "./check-assignments.ts";
import type { ExpressionDispatcher } from "./check-patterns.ts";

/**
 * A borrow: &mut requires a let mut variable target — the reference must
 * be assignable through a binding that is — while & walks its operand and
 * reports the reference it creates: the operand's depth, its mutability,
 * and the variable it borrows from, recorded so an annotation check can
 * resolve the pointee through the reference. It recurses through the
 * expression dispatcher injected as a parameter, the injection discipline
 * of the call family, keeping the check family's graph acyclic.
 * @param expression - the borrow expression
 * @param scopes - the scope stack
 * @param structs - the struct table
 * @param dispatch - the expression dispatcher the operand recurses through
 * @returns the reference's value type, or a check error
 */
export function checkBorrowExpression(
  expression: BorrowExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  if (expression.mutable) {
    // A mutable reference aliases a variable so it can be assigned
    // through; only a let mut binding may be borrowed this way.
    if (expression.operand.kind !== "identifier") {
      return fail(
        "The Tuff program takes a mutable reference to something that is not a variable",
        "A mutable reference (&mut) can be assigned through, so its target must be a variable",
        "Take a mutable reference to a let mut variable, or use a shared reference (&) instead"
      );
    }
    if (expression.operand.name === "this") return thisIsNotAVariable();
    const binding = lookup(expression.operand.name, scopes);
    if (binding === undefined) {
      return fail(
        `The Tuff program takes a mutable reference to an undefined name: '${expression.operand.name}'`,
        "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
        "Declare the name with let before using it, or replace it with a name that resolves"
      );
    }
    if (binding.movedInto !== undefined) {
      return useOfMoved(
        expression.operand.name,
        binding.movedInto,
        "takes a mutable reference to"
      );
    }
    if (!binding.mutable) {
      return fail(
        `The Tuff program takes a mutable reference to the immutable variable '${expression.operand.name}'`,
        "Only a let mut binding can be mutably borrowed, because a mutable reference can assign through its variable",
        "Declare the variable with let mut, or use a shared reference (&) if it is only read through"
      );
    }
    return {
      isOk: true,
      value: {
        depth: binding.depth,
        mutable: true,
        // The borrowed variable is recorded so an annotation check can
        // resolve the pointee through this reference.
        borrowedFrom: expression.operand.name,
      },
    };
  }
  const operand = dispatch(expression.operand, scopes, structs);
  if (!operand.isOk) return operand;
  // A borrow of a variable aliases that variable's slot; a borrow of any
  // other expression snapshots its value, which never dies.
  if (expression.operand.kind === "identifier") {
    const binding = lookup(expression.operand.name, scopes);
    return {
      isOk: true,
      value: {
        depth: binding !== undefined ? binding.depth : -1,
        mutable: false,
        borrowedFrom: expression.operand.name,
      },
    };
  }
  return { isOk: true, value: { depth: -1, mutable: false, borrowedFrom: undefined } };
}

/**
 * A dereference: only reference values can be dereferenced — the operand
 * is walked and its value checked to carry a reference. It recurses
 * through the expression dispatcher injected as a parameter, the
 * injection discipline of the call family, keeping the check family's
 * graph acyclic.
 * @param expression - the dereference expression
 * @param scopes - the scope stack
 * @param structs - the struct table
 * @param dispatch - the expression dispatcher the operand recurses through
 * @returns undefined, or a check error
 */
export function checkDerefExpression(
  expression: DerefExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const operandType = dispatch(expression.operand, scopes, structs);
  if (!operandType.isOk) return operandType;
  if (operandType.value === undefined) {
    return fail(
      "The Tuff program dereferences a value that is not a reference",
      "Only reference values — created with & or &mut — can be dereferenced with *",
      "Deref only references, or remove the *"
    );
  }
  return { isOk: true, value: undefined };
}