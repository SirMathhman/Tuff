import type { Error, Result } from "../types.ts";
import type { Expression, Statement } from "./ast.ts";
import { err, ok } from "../types.ts";

interface CheckError {
  message: string;
  purpose: string;
  fix: string;
}

// Internal check results carry a CheckError; the exported boundary converts
// it to a TuffError. Nothing in this module throws.
type CheckResult<T> = Result<T, CheckError>;

function fail(
  message: string,
  purpose: string,
  fix: string
): CheckResult<never> {
  return { isOk: false, error: { message, purpose, fix } };
}

// A value type: undefined for a plain value, or a reference to a variable at
// some scope depth (-1 for host/global bindings, which never die). A
// mutable reference can additionally be assigned through.
type ValueType = undefined | { depth: number; mutable: boolean };

// The element kind an array literal can compare; character literals are
// numbers because their value is a code point. Anything the checker cannot
// type (identifiers, expressions, references) is compatible with every
// kind — the checker rejects only defects it can see.
type ElementKind = "number" | "boolean" | "array";

// The binary operators the checker requires number operands for.
const ARITHMETIC_OPS = ["+", "-", "*", "/"];

// The binary logical operators; ! is the unary member of the same rule.
const LOGICAL_OPS = ["||", "&&"];

// The defect for a logical operator applied to a known non-boolean operand.
function logicalDefect(op: string, kind: string): CheckResult<never> {
  return fail(
    `The Tuff program applies ${op} to a value of type ${kind}`,
    `Tuff's logical operators (||, &&, !) work on booleans; a value of type ${kind} is not a boolean`,
    "Give the operator boolean operands, or remove the operation"
  );
}

function elementKind(expression: Expression): ElementKind | undefined {
  switch (expression.kind) {
    case "number":
    case "character":
      return "number";
    case "boolean":
      return "boolean";
    case "array":
      return "array";
    default:
      return undefined;
  }
}

// The element kind of an array literal; homogeneity is already checked
// before a literal is bound, so the first known kind is the kind. Other
// expressions carry no array kind.
function arrayKindOf(expression: Expression): ElementKind | undefined {
  if (expression.kind !== "array") return undefined;
  for (const element of expression.elements) {
    const kind = elementKind(element);
    if (kind !== undefined) return kind;
  }
  return undefined;
}

interface Binding {
  depth: number;
  type: ValueType;
  mutable: boolean;
  arrayKind: ElementKind | undefined;
}

// Names the runtime provides beyond let declarations: the host bindings
// and the numeric globals. A reference to one of them never dies.
function globalScope(): Map<string, Binding> {
  const scope = new Map<string, Binding>();
  for (const name of ["process", "args", "NaN", "Infinity"]) {
    scope.set(name, {
      depth: -1,
      type: undefined,
      mutable: false,
      arrayKind: undefined,
    });
  }
  return scope;
}

/**
 * Checks a parsed program: names, mutability, references, and shape.
 * @param tuffSource - the program text, for error context
 * @param statements - the parsed statements
 * @returns the resolved statements to emit, or a check error
 */
export function checkProgram(
  tuffSource: string,
  statements: Statement[]
): Result<Statement[], Error> {
  try {
    // A program that is a single block takes its value from the block.
    let program = statements;
    const sole = program[0];
    if (program.length === 1 && sole !== undefined && sole.kind === "block") {
      program = sole.statements;
    }
    const scopes: Map<string, Binding>[] = [globalScope()];
    const checked = checkStatements(program, scopes, true);
    if (!checked.isOk) return checkError(checked.error, tuffSource);
    return ok(program);
  } catch (e) {
    // Nothing in this module throws; an exception here is an internal bug.
    return err({
      kind: "compile",
      message: `The Tuff program failed to check: ${String(e)}`,
      context: `checkProgram checking the Tuff program: ${tuffSource}`,
      purpose:
        "The Tuff program passed parsing but broke an internal invariant",
      fix: "Report this as a bug in the Tuff compiler",
    });
  }
}

function checkError(
  error: CheckError,
  tuffSource: string
): Result<never, Error> {
  return err({
    kind: "compile",
    message: error.message,
    context: `checkProgram checking the Tuff program: ${tuffSource}`,
    purpose: error.purpose,
    fix: error.fix,
  });
}

function checkStatements(
  statements: Statement[],
  scopes: Map<string, Binding>[],
  isProgram: boolean
): CheckResult<ValueType> {
  if (isProgram && statements.length > 0) {
    const last = statements[statements.length - 1];
    if (last === undefined || last.kind !== "expr") {
      return fail(
        "The Tuff program must end in an expression",
        "A program's value is its exit code, and it comes from the program's final expression; this program ends in something else",
        "End the program with the expression whose value should be the result"
      );
    }
  }
  let programValueType: ValueType = undefined;
  for (let index = 0; index < statements.length; index++) {
    const statement = statements[index];
    if (statement === undefined) continue;
    const valueType = checkStatement(statement, scopes);
    if (!valueType.isOk) return valueType;
    if (isProgram && index === statements.length - 1) {
      programValueType = valueType.value;
    }
  }
  // A program's value is its exit code, and a reference is never one.
  if (isProgram && programValueType !== undefined) {
    return fail(
      "The Tuff program's value is a reference",
      "A program's value is its exit code, and a reference is never a valid exit code; this program ends in a reference",
      "End the program with a value expression, or dereference the reference"
    );
  }
  return { isOk: true, value: programValueType };
}

// Returns the type of the value the statement contributes. `let` and block
// statements discard their value, so they contribute none.
function checkStatement(
  statement: Statement,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  if (statement.kind === "let") {
    const init = checkExpression(statement.init, scopes);
    if (!init.isOk) return init;
    const depth = scopes.length - 1;
    // A reference to a variable declared at a deeper scope dies with that
    // scope, so it cannot be bound outside it.
    if (init.value !== undefined && depth < init.value.depth) {
      return fail(
        "A reference to a block-local variable escapes its block",
        "A variable declared inside a block does not exist after the block ends, so a reference to it must not outlive the block; here it is bound outside the block that declares it",
        "Declare the referenced variable outside the block, or keep the reference inside the block"
      );
    }
    const scope = scopes[scopes.length - 1];
    if (scope !== undefined) {
      if (scope.has(statement.name)) {
        return fail(
          `The Tuff program declares '${statement.name}' twice in the same scope`,
          "A name declared with let cannot be declared again in the same scope; the second declaration would collide with the first",
          "Use a different name, or declare the second binding in a nested block"
        );
      }
      scope.set(statement.name, {
        depth,
        type: init.value,
        mutable: statement.mutable,
        arrayKind: arrayKindOf(statement.init),
      });
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "block") {
    // A block statement's value is discarded, so its statements need no
    // final expression; it still scopes its declarations.
    scopes.push(new Map());
    const inner = checkStatements(statement.statements, scopes, false);
    scopes.pop();
    if (!inner.isOk) return inner;
    return { isOk: true, value: undefined };
  }
  return checkExpression(statement.expression, scopes);
}

function checkExpression(
  expression: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  if (expression.kind === "assign") {
    const target = expression.target;
    if (target.kind === "deref") {
      const operandType = checkExpression(target.operand, scopes);
      if (!operandType.isOk) return operandType;
      if (operandType.value === undefined) {
        return fail(
          "The Tuff program assigns through a value that is not a reference",
          "Assigning through *y requires y to hold a reference; this value is not a reference",
          "Assign through a mutable reference, or to a variable declared with let mut"
        );
      }
      if (!operandType.value.mutable) {
        return fail(
          "The Tuff program assigns through a shared reference",
          "A shared reference (&) is read-only; only a mutable reference (&mut) can be assigned through",
          "Create the reference with &mut, or assign to the variable directly"
        );
      }
    } else if (target.kind === "identifier") {
      const binding = lookup(target.name, scopes);
      if (binding === undefined) {
        return fail(
          `The Tuff program assigns to an undefined name: '${target.name}'`,
          "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
          "Declare the name with let before using it, or replace it with a name that resolves"
        );
      }
      if (!binding.mutable) {
        return fail(
          `The Tuff program assigns to the immutable variable '${target.name}'`,
          "Tuff bindings are immutable unless declared with let mut; only a let mut binding can be assigned to",
          "Declare the variable with let mut, or remove the assignment"
        );
      }
    } else if (target.kind === "index") {
      const object = target.object;
      if (object.kind !== "identifier") {
        return fail(
          "The Tuff program assigns to something that is not a variable",
          "Assignment targets are variables declared with let mut, mutable-reference dereferences (*y), and elements of a let mut variable",
          "Assign to a let mut variable, through a mutable reference, or to an element of a let mut variable"
        );
      }
      const binding = lookup(object.name, scopes);
      if (binding === undefined) {
        return fail(
          `The Tuff program assigns to an undefined name: '${object.name}'`,
          "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
          "Declare the name with let before using it, or replace it with a name that resolves"
        );
      }
      if (!binding.mutable) {
        return fail(
          `The Tuff program mutates an element of the immutable variable '${object.name}'`,
          "Tuff bindings are immutable unless declared with let mut; mutating an element of an immutable binding would change its value",
          "Declare the variable with let mut, or remove the assignment"
        );
      }
      const index = checkExpression(target.index, scopes);
      if (!index.isOk) return index;
      if (binding.arrayKind !== undefined) {
        const valueKind = elementKind(expression.value);
        if (valueKind !== undefined && valueKind !== binding.arrayKind) {
          return fail(
            `The Tuff program assigns a value of type ${valueKind} to the ${binding.arrayKind} array '${object.name}'`,
            "Tuff arrays are homogeneous — every element of an array must have the same type",
            "Assign a value of the array's type, or build a new array of the value's type"
          );
        }
      }
    } else {
      return fail(
        "The Tuff program assigns to something that is not a variable",
        "Assignment targets are variables declared with let mut, mutable-reference dereferences (*y), and elements of a let mut variable",
        "Assign to a let mut variable, through a mutable reference, or to an element of a let mut variable"
      );
    }
    const value = checkExpression(expression.value, scopes);
    if (!value.isOk) return value;
    if (target.kind === "identifier") {
      // Keep the binding's type current: rebinding a variable must not
      // leave a stale mutable type or array kind behind.
      const binding = lookup(target.name, scopes);
      if (binding !== undefined) {
        binding.type = value.value;
        binding.arrayKind = arrayKindOf(expression.value);
      }
    }
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "borrow") {
    if (expression.mutable) {
      // A mutable reference aliases a variable so it can be assigned
      // through; only a let mut binding may be borrowed this way.
      if (expression.operand.kind !== "identifier") {
        return fail(
          "The Tuff program takes a mutable reference to something that is not a variable",
          "A mutable reference (&mut) can be assigned through, so its target must be a variable",
          "Take a mutable reference to a let mut variable, or use a shared reference (&) instead"
        );
      }
      const binding = lookup(expression.operand.name, scopes);
      if (binding === undefined) {
        return fail(
          `The Tuff program takes a mutable reference to an undefined name: '${expression.operand.name}'`,
          "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
          "Declare the name with let before using it, or replace it with a name that resolves"
        );
      }
      if (!binding.mutable) {
        return fail(
          `The Tuff program takes a mutable reference to the immutable variable '${expression.operand.name}'`,
          "Only a let mut binding can be mutably borrowed, because a mutable reference can assign through its variable",
          "Declare the variable with let mut, or use a shared reference (&) if it is only read through"
        );
      }
      return {
        isOk: true,
        value: { depth: binding.depth, mutable: true },
      };
    }
    const operand = checkExpression(expression.operand, scopes);
    if (!operand.isOk) return operand;
    // A borrow of a variable aliases that variable's slot; a borrow of any
    // other expression snapshots its value, which never dies.
    if (expression.operand.kind === "identifier") {
      const binding = lookup(expression.operand.name, scopes);
      return {
        isOk: true,
        value: {
          depth: binding !== undefined ? binding.depth : -1,
          mutable: false,
        },
      };
    }
    return { isOk: true, value: { depth: -1, mutable: false } };
  }
  if (expression.kind === "deref") {
    const operandType = checkExpression(expression.operand, scopes);
    if (!operandType.isOk) return operandType;
    if (operandType.value === undefined) {
      return fail(
        "The Tuff program dereferences a value that is not a reference",
        "Only reference values — created with & or &mut — can be dereferenced with *",
        "Deref only references, or remove the *"
      );
    }
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "blockExpr") {
    if (expression.statements.length === 0) {
      return fail(
        "The Tuff block does not end in an expression",
        "A block's value is its final expression's value; this block is empty and has no value",
        "End the block with an expression"
      );
    }
    const last = expression.statements[expression.statements.length - 1];
    if (last === undefined || last.kind !== "expr") {
      return fail(
        "The Tuff block does not end in an expression",
        "A block's value is its final expression's value; this block ends in something else",
        "End the block with an expression"
      );
    }
    scopes.push(new Map());
    let valueType: ValueType = undefined;
    for (const statement of expression.statements) {
      const checked =
        statement === last
          ? checkExpression(statement.expression, scopes)
          : checkStatement(statement, scopes);
      if (!checked.isOk) {
        scopes.pop();
        return checked;
      }
      if (statement === last) valueType = checked.value;
    }
    scopes.pop();
    return { isOk: true, value: valueType };
  }
  if (expression.kind === "identifier") {
    const binding = lookup(expression.name, scopes);
    if (binding === undefined) {
      return fail(
        `The Tuff program refers to an undefined name: '${expression.name}'`,
        "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
        "Declare the name with let before using it, or replace it with a name that resolves"
      );
    }
    return { isOk: true, value: binding.type };
  }
  if (expression.kind === "unary") {
    const operand = checkExpression(expression.operand, scopes);
    if (!operand.isOk) return operand;
    // ! is a logical operator: a known non-boolean operand is a defect.
    if (expression.op === "!") {
      const kind = elementKind(expression.operand);
      if (kind !== undefined && kind !== "boolean") {
        return logicalDefect("!", kind);
      }
    }
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "binary") {
    const left = checkExpression(expression.left, scopes);
    if (!left.isOk) return left;
    const right = checkExpression(expression.right, scopes);
    if (!right.isOk) return right;
    // The arithmetic operators work on numbers; a known non-number
    // operand is a defect the checker can see.
    if (ARITHMETIC_OPS.includes(expression.op)) {
      for (const operand of [expression.left, expression.right]) {
        const kind = elementKind(operand);
        if (kind !== undefined && kind !== "number") {
          return fail(
            `The Tuff program applies ${expression.op} to a value of type ${kind}`,
            `Tuff's arithmetic operators (+, -, *, /) work on numbers; a value of type ${kind} is not a number`,
            "Give the operator number operands, or remove the operation"
          );
        }
      }
    }
    // The logical operators work on booleans; a known non-boolean
    // operand is a defect the checker can see.
    if (LOGICAL_OPS.includes(expression.op)) {
      for (const operand of [expression.left, expression.right]) {
        const kind = elementKind(operand);
        if (kind !== undefined && kind !== "boolean") {
          return logicalDefect(expression.op, kind);
        }
      }
    }
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "call") {
    const callee = checkExpression(expression.callee, scopes);
    if (!callee.isOk) return callee;
    for (const arg of expression.args) {
      const checked = checkExpression(arg, scopes);
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "member") {
    const object = checkExpression(expression.object, scopes);
    if (!object.isOk) return object;
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "index") {
    const object = checkExpression(expression.object, scopes);
    if (!object.isOk) return object;
    const index = checkExpression(expression.index, scopes);
    if (!index.isOk) return index;
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "array") {
    for (const element of expression.elements) {
      const checked = checkExpression(element, scopes);
      if (!checked.isOk) return checked;
    }
    // Tuff arrays are homogeneous: every element must share one type.
    let firstKind: ElementKind | undefined;
    for (const element of expression.elements) {
      const kind = elementKind(element);
      if (kind === undefined) continue;
      if (firstKind === undefined) {
        firstKind = kind;
      } else if (kind !== firstKind) {
        return fail(
          `The Tuff array literal mixes element types: ${firstKind} and ${kind}`,
          "Tuff arrays are homogeneous — every element of an array literal must have the same type",
          "Give every element the same type, or split the values into separate arrays"
        );
      }
    }
    return { isOk: true, value: undefined };
  }
  return { isOk: true, value: undefined };
}

function lookup(
  name: string,
  scopes: Map<string, Binding>[]
): Binding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    const binding = scope?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}