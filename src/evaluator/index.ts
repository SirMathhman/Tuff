import type {
  Expression,
  FieldAssign,
  IfExpression,
  IndexAssign,
  Program,
  Statement,
} from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";

/**
 * A runtime value Tuff can hold.
 *
 * @purpose Booleans and integers are plain numbers; arrays are number sequences; functions are closures; structs are field records. Validation confines arrays to array literals and indexing, so every other operator sees a number.
 */
export type Value =
  | number
  | number[]
  | FunctionValue
  | StructValue
  | ScopeValue;

/**
 * A function value: a body expression closed over its defining environment.
 *
 * @purpose Carries the parameters' names and the body so a call can bind arguments in a child scope that falls back to the captured environment, letting closures see later mutations of captured bindings.
 */
interface FunctionValue {
  kind: "function";
  params: string[];
  body: Expression;
  env: Env;
}

/**
 * A struct value: a record of field values.
 *
 * @purpose Carries each field's value under its name so field access can read it; `kind` distinguishes it from a function value, which is also a non-array object.
 */
interface StructValue {
  kind: "struct";
  fields: Map<string, Value>;
}

/**
 * A scope-snapshot value: the bindings visible at a bare `this`.
 *
 * @purpose Carries each binding's value under its name (nearest scope wins) so field access can read it back; `kind` distinguishes it from a struct value, which is also a non-array object.
 */
interface ScopeValue {
  kind: "scope";
  fields: Map<string, Value>;
}

/**
 * A single variable binding.
 *
 * @purpose Carries a variable's current value together with whether it may be reassigned.
 */
interface Binding {
  value: Value;
  mutable: boolean;
}

/**
 * The variable environment during evaluation.
 *
 * @purpose Maps declared variable names to their bindings so references and assignments can be resolved; `parent` chains a function-call scope to the closure's captured environment.
 */
export interface Env {
  bindings: Map<string, Binding>;
  parent?: Env;
  /** The top-level environment, the target of `global.this` reads and writes. */
  root?: Env;
}

/**
 * Resolves a name through the environment chain.
 *
 * @param env - The environment to start from.
 * @param name - The name to resolve.
 * @returns The binding at the nearest enclosing scope, or undefined when no scope declares the name.
 * @purpose Gives references one place to walk the scope chain so a call scope falls back to its closure's captured environment.
 */
function envGet(env: Env, name: string): Binding | undefined {
  let scope: Env | undefined = env;
  while (scope !== undefined) {
    const binding = scope.bindings.get(name);
    if (binding !== undefined) {
      return binding;
    }
    scope = scope.parent;
  }
  return undefined;
}

/**
 * Declares or rebinds a name in the nearest enclosing scope that knows it.
 *
 * @param env - The environment to start from.
 * @param name - The name to bind.
 * @param binding - The binding to store.
 * @purpose Gives assignments one place to find an existing binding up the scope chain so mutations land where the name was declared.
 */
function envSet(env: Env, name: string, binding: Binding): void {
  // A name already declared somewhere in the chain is rebound at its nearest
  // declaring scope (so a call can reassign a captured mutable binding); a
  // fresh name binds at the starting scope so a function body's lets never
  // leak into the captured environment.
  let scope: Env | undefined = env;
  while (scope !== undefined && scope.bindings.get(name) === undefined) {
    scope = scope.parent;
  }
  (scope ?? env).bindings.set(name, binding);
}

/**
 * Collects every binding visible from an environment into one snapshot.
 *
 * @param env - The environment to snapshot.
 * @returns A map of each visible name to its value, with the nearest scope winning.
 * @purpose Gives a bare `this` one place to flatten the scope chain into a readable record.
 */
function envSnapshot(env: Env): Map<string, Value> {
  const fields = new Map<string, Value>();
  let scope: Env | undefined = env;
  while (scope !== undefined) {
    for (const [name, binding] of scope.bindings) {
      // Walk innermost-first and keep the first (nearest) occurrence.
      if (!fields.has(name)) {
        fields.set(name, binding.value);
      }
    }
    scope = scope.parent;
  }
  return fields;
}

/**
 * Narrows a runtime value to the number a numeric operator expects.
 *
 * @param value - The value to read as a number.
 * @param position - The source position to report if the value is not a number.
 * @returns The value as a number on success, or an eval diagnostic when the value is an array, which validation forbids at every numeric site.
 * @purpose Gives every arithmetic, comparison, and boolean site one place to read a number without repeating the array check.
 */
function numberValue(
  value: Value,
  position: number,
): Result<number, TuffError> {
  if (Array.isArray(value)) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "an array reached a numeric operator",
        position,
        hint: "arrays may only be built with literals and read with indexing",
      },
    };
  }
  if (typeof value === "object") {
    if (value.kind === "struct") {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: "a struct reached a numeric operator",
          position,
          hint: "read a struct's fields with '.' before using them in arithmetic",
        },
      };
    }
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "a function reached a numeric operator",
        position,
        hint: "functions may only be defined and called",
      },
    };
  }
  return { ok: true, value };
}

/**
 * Evaluates a parsed program: statements followed by an optional trailing expression.
 *
 * @param program - The program to evaluate.
 * @param env - The variable environment inherited from the enclosing scope.
 * @returns The program's value on success, or an eval diagnostic.
 * @purpose Executes each statement in order, then evaluates the trailing expression (or the last statement's value).
 */
export function evaluateProgram(
  program: Program,
  env: Env,
): Result<Value, TuffError> {
  // The first environment is the top level; nested bodies inherit the pointer
  // so 'global.this' always reaches the outermost bindings.
  env.root ??= env;
  let lastValue: Result<Value, TuffError> | null = null;
  for (const statement of program.statements) {
    const outcome = evaluateStatement(statement, env);
    if (!outcome.ok) {
      return outcome;
    }
    // A statement that produces no value (an else-less if-statement with a
    // false condition, or a while loop) must not overwrite the previous
    // statement's value.
    if (outcome.value !== undefined) {
      lastValue = { ok: true, value: outcome.value };
    }
  }
  const finalValue =
    program.tail !== null ? evaluate(program.tail, env) : lastValue;
  if (finalValue !== null) {
    return finalValue;
  }
  return {
    ok: false,
    error: {
      kind: "eval",
      message: "empty program has no value",
      position: 0,
      hint: "add an expression after the statements",
    },
  };
}

/**
 * Evaluates a single statement, updating the environment as needed.
 *
 * @param statement - The statement to evaluate.
 * @param env - The variable environment used to resolve references and assignments.
 * @returns The statement's value, `undefined` when the statement produces none (a while loop, or an else-less if-statement whose condition is false), or an eval diagnostic.
 * @purpose Single rule shared by the program body and a while loop's body so both read identically.
 */
function evaluateStatement(
  statement: Statement,
  env: Env,
): Result<Value | undefined, TuffError> {
  if (statement.kind === "let") {
    const value = evaluate(statement.initializer, env);
    if (!value.ok) {
      return value;
    }
    envSet(env, statement.name, {
      value: value.value,
      mutable: statement.mutable,
    });
    return { ok: true, value: value.value };
  }
  if (statement.kind === "block") {
    const body = evaluateProgram(
      { statements: statement.statements, tail: statement.tail },
      env,
    );
    if (!body.ok) {
      return body;
    }
    return { ok: true, value: body.value };
  }
  if (statement.kind === "fn") {
    // The closure captures this environment by reference, so later mutations
    // of captured bindings are visible when the function is called.
    envSet(env, statement.name, {
      value: {
        kind: "function",
        params: statement.params.map((param) => param.name),
        body: statement.body,
        env,
      },
      mutable: false,
    });
    return { ok: true, value: undefined };
  }
  if (statement.kind === "struct") {
    // A struct declaration has no runtime effect; its name is resolved
    // statically by validation, so evaluation simply skips it.
    return { ok: true, value: undefined };
  }
  if (statement.kind === "if") {
    return evaluateIf(statement, env);
  }
  if (statement.kind === "while") {
    for (;;) {
      const condition = evaluate(statement.condition, env);
      if (!condition.ok) {
        return condition;
      }
      if (condition.value !== 1) {
        break;
      }
      const body = evaluateStatement(statement.body, env);
      if (!body.ok) {
        return body;
      }
    }
    // A loop yields no value of its own.
    return { ok: true, value: undefined };
  }
  if (statement.kind === "field_assign") {
    return evaluateFieldAssign(statement, env);
  }
  if (statement.kind === "index_assign") {
    return evaluateIndexAssign(statement, env);
  }
  const assigned = evaluate(statement.value, env);
  if (!assigned.ok) {
    return assigned;
  }
  const binding = envGet(env, statement.target.name);
  if (binding === undefined) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: `undefined variable '${statement.target.name}'`,
        position: statement.position,
        hint: "declare it with 'let name = value' before using it",
      },
    };
  }
  if (!binding.mutable) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: `variable '${statement.target.name}' is not mutable`,
        position: statement.position,
        hint: "declare it with 'let mut name = value' to allow reassignment",
      },
    };
  }
  binding.value = assigned.value;
  return { ok: true, value: assigned.value };
}

/**
 * Evaluates a field-assignment statement: walks the target chain to the
 * struct record holding the field, then stores the assigned value there.
 *
 * @param statement - The field-assignment statement to evaluate.
 * @param env - The variable environment used to resolve the target's base name.
 * @returns The assigned value on success, or an eval diagnostic for a non-struct target or a missing field — defensive re-checks of rules validation already enforced.
 * @purpose Gives struct writes one rule shared by the program body and a while loop's body, mirroring the variable assignment rule.
 */
function evaluateFieldAssign(
  statement: FieldAssign,
  env: Env,
): Result<Value, TuffError> {
  const assigned = evaluate(statement.value, env);
  if (!assigned.ok) {
    return assigned;
  }
  // The target is the record holding the assigned field: a variable for
  // `p.x`, a nested field access for `o.inner.v`.
  const holderResult = evaluate(statement.target, env);
  if (!holderResult.ok) {
    return holderResult;
  }
  const holder = holderResult.value;
  if (
    typeof holder !== "object" ||
    Array.isArray(holder) ||
    holder.kind !== "struct"
  ) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "cannot write a field of a non-struct",
        position: statement.position,
        hint: "only struct values have fields",
      },
    };
  }
  if (holder.fields.get(statement.field) === undefined) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: `struct has no field '${statement.field}'`,
        position: statement.position,
        hint: "name a field declared on the struct",
      },
    };
  }
  holder.fields.set(statement.field, assigned.value);
  return assigned;
}

/**
 * Evaluates an index-assignment statement: walks the target chain to the
 * array holding the element, then stores the assigned value at the index.
 *
 * @param statement - The index-assignment statement to evaluate.
 * @param env - The variable environment used to resolve the target's base name.
 * @returns The assigned value on success, or an eval diagnostic for a non-array target or an out-of-bounds index — defensive re-checks of rules validation already enforced.
 * @purpose Gives array-element writes one rule shared by the program body and a while loop's body, mirroring the field-assignment rule.
 */
function evaluateIndexAssign(
  statement: IndexAssign,
  env: Env,
): Result<Value, TuffError> {
  const assigned = evaluate(statement.value, env);
  if (!assigned.ok) {
    return assigned;
  }
  // The target is the array holding the assigned element: a variable for
  // `x[0]`, a nested access such as `o.arr` for `o.arr[0]`.
  const holderResult = evaluate(statement.target, env);
  if (!holderResult.ok) {
    return holderResult;
  }
  const holder = holderResult.value;
  if (!Array.isArray(holder)) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "cannot write an element of a non-array",
        position: statement.position,
        hint: "only arrays have elements that can be written",
      },
    };
  }
  const index = evaluate(statement.index, env);
  if (!index.ok) {
    return index;
  }
  const offset = numberValue(index.value, statement.position);
  if (!offset.ok) {
    return offset;
  }
  if (offset.value < 0 || offset.value >= holder.length) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "array index out of bounds",
        position: statement.position,
        hint: "use an index between 0 and one less than the array's length",
      },
    };
  }
  const element = numberValue(assigned.value, statement.position);
  if (!element.ok) {
    return element;
  }
  holder[offset.value] = element.value;
  return assigned;
}

/**
 * Evaluates a parsed Tuff expression to a number.
 *
 * @param expr - The expression to evaluate.
 * @param env - The variable environment used to resolve references.
 * @returns The numeric value on success, or an eval diagnostic for division by zero or an undefined variable.
 * @purpose Walks the AST and computes the value of an expression; type rules are enforced statically by the validation stage.
 */
function evaluate(expr: Expression, env: Env): Result<Value, TuffError> {
  if (expr.kind === "int") {
    return { ok: true, value: expr.value };
  }
  if (expr.kind === "bool") {
    return { ok: true, value: expr.value ? 1 : 0 };
  }
  if (expr.kind === "var") {
    // A 'global.this.name' read resolves only against the top-level
    // environment, ignoring any inner binding that shadows the name.
    const bound = envGet(expr.global ? env.root ?? env : env, expr.name);
    if (bound === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `undefined variable '${expr.name}'`,
          position: expr.position,
          hint: "declare it with 'let name = value' before using it",
        },
      };
    }
    return { ok: true, value: bound.value };
  }
  if (expr.kind === "scope") {
    // A bare 'this' snapshots every binding visible here, nearest scope
    // first. A bare 'global.this' snapshots only the top-level bindings.
    const fields = expr.global
      ? new Map(
          [...(env.root ?? env).bindings].map(
            ([name, binding]) => [name, binding.value] as [string, Value],
          ),
        )
      : envSnapshot(env);
    return { ok: true, value: { kind: "scope", fields } };
  }
  if (expr.kind === "call") {
    const bound = envGet(env, expr.name);
    if (bound === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `undefined function '${expr.name}'`,
          position: expr.position,
          hint: "define it with 'fn name(...) : Type => ...' before calling it",
        },
      };
    }
    // A function value carries kind "function"; a number, array, or struct
    // here means a variable shadows the function name at runtime, which
    // validation cannot see because it tracks functions and variables in
    // separate tables.
    const callee = bound.value;
    if (
      typeof callee !== "object" ||
      Array.isArray(callee) ||
      callee.kind !== "function"
    ) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `target of a call is not a function`,
          position: expr.position,
          hint: "call a name defined with 'fn', not a variable holding a number or array",
        },
      };
    }
    const args: Value[] = [];
    for (const arg of expr.args) {
      const value = evaluate(arg, env);
      if (!value.ok) {
        return value;
      }
      args.push(value.value);
    }
    // Arguments bind in a fresh scope whose parent is the closure's captured
    // environment, so parameters shadow captured bindings while everything
    // else resolves through the capture.
    const callEnv: Env = {
      bindings: new Map(),
      parent: callee.env,
      root: callee.env.root ?? env.root ?? env,
    };
    for (let i = 0; i < callee.params.length; i += 1) {
      callEnv.bindings.set(callee.params[i]!, {
        value: args[i]!,
        mutable: false,
      });
    }
    const body = evaluate(callee.body, callEnv);
    if (!body.ok) {
      return body;
    }
    return { ok: true, value: body.value };
  }
  if (expr.kind === "array_literal") {
    const elements: number[] = [];
    for (const element of expr.elements) {
      const value = evaluate(element, env);
      if (!value.ok) {
        return value;
      }
      const elementValue = numberValue(value.value, element.position);
      if (!elementValue.ok) {
        return elementValue;
      }
      elements.push(elementValue.value);
    }
    return { ok: true, value: elements };
  }
  if (expr.kind === "index") {
    const target = evaluate(expr.target, env);
    if (!target.ok) {
      return target;
    }
    if (!Array.isArray(target.value)) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: "cannot index a non-array",
          position: expr.position,
          hint: "only arrays may be indexed",
        },
      };
    }
    const index = evaluate(expr.index, env);
    if (!index.ok) {
      return index;
    }
    const offset = numberValue(index.value, expr.position);
    if (!offset.ok) {
      return offset;
    }
    if (offset.value < 0 || offset.value >= target.value.length) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: "array index out of bounds",
          position: expr.position,
          hint: "use an index between 0 and one less than the array's length",
        },
      };
    }
    // The bounds check above guarantees this index is valid.
    const element = target.value[offset.value]!;
    return { ok: true, value: element };
  }
  if (expr.kind === "struct_literal") {
    // Validation already checked that every field appears exactly once with a
    // matching type; here we only build the record.
    const fields = new Map<string, Value>();
    for (const field of expr.fields) {
      const value = evaluate(field.value, env);
      if (!value.ok) {
        return value;
      }
      fields.set(field.name, value.value);
    }
    return { ok: true, value: { kind: "struct", fields } };
  }
  if (expr.kind === "field") {
    const target = evaluate(expr.target, env);
    if (!target.ok) {
      return target;
    }
    const record = target.value;
    if (
      typeof record !== "object" ||
      Array.isArray(record) ||
      (record.kind !== "struct" && record.kind !== "scope")
    ) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: "cannot read a field from a non-struct",
          position: expr.position,
          hint: "only struct values have fields",
        },
      };
    }
    const fieldValue = record.fields.get(expr.field);
    if (fieldValue === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `struct has no field '${expr.field}'`,
          position: expr.position,
          hint: "name a field declared on the struct",
        },
      };
    }
    return { ok: true, value: fieldValue };
  }
  if (expr.kind === "assign") {
    const value = evaluate(expr.value, env);
    if (!value.ok) {
      return value;
    }
    // A 'global.this.name = v' write rebinds the top-level variable, so the
    // lookup and mutation target the root environment.
    const binding = envGet(
      expr.target.global ? env.root ?? env : env,
      expr.target.name,
    );
    if (binding === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `undefined variable '${expr.target.name}'`,
          position: expr.position,
          hint: "declare it with 'let name = value' before using it",
        },
      };
    }
    if (!binding.mutable) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `variable '${expr.target.name}' is not mutable`,
          position: expr.position,
          hint: "declare it with 'let mut name = value' to allow reassignment",
        },
      };
    }
    binding.value = value.value;
    return value;
  }
  if (expr.kind === "block") {
    return evaluateProgram(
      { statements: expr.statements, tail: expr.tail },
      env,
    );
  }
  if (expr.kind === "unary") {
    const operand = evaluate(expr.operand, env);
    if (!operand.ok) {
      return operand;
    }
    const operandValue = numberValue(operand.value, expr.position);
    if (!operandValue.ok) {
      return operandValue;
    }
    if (expr.op === "!") {
      return { ok: true, value: operandValue.value === 1 ? 0 : 1 };
    }
    return { ok: true, value: -operandValue.value };
  }
  if (expr.kind === "type_check") {
    // The check was resolved during validation, where types are known; here
    // we only evaluate the operand so its own errors still surface, then
    // report the precomputed answer.
    const operand = evaluate(expr.operand, env);
    if (!operand.ok) {
      return operand;
    }
    return { ok: true, value: expr.resolved ? 1 : 0 };
  }
  if (expr.kind === "comparison") {
    const left = evaluate(expr.left, env);
    if (!left.ok) {
      return left;
    }
    const right = evaluate(expr.right, env);
    if (!right.ok) {
      return right;
    }
    const leftValue = numberValue(left.value, expr.position);
    if (!leftValue.ok) {
      return leftValue;
    }
    const rightValue = numberValue(right.value, expr.position);
    if (!rightValue.ok) {
      return rightValue;
    }
    switch (expr.op) {
      case "<":
        return { ok: true, value: leftValue.value < rightValue.value ? 1 : 0 };
      case "<=":
        return {
          ok: true,
          value: leftValue.value <= rightValue.value ? 1 : 0,
        };
      case ">":
        return { ok: true, value: leftValue.value > rightValue.value ? 1 : 0 };
      case ">=":
        return {
          ok: true,
          value: leftValue.value >= rightValue.value ? 1 : 0,
        };
      case "==":
        return {
          ok: true,
          value: leftValue.value === rightValue.value ? 1 : 0,
        };
      case "!=":
        return {
          ok: true,
          value: leftValue.value !== rightValue.value ? 1 : 0,
        };
    }
  }
  if (expr.kind === "logical_or") {
    const left = evaluate(expr.left, env);
    if (!left.ok) {
      return left;
    }
    const leftValue = numberValue(left.value, expr.position);
    if (!leftValue.ok) {
      return leftValue;
    }
    if (leftValue.value === 1) {
      return { ok: true, value: 1 };
    }
    return evaluate(expr.right, env);
  }
  if (expr.kind === "if") {
    const outcome = evaluateIf(expr, env);
    if (!outcome.ok) {
      return outcome;
    }
    if (outcome.value === undefined) {
      // Unreachable: validation rejects else-less if-expressions before
      // evaluation, so only if-statements reach here with a missing else.
      return {
        ok: false,
        error: {
          kind: "eval",
          message: "if-expression has no else branch",
          position: expr.position,
          hint: "add an 'else' branch: 'if (condition) then else other'",
        },
      };
    }
    return { ok: true, value: outcome.value };
  }
  if (expr.kind === "logical_and") {
    const left = evaluate(expr.left, env);
    if (!left.ok) {
      return left;
    }
    const leftValue = numberValue(left.value, expr.position);
    if (!leftValue.ok) {
      return leftValue;
    }
    if (leftValue.value !== 1) {
      return { ok: true, value: 0 };
    }
    return evaluate(expr.right, env);
  }
  if (expr.kind === "match") {
    const subject = evaluate(expr.subject, env);
    if (!subject.ok) {
      return subject;
    }
    const subjectValue = numberValue(subject.value, expr.position);
    if (!subjectValue.ok) {
      return subjectValue;
    }
    for (const matchCase of expr.cases) {
      const pattern = matchCase.pattern;
      const matches =
        pattern.kind === "wildcard"
          ? true
          : pattern.kind === "int"
            ? subjectValue.value === pattern.value
            : subjectValue.value === (pattern.value ? 1 : 0);
      if (matches) {
        return evaluate(matchCase.body, env);
      }
    }
    // Unreachable: validation rejects non-exhaustive matches before
    // evaluation, so some arm always matches.
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "no match case matched",
        position: expr.position,
        hint: "add a '_' case to cover every value",
      },
    };
  }
  const left = evaluate(expr.left, env);
  if (!left.ok) {
    return left;
  }
  const right = evaluate(expr.right, env);
  if (!right.ok) {
    return right;
  }
  const leftValue = numberValue(left.value, expr.position);
  if (!leftValue.ok) {
    return leftValue;
  }
  const rightValue = numberValue(right.value, expr.position);
  if (!rightValue.ok) {
    return rightValue;
  }
  switch (expr.op) {
    case "+":
      return { ok: true, value: leftValue.value + rightValue.value };
    case "-":
      return { ok: true, value: leftValue.value - rightValue.value };
    case "*":
      return { ok: true, value: leftValue.value * rightValue.value };
    case "/":
      if (rightValue.value === 0) {
        return {
          ok: false,
          error: {
            kind: "eval",
            message: "division by zero",
            position: expr.position,
            hint: "replace the divisor with a non-zero value",
          },
        };
      }
      return {
        ok: true,
        value: Math.trunc(leftValue.value / rightValue.value),
      };
  }
}

/**
 * Evaluates an if node to a value, or to no value at all.
 *
 * @param expr - The if node to evaluate.
 * @param env - The variable environment used to resolve references.
 * @returns The chosen branch's value, `undefined` when no branch ran (an else-less if-statement with a false condition), or an eval diagnostic.
 * @purpose Single rule for both if forms so the "no branch ran" outcome is expressible; only used inside the evaluator.
 */
function evaluateIf(
  expr: IfExpression,
  env: Env,
): Result<Value | undefined, TuffError> {
  const condition = evaluate(expr.condition, env);
  if (!condition.ok) {
    return condition;
  }
  const conditionValue = numberValue(condition.value, expr.position);
  if (!conditionValue.ok) {
    return conditionValue;
  }
  if (conditionValue.value === 1) {
    const thenBranch = evaluate(expr.thenBranch, env);
    if (!thenBranch.ok) {
      return thenBranch;
    }
    return { ok: true, value: thenBranch.value };
  }
  if (expr.elseBranch === null) {
    return { ok: true, value: undefined };
  }
  const elseBranch = evaluate(expr.elseBranch, env);
  if (!elseBranch.ok) {
    return elseBranch;
  }
  return { ok: true, value: elseBranch.value };
}
