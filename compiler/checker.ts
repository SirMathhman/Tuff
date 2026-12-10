import type { Error, Result } from "../types.ts";
import type {
  ArrayLiteral,
  AssignExpression,
  BaseType,
  BinaryExpression,
  BlockExpression,
  BorrowExpression,
  CallExpression,
  DerefExpression,
  Expression,
  FnType,
  FunctionDeclaration,
  IfExpression,
  IndexExpression,
  IsExpression,
  MatchExpression,
  MemberExpression,
  Parameter,
  Statement,
  StructField,
  StructLiteral,
  StructLiteralField,
  TypeName,
  UnaryExpression,
} from "./ast.ts";
import type { CheckError, CheckResult, ElementKind } from "./kinds.ts";
import type { Binding, ValueType } from "./scopes.ts";
import type { StructTable } from "./structs.ts";
import { prepareStructs } from "./structs.ts";
import { err, ok } from "../types.ts";
import {
  arrayElementKind,
  checkAnnotation,
  checkAnnotationWithHead,
  checkAssignmentAnnotation,
} from "./annotations.ts";
import { callableLookup, lookup } from "./scopes.ts";
import {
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
  foldableValue,
  INTEGER_RANGES,
  specificTagOf,
  tagOf,
} from "./kinds.ts";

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
      functionDecl: undefined,
      structName: undefined,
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
    // The struct table is prepared first: every struct declaration in the
    // program is collected, and every struct name the program writes is
    // checked to resolve, before a single statement is checked.
    const structs = prepareStructs(statements);
    if (!structs.isOk) return checkError(structs.error, tuffSource);
    // A program that is a single block takes its value from the block.
    let program = statements;
    const sole = program[0];
    if (program.length === 1 && sole !== undefined && sole.kind === "block") {
      program = sole.statements;
    }
    const scopes: Map<string, Binding>[] = [globalScope()];
    const checked = checkStatements(program, scopes, true, structs.value);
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
  isProgram: boolean,
  structs: StructTable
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
  // Hoisting: register every function declaration in this statement list
  // into the current scope before the list is checked, so a function can
  // be called before its declaration and functions can call each other in
  // any order.
  const registered = registerFunctions(statements, scopes);
  if (!registered.isOk) return registered;
  let programValueType: ValueType = undefined;
  for (let index = 0; index < statements.length; index++) {
    const statement = statements[index];
    if (statement === undefined) continue;
    const valueType = checkStatement(statement, scopes, structs);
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
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  if (statement.kind === "struct") {
    // A struct declaration contributes no value; its name is already
    // registered (hoisting), so there is nothing here to check.
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "let") {
    const init = checkExpression(statement.init, scopes, structs);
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
      // A function value carries its declaration: `let f = add;` binds f
      // to add's signature, so a call through f is checked like a call
      // to add.
      const initDecl =
        statement.init.kind === "identifier"
          ? lookup(statement.init.name, scopes)?.functionDecl
          : undefined;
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
        tag: specific ?? collapseTag(tagOf(statement.init, (n) => lookup(n, scopes)?.tag, callableLookup(scopes))),
        annotation: statement.type,
        functionDecl: initDecl,
        structName: structNameOf(statement.type, statement.init, scopes),
      });
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "block") {
    // A block statement's value is discarded, so its statements need no
    // final expression; it still scopes its declarations.
    scopes.push(new Map());
    const inner = checkStatements(statement.statements, scopes, false, structs);
    scopes.pop();
    if (!inner.isOk) return inner;
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "while") {
    // A while loop contributes no value. The condition and body are
    // checked before the condition's kind rule, mirroring the if
    // expression's walk-first-then-check order; the body runs in its own
    // scope, like a block statement's.
    const condition = checkExpression(statement.condition, scopes, structs);
    if (!condition.isOk) return condition;
    scopes.push(new Map());
    const body = checkStatement(statement.body, scopes, structs);
    scopes.pop();
    if (!body.isOk) return body;
    const conditionChecked = checkIfCondition(statement.condition, "while");
    if (!conditionChecked.isOk) return conditionChecked;
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "fn") {
    // A function declaration contributes no value; the signature is
    // already registered (hoisting), so here only the body is checked.
    return checkFunction(statement, scopes, structs);
  }
  return checkExpression(statement.expression, scopes, structs);
}

// The struct a let binding's value is: the annotation's struct when the
// binding is annotated with one, otherwise the initializer's — a literal
// names its struct, and a variable carries the struct its own binding
// records. Anything else is not a struct.
function structNameOf(
  annotation: BaseType | FnType | undefined,
  init: Expression,
  scopes: Map<string, Binding>[]
): string | undefined {
  if (
    annotation !== undefined &&
    typeof annotation !== "string" &&
    annotation.kind === "structType"
  ) {
    return annotation.name;
  }
  if (init.kind === "structLiteral") return init.name;
  if (init.kind === "identifier") {
    return lookup(init.name, scopes)?.structName;
  }
  return undefined;
}

// The kind dispatcher: each expression kind has a helper of its own; the
// literal kinds carry no defect the checker can see.
function checkExpression(
  expression: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  if (expression.kind === "assign") {
    return checkAssignExpression(expression, scopes, structs);
  }
  if (expression.kind === "borrow") {
    return checkBorrowExpression(expression, scopes, structs);
  }
  if (expression.kind === "deref") {
    return checkDerefExpression(expression, scopes, structs);
  }
  if (expression.kind === "blockExpr") {
    return checkBlockExpression(expression, scopes, structs);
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
    // A function name reads as a plain value: a function value carries
    // no tag and is not a reference, so its value type is undefined.
    return { isOk: true, value: binding.type };
  }
  if (expression.kind === "unary") {
    return checkUnaryExpression(expression, scopes, structs);
  }
  if (expression.kind === "binary") {
    return checkBinaryExpression(expression, scopes, structs);
  }
  if (expression.kind === "call") {
    return checkCallExpression(expression, scopes, structs);
  }
  if (expression.kind === "member") {
    return checkMemberExpression(expression, scopes, structs);
  }
  if (expression.kind === "index") {
    return checkIndexExpression(expression, scopes, structs);
  }
  if (expression.kind === "array") {
    return checkArrayExpression(expression, scopes, structs);
  }
  if (expression.kind === "structLiteral") {
    return checkStructLiteralExpression(expression, scopes, structs);
  }
  if (expression.kind === "if") {
    return checkIfExpression(expression, scopes, structs);
  }
  if (expression.kind === "match") {
    return checkMatchExpression(expression, scopes, structs);
  }
  if (expression.kind === "is") {
    return checkIsExpression(expression, scopes, structs);
  }
  return { isOk: true, value: undefined };
}

// Assignment: the target is checked for name, mutability, and array kind,
// and the assigned value is walked.
function checkAssignExpression(
  expression: AssignExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const target = expression.target;
  // A deref target's operand type is resolved once here and reused for the
  // annotation check, which reaches the borrowed variable through it.
  let derefOperand: ValueType | undefined;
  if (target.kind === "deref") {
    const operandType = checkExpression(target.operand, scopes, structs);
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
    derefOperand = operandType.value;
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
    const index = checkExpression(target.index, scopes, structs);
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
  const value = checkExpression(expression.value, scopes, structs);
  if (!value.isOk) return value;
  // The annotation outlives the initializer: an assignment to an annotated
  // binding must satisfy it too, and assignment through a reference
  // (*y = v) reaches the borrowed variable's annotation.
  const annotation = checkAssignmentAnnotation(
    target,
    derefOperand,
    value.value,
    expression.value,
    scopes
  );
  if (!annotation.isOk) return annotation;
  if (target.kind === "identifier") {
    updateBindingAfterAssign(lookup(target.name, scopes), value.value, expression.value, scopes);
  }
  return { isOk: true, value: undefined };
}

// Apply an assignment's effects to a variable binding: the type, array
// kind, and tag follow the assigned value, except what the binding's
// annotation decides — a specific integer annotation pins the tag, and an
// array annotation's element kind stands; everything else follows the
// value. A missing binding (impossible for a checked identifier target)
// is a no-op.
function updateBindingAfterAssign(
  binding: Binding | undefined,
  valueType: ValueType,
  value: Expression,
  scopes: Map<string, Binding>[]
): void {
  if (binding === undefined) return;
  const specific = specificTagOf(
    typeof binding.annotation === "string" ? binding.annotation : undefined
  );
  binding.type = valueType;
  binding.arrayKind = arrayElementKind(binding.annotation) ?? arrayKindOf(value);
  binding.tag =
    specific ?? collapseTag(tagOf(value, (n) => lookup(n, scopes)?.tag, callableLookup(scopes)));
  // A function value carries its declaration through assignment, like an
  // annotation: an assigned function name rebinds the declaration;
  // anything else leaves the binding without one. A struct value likewise
  // carries its struct through assignment.
  binding.functionDecl =
    value.kind === "identifier"
      ? lookup(value.name, scopes)?.functionDecl
      : undefined;
  binding.structName =
    value.kind === "structLiteral"
      ? value.name
      : value.kind === "identifier"
        ? lookup(value.name, scopes)?.structName
        : undefined;
}

// A borrow: &mut requires a let mut variable target; & walks its operand
// and reports the reference it creates.
function checkBorrowExpression(
  expression: BorrowExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable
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
  const operand = checkExpression(expression.operand, scopes, structs);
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
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const operandType = checkExpression(expression.operand, scopes, structs);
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
  scopes: Map<string, Binding>[],
  structs: StructTable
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
  // Hoisting: a function declared inside this block is in scope for every
  // statement in the block, including the ones that come before it.
  const registered = registerFunctions(expression.statements, scopes);
  if (!registered.isOk) {
    scopes.pop();
    return registered;
  }
  let valueType: ValueType = undefined;
  for (const statement of expression.statements) {
    const checked =
      statement === last
        ? checkExpression(statement.expression, scopes, structs)
        : checkStatement(statement, scopes, structs);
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
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const operand = checkExpression(expression.operand, scopes, structs);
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
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const left = checkExpression(expression.left, scopes, structs);
  if (!left.isOk) return left;
  const right = checkExpression(expression.right, scopes, structs);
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

// A call: an identifier callee that names a function — a registered
// declaration or a binding carrying a function value — is a function
// call: arity and argument types are checked against the signature the
// callee carries, whether from its declaration or a function-type
// annotation. Any other callee (a host member call, a plain variable) is
// walked as before.
function checkCallExpression(
  expression: CallExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  if (expression.callee.kind === "identifier") {
    const binding = lookup(expression.callee.name, scopes);
    if (binding !== undefined) {
      if (binding.functionDecl !== undefined) {
        return checkFunctionCall(expression, binding.functionDecl, scopes, structs);
      }
      const annotation = binding.annotation;
      if (
        annotation !== undefined &&
        typeof annotation !== "string" &&
        annotation.kind === "fnType"
      ) {
        return checkFnTypeCall(
          expression,
          expression.callee.name,
          annotation,
          scopes,
          structs
        );
      }
    }
  }
  const callee = checkExpression(expression.callee, scopes, structs);
  if (!callee.isOk) return callee;
  for (const arg of expression.args) {
    const checked = checkExpression(arg, scopes, structs);
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

// A call through a binding annotated with a function type: the argument
// count must match the type's parameter count, and each argument is
// walked and checked against its parameter type. The binding carries no
// parameter names — a function type lists none — so the defect names the
// call and the argument's position.
function checkFnTypeCall(
  expression: CallExpression,
  calleeName: string,
  annotation: FnType,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  if (expression.args.length !== annotation.params.length) {
    const given = expression.args.length;
    const expected = annotation.params.length;
    const givenWord = given === 1 ? "" : "s";
    const expectedWord = expected === 1 ? "" : "s";
    return fail(
      `The Tuff program calls '${calleeName}' with ${given} argument${givenWord} but its function type declares ${expected}`,
      `'${calleeName}' is bound to a function type taking ${expected} parameter${expectedWord}; a call must pass one argument per parameter`,
      `Call '${calleeName}' with ${expected} argument${expectedWord}, or change the binding's function type`
    );
  }
  for (let i = 0; i < annotation.params.length; i++) {
    const arg = expression.args[i] as Expression;
    const paramType = annotation.params[i] as BaseType;
    const argType = checkExpression(arg, scopes, structs);
    if (!argType.isOk) return argType;
    const argCheck = checkAnnotationWithHead(
      `The Tuff program passes argument ${i + 1} to '${calleeName}'`,
      paramType,
      arg,
      argType.value,
      scopes
    );
    if (!argCheck.isOk) return argCheck;
  }
  return { isOk: true, value: undefined };
}

// A function call: the argument count must match the parameter count, and
// each argument is walked and checked against its parameter's type using
// the same rules a let annotation applies. The call's value is the
// function's return value, a plain value.
function checkFunctionCall(
  expression: CallExpression,
  decl: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  if (expression.args.length !== decl.params.length) {
    const given = expression.args.length;
    const expected = decl.params.length;
    const givenWord = given === 1 ? "" : "s";
    const expectedWord = expected === 1 ? "" : "s";
    return fail(
      `The Tuff program calls '${decl.name}' with ${given} argument${givenWord} but it declares ${expected}`,
      `'${decl.name}' declares ${expected} parameter${expectedWord}; a call must pass one argument per parameter`,
      `Call '${decl.name}' with ${expected} argument${expectedWord}, or change its declaration`
    );
  }
  for (let i = 0; i < decl.params.length; i++) {
    const arg = expression.args[i] as Expression;
    const param = decl.params[i] as Parameter;
    const argType = checkExpression(arg, scopes, structs);
    if (!argType.isOk) return argType;
    const argCheck = checkAnnotation(
      param.name,
      param.type,
      arg,
      argType.value,
      scopes
    );
    if (!argCheck.isOk) return argCheck;
  }
  return { isOk: true, value: undefined };
}

// A function declaration: the signature is already registered (hoisting);
// here the body is checked in a scope of its parameters, and the body's
// value is checked against the return type.
function checkFunction(
  statement: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const depth = scopes.length;
  const paramScope = new Map<string, Binding>();
  for (const param of statement.params) {
    const specific = specificTagOf(
      typeof param.type === "string" ? param.type : undefined
    );
    paramScope.set(param.name, {
      depth,
      type: undefined,
      mutable: false,
      arrayKind: arrayElementKind(param.type),
      tag: specific,
      annotation: param.type,
      functionDecl: undefined,
      structName:
        typeof param.type !== "string" && param.type.kind === "structType"
          ? param.type.name
          : undefined,
    });
  }
  scopes.push(paramScope);
  const bodyType = checkExpression(statement.body, scopes, structs);
  if (!bodyType.isOk) {
    scopes.pop();
    return bodyType;
  }
  if (statement.returnType === undefined) {
    // An omitted return type is inferred from the body and recorded on
    // the declaration, so later call sites type the call's value; the
    // body defines the type, so no return check runs.
    statement.returnType = inferReturnType(statement.body, scopes);
    scopes.pop();
    return { isOk: true, value: undefined };
  }
  const returnType = statement.returnType;
  const returnCheck = checkReturnAnnotation(
    statement.name,
    returnType,
    statement.body,
    bodyType.value,
    scopes
  );
  scopes.pop();
  if (!returnCheck.isOk) return returnCheck;
  return { isOk: true, value: undefined };
}

// The return type inferred for a body whose declaration omitted the
// return type: the tag the body carries (an integer name or Bool), an
// array literal's element type and length, a block's final expression's
// inference, or a call to a function whose own return type is known.
// Anything else is not inferrable, and the declaration's return type
// stays undefined and unchecked.
function inferReturnType(
  body: Expression,
  scopes: Map<string, Binding>[]
): FunctionDeclaration["returnType"] {
  const callable = callableLookup(scopes);
  if (body.kind === "blockExpr") {
    const last = body.statements[body.statements.length - 1];
    return last !== undefined && last.kind === "expr"
      ? inferReturnType(last.expression, scopes)
      : undefined;
  }
  if (body.kind === "boolean") return "Bool";
  if (body.kind === "array") {
    const first = body.elements[0];
    if (first === undefined) return undefined;
    const tag = tagOf(first, (n) => lookup(n, scopes)?.tag, callable);
    const element: TypeName =
      tag ?? (elementKind(first, callable) === "boolean" ? "Bool" : "Int");
    return {
      kind: "arrayType",
      element: element,
      length: body.elements.length,
    };
  }
  if (body.kind === "call") {
    if (body.callee.kind !== "identifier") return undefined;
    return callable(body.callee.name)?.returnType;
  }
  return tagOf(body, (n) => lookup(n, scopes)?.tag, callable);
}

// Check a function body against the return type. A body whose tag and
// kind the checker can see is checked strictly against the annotation;
// a body the checker cannot type — a block ending in a block-local
// variable — is allowed, since the checker rejects only defects it can
// see. A call's tag and kind come from the callee's return type, so
// nested calls are checked, a function-value body carries its
// declaration's signature, and a struct literal body names its struct,
// so those are checked strictly too.
function checkReturnAnnotation(
  name: string,
  returnType: NonNullable<FunctionDeclaration["returnType"]>,
  body: Expression,
  bodyType: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const callable = callableLookup(scopes);
  const tag = tagOf(body, (n) => lookup(n, scopes)?.tag, callable);
  const kind = elementKind(body, callable);
  const functionInit =
    body.kind === "identifier" &&
    lookup(body.name, scopes)?.functionDecl !== undefined;
  if (
    tag === undefined &&
    kind === undefined &&
    !functionInit &&
    body.kind !== "structLiteral"
  ) {
    return { isOk: true, value: undefined };
  }
  return checkAnnotation(name, returnType, body, bodyType, scopes);
}

// Hoisting: register every function declaration in a statement list into
// the current scope before the list is checked, so a function can be
// called before its declaration and functions can call each other in any
// order.
function registerFunctions(
  statements: Statement[],
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  for (const statement of statements) {
    if (statement.kind === "fn") {
      const registered = registerFunction(statement, scopes);
      if (!registered.isOk) return registered;
    }
  }
  return { isOk: true, value: undefined };
}

function registerFunction(
  decl: FunctionDeclaration,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const scope = scopes[scopes.length - 1];
  if (scope === undefined) return { isOk: true, value: undefined };
  if (scope.has(decl.name)) {
    return fail(
      `The Tuff program declares '${decl.name}' twice in the same scope`,
      "A name declared with fn or let cannot be declared again in the same scope; the second declaration would collide with the first",
      "Use a different name, or declare the second function in a nested block"
    );
  }
  scope.set(decl.name, {
    depth: scopes.length - 1,
    type: undefined,
    mutable: false,
    arrayKind: undefined,
    tag: undefined,
    annotation: undefined,
    functionDecl: decl,
    structName: undefined,
  });
  return { isOk: true, value: undefined };
}

// A member access: the object is walked.
function checkMemberExpression(
  expression: MemberExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const object = checkExpression(expression.object, scopes, structs);
  if (!object.isOk) return object;
  return { isOk: true, value: undefined };
}

// An index access: the object and the index are walked.
function checkIndexExpression(
  expression: IndexExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const object = checkExpression(expression.object, scopes, structs);
  if (!object.isOk) return object;
  const index = checkExpression(expression.index, scopes, structs);
  if (!index.isOk) return index;
  return { isOk: true, value: undefined };
}

// An array literal: every element is walked, and the literal must be
// homogeneous.
function checkArrayExpression(
  expression: ArrayLiteral,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  for (const element of expression.elements) {
    const checked = checkExpression(element, scopes, structs);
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

// A struct literal: every field value is walked first (first-defect
// policy), keeping each value's type for the annotation check below; then
// the field list is matched against the struct declaration — no unknown
// field, no field initialized twice, no declared field left out — and
// each value is checked against its field's declared type with the same
// rules a let annotation applies.
function checkStructLiteralExpression(
  expression: StructLiteral,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const valueTypes: ValueType[] = [];
  for (const field of expression.fields) {
    const checked = checkExpression(field.value, scopes, structs);
    if (!checked.isOk) return checked;
    valueTypes.push(checked.value);
  }
  const decl = structs.get(expression.name);
  if (decl === undefined) {
    // prepareStructs already rejected unknown names; this is unreachable.
    return fail(
      `The Tuff program constructs the unknown struct '${expression.name}'`,
      "A struct literal's name must name a struct declared in the program; this one names none",
      "Declare the struct, or construct a value of a declared type"
    );
  }
  for (let i = 0; i < expression.fields.length; i++) {
    const field = expression.fields[i] as StructLiteralField;
    if (!decl.fields.some((declared) => declared.name === field.name)) {
      return fail(
        `The Tuff program initializes the unknown field '${field.name}' of struct '${decl.name}'`,
        `A struct literal may initialize only the fields its struct declares; '${decl.name}' declares no field '${field.name}'`,
        `Initialize only the fields '${decl.name}' declares, or declare the field in the struct`
      );
    }
    const twice = expression.fields.some(
      (other, j) => j !== i && other.name === field.name
    );
    if (twice) {
      return fail(
        `The Tuff program initializes the field '${field.name}' of struct '${decl.name}' twice`,
        "A struct literal initializes each field at most once; this literal initializes one twice",
        "Initialize each field once"
      );
    }
  }
  for (const declared of decl.fields) {
    if (!expression.fields.some((field) => field.name === declared.name)) {
      return fail(
        `The Tuff program's struct literal is missing the field '${declared.name}' of struct '${decl.name}'`,
        `A struct literal must initialize every field its struct declares; this literal omits '${decl.name}''s field '${declared.name}'`,
        `Initialize the field, or remove it from the '${decl.name}' declaration`
      );
    }
  }
  for (let i = 0; i < expression.fields.length; i++) {
    const field = expression.fields[i] as StructLiteralField;
    const declared = decl.fields.find(
      (declaredField) => declaredField.name === field.name
    ) as StructField;
    const checked = checkAnnotationWithHead(
      `The Tuff program initializes the field '${field.name}' of struct '${decl.name}'`,
      declared.type,
      field.value,
      valueTypes[i],
      scopes
    );
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

// An if expression: the three parts are walked first (first-defect
// policy), then the kind rules in kinds.ts check the condition and the
// branches.
function checkIfExpression(
  expression: IfExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const condition = checkExpression(expression.condition, scopes, structs);
  if (!condition.isOk) return condition;
  const then = checkExpression(expression.then, scopes, structs);
  if (!then.isOk) return then;
  const alternative = checkExpression(expression.alternative, scopes, structs);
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
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const scrutinee = checkExpression(expression.scrutinee, scopes, structs);
  if (!scrutinee.isOk) return scrutinee;
  for (const clause of expression.cases) {
    const body = checkExpression(clause.body, scopes, structs);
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
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  const operand = checkExpression(expression.operand, scopes, structs);
  if (!operand.isOk) return operand;
  return { isOk: true, value: undefined };
}
