import type { Error, Result } from "../types.ts";
import type { Expression, Statement } from "./parser.ts";
import { err, ok } from "../types.ts";

class CheckError {
  constructor(
    readonly message: string,
    readonly purpose: string,
    readonly fix: string
  ) {}
}

// A value type: null for a plain value, or the scope depth of the variable
// a reference points to (-1 for host/global bindings, which never die).
type ValueType = number | null;

interface Binding {
  depth: number;
  type: ValueType;
  mutable: boolean;
}

// Names the runtime provides beyond let declarations: the host bindings
// and the numeric globals. A reference to one of them never dies.
function globalScope(): Map<string, Binding> {
  const scope = new Map<string, Binding>();
  for (const name of ["process", "args", "NaN", "Infinity"]) {
    scope.set(name, { depth: -1, type: null, mutable: false });
  }
  return scope;
}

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
    checkStatements(program, scopes, true);
    return ok(program);
  } catch (e) {
    const checkError = e instanceof CheckError ? e : undefined;
    return err({
      kind: "compile",
      message:
        checkError !== undefined
          ? checkError.message
          : `The Tuff program failed to check: ${String(e)}`,
      context: `checkProgram checking the Tuff program: ${tuffSource}`,
      purpose:
        checkError !== undefined
          ? checkError.purpose
          : "The Tuff program passed parsing but broke an internal invariant",
      fix:
        checkError !== undefined
          ? checkError.fix
          : "Report this as a bug in the Tuff compiler",
    });
  }
}

function checkStatements(
  statements: Statement[],
  scopes: Map<string, Binding>[],
  isProgram: boolean
): void {
  if (isProgram && statements.length > 0) {
    const last = statements[statements.length - 1];
    if (last === undefined || last.kind !== "expr") {
      throw new CheckError(
        "The Tuff program must end in an expression",
        "A program's value is its exit code, and it comes from the program's final expression; this program ends in something else",
        "End the program with the expression whose value should be the result"
      );
    }
  }
  let programValueType: ValueType = null;
  statements.forEach((statement, index) => {
    const valueType = checkStatement(statement, scopes);
    if (isProgram && index === statements.length - 1) {
      programValueType = valueType;
    }
  });
  // A program's value is its exit code, and a reference is never one.
  if (isProgram && programValueType !== null) {
    throw new CheckError(
      "The Tuff program's value is a reference",
      "A program's value is its exit code, and a reference is never a valid exit code; this program ends in a reference",
      "End the program with a value expression, or dereference the reference"
    );
  }
}

// Returns the type of the value the statement contributes. `let` and block
// statements discard their value, so they contribute none.
function checkStatement(
  statement: Statement,
  scopes: Map<string, Binding>[]
): ValueType {
  if (statement.kind === "let") {
    const initType = checkExpression(statement.init, scopes);
    const depth = scopes.length - 1;
    // A reference to a variable declared at a deeper scope dies with that
    // scope, so it cannot be bound outside it.
    if (initType !== null && depth < initType) {
      throw new CheckError(
        "A reference to a block-local variable escapes its block",
        "A variable declared inside a block does not exist after the block ends, so a reference to it must not outlive the block; here it is bound outside the block that declares it",
        "Declare the referenced variable outside the block, or keep the reference inside the block"
      );
    }
    const scope = scopes[scopes.length - 1];
    if (scope !== undefined) {
      if (scope.has(statement.name)) {
        throw new CheckError(
          `The Tuff program declares '${statement.name}' twice in the same scope`,
          "A name declared with let cannot be declared again in the same scope; the second declaration would collide with the first",
          "Use a different name, or declare the second binding in a nested block"
        );
      }
      scope.set(statement.name, {
        depth,
        type: initType,
        mutable: statement.mutable,
      });
    }
    return null;
  }
  if (statement.kind === "block") {
    // A block statement's value is discarded, so its statements need no
    // final expression; it still scopes its declarations.
    scopes.push(new Map());
    checkStatements(statement.statements, scopes, false);
    scopes.pop();
    return null;
  }
  return checkExpression(statement.expression, scopes);
}

function checkExpression(expression: Expression, scopes: Map<string, Binding>[]): ValueType {
  if (expression.kind === "assign") {
    const target = expression.target;
    if (target.kind !== "identifier") {
      throw new CheckError(
        "The Tuff program assigns to something that is not a variable",
        "Only variables — bindings declared with let or let mut — can be the target of an assignment",
        "Assign to a variable declared with let mut"
      );
    }
    const binding = lookup(target.name, scopes);
    if (binding === undefined) {
      throw new CheckError(
        `The Tuff program assigns to an undefined name: '${target.name}'`,
        "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
        "Declare the name with let before using it, or replace it with a name that resolves"
      );
    }
    if (!binding.mutable) {
      throw new CheckError(
        `The Tuff program assigns to the immutable variable '${target.name}'`,
        "Tuff bindings are immutable unless declared with let mut; only a let mut binding can be assigned to",
        "Declare the variable with let mut, or remove the assignment"
      );
    }
    checkExpression(expression.value, scopes);
    return null;
  }
  if (expression.kind === "borrow") {
    checkExpression(expression.operand, scopes);
    // A borrow of a variable aliases that variable's slot; a borrow of any
    // other expression snapshots its value, which never dies.
    if (expression.operand.kind === "identifier") {
      const binding = lookup(expression.operand.name, scopes);
      return binding !== undefined ? binding.depth : -1;
    }
    return -1;
  }
  if (expression.kind === "deref") {
    const operandType = checkExpression(expression.operand, scopes);
    if (operandType === null) {
      throw new CheckError(
        "The Tuff program dereferences a value that is not a reference",
        "Only reference values — created with & — can be dereferenced with *",
        "Deref only references, or remove the *"
      );
    }
    return null;
  }
  if (expression.kind === "blockExpr") {
    if (expression.statements.length === 0) {
      throw new CheckError(
        "The Tuff block does not end in an expression",
        "A block's value is its final expression's value; this block is empty and has no value",
        "End the block with an expression"
      );
    }
    const last = expression.statements[expression.statements.length - 1];
    if (last === undefined || last.kind !== "expr") {
      throw new CheckError(
        "The Tuff block does not end in an expression",
        "A block's value is its final expression's value; this block ends in something else",
        "End the block with an expression"
      );
    }
    scopes.push(new Map());
    let valueType: ValueType = null;
    for (const statement of expression.statements) {
      if (statement === last) {
        valueType = checkExpression(statement.expression, scopes);
      } else {
        checkStatement(statement, scopes);
      }
    }
    scopes.pop();
    return valueType;
  }
  if (expression.kind === "identifier") {
    const binding = lookup(expression.name, scopes);
    if (binding === undefined) {
      throw new CheckError(
        `The Tuff program refers to an undefined name: '${expression.name}'`,
        "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
        "Declare the name with let before using it, or replace it with a name that resolves"
      );
    }
    return binding.type;
  }
  if (expression.kind === "binary") {
    checkExpression(expression.left, scopes);
    checkExpression(expression.right, scopes);
    return null;
  }
  if (expression.kind === "call") {
    checkExpression(expression.callee, scopes);
    for (const arg of expression.args) {
      checkExpression(arg, scopes);
    }
    return null;
  }
  if (expression.kind === "member") {
    checkExpression(expression.object, scopes);
    return null;
  }
  return null;
}

function lookup(name: string, scopes: Map<string, Binding>[]): Binding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    const binding = scope?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}