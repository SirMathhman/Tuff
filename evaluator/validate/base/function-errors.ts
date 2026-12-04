import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import { type Type } from "../types/type-model";
import { typeName } from "../types/describe";

/**
 * Reports a reference argument whose name holds a type that the reference parameter does not accept.
 * @param param The parameter's name.
 * @param declared The parameter's type.
 * @param name The name given as the argument.
 * @param found The type the name holds.
 * @param position Zero-based source index of the argument.
 * @returns A failed Result describing the mismatch.
 */
export function referenceTypeMismatch(param: string, declared: Type, name: string, found: Type, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The parameter "${param}" takes a reference to ${typeName(declared)}, but "${name}" holds ${typeName(found)}.`,
    context: `the argument "&${name}" at position ${position}`,
    why: "A reference parameter sees its argument as the parameter's type, so the argument must hold a type that the parameter accepts.",
    fix: `Declare "${name}" with the parameter's type, such as let mut ${name} : ${typeName(declared)} = ...;, or change the parameter's type.`,
  });
}

/**
 * Reports a call that gives a different number of arguments than the function has parameters.
 * @param name The function's name.
 * @param expected The number of parameters.
 * @param found The number of arguments.
 * @param position Zero-based source index of the call.
 * @returns A failed Result describing the mismatch.
 */
export function arityMismatch(name: string, expected: number, found: number, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" takes ${expected} argument${expected === 1 ? "" : "s"}, but the call gives ${found}.`,
    context: `the call to "${name}" at position ${position}`,
    why: "Each argument is stored in one parameter, in order, so the call must give exactly one argument per parameter.",
    fix: `Give ${expected} argument${expected === 1 ? "" : "s"} to "${name}", in the order of its parameters.`,
  });
}

/**
 * Reports a parameter that takes a reference, given a value instead.
 * @param param The parameter's name.
 * @param position Zero-based source index of the call.
 * @returns A failed Result describing the argument.
 */
export function referenceArgumentMissing(param: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The parameter "${param}" takes a reference, but the argument is a value.`,
    context: `the argument for "${param}" in the call at position ${position}`,
    why: "A reference parameter shares the caller's name, so the argument must name a binding with & or &mut.",
    fix: `Pass the name with &, such as &x, or &mut x for a mutable reference.`,
  });
}

/**
 * Reports a parameter that takes a value, given a reference instead.
 * @param param The parameter's name.
 * @param position Zero-based source index of the call.
 * @returns A failed Result describing the argument.
 */
export function valueArgumentReference(param: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The parameter "${param}" takes a value, but the argument is a reference.`,
    context: `the argument for "${param}" in the call at position ${position}`,
    why: "A value parameter receives a copy of its argument, so a reference cannot be given to it.",
    fix: `Pass a value without "&" for "${param}", or declare the parameter with a reference type such as &I32.`,
  });
}

/**
 * Reports a mutable reference parameter given a shared reference argument.
 * @param param The parameter's name.
 * @param position Zero-based source index of the call.
 * @returns A failed Result describing the argument.
 */
export function sharedArgumentForMutable(param: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The parameter "${param}" takes a mutable reference (&mut), but the argument is shared (&).`,
    context: `the argument for "${param}" in the call at position ${position}`,
    why: "A mutable parameter may change the caller's value, which a shared reference does not allow.",
    fix: "Pass the argument with &mut, such as &mut x, where x is declared with let mut.",
  });
}

/**
 * Reports a reference argument that names a binding which is itself a reference.
 * @param param The parameter's name.
 * @param name The name given.
 * @param position Zero-based source index of the argument.
 * @returns A failed Result describing the argument.
 */
export function referenceToReference(param: string, name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The argument "${name}" for "${param}" is a reference, and a reference cannot refer to another reference.`,
    context: `the argument "&${name}" at position ${position}`,
    why: "A reference points at a value, so the argument must name a binding that holds a value.",
    fix: `Read the value with *${name} in the call, or pass a name that holds a value.`,
  });
}

/**
 * Reports a call that returns a reference used where a value is needed.
 * @param name The function's name.
 * @param position Zero-based source index of the call.
 * @returns A failed Result describing the use.
 */
export function referenceResultAsValue(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The call to "${name}" returns a reference, and a reference cannot be used as a value.`,
    context: `the call to "${name}" at position ${position}`,
    why: "A reference is an alias, so it can only be bound to a name with let.",
    fix: `Bind the result with let r = ${name}(...);, and read it with *r.`,
  });
}

/**
 * Reports a name that is a value, not a function, where a call is written.
 * @param name The name called.
 * @param position Zero-based source index of the call.
 * @returns A failed Result describing the name.
 */
export function notAFunction(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is not a function, so it cannot be called.`,
    context: `the call to "${name}" at position ${position}`,
    why: "Only a name declared with fn can be called with parentheses.",
    fix: `Declare "${name}" with fn ${name}(...) : Type => expression; before calling it, or remove the parentheses.`,
  });
}

/**
 * Reports a reference type written on a let declaration whose value is not a reference.
 * @param name The name declared.
 * @param position Zero-based source index of the annotation.
 * @returns A failed Result describing the annotation.
 */
export function referenceAnnotationOnValue(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is declared with a reference type, but its value is not a reference.`,
    context: `the annotation of "${name}" at position ${position}`,
    why: "A reference type describes a name that points at a value, so the value must be a reference with & or &mut.",
    fix: `Write the value as a reference, such as &x, or remove the "&" from the annotation.`,
  });
}

/**
 * Reports a struct field declared with a reference type, which a struct cannot hold.
 * @param struct The struct's name.
 * @param field The field's name.
 * @param position Zero-based source index of the field.
 * @returns A failed Result describing the field.
 */
export function referenceField(struct: string, field: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The field "${field}" of "${struct}" has a reference type, which a struct field cannot hold.`,
    context: `the field "${field}" at position ${position}`,
    why: "A struct stores its own values, and a reference points at a binding outside the struct.",
    fix: `Declare "${field}" with a value type, such as I32, instead of a reference.`,
  });
}

/**
 * Reports a function that returns a reference from a body that is not a reference parameter.
 * @param name The function's name.
 * @param position Zero-based source index of the function's body.
 * @returns A failed Result describing the body.
 */
export function returnNotReferenceParam(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" returns a reference, so its body must be the name of a reference parameter.`,
    context: `the body of "${name}" at position ${position}`,
    why: "A reference cannot be made from an expression, so a function can only return a reference that it was given.",
    fix: `Make the body the name of a reference parameter, such as fn ${name}(r : &I32) : &I32 => r;.`,
  });
}

/**
 * Reports a call of a function, inside its own body, when the function's result type is inferred and so not yet known.
 * @param name The function's name.
 * @param position Zero-based source index of the call.
 * @returns A failed Result describing the call.
 */
export function recursiveInferred(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The function "${name}" calls itself, but its result type is not declared.`,
    context: `the call of "${name}" at position ${position}`,
    why: "A function without a declared result type takes its type from its body, and the body cannot use that type before it is known.",
    fix: `Write the result type after the parameters, such as : I32, or remove the call of "${name}" from its own body.`,
  });
}

/**
 * Reports a return mutability mismatch between a body and its parameter.
 * @param name The function's name.
 * @param position Zero-based source index of the body.
 * @returns A failed Result describing the body.
 */
export function returnMutability(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" returns a mutable reference (&mut), but its parameter is shared (&).`,
    context: `the body of "${name}" at position ${position}`,
    why: "A function cannot give more write access than it was given.",
    fix: "Take the parameter as &mut, or return a shared reference (&).",
  });
}

/**
 * Reports a method call whose record has no function of that name, so there is nothing to call.
 * @param name The method's name.
 * @param receiver The name of the record the method is called on, as written in the source.
 * @param position Zero-based source index of the method's name.
 * @returns A failed Result describing the missing function.
 */
export function noMethod(name: string, receiver: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${receiver}" has no function "${name}", so it cannot be called.`,
    context: `the call to "${name}" at position ${position}`,
    why: "A method call reaches a function that the block the record comes from declares, and this block declares no function of that name.",
    fix: `Declare "${name}" with fn ${name}(...) : Type => expression; in that block, or remove the call.`,
  });
}

/**
 * Reports a call of a value that is not a function, such as the number a call returns when it is called again.
 * @param found The type of the value called.
 * @param position Zero-based source index of the call.
 * @returns A failed Result explaining what may be called.
 */
export function invokedNotAFunction(found: Type, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The call gives ${typeName(found)}, which is not a function, so it cannot be called.`,
    context: `the call at position ${position}`,
    why: "Only a function can be called with parentheses, and each call's parentheses call the function that the call before them returns.",
    fix: "Remove the extra parentheses, or make the call before them return a function type, such as (I32) => I32.",
  });
}
