import type { IndexExpression, MemberExpression } from "../ast.ts";
import type { CheckResult } from "../kinds.ts";
import { fail } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import { isStringExpression, lookup } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { structOf } from "../tables/structs.ts";
import { instantiatedFieldType } from "./generics.ts";
import type { ExpressionDispatcher } from "./check-patterns.ts";

/**
 * A member access: the object is walked; a string value's member must be
 * length, its one member; a module record's member is gated by the export
 * list, the record carrying exactly the declarations the module's body
 * marks out; and a struct value's member must be a field the value's
 * struct declares — a name the value's type does not have would silently
 * read undefined. A field the struct declares stamps the read with its
 * instantiated type, so the read satisfies an annotation the field's type
 * fits. It recurses through the expression dispatcher injected as a
 * parameter, the injection discipline of the call family, keeping the
 * check family's graph acyclic.
 * @param expression - the member expression
 * @param scopes - the scope stack
 * @param structs - the struct table
 * @param dispatch - the expression dispatcher the object recurses through
 * @returns undefined, or a check error
 */
export function checkMemberExpression(
  expression: MemberExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const object = dispatch(expression.object, scopes, structs);
  if (!object.isOk) return object;
  if (isStringExpression(expression.object, scopes)) {
    if (expression.property !== "length") {
      return fail(
        `The Tuff program reads the member '${expression.property}' of a string value`,
        `A string value has one member, length, which yields its character count; '${expression.property}' is not length`,
        `Read the length member of the string, or remove the member access`
      );
    }
    return { isOk: true, value: undefined };
  }
  // A module record's member: the export list is the gate. The record
  // carries exactly the declarations the module's body marks out, so a
  // member outside the list is a defect the checker can see, named
  // against the list. A member read through a copy of the record stays
  // unchecked — the checker sees through no name — and the record's own
  // shape keeps the unexported declaration out of it at emission.
  if (expression.object.kind === "identifier") {
    const exports = lookup(expression.object.name, scopes)?.moduleExports;
    if (exports !== undefined) {
      if (!exports.includes(expression.property)) {
        const list =
          exports.length > 0
            ? exports.map((name) => `'${name}'`).join(", ")
            : "none";
        return fail(
          `The Tuff program reads the member '${expression.property}' of the module '${expression.object.name}', which does not export it`,
          `A module's record carries exactly the declarations its body marks out — the exports are the module's privacy surface — and '${expression.object.name}' exports ${list}; '${expression.property}' is not among them`,
          `Declare '${expression.property}' with out in the module, or read one of the module's exports`
        );
      }
      return { isOk: true, value: undefined };
    }
  }
  const structName = structOf(expression.object, scopes, structs);
  if (structName !== undefined) {
    const decl = structs.get(structName);
    if (decl !== undefined) {
      const field = decl.fields.find(
        (declared) => declared.name === expression.property
      );
      if (field === undefined) {
        return fail(
          `The Tuff program reads the unknown field '${expression.property}' of struct '${structName}'`,
          `A struct value only has the fields its declaration names; '${structName}' declares no field '${expression.property}'`,
          `Read a field '${structName}' declares, or declare the field in the struct`
        );
      }
      expression.fieldType = instantiatedFieldType(
        expression.object,
        field,
        decl,
        scopes
      );
    }
  }
  return { isOk: true, value: undefined };
}

/**
 * An index access: the object and the index are walked. It recurses
 * through the expression dispatcher injected as a parameter, the
 * injection discipline of the call family, keeping the check family's
 * graph acyclic.
 * @param expression - the index expression
 * @param scopes - the scope stack
 * @param structs - the struct table
 * @param dispatch - the expression dispatcher the object and index recurse
 * through
 * @returns undefined, or a check error
 */
export function checkIndexExpression(
  expression: IndexExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const object = dispatch(expression.object, scopes, structs);
  if (!object.isOk) return object;
  const index = dispatch(expression.index, scopes, structs);
  if (!index.isOk) return index;
  return { isOk: true, value: undefined };
}