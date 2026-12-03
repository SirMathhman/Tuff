import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";

/**
 * Reports a module's name used as a value, where only one of its exports can be read.
 * @param name The module's name.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the misuse.
 */
export function moduleAsValue(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" names a module, which is not a value.`,
    context: `the module "${name}" at position ${position}`,
    why: "A module holds declarations that other code reads one at a time, so the module itself has no value.",
    fix: `Read one of the exports of "${name}" with ${name}.name, such as ${name}.x.`,
  });
}

/**
 * Reports a read of a name that a module does not export.
 * @param module The module's name.
 * @param name The name read.
 * @param position Zero-based source index of the read.
 * @returns A failed Result describing the missing export.
 */
export function unknownExport(module: string, name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The module "${module}" does not export a value named "${name}".`,
    context: `the read ${module}.${name} at position ${position}`,
    why: 'Only the declarations marked with "out" in a module are readable from other modules.',
    fix: `Mark the declaration of "${name}" in "${module}" with "out", or read a name that "${module}" exports.`,
  });
}

/**
 * Reports an assignment to an export of another module, which is read-only.
 * @param subject The export as written, such as lib.x.
 * @param position Zero-based source index of the assignment.
 * @returns A failed Result describing the assignment.
 */
export function moduleAssignment(subject: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${subject}" is an export of another module, so it cannot be assigned.`,
    context: `the assignment to ${subject} at position ${position}`,
    why: "A module's exports are fixed when the module runs, and other modules read them without changing them.",
    fix: "Assign to a let mut name of your own, and copy the exported value into it.",
  });
}

/**
 * Reports an exported declaration whose value is an array, a struct or a reference, which cannot cross a module boundary.
 * @param name The exported name.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the export.
 */
export function notExportable(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The export "${name}" is not a number, a boolean or an enum value.`,
    context: `the declaration "out let ${name}" at position ${position}`,
    why: "Only single values can be read from another module, and an array, a struct or a reference is more than one value.",
    fix: `Export a single value, or declare "${name}" without "out" and export a single value copied from it.`,
  });
}
