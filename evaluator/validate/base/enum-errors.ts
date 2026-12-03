import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";

/**
 * Reports an enum's name used as a value, such as a bare Color.
 * @param name The enum's name.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the misuse.
 */
export function enumTypeAsValue(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is an enum, not a value, so it cannot be used here.`,
    context: `the use of "${name}" at position ${position}`,
    why: "An enum names a type, and its values are the variants written as Name::Variant.",
    fix: `Write one of its variants, such as ${name}::...`,
  });
}

/**
 * Reports a variant that names an enum which the blocks do not declare.
 * @param name The name written before the colons.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the unknown enum.
 */
export function unknownEnum(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is not an enum declared in this block or an enclosing one.`,
    context: `the variant written with "${name}::" at position ${position}`,
    why: "A variant is written as Name::Variant, and Name must be an enum declared before it is used.",
    fix: `Declare the enum with enum ${name} { ... } before using its variants.`,
  });
}

/**
 * Reports a variant name that the enum does not declare.
 * @param enumName The enum's name.
 * @param variant The variant written.
 * @param variants The variants the enum declares.
 * @param position Zero-based source index of the variant's enum name.
 * @returns A failed Result describing the unknown variant.
 */
export function unknownVariant(enumName: string, variant: string, variants: string[], position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `${enumName} has no variant named "${variant}".`,
    context: `the variant ${enumName}::${variant} at position ${position}`,
    why: "A variant must be one that the enum declares, so that its value is one of the enum's values.",
    fix: `Use one of the variants of ${enumName}: ${variants.join(", ")}.`,
  });
}

/**
 * Reports an enum that lists the same variant twice.
 * @param enumName The enum's name.
 * @param variant The variant listed twice.
 * @param position Zero-based source index of the second listing.
 * @returns A failed Result describing the duplicate.
 */
export function duplicateVariant(enumName: string, variant: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The enum ${enumName} lists the variant "${variant}" twice.`,
    context: `the second "${variant}" in ${enumName} at position ${position}`,
    why: "Each variant of an enum has one name, so a repeated name would make the two listings indistinguishable.",
    fix: `Remove one of the "${variant}" variants from ${enumName}.`,
  });
}

/**
 * Reports an ordering or arithmetic operator applied to an enum, which only compares by equality.
 * @param op The operator as written.
 * @param enumName The enum's name.
 * @param position Zero-based source index of the operator.
 * @returns A failed Result describing the misuse.
 */
export function enumOperator(op: string, enumName: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${op}" cannot be used with the enum ${enumName}.`,
    context: `the "${op}" at position ${position}`,
    why: "Variants of an enum have no order and no arithmetic, so only == and != compare them.",
    fix: "Compare the variants with == or !=, or use numbers for the arithmetic.",
  });
}

/**
 * Reports a comparison or branch that joins values of two different enums.
 * @param left The first enum's name.
 * @param right The second enum's name.
 * @param position Zero-based source index of the comparison or conditional.
 * @returns A failed Result describing the mismatch.
 */
export function differentEnums(left: string, right: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The values come from different enums: ${left} and ${right}.`,
    context: `the operation at position ${position}`,
    why: "Variants of different enums are different types, so they can never be equal or share a value.",
    fix: `Use variants of one enum on both sides, such as ${left}::... with ${left}::....`,
  });
}

/**
 * Reports a whole enum value assigned after its declaration, which the language does not allow.
 * @param name The name, field or reference assigned.
 * @param enumName The enum's name.
 * @param position Zero-based source index of the assignment.
 * @returns A failed Result describing the unsupported assignment.
 */
export function enumAssignment(name: string, enumName: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" holds a ${enumName}, and a whole ${enumName} value cannot be assigned to it after its declaration.`,
    context: `the assignment to "${name}" at position ${position}`,
    why: "Enum values are fixed when they are declared, so a later assignment of a whole value is not supported.",
    fix: "Declare a new name with let for the new value, or give the enum value in the declaration.",
  });
}

/**
 * Reports an array of enum values, which arrays do not hold.
 * @param position Zero-based source index of the array.
 * @returns A failed Result describing the unsupported array.
 */
export function enumArray(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "An array cannot hold enum values.",
    context: `the array at position ${position}`,
    why: "Arrays hold numbers or booleans, and enum values are stored only in declarations, parameters and struct fields.",
    fix: "Store each enum value in its own name, or in a struct field.",
  });
}

/**
 * Reports a program whose final value is an enum, since an exit code can only be a number or a boolean.
 * @param position Zero-based source index of the final expression.
 * @returns A failed Result describing the program's result.
 */
export function enumResult(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "The program's final value is an enum, but its result must be a number or a boolean.",
    context: `the final expression at position ${position}`,
    why: "The result of a program is an exit code, which is a number, or a boolean that gives 1 or 0.",
    fix: "End the program with a comparison of the enum values, such as Color::Red == Color::Blue.",
  });
}

/**
 * Reports a case pattern that names a variant of another enum than the one matched.
 * @param pattern The pattern's enum name.
 * @param scrutinee The enum of the value matched.
 * @param position Zero-based source index of the case.
 * @returns A failed Result describing the mismatch.
 */
export function patternOfOtherEnum(pattern: string, scrutinee: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `A case pattern is a variant of ${pattern}, but the value to match is a ${scrutinee}.`,
    context: `the pattern at position ${position}`,
    why: "A case can match only a variant of the enum that the match is over.",
    fix: `Write a variant of ${scrutinee}, such as ${scrutinee}::..., or match a ${pattern} value.`,
  });
}

/**
 * Reports a match over an enum that leaves some variants without a case.
 * @param enumName The enum's name.
 * @param missing The variants no case names.
 * @param position Zero-based source index of the match's closing brace.
 * @returns A failed Result describing the missing cases.
 */
export function uncoveredVariants(enumName: string, missing: string[], position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The match does not cover the variants ${missing.join(", ")}.`,
    context: `the match whose closing brace is at position ${position}`,
    why: "A match over an enum needs a case for every variant, or a _ case that matches the rest.",
    fix: `Add a case for each missing variant, such as case ${enumName}::${missing[0]} => ...;, or add a _ case.`,
  });
}
