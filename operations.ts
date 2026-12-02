import type { ProjectError } from "./errors.ts";
import { err, ok, type Result } from "./result.ts";
import { isArrayValue, isReference, type ArrayValue, type Element, type Value } from "./scope.ts";

// The value of an expression: an integer or a boolean. References are never expression values.
export type Operand = number | boolean;

// Integers outside the safe range would lose precision or become Infinity, so they are errors.
export function checkedInteger(value: number): Result<number, ProjectError> {
  // Adding 0 turns a negative zero, such as the result of -0 or 0 * -1, into zero.
  if (Number.isSafeInteger(value)) return ok(value + 0);
  return err({
    what: `integer ${value} is outside the exact integer range`,
    where: "operations.ts: checkedInteger",
    why: `Integers beyond ${Number.MAX_SAFE_INTEGER} cannot be represented exactly, so this result would be silently wrong.`,
    how: "Use smaller integers or fewer multiplications so every intermediate result stays in range.",
  });
}

// Integers outside the safe range would lose precision or become Infinity, so they are errors.
// Arithmetic takes integers only; a boolean operand is an error naming the operator.
export function requireInteger(value: Operand, operator: string): Result<number, ProjectError> {
  if (typeof value === "number") return ok(value);
  return err({
    what: `cannot apply '${operator}' to the boolean ${value}`,
    where: "operations.ts: requireInteger",
    why: "Booleans take no arithmetic, so '+', '-', '*' and unary '-' need integer operands.",
    how: "Use integers in the arithmetic, or read the boolean directly without an operator.",
  });
}

// Integers outside the safe range would lose precision or become Infinity, so they are errors.
// Arithmetic takes integers only; a boolean operand is an error naming the operator.

export function integerOperands(
  left: Operand,
  right: Operand,
  operator: string,
): Result<[number, number], ProjectError> {
  const a = requireInteger(left, operator);
  if (!a.ok) return a;
  const b = requireInteger(right, operator);
  if (!b.ok) return b;
  return ok([a.value, b.value]);
}

// Integers outside the safe range would lose precision or become Infinity, so they are errors.
// Arithmetic takes integers only; a boolean operand is an error naming the operator.
// Booleans only: '!', '&&' and '||' have no meaning for an integer.
export function requireBoolean(value: Operand, operator: string): Result<boolean, ProjectError> {
  if (typeof value === "boolean") return ok(value);
  return err({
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

// '*', '/' and '%'. Division truncates toward zero and '%' takes the sign of the dividend.
export function multiplicative(a: number, b: number, operator: string): Result<number, ProjectError> {
  if (operator === "*") return checkedInteger(a * b);
  if (b === 0) {
    return err({
      what: `division by zero in '${operator}' with ${a} ${operator} 0`,
      where: "operations.ts: multiplicative",
      why: "A quotient or remainder by zero has no value, so the result would be undefined.",
      how: "Make the right-hand operand non-zero.",
    });
  }
  // The remainder of safe integers is exact, so (a - remainder) / b is an exact quotient.
  const remainder = a % b;
  if (operator === "%") return checkedInteger(remainder);
  return checkedInteger((a - remainder) / b);
}

// Assigns a whole variable. An array may be replaced only by an array of the same shape.
export function replaceWhole(name: string, current: Value, value: Element): Result<Value, ProjectError> {
  if (isReference(current)) {
    return err({
      what: `cannot assign ${kindName(value)} to reference ${JSON.stringify(name)}`,
      where: "operations.ts: replaceWhole",
      why: "A reference variable holds a reference, and replacing it would change its kind; only the value it points at may change.",
      how: `Write through it with '*${name} = <expression>;' instead.`,
    });
  }
  if (isArrayValue(current)) {
    if (!isArrayValue(value) || !sameShape(current, value)) {
      return err({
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
      what: `cannot assign ${kindName(value)} to ${kindName(current)} variable ${JSON.stringify(name)}`,
      where: "operations.ts: replaceWhole",
      why: "A variable keeps the kind it was declared with, so an integer, a boolean and an array cannot replace one another.",
      how: `Assign a value of the same kind as ${name}, or declare a new variable for the other kind.`,
    });
  }
  return ok(value);
}

// Assigns a whole variable. An array may be replaced only by an array of the same shape.
// Assigns one element of the array held by NAME, found by following the indexes.
export function replaceElement(name: string, current: Value, indexes: readonly Operand[], value: Element): Result<Value, ProjectError> {
  if (!isArrayValue(current)) {
    return err({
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

// Assigns a whole variable. An array may be replaced only by an array of the same shape.
// Assigns one element of the array held by NAME, found by following the indexes.
// Returns the array with the element at 'path' replaced by 'value'. The element must keep its kind and shape.
export function updatePath(array: ArrayValue, path: readonly number[], value: Element, name: string): Result<ArrayValue, ProjectError> {
  const [first, ...rest] = path;
  if (first === undefined) return ok(array);
  const element = array[first];
  if (first < 0 || element === undefined) return outOfBounds(first, array.length, name, "parse.ts: updatePath");
  let replacement: Element;
  if (rest.length === 0) {
    if (isArrayValue(element) !== isArrayValue(value) || (typeof element !== "object" && typeof element !== typeof value)) {
      return err({
        what: `cannot store ${kindName(value)} in an element of ${JSON.stringify(name)}, which holds ${kindName(element)}`,
        where: "operations.ts: updatePath",
        why: "Every element of an array keeps its kind, so a value of another kind cannot replace it.",
        how: "Store a value of the same kind as the element already there.",
      });
    }
    if (isArrayValue(element) && isArrayValue(value) && !sameShape(element, value)) {
      return err({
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

// Assigns a whole variable. An array may be replaced only by an array of the same shape.
// Assigns one element of the array held by NAME, found by following the indexes.
// Returns the array with the element at 'path' replaced by 'value'. The element must keep its kind and shape.
// Two elements have the same shape when they are both integers, both booleans, or arrays of equal length
// whose elements also have the same shape.
export function sameShape(a: Element, b: Element): boolean {
  if (!isArrayValue(a) || !isArrayValue(b)) return !isArrayValue(a) && !isArrayValue(b) && typeof a === typeof b;
  if (a.length !== b.length) return false;
  return a.every((element, i) => {
    const other = b[i];
    return other !== undefined && sameShape(element, other);
  });
}

// Assigns a whole variable. An array may be replaced only by an array of the same shape.
// Assigns one element of the array held by NAME, found by following the indexes.
// Returns the array with the element at 'path' replaced by 'value'. The element must keep its kind and shape.
// Two elements have the same shape when they are both integers, both booleans, or arrays of equal length
// whose elements also have the same shape.
// An index must be an integer that lies inside the array.
export function requireIndex(index: Operand, name: string): Result<number, ProjectError> {
  if (typeof index !== "number") {
    return err({
      what: `index of ${JSON.stringify(name)} is the boolean ${index}, not an integer`,
      where: "operations.ts: requireIndex",
      why: "An array is indexed by integers, and a boolean cannot select an element.",
      how: "Use an integer index, such as a[0].",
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
  return typeof value === "number" ? "an integer" : "a boolean";
};
