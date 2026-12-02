import type { ProjectError } from "./errors";
import { err, ok, type Result } from "./result";
import { type ArrayValue, type Element, isArrayValue, isReference, isStructValue, type Value } from "./scope";
import { type ArrayType, isArrayType, isNamedType, isRefType, isStructType, type Operand, type Ty, tyText } from "./types";

// The value of an expression: an integer or a boolean. References are never expression values.
// An integer is a number, or a BigInt when it lies beyond the safe range (only 64-bit literals reach it).
export type Integer = number | bigint;

// The names a type annotation or a literal suffix may use. The integer names are the suffixes.
// A reference type: '*T' for a shared reference, '*mut T' for a mutable one. Its target is a scalar type.
// Any static type: a scalar name, or a reference type.
// The literal suffixes and the range each one allows. Unsigned suffixes start at 0.
const SUFFIX_RANGES: Readonly<Record<string, readonly [bigint, bigint]>> = {
  U8: [0n, 2n ** 8n - 1n],
  U16: [0n, 2n ** 16n - 1n],
  U32: [0n, 2n ** 32n - 1n],
  U64: [0n, 2n ** 64n - 1n],
  I8: [-(2n ** 7n), 2n ** 7n - 1n],
  I16: [-(2n ** 15n), 2n ** 15n - 1n],
  I32: [-(2n ** 31n), 2n ** 31n - 1n],
  I64: [-(2n ** 63n), 2n ** 63n - 1n],
};

// Digits followed by a suffix, with no space between them.
export const SUFFIXED_INTEGER = /^(\d+)(U8|U16|U32|U64|I8|I16|I32|I64)$/;

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

// The value of a suffixed literal, optionally negated, checked against its suffix range. The value is a number
// when it is safe, and a BigInt otherwise.
export function suffixedInteger(digits: string, suffix: string, negative: boolean): Result<Integer, ProjectError> {
  const range = SUFFIX_RANGES[suffix];
  const text = `${negative ? "-" : ""}${digits}`;
  const value = negative ? -BigInt(digits) : BigInt(digits);
  if (range === undefined || value < range[0] || value > range[1]) {
    return err({
      code: "range",
      what: `integer ${text} does not fit in ${suffix}`,
      where: "operations.ts: suffixedInteger",
      why: `A ${suffix} literal must be between ${range?.[0]} and ${range?.[1]}, so this value cannot be stored in ${suffix}.`,
      how: `Use a value within the range of ${suffix}, or change the suffix.`,
    });
  }
  if (value >= -MAX_SAFE && value <= MAX_SAFE) return ok(Number(value) + 0);
  return ok(value);
}

// A BigInt result must stay in the 64-bit range of the suffixes U64 and I64, from -2^63 up to 2^64-1.
export function checkedBigInteger(value: bigint): Result<bigint, ProjectError> {
  if (value >= -(2n ** 63n) && value <= 2n ** 64n - 1n) return ok(value);
  return err({
    code: "range",
    what: `integer ${value} is outside the 64-bit range`,
    where: "operations.ts: checkedBigInteger",
    why: "A 64-bit integer lies between -2^63 and 2^64-1, so a larger result would have no 64-bit value.",
    how: "Use smaller 64-bit values or fewer multiplications so every intermediate result stays in range.",
  });
}

export function checkedInteger(value: number): Result<number, ProjectError> {
  // Adding 0 turns a negative zero, such as the result of -0 or 0 * -1, into zero.
  if (Number.isSafeInteger(value)) return ok(value + 0);
  return err({
    code: "range",
    what: `integer ${value} is outside the exact integer range`,
    where: "operations.ts: checkedInteger",
    why: `Integers beyond ${Number.MAX_SAFE_INTEGER} cannot be represented exactly, so this result would be silently wrong.`,
    how: "Use smaller integers or fewer multiplications so every intermediate result stays in range.",
  });
}

export function requireInteger(value: Operand, operator: string): Result<Integer, ProjectError> {
  if (typeof value === "number" || typeof value === "bigint") return ok(value);
  return err({
    code: "type",
    what: `cannot apply '${operator}' to the boolean ${value}`,
    where: "operations.ts: requireInteger",
    why: "Booleans take no arithmetic, so '+', '-', '*' and unary '-' need integer operands.",
    how: "Use integers in the arithmetic, or read the boolean directly without an operator.",
  });
}

export function integerOperands(
  left: Operand,
  right: Operand,
  operator: string,
): Result<[Integer, Integer], ProjectError> {
  const a = requireInteger(left, operator);
  if (!a.ok) return a;
  const b = requireInteger(right, operator);
  if (!b.ok) return b;
  if (typeof a.value !== typeof b.value) {
    return err({
      code: "type",
      what: `cannot apply '${operator}' to a plain integer and a 64-bit integer`,
      where: "operations.ts: integerOperands",
      why: "A plain integer and a 64-bit integer are different kinds, so they cannot be combined in one operation.",
      how: "Use two plain integers or two 64-bit integers in the operation.",
    });
  }
  return ok([a.value, b.value]);
}

// Integers outside the safe range would lose precision or become Infinity, so they are errors.
// Arithmetic takes integers only; a boolean operand is an error naming the operator.
// Booleans only: '!', '&&' and '||' have no meaning for an integer.
export function requireBoolean(value: Operand, operator: string): Result<boolean, ProjectError> {
  if (typeof value === "boolean") return ok(value);
  return err({
    code: "type",
    what: `cannot apply '${operator}' to the integer ${value}`,
    where: "operations.ts: requireBoolean",
    why: `The operator '${operator}' takes booleans only, and an integer has no truth value for it.`,
    how: "Use a boolean operand, such as true, false or a boolean variable.",
  });
}

export function compare(a: Operand, b: Operand, operator: string): Result<boolean, ProjectError> {
  if (operator === "==" || operator === "!=") {
    if (typeof a !== typeof b) {
      return err({
        code: "type",
        what: `cannot compare ${kindName(a)} with ${kindName(b)} using '${operator}'`,
        where: "operations.ts: compare",
        why: "Equality compares two values of the same kind, and an integer is never equal to a boolean.",
        how: "Compare two integers or two booleans.",
      });
    }
    return ok(operator === "==" ? a === b : a !== b);
  }
  const operands = integerOperands(a, b, operator);
  if (!operands.ok) return operands;
  const [x, y] = operands.value;
  if (operator === "<") return ok(x < y);
  if (operator === "<=") return ok(x <= y);
  if (operator === ">") return ok(x > y);
  return ok(x >= y);
}

// Unary '-'. A 64-bit integer is checked against its own range.
export function negate(value: Integer): Result<Integer, ProjectError> {
  return typeof value === "bigint" ? checkedBigInteger(-value) : checkedInteger(-value);
}

// A plain integer and a 64-bit integer cannot be combined; the operands are checked by integerOperands first.
function mixedKinds(operator: string): Result<never, ProjectError> {
  return err({
    code: "type",
    what: `cannot apply '${operator}' to a plain integer and a 64-bit integer`,
    where: "operations.ts: mixedKinds",
    why: "A plain integer and a 64-bit integer are different kinds, so they cannot be combined in one operation.",
    how: "Use two plain integers or two 64-bit integers in the operation.",
  });
}

function divisionByZero(a: Integer, operator: string): Result<never, ProjectError> {
  return err({
    code: "division",
    what: `division by zero in '${operator}' with ${a} ${operator} 0`,
    where: "operations.ts: multiplicative",
    why: "A quotient or remainder by zero has no value, so the result would be undefined.",
    how: "Make the right-hand operand non-zero.",
  });
}

// '+' and '-' on two plain integers, or two 64-bit integers.
export function additive(a: Integer, b: Integer, operator: string): Result<Integer, ProjectError> {
  if (typeof a === "bigint" && typeof b === "bigint") return checkedBigInteger(operator === "+" ? a + b : a - b);
  if (typeof a === "number" && typeof b === "number") return checkedInteger(operator === "+" ? a + b : a - b);
  return mixedKinds(operator);
}

// '*', '/' and '%'. Division truncates toward zero and '%' takes the sign of the dividend.
export function multiplicative(a: Integer, b: Integer, operator: string): Result<Integer, ProjectError> {
  if (typeof a === "bigint" && typeof b === "bigint") {
    if (operator === "*") return checkedBigInteger(a * b);
    if (b === 0n) return divisionByZero(a, operator);
    return checkedBigInteger(operator === "%" ? a % b : a / b);
  }
  if (typeof a !== "number" || typeof b !== "number") return mixedKinds(operator);
  if (operator === "*") return checkedInteger(a * b);
  if (b === 0) return divisionByZero(a, operator);
  // The remainder of safe integers is exact, so (a - remainder) / b is an exact quotient.
  const remainder = a % b;
  if (operator === "%") return checkedInteger(remainder);
  return checkedInteger((a - remainder) / b);
}

export function replaceWhole(name: string, current: Value, value: Element): Result<Value, ProjectError> {
  if (isReference(current)) {
    return err({
      code: "type",
      what: `cannot assign ${kindName(value)} to reference ${JSON.stringify(name)}`,
      where: "operations.ts: replaceWhole",
      why: "A reference variable holds a reference, and replacing it would change its kind; only the value it points at may change.",
      how: `Write through it with '*${name} = <expression>;' instead.`,
    });
  }
  if (isArrayValue(current)) {
    if (!isArrayValue(value) || !sameShape(current, value)) {
      return err({
        code: "type",
        what: isArrayValue(value)
          ? `cannot assign an array to array ${JSON.stringify(name)} of another shape`
          : `cannot assign ${kindName(value)} to array ${JSON.stringify(name)}`,
        where: "operations.ts: replaceWhole",
        why: "An array keeps its size and element kinds, so it can be replaced only by an array with the same shape.",
        how: `Assign an array literal with the same number of elements, or write single elements with ${name}[i] = value;.`,
      });
    }
    return ok(value);
  }
  if (isArrayValue(value) || typeof current !== typeof value) {
    return err({
      code: "type",
      what: `cannot assign ${kindName(value)} to ${kindName(current)} variable ${JSON.stringify(name)}`,
      where: "operations.ts: replaceWhole",
      why: "A variable keeps the kind it was declared with, so an integer, a boolean and an array cannot replace one another.",
      how: `Assign a value of the same kind as ${name}, or declare a new variable for the other kind.`,
    });
  }
  return ok(value);
}

export function replaceElement(name: string, current: Value, indexes: readonly Operand[], value: Element): Result<Value, ProjectError> {
  if (!isArrayValue(current)) {
    return err({
      code: "type",
      what: `cannot index ${JSON.stringify(name)}, which is ${kindName(current)}`,
      where: "operations.ts: replaceElement",
      why: "Only an array can be indexed, and this variable holds an integer, a boolean or a reference.",
      how: `Index an array variable, or assign the whole value to ${name} directly.`,
    });
  }
  const path: number[] = [];
  for (const index of indexes) {
    const position = requireIndex(index, name);
    if (!position.ok) return position;
    path.push(position.value);
  }
  return updatePath(current, path, value, name);
}

export function updatePath(array: ArrayValue, path: readonly number[], value: Element, name: string): Result<ArrayValue, ProjectError> {
  const [first, ...rest] = path;
  if (first === undefined) return ok(array);
  const element = array[first];
  if (first < 0 || element === undefined) return outOfBounds(first, array.length, name, "parse.ts: updatePath");
  let replacement: Element;
  if (rest.length === 0) {
    if (isArrayValue(element) !== isArrayValue(value) || (typeof element !== "object" && typeof element !== typeof value)) {
      return err({
        code: "type",
        what: `cannot store ${kindName(value)} in an element of ${JSON.stringify(name)}, which holds ${kindName(element)}`,
        where: "operations.ts: updatePath",
        why: "Every element of an array keeps its kind, so a value of another kind cannot replace it.",
        how: "Store a value of the same kind as the element already there.",
      });
    }
    if (isArrayValue(element) && isArrayValue(value) && !sameShape(element, value)) {
      return err({
        code: "type",
        what: `cannot store an array of another shape in an element of ${JSON.stringify(name)}`,
        where: "operations.ts: updatePath",
        why: "A nested array keeps its size, so its replacement must have the same shape.",
        how: "Store an array literal with the same number of elements.",
      });
    }
    replacement = value;
  } else {
    if (!isArrayValue(element)) {
      return err({
        code: "type",
        what: `cannot index into an element of ${JSON.stringify(name)}, which holds ${kindName(element)}`,
        where: "operations.ts: updatePath",
        why: "Only a nested array can be indexed again, and this element is an integer or a boolean.",
        how: "Use fewer indexes, so the last one reaches the element.",
      });
    }
    const inner = updatePath(element, rest, value, name);
    if (!inner.ok) return inner;
    replacement = inner.value;
  }
  return ok([...array.slice(0, first), replacement, ...array.slice(first + 1)]);
}

// The array elements copied by a write through the given indexes: every array on the path is copied whole.
export function copyCost(current: Value, indexes: readonly Operand[]): number {
  let cost = 0;
  let node: Value | undefined = current;
  for (const index of indexes) {
    if (node === undefined || !isArrayValue(node)) break;
    cost += node.length;
    node = typeof index === "number" ? node[index] : undefined;
  }
  return cost;
}

export function sameShape(a: Element, b: Element): boolean {
  if (!isArrayValue(a) || !isArrayValue(b)) return !isArrayValue(a) && !isArrayValue(b) && typeof a === typeof b;
  if (a.length !== b.length) return false;
  return a.every((element, i) => {
    const other = b[i];
    return other !== undefined && sameShape(element, other);
  });
}

export function requireIndex(index: Operand, name: string): Result<number, ProjectError> {
  if (typeof index !== "number") {
    return err({
      code: "type",
      what: typeof index === "bigint"
        ? `index of ${JSON.stringify(name)} is the 64-bit integer ${index}, not a plain integer`
        : `index of ${JSON.stringify(name)} is the boolean ${index}, not an integer`,
      where: "operations.ts: requireIndex",
      why: "An array is indexed by plain integers, and a boolean or a 64-bit integer cannot select an element.",
      how: "Use a plain integer index, such as a[0].",
    });
  }
  return ok(index);
}

// Assigns a whole variable. An array may be replaced only by an array of the same shape.
// Assigns one element of the array held by NAME, found by following the indexes.
// Returns the array with the element at 'path' replaced by 'value'. The element must keep its kind and shape.
// Two elements have the same shape when they are both integers, both booleans, or arrays of equal length
// whose elements also have the same shape.
// An index must be an integer that lies inside the array.
export function outOfBounds(index: number, length: number, name: string, where: string): Result<never, ProjectError> {
  return err({
    code: "index",
    what: `index ${index} is out of bounds for array ${JSON.stringify(name)} of length ${length}`,
    where,
    why: "An array has a fixed size, and an index must select one of its elements, from 0 up to its length minus one.",
    how: `Use an index from 0 to ${length - 1}.`,
  });
}

export const kindOf = (element: Element): string => (isArrayValue(element) ? "array" : typeof element);

// The kind of an element or value, as it appears in messages.
export const kindName = (value: Value | Element): string => {
  if (isArrayValue(value)) return "an array";
  if (isReference(value)) return "a reference";
  if (isStructValue(value)) return `a ${value.type.struct} struct`;
  if (typeof value === "bigint") return "a 64-bit integer";
  return typeof value === "number" ? "an integer" : "a boolean";
};

// Whether an integer lies in the range of an integer type name, such as U8 or I64.
export function integerFits(value: Integer, suffix: string): boolean {
  const range = SUFFIX_RANGES[suffix];
  if (range === undefined) return false;
  const exact = BigInt(value);
  return exact >= range[0] && exact <= range[1];
}

// A value stored in a variable of the given type: a Bool takes a boolean, and an integer type takes an integer in its range.
// An array value fits an array type when its length matches and each element fits the element type.
function checkArrayType(value: Value, type: ArrayType, where: string): Result<void, ProjectError> {
  if (!isArrayValue(value) || value.length !== type.length) {
    return err({
      code: "type",
      what: `cannot store ${kindName(value)} in a ${tyText(type)}`,
      where,
      why: "An array keeps its length and element type, so only an array of the same length and element type can be stored in it.",
      how: `Store an array of length ${type.length}, or change the annotation.`,
    });
  }
  for (const element of value) {
    const fit = checkType(element, type.element, where);
    if (!fit.ok) return fit;
  }
  return ok(undefined);
}

// A value of an unannotated binding, which defaults to the type given: its integers must fit it. Booleans and
// references pass, since a binding with no known type may hold them.
export function checkDefault(value: Value, type: Ty, where: string): Result<void, ProjectError> {
  if (isArrayValue(value)) {
    for (const element of value) {
      const fit = checkDefault(element, type, where);
      if (!fit.ok) return fit;
    }
    return ok(undefined);
  }
  if (typeof value === "boolean" || isReference(value)) return ok(undefined);
  return checkType(value, type, where);
}

export function checkType(value: Value, type: Ty, where: string): Result<void, ProjectError> {
  if (isArrayType(type)) return checkArrayType(value, type, where);
  if (isStructType(type)) {
    if (isStructValue(value) && value.type.struct === type.struct) return ok(undefined);
    return err({
      code: "type",
      what: `cannot store ${kindName(value)} in a ${tyText(type)}`,
      where,
      why: "A struct variable holds a struct of its own declaration, so a value of another struct or another kind cannot be stored in it.",
      how: `Store a ${tyText(type)} value, built with ${tyText(type)} { ... }.`,
    });
  }
  if (isNamedType(type)) {
    return err({
      code: "name",
      what: `unknown type ${JSON.stringify(type.named)}`,
      where,
      why: "A type name must name a struct declared before it is used.",
      how: `Declare struct ${type.named} before using it.`,
    });
  }
  if (isRefType(type)) {
    if (isReference(value) && value.mutable === type.mutable) return ok(undefined);
    return err({
      code: "type",
      what: `cannot store ${kindName(value)} in a ${tyText(type)}`,
      where,
      why: "A reference variable holds a reference of its declared mutability, so a value of another kind or mutability cannot be stored in it.",
      how: "Store a reference with the same type, '&' for '*T' and '&mut' for '*mut T'.",
    });
  }
  if (type === "Bool") {
    if (typeof value === "boolean") return ok(undefined);
    return err({
      code: "type",
      what: `cannot store ${kindName(value)} in a Bool`,
      where,
      why: "A Bool variable holds only true or false, so an integer or an array cannot be stored in it.",
      how: "Store a boolean, such as true, false or a comparison.",
    });
  }
  if (typeof value !== "number" && typeof value !== "bigint") {
    return err({
      code: "type",
      what: `cannot store ${kindName(value)} in a ${type}`,
      where,
      why: `A ${type} variable holds an integer, so a boolean, an array or a reference cannot be stored in it.`,
      how: `Store an integer that fits ${type}.`,
    });
  }
  if (integerFits(value, type)) return ok(undefined);
  return err({
    code: "range",
    what: `integer ${value} does not fit in ${type}`,
    where,
    why: `A ${type} variable holds only integers in its range, so this value cannot be stored in it.`,
    how: `Use a value that fits ${type}, or declare the variable with a wider type.`,
  });
}

// Replaces the field at the path inside a struct value, and returns the new struct: the struct is never changed in place.
// Each field on the path must be declared mut, and the value must fit the field's type.
export function replaceField(name: string, current: Value, fields: readonly string[], value: Element): Result<Value, ProjectError> {
  const [first, ...rest] = fields;
  if (first === undefined) return ok(value);
  if (!isStructValue(current)) {
    return err({
      code: "type",
      what: `cannot read field ${JSON.stringify(first)} of ${JSON.stringify(name)}, which is ${kindName(current)}`,
      where: "operations.ts: replaceField",
      why: "Only a struct has fields, so a field can be written only inside a struct value.",
      how: "Write a field of a struct variable.",
    });
  }
  const declared = current.type.fields.find((candidate) => candidate.name === first);
  if (declared === undefined) {
    return err({
      code: "name",
      what: `struct ${current.type.struct} has no field ${JSON.stringify(first)}`,
      where: "operations.ts: replaceField",
      why: "A field can be written only if the struct declares it.",
      how: "Write a field the struct declares.",
    });
  }
  if (!declared.mutable) {
    return err({
      code: "type",
      what: `field ${JSON.stringify(first)} of ${current.type.struct} is not mut`,
      where: "operations.ts: replaceField",
      why: "A field is written only when it is declared mut, and the struct variable is let mut.",
      how: `Declare the field as 'mut ${first}' in struct ${current.type.struct}.`,
    });
  }
  const inner = current.values[first];
  if (inner === undefined) {
    return err({
      code: "name",
      what: `struct ${current.type.struct} has no value for field ${JSON.stringify(first)}`,
      where: "operations.ts: replaceField",
      why: "A struct value gives every field of its struct.",
      how: "Build the struct with a value for every field.",
    });
  }
  const replacement = replaceField(name, inner, rest, value);
  if (!replacement.ok) return replacement;
  const fit = checkType(replacement.value, declared.type, "operations.ts: replaceField");
  if (!fit.ok) return fit;
  return ok({ type: current.type, values: { ...current.values, [first]: replacement.value } });
}
