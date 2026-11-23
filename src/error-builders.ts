import { type Err, type ErrorWhere, type TuffError, err } from "./errors.ts";

/**
 * Builds an IndexOutOfRange error for an index outside an array.
 * @param where - The token of the index expression.
 * @param index - The index that was used.
 * @param length - The length of the array.
 * @returns An Err result holding the IndexOutOfRange error.
 */
export function indexOutOfRangeAt(
  where: ErrorWhere,
  index: number,
  length: number,
): Err<TuffError> {
  return err({
    where,
    fix: `Use an index from 0 to ${length - 1}.`,
    why: `Index ${index} is outside an array of length ${length}.`,
    kind: "IndexOutOfRange",
  });
}

/** The deepest a call may nest before the evaluator reports CallTooDeep. */
export const MAX_CALL_DEPTH = 200;

/**
 * Builds a CallTooDeep error for a call nested deeper than MAX_CALL_DEPTH.
 * @param where - The token of the call that goes too deep.
 * @returns An Err result holding the CallTooDeep error.
 */
export function callTooDeepAt(where: ErrorWhere): Err<TuffError> {
  return err({
    kind: "CallTooDeep",
    why: `Calls nest deeper than ${MAX_CALL_DEPTH} levels.`,
    where,
    fix: "Stop the recursion, or call the function fewer times.",
  });
}

/**
 * Builds a ReferenceEscapes error for a reference stored where its target is out of scope.
 * @param where - The token that would store the reference.
 * @returns An Err result holding the ReferenceEscapes error.
 */
export function referenceEscapesAt(where: ErrorWhere): Err<TuffError> {
  return err({
    where,
    fix: "Keep the reference inside the block of the value it points to, or copy the value instead.",
    why: "The referenced name is declared in a block that has already ended.",
    kind: "ReferenceEscapes",
  });
}

/**
 * Builds a BitwiseOutOfRange error for a value outside the range its bitwise operator allows.
 * @param where - The token of the bitwise operator.
 * @param value - The offending operand or shift amount.
 * @param allowed - A description of the allowed range.
 * @returns An Err result holding the BitwiseOutOfRange error.
 */
export function bitwiseOutOfRangeAt(
  where: ErrorWhere,
  value: number,
  allowed: string,
): Err<TuffError> {
  return err({
    where,
    fix: `Use a value that is ${allowed}.`,
    why: `${value} is outside the allowed range: it must be ${allowed}.`,
    kind: "BitwiseOutOfRange",
  });
}

/**
 * Builds an out-of-range error for a sized integer value. U64 has its own kind; the other types share IntegerOutOfRange.
 * @param where - The token of the literal or operator that produced the value.
 * @param value - The value that is out of range.
 * @param type - The name of the integer type, such as "I8".
 * @param min - The smallest value of the type.
 * @param max - The largest value of the type.
 * @returns An Err result holding the out-of-range error.
 */
export function integerOutOfRangeAt(
  where: ErrorWhere,
  value: bigint,
  type: string,
  min: bigint,
  max: bigint,
): Err<TuffError> {
  return err({
    where,
    fix: `Use a ${type} value from ${min} to ${max}.`,
    why: `${value} is outside the ${type} range, which runs from ${min} to ${max}.`,
    kind: type === "U64" ? "U64OutOfRange" : "IntegerOutOfRange",
  });
}

/**
 * Builds an InvalidTerm error for a let annotation that names a struct which was not declared.
 * @param where - The token of the annotation.
 * @param name - The struct name that was used.
 * @returns An Err result holding the InvalidTerm error.
 */
export function undeclaredTypeAt(
  where: ErrorWhere,
  name: string,
): Err<TuffError> {
  if (name === "Void") {
    return err({
      where,
      fix: "Use Void only as a return type, such as fn name() : Void => ...;.",
      why: "Void is a return type, so it cannot annotate a binding.",
      kind: "InvalidTerm",
    });
  }

  return err({
    where,
    fix: `Declare struct ${name} { ... } at the start of the program, or use a sized integer type, Bool, or an array type.`,
    why: `${JSON.stringify(name)} is not a declared struct, so it is not a type.`,
    kind: "InvalidTerm",
  });
}

/**
 * Builds an ImmutableAssignment error for a field that cannot be assigned: a field not declared mut,
 * or any field of an anonymous record, which has no declaration to mark it.
 * @param where - The token of the record name.
 * @param field - The field that was assigned.
 * @param struct - The struct the record was built from, or undefined for an anonymous record.
 * @returns An Err result holding the ImmutableAssignment error.
 */
export function immutableFieldAt(
  where: ErrorWhere,
  field: string,
  struct: string | undefined,
): Err<TuffError> {
  if (struct === undefined) {
    return err({
      where,
      fix: "Build the value with a struct constructor and declare the field mut.",
      why: "The fields of an anonymous record cannot be assigned.",
      kind: "ImmutableAssignment",
    });
  }

  return err({
    where,
    fix: `Declare it in the struct definition as mut ${field} : Type.`,
    why: `${JSON.stringify(field)} is not declared mut in struct ${struct}, so it cannot be assigned.`,
    kind: "ImmutableAssignment",
  });
}

/**
 * Builds an UndefinedStruct error for a constructor whose struct name was not declared.
 * @param where - The token of the struct name.
 * @param name - The struct name that was used.
 * @returns An Err result holding the UndefinedStruct error.
 */
export function undefinedStructAt(
  where: ErrorWhere,
  name: string,
): Err<TuffError> {
  return err({
    where,
    fix: `Declare the struct first with struct ${name} { ... } before the statements.`,
    why: `${JSON.stringify(name)} is not a declared struct.`,
    kind: "UndefinedStruct",
  });
}

/**
 * Builds a MissingField error for a struct constructor that leaves out fields.
 * @param where - The token of the struct name.
 * @param name - The struct name.
 * @param missing - The names of the fields that were left out.
 * @returns An Err result holding the MissingField error.
 */
export function missingFieldAt(
  where: ErrorWhere,
  name: string,
  missing: string[],
): Err<TuffError> {
  return err({
    where,
    fix: `Give a value for each of these fields: ${missing.join(", ")}.`,
    why: `The constructor of ${name} leaves out ${missing.join(", ")}.`,
    kind: "MissingField",
  });
}

/**
 * Builds an UndefinedField error for a field name that a record does not have.
 * @param where - The token of the field name.
 * @param name - The field name that was used.
 * @param fields - The names of the record's fields.
 * @returns An Err result holding the UndefinedField error.
 */
export function fieldNotFoundAt(
  where: ErrorWhere,
  name: string,
  fields: string[],
): Err<TuffError> {
  return err({
    where,
    fix: `Use one of the record's fields: ${fields.join(", ")}.`,
    why: `${JSON.stringify(name)} is not a field of this record.`,
    kind: "UndefinedField",
  });
}

/**
 * Builds a DivisionByZero error for a division whose divisor is zero.
 * @param where - The token of the division operator.
 * @param operand - What is being divided, such as "A number" or "A U64".
 * @returns An Err result holding the DivisionByZero error.
 */
export function divisionByZeroAt(
  where: ErrorWhere,
  operand: string,
): Err<TuffError> {
  return err({
    where,
    fix: "Use a divisor other than zero.",
    why: `${operand} cannot be divided by zero.`,
    kind: "DivisionByZero",
  });
}

/**
 * Builds an EmptyArrayLiteral error for an array literal with no elements.
 * @param where - The token that opens the empty array.
 * @returns An Err result holding the EmptyArrayLiteral error.
 */
export function emptyArrayAt(where: ErrorWhere): Err<TuffError> {
  return err({
    where,
    fix: "Write at least one element, such as [0]; the first element sets the array's type.",
    why: "An empty array has no element, so its element type cannot be checked.",
    kind: "EmptyArrayLiteral",
  });
}

/**
 * Builds a UseAfterMove error for a whole array used after it was moved.
 * @param where - The token that names the moved array.
 * @returns An Err result holding the UseAfterMove error.
 */
export function useAfterMoveAt(where: ErrorWhere): Err<TuffError> {
  return err({
    where,
    fix: `Assign ${where.text} a new value before using it again.`,
    why: `${where.text} was moved by an earlier use of the whole array or record.`,
    kind: "UseAfterMove",
  });
}

/**
 * Builds a ReturnOutsideFunction error for a return statement that is not inside a function body.
 * @param where - The token of the return keyword.
 * @returns An Err result holding the ReturnOutsideFunction error.
 */
export function returnOutsideFunctionAt(where: ErrorWhere): Err<TuffError> {
  return err({
    where,
    fix: "Move the return into a function body, or remove it.",
    why: "return leaves a function, and this return is not inside one.",
    kind: "ReturnOutsideFunction",
  });
}

/**
 * Builds an UndefinedModule error for an entry name that has no module source. No token is the cause, so the where has index -1.
 * @param name - The entry name that was used.
 * @returns An Err result holding the UndefinedModule error.
 */
export function undefinedModuleAt(name: string): Err<TuffError> {
  return err({
    where: { index: -1, text: name },
    fix: `Pass the source of ${JSON.stringify(name)} under that key, or use the name of a module that is passed.`,
    why: `${JSON.stringify(name)} is not a key of the modules, so there is no source to run.`,
    kind: "UndefinedModule",
  });
}

/**
 * Builds an UndefinedName error for a reference to an undeclared name.
 * @param where - The token where the name is referenced.
 * @returns An Err result holding the UndefinedName error.
 */
export function undefinedNameAt(where: ErrorWhere): Err<TuffError> {
  return err({
    kind: "UndefinedName",
    why: `${JSON.stringify(where.text)} is not declared.`,
    where,
    fix: `Declare it first with let ${where.text} = ...; before using it.`,
  });
}

/**
 * Builds a TypeMismatch error for a value of the wrong type at a position.
 * @param where - The token where the wrong type was used.
 * @param expected - A description of the type the position requires.
 * @param found - A description of the type that was supplied.
 * @returns An Err result holding the TypeMismatch error.
 */
export function typeMismatchAt(
  where: ErrorWhere,
  expected: string,
  found: string,
): Err<TuffError> {
  return err({
    where,
    fix: `Use ${expected} here.`,
    why: `Expected ${expected}, but got ${found}.`,
    kind: "TypeMismatch",
  });
}

/**
 * Builds an ImmutableAssignment error for an assignment to a name declared without mut.
 * @param where - The token where the assignment targets the name.
 * @returns An Err result holding the ImmutableAssignment error.
 */
export function immutableAssignmentAt(where: ErrorWhere): Err<TuffError> {
  return err({
    kind: "ImmutableAssignment",
    why: `${JSON.stringify(where.text)} was declared without mut, so it cannot be assigned.`,
    where,
    fix: `Declare it as let mut ${where.text} = ...; to allow assignment.`,
  });
}

/**
 * Builds a ResultTooLarge error for a program whose final U64 value is too large to return as a number.
 * @param where - The token where the program's result is found.
 * @param value - The result that cannot be returned exactly as a number.
 * @returns An Err result holding the ResultTooLarge error.
 */
export function programResultTooLargeAt(
  where: ErrorWhere,
  value: bigint,
): Err<TuffError> {
  return err({
    kind: "ResultTooLarge",
    why: `The program's result, ${value}, is outside ±${Number.MAX_SAFE_INTEGER}, so it cannot be returned as a number without losing digits.`,
    where,
    fix: `End the program with a value from -${Number.MAX_SAFE_INTEGER} to ${Number.MAX_SAFE_INTEGER}.`,
  });
}

/**
 * Builds a ResultTooLarge error for a value outside the safe integer range.
 * @param where - The operator or term where the value overflowed.
 * @returns An Err result holding the ResultTooLarge error.
 */
export function resultTooLargeAt(where: ErrorWhere): Err<TuffError> {
  return err({
    kind: "ResultTooLarge",
    why: `The running value leaves the safe integer range (±${Number.MAX_SAFE_INTEGER}), so its digits can no longer be stored exactly.`,
    where,
    fix: `Keep every intermediate and final result within ±${Number.MAX_SAFE_INTEGER}, for example by splitting the calculation.`,
  });
}
