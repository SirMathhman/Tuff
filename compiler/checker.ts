import type { Error, Result } from "../types.ts";
import type {
  ArrayLiteral,
  ArrayType,
  AssignExpression,
  BinaryExpression,
  BlockExpression,
  BorrowExpression,
  CallExpression,
  DerefExpression,
  Expression,
  IfExpression,
  IndexExpression,
  IsExpression,
  MatchExpression,
  MemberExpression,
  MutRefType,
  SharedRefType,
  Statement,
  Tag,
  TypeName,
  UnaryExpression,
} from "./ast.ts";
import type { CheckError, CheckResult, ElementKind } from "./kinds.ts";
import { err, ok } from "../types.ts";
import {
  ARITHMETIC_OPS,
  arrayKindOf,
  checkEqualityOperands,
  checkIfBranches,
  checkIfCondition,
  checkMatchArms,
  checkMatchExhaustive,
  checkMatchPatterns,
  checkOperandKinds,
  collapseTag,
  elementKind,
  fail,
  INTEGER_RANGES,
  specificTagOf,
  tagOf,
} from "./kinds.ts";

// A reference to a variable at some scope depth (-1 for host/global
// bindings, which never die). A mutable reference can additionally be
// assigned through. borrowedFrom names the variable the reference borrows
// when it borrows one, so an annotation check can resolve the pointee
// through the reference; a snapshot of a non-variable borrows no variable.
interface Reference {
  depth: number;
  mutable: boolean;
  borrowedFrom: string | undefined;
}

// A value type: undefined for a plain value, or a reference.
type ValueType = undefined | Reference;

interface Binding {
  depth: number;
  type: ValueType;
  mutable: boolean;
  arrayKind: ElementKind | undefined;
  tag: Tag | undefined;
  /** The let binding's type annotation, or undefined when unannotated. */
  annotation: TypeName | ArrayType | MutRefType | SharedRefType | undefined;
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
      tag: undefined,
      annotation: undefined,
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
      // The annotation is a declaration the checker verifies: a mismatch
      // is a compile error, and the binding's tag and array kind follow
      // the annotation when it decides them.
      if (statement.type !== undefined) {
        const annotation = checkAnnotation(
          statement.name,
          statement.type,
          statement.init,
          init.value,
          scopes
        );
        if (!annotation.isOk) return annotation;
      }
      const specific = specificTagOf(
        typeof statement.type === "string" ? statement.type : undefined
      );
      scope.set(statement.name, {
        depth,
        type: init.value,
        mutable: statement.mutable,
        // An array annotation decides the binding's array kind from its
        // element type; otherwise the initializer's kind decides.
        arrayKind:
          arrayElementKind(statement.type) ?? arrayKindOf(statement.init),
        // A specific integer annotation pins the tag; every other
        // annotation collapses the initializer's like an unannotated let:
        // Int is the supertype and never makes the binding an Int itself,
        // so a specific initializer keeps its tag and a generic one
        // collapses to I32.
        tag: specific ?? collapseTag(tagOf(statement.init, (name) => lookup(name, scopes)?.tag)),
        annotation: statement.type,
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
  if (statement.kind === "while") {
    // A while loop contributes no value. The condition and body are
    // checked before the condition's kind rule, mirroring the if
    // expression's walk-first-then-check order; the body runs in its own
    // scope, like a block statement's.
    const condition = checkExpression(statement.condition, scopes);
    if (!condition.isOk) return condition;
    scopes.push(new Map());
    const body = checkStatement(statement.body, scopes);
    scopes.pop();
    if (!body.isOk) return body;
    const conditionChecked = checkIfCondition(statement.condition, "while");
    if (!conditionChecked.isOk) return conditionChecked;
    return { isOk: true, value: undefined };
  }
  return checkExpression(statement.expression, scopes);
}

// The kind dispatcher: each expression kind has a helper of its own; the
// literal kinds carry no defect the checker can see.
function checkExpression(
  expression: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  if (expression.kind === "assign") {
    return checkAssignExpression(expression, scopes);
  }
  if (expression.kind === "borrow") {
    return checkBorrowExpression(expression, scopes);
  }
  if (expression.kind === "deref") {
    return checkDerefExpression(expression, scopes);
  }
  if (expression.kind === "blockExpr") {
    return checkBlockExpression(expression, scopes);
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
    return checkUnaryExpression(expression, scopes);
  }
  if (expression.kind === "binary") {
    return checkBinaryExpression(expression, scopes);
  }
  if (expression.kind === "call") {
    return checkCallExpression(expression, scopes);
  }
  if (expression.kind === "member") {
    return checkMemberExpression(expression, scopes);
  }
  if (expression.kind === "index") {
    return checkIndexExpression(expression, scopes);
  }
  if (expression.kind === "array") {
    return checkArrayExpression(expression, scopes);
  }
  if (expression.kind === "if") {
    return checkIfExpression(expression, scopes);
  }
  if (expression.kind === "match") {
    return checkMatchExpression(expression, scopes);
  }
  if (expression.kind === "is") {
    return checkIsExpression(expression, scopes);
  }
  return { isOk: true, value: undefined };
}

// Assignment: the target is checked for name, mutability, and array kind,
// and the assigned value is walked.
function checkAssignExpression(
  expression: AssignExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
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
  // The annotation outlives the initializer: an assignment to an annotated
  // binding must satisfy it too. Assignment through a reference (*y = v)
  // reaches the borrowed variable, whose annotation applies when the
  // reference records what it borrows.
  if (target.kind === "identifier") {
    const binding = lookup(target.name, scopes);
    if (binding?.annotation !== undefined) {
      const annotation = checkAnnotation(
        target.name,
        binding.annotation,
        expression.value,
        value.value,
        scopes
      );
      if (!annotation.isOk) return annotation;
    }
  } else if (target.kind === "deref") {
    const operandType = checkExpression(target.operand, scopes);
    const borrowed = operandType.isOk
      ? operandType.value?.borrowedFrom
      : undefined;
    if (borrowed !== undefined) {
      const aliased = lookup(borrowed, scopes);
      if (aliased?.annotation !== undefined) {
        const annotation = checkAnnotation(
          borrowed,
          aliased.annotation,
          expression.value,
          value.value,
          scopes
        );
        if (!annotation.isOk) return annotation;
      }
    }
  }
  if (target.kind === "identifier") {
    // Keep the binding's type current: rebinding a variable must not
    // leave a stale mutable type, array kind, or tag behind. What the
    // annotation decides outlives the assignment: a specific integer
    // annotation pins the tag, and an array annotation's element kind
    // stands; everything else follows the assigned value.
    const binding = lookup(target.name, scopes);
    if (binding !== undefined) {
      const specific = specificTagOf(
        typeof binding.annotation === "string"
          ? binding.annotation
          : undefined
      );
      binding.type = value.value;
      binding.arrayKind =
        arrayElementKind(binding.annotation) ?? arrayKindOf(expression.value);
      binding.tag =
        specific ??
        collapseTag(
          tagOf(expression.value, (name) => lookup(name, scopes)?.tag)
        );
    }
  }
  return { isOk: true, value: undefined };
}

// A borrow: &mut requires a let mut variable target; & walks its operand
// and reports the reference it creates.
function checkBorrowExpression(
  expression: BorrowExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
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
      value: {
        depth: binding.depth,
        mutable: true,
        // The borrowed variable is recorded so an annotation check can
        // resolve the pointee through this reference.
        borrowedFrom: expression.operand.name,
      },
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
        borrowedFrom: expression.operand.name,
      },
    };
  }
  return { isOk: true, value: { depth: -1, mutable: false, borrowedFrom: undefined } };
}

// A dereference: only reference values can be dereferenced.
function checkDerefExpression(
  expression: DerefExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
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

// A block in expression position: its value is its final expression's.
function checkBlockExpression(
  expression: BlockExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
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

// A unary operator: the operand is walked, and !, +, - check its kind
// against the operator table.
function checkUnaryExpression(
  expression: UnaryExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const operand = checkExpression(expression.operand, scopes);
  if (!operand.isOk) return operand;
  const kinds = checkOperandKinds(expression.op, [expression.operand]);
  if (!kinds.isOk) return kinds;
  const overflow = checkLiteralOverflow(expression);
  if (!overflow.isOk) return overflow;
  return { isOk: true, value: undefined };
}

// A binary operation: both operands are walked, equality requires their
// known kinds to match, and the operator checks their kinds against the
// operator table.
function checkBinaryExpression(
  expression: BinaryExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const left = checkExpression(expression.left, scopes);
  if (!left.isOk) return left;
  const right = checkExpression(expression.right, scopes);
  if (!right.isOk) return right;
  const equality = checkEqualityOperands(
    expression.op,
    expression.left,
    expression.right
  );
  if (!equality.isOk) return equality;
  const kinds = checkOperandKinds(expression.op, [
    expression.left,
    expression.right,
  ]);
  if (!kinds.isOk) return kinds;
  const overflow = checkLiteralOverflow(expression);
  if (!overflow.isOk) return overflow;
  return { isOk: true, value: undefined };
}

// The value a literal-only arithmetic expression evaluates to, or
// undefined when any part is not a literal. Static evaluation exists so
// tagged arithmetic that cannot fit its type is a compile error.
function foldableValue(expression: Expression): number | undefined {
  if (expression.kind === "number") return Number(expression.text);
  if (expression.kind === "unary") {
    if (expression.op !== "-" && expression.op !== "+") return undefined;
    const operand = foldableValue(expression.operand);
    if (operand === undefined) return undefined;
    return expression.op === "-" ? -operand : operand;
  }
  if (expression.kind === "binary" && ARITHMETIC_OPS.includes(expression.op)) {
    const left = foldableValue(expression.left);
    const right = foldableValue(expression.right);
    if (left === undefined || right === undefined) return undefined;
    switch (expression.op) {
      case "+":
        return left + right;
      case "-":
        return left - right;
      case "*":
        return left * right;
      case "/":
        return left / right;
      default:
        return left % right;
    }
  }
  return undefined;
}

// Tagged literal arithmetic is checked at compile time: when an arithmetic
// expression evaluates entirely from literals and its merged tag is a
// specific type, the folded value must be an integer inside that type's
// range. The generic Int tag has no range, and untagged arithmetic has
// nothing to check.
function checkLiteralOverflow(
  expression: Expression
): CheckResult<undefined> {
  const value = foldableValue(expression);
  if (value === undefined) return { isOk: true, value: undefined };
  const tag = tagOf(expression);
  if (tag === undefined || tag === "Int") {
    return { isOk: true, value: undefined };
  }
  const [min, max] = INTEGER_RANGES[tag];
  if (Number.isInteger(value) && value >= min && value <= max) {
    return { isOk: true, value: undefined };
  }
  const an = tag.startsWith("I");
  return fail(
    `The Tuff program's literal arithmetic evaluates to ${value}, which ${an ? "an" : "a"} ${tag} value cannot be`,
    `${an ? "An" : "A"} ${tag} value is an integer from ${min} to ${max}; this expression evaluates from literals alone, so its value is known at compile time, and it is ${value}`,
    "Give the operands a wider type's suffix, or use operands whose result fits the type"
  );
}

// A call: the callee and every argument are walked.
function checkCallExpression(
  expression: CallExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const callee = checkExpression(expression.callee, scopes);
  if (!callee.isOk) return callee;
  for (const arg of expression.args) {
    const checked = checkExpression(arg, scopes);
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

// A member access: the object is walked.
function checkMemberExpression(
  expression: MemberExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const object = checkExpression(expression.object, scopes);
  if (!object.isOk) return object;
  return { isOk: true, value: undefined };
}

// An index access: the object and the index are walked.
function checkIndexExpression(
  expression: IndexExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const object = checkExpression(expression.object, scopes);
  if (!object.isOk) return object;
  const index = checkExpression(expression.index, scopes);
  if (!index.isOk) return index;
  return { isOk: true, value: undefined };
}

// An array literal: every element is walked, and the literal must be
// homogeneous.
function checkArrayExpression(
  expression: ArrayLiteral,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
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
        "Tuff arrays are homogeneous — every element of an array must have the same type",
        "Give every element the same type, or split the values into separate arrays"
      );
    }
  }
  return { isOk: true, value: undefined };
}

// An if expression: the three parts are walked first (first-defect
// policy), then the kind rules in kinds.ts check the condition and the
// branches.
function checkIfExpression(
  expression: IfExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const condition = checkExpression(expression.condition, scopes);
  if (!condition.isOk) return condition;
  const then = checkExpression(expression.then, scopes);
  if (!then.isOk) return then;
  const alternative = checkExpression(expression.alternative, scopes);
  if (!alternative.isOk) return alternative;
  const conditionChecked = checkIfCondition(expression.condition);
  if (!conditionChecked.isOk) return conditionChecked;
  const branchesChecked = checkIfBranches(
    expression.then,
    expression.alternative
  );
  if (!branchesChecked.isOk) return branchesChecked;
  return { isOk: true, value: undefined };
}

// A match expression: the scrutinee and every case body are walked first
// (first-defect policy), then the kind rules in kinds.ts check the
// patterns against the scrutinee, the arms' shared kind, and the
// wildcard requirement. Patterns are closed nodes with no names to
// resolve.
function checkMatchExpression(
  expression: MatchExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const scrutinee = checkExpression(expression.scrutinee, scopes);
  if (!scrutinee.isOk) return scrutinee;
  for (const clause of expression.cases) {
    const body = checkExpression(clause.body, scopes);
    if (!body.isOk) return body;
  }
  const patterns = checkMatchPatterns(expression.scrutinee, expression.cases);
  if (!patterns.isOk) return patterns;
  const arms = checkMatchArms(expression.cases);
  if (!arms.isOk) return arms;
  const exhaustive = checkMatchExhaustive(
    expression.scrutinee,
    expression.cases
  );
  if (!exhaustive.isOk) return exhaustive;
  return { isOk: true, value: undefined };
}

// An is type-check: the operand is walked. The check itself is a runtime
// predicate, so no kind rule applies — every operand kind suits every
// type name, and an untypeable operand is checked when the program runs.
function checkIsExpression(
  expression: IsExpression,
  scopes: Map<string, Binding>[]
): CheckResult<ValueType> {
  const operand = checkExpression(expression.operand, scopes);
  if (!operand.isOk) return operand;
  return { isOk: true, value: undefined };
}

// Render an annotation in a defect: U8, [U8; 2], *mut U8, **I32.
function annotationText(
  annotation: TypeName | ArrayType | MutRefType | SharedRefType
): string {
  if (typeof annotation === "string") return annotation;
  if (annotation.kind === "arrayType") {
    return `[${annotation.element}; ${annotation.length}]`;
  }
  const inner = annotationText(annotation.pointee);
  return annotation.kind === "mutRefType" ? `*mut ${inner}` : `*${inner}`;
}

// The element kind a type name implies: Bool is boolean, every other
// name is number.
function kindOfName(name: TypeName): ElementKind {
  return name === "Bool" ? "boolean" : "number";
}

// The element kind an annotation's array form decides, or undefined when
// the annotation is not an array type.
function arrayElementKind(
  annotation: TypeName | ArrayType | MutRefType | SharedRefType | undefined
): ElementKind | undefined {
  return annotation !== undefined &&
    typeof annotation !== "string" &&
    annotation.kind === "arrayType"
    ? kindOfName(annotation.element)
    : undefined;
}

// Whether an initializer satisfies a let binding's annotation. The head
// words the defect for the whole binding; a type name is checked against
// the value, an array type against the initializer's array kind, element
// count, and element tags, and a reference type against the initializer's
// reference-ness, mutability, and pointee chain.
function checkAnnotation(
  name: string,
  annotation: TypeName | ArrayType | MutRefType | SharedRefType,
  init: Expression,
  initType: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const head = `The Tuff program declares '${name}' as ${annotationText(annotation)}`;
  if (typeof annotation === "string") {
    return checkNameAnnotation(head, annotation, init, false, scopes);
  }
  if (annotation.kind === "arrayType") {
    return checkArrayAnnotation(head, annotation, init, scopes);
  }
  return checkRefAnnotation(head, annotation, init, initType, scopes);
}

// Check a value (or one array element) against a type name. Int is the
// supertype of every integer tag and carries no range of its own; a
// specific name accepts its own tag, or a generic Int whose statically
// known value fits the range; Bool accepts a boolean. A declaration is a
// promise the checker verifies, so an initializer it cannot tag satisfies
// no integer name — mirroring how an untagged operand satisfies no
// suffixed type in an is check. Bool's rule stays with the kind machinery:
// a value the checker cannot type suits a Bool annotation.
function checkNameAnnotation(
  head: string,
  annotation: TypeName,
  init: Expression,
  element: boolean,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(annotation);
  // The defect's opening, phrased for a whole value or one element.
  const bad = (detail: string): string =>
    element
      ? `${head} but one of its elements is ${detail}`
      : `${head} but initializes it with ${detail}`;
  if (annotation === "Bool") {
    const kind = elementKind(init);
    if (kind === undefined || kind === "boolean") {
      return { isOk: true, value: undefined };
    }
    return fail(
      bad(`a value of type ${kind}`),
      "A Bool declaration requires boolean values; the checker can see this one is not a boolean",
      "Use boolean values, or annotate with the value's actual type"
    );
  }
  const tag = tagOf(init, (name) => lookup(name, scopes)?.tag);
  if (tag === undefined) {
    return fail(
      bad("a value that is not an integer"),
      "An integer declaration requires an integer initializer; the checker cannot tag this value as an integer",
      "Initialize with an integer value, or annotate with a type the value fits"
    );
  }
  if (annotation === "Int") {
    // Int is the supertype of every integer tag, and it has no range.
    return { isOk: true, value: undefined };
  }
  if (tag === annotation) {
    return { isOk: true, value: undefined };
  }
  if (tag === "Int") {
    // A generic initializer adapts to the annotation when its statically
    // known value fits the range. Only literal arithmetic can carry the
    // generic tag, and its value is always statically known.
    const value = foldableValue(init);
    if (value === undefined) return { isOk: true, value: undefined };
    const [min, max] = INTEGER_RANGES[annotation];
    if (Number.isInteger(value) && value >= min && value <= max) {
      return { isOk: true, value: undefined };
    }
    return fail(
      bad(`a value outside the ${text} range`),
      `A ${text} value is an integer from ${min} to ${max}; this value adapts to the annotation, but its statically known value is ${value}`,
      "Initialize with a value inside the range, or annotate with a wider type"
    );
  }
  const an = tag.startsWith("I");
  return fail(
    bad(`${an ? "an" : "a"} ${tag} value`),
    `A ${text} declaration requires a ${text} value; this one carries the ${tag} tag`,
    `Initialize with a ${text} value, or annotate with ${tag}`
  );
}

// Check an initializer against an array annotation. An array-literal
// initializer is checked element by element, and its element count must
// match the annotation's length. A variable initializer reveals only its
// binding's array kind, not its length or element tags, so the kind must
// match. Anything else is not a known array.
function checkArrayAnnotation(
  head: string,
  annotation: ArrayType,
  init: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(annotation);
  if (init.kind === "array") {
    if (init.elements.length !== annotation.length) {
      return fail(
        `${head} but initializes it with ${init.elements.length} element${init.elements.length === 1 ? "" : "s"}`,
        `${text} has exactly ${annotation.length} element${annotation.length === 1 ? "" : "s"}; this initializer has ${init.elements.length}`,
        `Initialize with an array of ${annotation.length} elements, or annotate with the array's actual length`
      );
    }
    for (const element of init.elements) {
      const checked = checkNameAnnotation(
        head,
        annotation.element,
        element,
        true,
        scopes
      );
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  if (init.kind === "identifier") {
    const binding = lookup(init.name, scopes);
    if (binding?.arrayKind !== undefined) {
      const kind = kindOfName(annotation.element);
      if (binding.arrayKind === kind) {
        return { isOk: true, value: undefined };
      }
      return fail(
        `${head} but initializes it with a ${binding.arrayKind} array`,
        `${text} requires ${kind} elements; the array this variable holds has ${binding.arrayKind} elements`,
        `Initialize with an array of ${kind} elements, or annotate with the array's actual type`
      );
    }
  }
  return fail(
    `${head} but initializes it with a value that is not an array`,
    `${text} is an array type; the initializer is not a known array`,
    "Initialize with an array literal, or a variable holding one"
  );
}

// Check an initializer against a reference annotation: the initializer
// must be a reference of matching mutability, and the pointee chain the
// initializer reveals must satisfy the annotation's pointee chain.
function checkRefAnnotation(
  head: string,
  annotation: MutRefType | SharedRefType,
  init: Expression,
  initType: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(annotation);
  if (initType === undefined) {
    return fail(
      `${head} but initializes it with a value that is not a reference`,
      `${text} is a reference type; the initializer is a plain value`,
      "Initialize with a reference (& or &mut), or annotate with a value type"
    );
  }
  const wantsMut = annotation.kind === "mutRefType";
  if (wantsMut !== initType.mutable) {
    const has = initType.mutable ? "mutable" : "shared";
    const wants = wantsMut ? "mutable" : "shared";
    return fail(
      `${head} but initializes it with a ${has} reference`,
      `${text} is a ${wants} reference type; the initializer is ${has}`,
      `Initialize with a ${wants} reference, or annotate with the reference's actual type`
    );
  }
  return checkPointeeChain(head, annotation.pointee, init, initType, scopes);
}

// The tag a reference value's pointee carries: a borrow expression points
// at its operand, whose tag is the operand's; a variable bound to a borrow
// points at the variable it borrows, which the reference record names.
// Otherwise the pointee is opaque.
function pointeeTagOf(
  expr: Expression,
  type: ValueType,
  scopes: Map<string, Binding>[]
): Tag | undefined {
  if (expr.kind === "borrow") {
    return tagOf(expr.operand, (name) => lookup(name, scopes)?.tag);
  }
  const borrowed = type?.borrowedFrom;
  const binding =
    borrowed !== undefined ? lookup(borrowed, scopes) : undefined;
  return binding?.tag;
}

// Check the annotation's pointee chain against what the initializer
// reveals. A type-name pointee is checked against the pointee's tag; a
// nested reference pointee resolves the pointee site and recurses.
function checkPointeeChain(
  head: string,
  pointee: TypeName | MutRefType | SharedRefType,
  expr: Expression,
  type: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(pointee);
  if (typeof pointee === "string") {
    if (pointee === "Bool") {
      // A Bool pointee follows the kind machinery: a pointee the checker
      // cannot type suits it.
      const kind =
        expr.kind === "borrow" ? elementKind(expr.operand) : undefined;
      if (kind === undefined || kind === "boolean") {
        return { isOk: true, value: undefined };
      }
      return fail(
        `${head} but its pointee is a value of type ${kind}`,
        `${text} requires a boolean pointee; the pointee is a value of type ${kind}`,
        "Point at a boolean value, or annotate with the pointee's actual type"
      );
    }
    const tag = pointeeTagOf(expr, type, scopes);
    if (tag === undefined) {
      return fail(
        `${head} but its pointee is not an integer`,
        `${text} names an integer pointee type; the checker cannot tag the pointee as an integer`,
        "Point at an integer value, or annotate with a pointee type the value fits"
      );
    }
    if (pointee === "Int") {
      // Int is the supertype of every integer tag, and it has no range.
      return { isOk: true, value: undefined };
    }
    if (tag === pointee) {
      return { isOk: true, value: undefined };
    }
    if (tag === "Int") {
      // A generic pointee adapts when its statically known value fits the
      // range; only a snapshot of literal arithmetic can carry it.
      const value =
        expr.kind === "borrow" ? foldableValue(expr.operand) : undefined;
      if (value === undefined) return { isOk: true, value: undefined };
      const [min, max] = INTEGER_RANGES[pointee];
      if (Number.isInteger(value) && value >= min && value <= max) {
        return { isOk: true, value: undefined };
      }
      return fail(
        `${head} but its pointee is a value outside the ${text} range`,
        `A ${text} pointee is an integer from ${min} to ${max}; the pointee adapts to the annotation, but its statically known value is ${value}`,
        "Point at a value inside the range, or annotate with a wider pointee type"
      );
    }
    const an = tag.startsWith("I");
    return fail(
      `${head} but its pointee is ${an ? "an" : "a"} ${tag} value`,
      `${text} requires a ${pointee} pointee; the pointee carries the ${tag} tag`,
      `Point at a ${pointee} value, or annotate with the pointee's actual type`
    );
  }
  // A nested reference pointee: the pointee must itself be a reference of
  // matching mutability, and its pointee continues the chain. The pointee
  // site is statically visible only when the initializer borrows a
  // variable or is a variable bound to a borrow.
  const site = pointeeSiteOf(expr, type, scopes);
  if (site === undefined) {
    return fail(
      `${head} but the checker cannot see its pointee chain`,
      `${text} expects a nested reference pointee; the initializer reveals no pointee to check`,
      "Initialize with a borrow of a variable, or a variable bound to a borrow"
    );
  }
  if (site.type === undefined) {
    return fail(
      `${head} but its pointee is not a reference`,
      `${text} expects a reference pointee; the pointee is a plain value`,
      "Point at a reference value, or annotate with a plain pointee type"
    );
  }
  const pointeeWantsMut = pointee.kind === "mutRefType";
  if (pointeeWantsMut !== site.type.mutable) {
    const has = site.type.mutable ? "mutable" : "shared";
    const wants = pointeeWantsMut ? "mutable" : "shared";
    return fail(
      `${head} but its pointee is a ${has} reference`,
      `${text} expects a ${wants} reference pointee; the pointee is ${has}`,
      "Point at a reference of matching mutability, or annotate with the pointee's actual type"
    );
  }
  return checkPointeeChain(head, pointee.pointee, site.expr, site.type, scopes);
}

// The pointee site of a reference value: the expression whose value the
// pointee is, and the reference info that expression carries.
interface PointeeSite {
  expr: Expression;
  type: ValueType;
}

// The pointee site of a reference value: a borrow points at its operand;
// a variable bound to a borrow points at the variable it borrows.
// Otherwise nothing is revealed.
function pointeeSiteOf(
  expr: Expression,
  type: ValueType,
  scopes: Map<string, Binding>[]
): PointeeSite | undefined {
  if (expr.kind === "borrow") {
    if (expr.operand.kind === "identifier") {
      const binding = lookup(expr.operand.name, scopes);
      return { expr: expr.operand, type: binding?.type };
    }
    // A snapshot of a non-variable borrows no variable; its pointee is
    // the operand value itself.
    return { expr: expr.operand, type: undefined };
  }
  const borrowed = type?.borrowedFrom;
  if (borrowed !== undefined) {
    return {
      expr: { kind: "identifier", name: borrowed },
      type: lookup(borrowed, scopes)?.type,
    };
  }
  return undefined;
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