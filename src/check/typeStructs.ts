import type { Stmt } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { ok, type Result } from "../shared/result";
import { holdsReference, type StructField } from "../shared/types";
import { bindStruct, resolveTy, typeError, type Checker } from "./typeState";

// A struct declaration: each field's type resolves to a struct declared before this one, and the struct then binds its
// name. A struct cannot contain itself, since its own name is not yet bound while its fields are resolved. A field cannot
// hold a reference, so a struct never points into a scope that may end before it does.
export function checkStructDecl(c: Checker, statement: Extract<Stmt, { kind: "struct" }>): Result<void, ProjectError> {
  const fields: StructField[] = [];
  for (const field of statement.fields) {
    const type = resolveTy(c, field.type);
    if (!type.ok) return type;
    if (holdsReference(type.value)) {
      return typeError(
        `field ${JSON.stringify(field.name)} of struct ${statement.name} is a reference, which a struct cannot hold`,
        "A struct can be returned from a call, and a reference in it could point into a scope that has already ended.",
        "Store the value itself in the field, not a reference to it.",
      );
    }
    fields.push({ name: field.name, type: type.value, mutable: field.mutable });
  }
  const declared = { struct: statement.name, fields };
  bindStruct(c, statement.name, declared);
  // The evaluator adopts this declaration object, so both stages compare struct types by the same identity.
  c.types.set(statement, declared);
  return ok(undefined);
}
