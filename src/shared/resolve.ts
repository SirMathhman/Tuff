import type { ProjectError } from "./errors";
import { err, ok, type Result } from "./result";
import { isArrayType, isNamedType, type StructType, type Ty } from "./types";

// Resolves the struct names written in a type, using the lookup of the stage that asks. A name that is not declared is an
// error, so a type can name only a struct declared before it is used.
export function resolveNames(ty: Ty, lookup: (name: string) => StructType | undefined, where: string): Result<Ty, ProjectError> {
  if (isNamedType(ty)) {
    const struct = lookup(ty.named);
    if (struct === undefined) {
      return err({
        code: "name",
        what: `unknown type ${JSON.stringify(ty.named)}`,
        where,
        why: "A type name must name a struct declared before it is used.",
        how: `Declare struct ${ty.named} before using it.`,
      });
    }
    return ok(struct);
  }
  if (isArrayType(ty)) {
    const element = resolveNames(ty.element, lookup, where);
    if (!element.ok) return element;
    return ok({ element: element.value, length: ty.length });
  }
  return ok(ty);
}
