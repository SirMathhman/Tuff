import { type Result } from "../../../core/result";
import { fail, invalidSource, type TuffError } from "../../../core/tuff-error";

/**
 * Writes a module's key as the path a program uses, with "::" between the names: the key lib/bar is written lib::bar.
 * @param key The module's key, its names joined with "/".
 * @returns The path as written in source.
 */
export function modulePath(key: string): string {
  return key.split("/").join("::");
}

/**
 * Reports a read of a module that the map of modules does not give, such as lib::bar.x when no module lib/bar is given.
 * @param key The module's key, its names joined with "/".
 * @param position Zero-based source index of the read.
 * @returns A failed Result describing the missing module.
 */
export function missingModule(key: string, position: number): Result<never, TuffError> {
  const path = modulePath(key);
  return fail({
    kind: "module",
    message: `No module at "${path}" was given.`,
    context: `the read ${path} at position ${position}`,
    why: "A read such as lib::bar.x reads the module at that path in the map of modules, and the map holds no module for it.",
    fix: `Add a module named ${path} to the map of modules, keyed by its names joined with a slash.`,
  });
}

/**
 * Reports a module's name used as a value, where only one of its exports can be read.
 * @param name The module's name.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the misuse.
 */
export function moduleAsValue(name: string, position: number): Result<never, TuffError> {
  const path = modulePath(name);
  return invalidSource(position, {
    message: `"${path}" names a module, which is not a value.`,
    context: `the module "${path}" at position ${position}`,
    why: "A module holds declarations that other code reads one at a time, so the module itself has no value.",
    fix: `Read one of the exports of "${path}" with ${path}.name, such as ${path}.x.`,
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
  const path = modulePath(module);
  return invalidSource(position, {
    message: `The module "${path}" does not export a value named "${name}".`,
    context: `the read ${path}.${name} at position ${position}`,
    why: 'Only the declarations marked with "out" in a module are readable from other modules.',
    fix: `Mark the declaration of "${name}" in "${path}" with "out", or read a name that "${path}" exports.`,
  });
}

/**
 * Reports an assignment to an export of another module, which is read-only.
 * @param subject The export as written, such as lib.x.
 * @param position Zero-based source index of the assignment.
 * @returns A failed Result describing the assignment.
 */
export function moduleAssignment(subject: string, position: number): Result<never, TuffError> {
  const written = modulePath(subject);
  return invalidSource(position, {
    message: `"${written}" is an export of another module, so it cannot be assigned.`,
    context: `the assignment to ${written} at position ${position}`,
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
