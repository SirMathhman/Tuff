import type { Stmt } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { ok, type Result } from "../shared/result";
import type { StructField } from "../shared/types";
import { bindStruct, resolveTy, type Checker } from "./typeState";

// A struct declaration: each field's type resolves to a struct declared before this one, and the struct then binds its
// name. A struct cannot contain itself, since its own name is not yet bound while its fields are resolved.
export function checkStructDecl(c: Checker, statement: Extract<Stmt, { kind: "struct" }>): Result<void, ProjectError> {
  const fields: StructField[] = [];
  for (const field of statement.fields) {
    const type = resolveTy(c, field.type);
    if (!type.ok) return type;
    fields.push({ name: field.name, type: type.value, mutable: field.mutable });
  }
  const declared = { struct: statement.name, fields };
  bindStruct(c, statement.name, declared);
  // The evaluator adopts this declaration object, so both stages compare struct types by the same identity.
  c.types.set(statement, declared);
  return ok(undefined);
}
