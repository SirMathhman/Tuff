import type {
  Expression,
  FieldAssign,
  IfExpression,
  IndexAssign,
  NamespaceDef,
  Program,
  Statement,
} from "../ast.ts";
import { joinPath } from "../ast.ts";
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
  /** The function's declared name, recorded on its running frame for `NAME.this`. */
  name: string;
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
  /** The function whose running frame this environment belongs to, set on a call's fresh environment so a closure can later locate that frame via its capture chain. */
  frameName?: string;
}

/**
 * The evaluation context threaded through every rule.
 *
 * @purpose Carries the current variable environment; a `NAME.this` expression locates the named function's running frame by walking the environment chain, so no separate call stack is needed.
 */
interface EvalContext {
  env: Env;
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
 * Finds the environment whose call frame belongs to the named function by
 * walking the environment chain from the current scope outward. The running
 * frame of the named function sits at the bottom of the chain (its call
 * environment carries frameName), and a nested function reaches an enclosing
 * function's live frame through its captured environment, so both cases
 * resolve the same way.
 */
function findFrameEnv(
  env: Env,
  fnName: string,
): Env | undefined {
  let result: Env | undefined;
  for (let scope: Env | undefined = env; scope !== undefined; scope = scope.parent) {
    if (scope.frameName === fnName) {
      result = scope;
      break;
    }
  }
  return result;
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
  return evaluateProgramCtx(program, { env });
}

/**
 * Evaluates a program body within an existing evaluation context.
 *
 * @param program - The program body to evaluate.
 * @param ctx - The context carrying the current environment.
 * @returns The program's value on success, or an eval diagnostic.
 * @purpose Lets nested bodies (block expressions, if and while branches) keep the caller's environment so a `NAME.this` inside them still finds the named function's running frame.
 */
function evaluateProgramCtx(
  program: Program,
  ctx: EvalContext,
): Result<Value, TuffError> {
  let lastValue: Result<Value, TuffError> | null = null;
  for (const statement of program.statements) {
    const outcome = evaluateStatement(statement, ctx);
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
    program.tail !== null ? evaluateExpr(program.tail, ctx) : lastValue;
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
  ctx: EvalContext,
): Result<Value | undefined, TuffError> {
  const env = ctx.env;
  if (statement.kind === "let") {
    const value = evaluateExpr(statement.initializer, ctx);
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
    // A block body keeps the caller's context so a 'NAME.this' inside it
    // still resolves through the environment chain.
    const body = evaluateProgramCtx(
      { statements: statement.statements, tail: statement.tail },
      ctx,
    );
    if (!body.ok) {
      return body;
    }
    return { ok: true, value: body.value };
  }
  if (statement.kind === "fn") {
    // The closure captures this environment by reference, so later mutations
    // of captured bindings are visible when the function is called. The name
    // rides along so a running frame can be located by 'NAME.this'.
    envSet(env, statement.name, {
      value: {
        kind: "function",
        name: statement.name,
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
  if (statement.kind === "namespace") {
    return registerNamespace(statement, "", ctx);
  }
  if (statement.kind === "if") {
    return evaluateIf(statement, ctx);
  }
  if (statement.kind === "while") {
    for (;;) {
      const condition = evaluateExpr(statement.condition, ctx);
      if (!condition.ok) {
        return condition;
      }
      if (condition.value !== 1) {
        break;
      }
      const body = evaluateStatement(statement.body, ctx);
      if (!body.ok) {
        return body;
      }
    }
    // A loop yields no value of its own.
    return { ok: true, value: undefined };
  }
  if (statement.kind === "field_assign") {
    return evaluateFieldAssign(statement, ctx);
  }
  if (statement.kind === "index_assign") {
    return evaluateIndexAssign(statement, ctx);
  }
  const assigned = evaluateExpr(statement.value, ctx);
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
 * Registers a namespace's members as bindings under their qualified keys,
 * recursing into nested namespaces with the accumulated prefix.
 *
 * @param statement - The namespace definition to register.
 * @param prefix - The enclosing namespace path joined with '::' (empty at the top level).
 * @param ctx - The evaluation context whose environment receives the bindings.
 * @returns Ok on success, or the first eval diagnostic from a constant initializer.
 * @purpose Gives every member one spelling of its qualified name ('Foo::get', 'A::B::x') so a qualified reference reads it like any other binding; struct members have no runtime effect and are skipped.
 */
function registerNamespace(
  statement: NamespaceDef,
  prefix: string,
  ctx: EvalContext,
): Result<Value | undefined, TuffError> {
  const env = ctx.env;
  const nsPrefix = prefix === "" ? statement.name : `${prefix}::${statement.name}`;
  for (const member of statement.statements) {
    if (member.kind === "fn") {
      // The closure captures this environment by reference, exactly as a
      // top-level function does; the qualified key is just the binding name.
      envSet(env, `${nsPrefix}::${member.name}`, {
        value: {
          kind: "function",
          name: member.name,
          params: member.params.map((param) => param.name),
          body: member.body,
          env,
        },
        mutable: false,
      });
    } else if (member.kind === "let") {
      const value = evaluateExpr(member.initializer, ctx);
      if (!value.ok) {
        return value;
      }
      envSet(env, `${nsPrefix}::${member.name}`, {
        value: value.value,
        mutable: false,
      });
    } else if (member.kind === "namespace") {
      const nested = registerNamespace(member, nsPrefix, ctx);
      if (!nested.ok) {
        return nested;
      }
    }
  }
  return { ok: true, value: undefined };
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
  ctx: EvalContext,
): Result<Value, TuffError> {
  const assigned = evaluateExpr(statement.value, ctx);
  if (!assigned.ok) {
    return assigned;
  }
  // The target is the record holding the assigned field: a variable for
  // `p.x`, a nested field access for `o.inner.v`.
  const holderResult = evaluateExpr(statement.target, ctx);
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
  ctx: EvalContext,
): Result<Value, TuffError> {
  const assigned = evaluateExpr(statement.value, ctx);
  if (!assigned.ok) {
    return assigned;
  }
  // The target is the array holding the assigned element: a variable for
  // `x[0]`, a nested access such as `o.arr` for `o.arr[0]`.
  const holderResult = evaluateExpr(statement.target, ctx);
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
  const index = evaluateExpr(statement.index, ctx);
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
function evaluateExpr(
  expr: Expression,
  ctx: EvalContext,
): Result<Value, TuffError> {
  const env = ctx.env;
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
  if (expr.kind === "qualified") {
    // 'A::B::c' reads the binding its namespace registered under the joined
    // key; a function member yields the closure, a constant its literal.
    const key = joinPath(expr.path);
    const bound = envGet(env, key);
    if (bound === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `undefined member '${key}'`,
          position: expr.position,
          hint: "name a member declared inside the namespace before using it",
        },
      };
    }
    return { ok: true, value: bound.value };
  }
  if (expr.kind === "scope") {
    // A bare 'this' snapshots every binding visible here, nearest scope
    // first. A bare 'global.this' snapshots only the top-level bindings.
    // A 'NAME.this' snapshots the named function's running frame: find its
    // environment in the chain and flatten it (parameters plus locals
    // declared so far).
    if (expr.fnName !== undefined) {
      const frame = findFrameEnv(env, expr.fnName);
      if (frame === undefined) {
        return {
          ok: false,
          error: {
            kind: "eval",
            message: `no running frame of '${expr.fnName}'`,
            position: expr.position,
            hint: "'NAME.this' needs the named function to be executing right now",
          },
        };
      }
      return {
        ok: true,
        value: { kind: "scope", fields: envSnapshot(frame) },
      };
    }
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
    // The callee may be any postfix result (a field read, index, or prior
    // call), so it is evaluated like any other expression; only a bare-name
    // callee can hit the undefined-function diagnostic.
    let calleeValue: Value;
    if (expr.callee.kind === "var") {
      const bound = envGet(env, expr.callee.name);
      if (bound === undefined) {
        return {
          ok: false,
          error: {
            kind: "eval",
            message: `undefined function '${expr.callee.name}'`,
            position: expr.position,
            hint: "define it with 'fn name(...) : Type => ...' before calling it",
          },
        };
      }
      calleeValue = bound.value;
    } else {
      const calleeExpr = evaluateExpr(expr.callee, ctx);
      if (!calleeExpr.ok) {
        return calleeExpr;
      }
      calleeValue = calleeExpr.value;
    }
    // A function value carries kind "function"; a number, array, or struct
    // here means a variable shadows the function name at runtime, which
    // validation cannot see because it tracks functions and variables in
    // separate tables.
    const callee = calleeValue;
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
      const value = evaluateExpr(arg, ctx);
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
      // Tagged so a closure over this frame can later find it via its
      // capture chain when no running frame of this name exists.
      frameName: callee.name,
    };
    for (let i = 0; i < callee.params.length; i += 1) {
      callEnv.bindings.set(callee.params[i]!, {
        value: args[i]!,
        mutable: false,
      });
    }
    const body = evaluateExpr(callee.body, { env: callEnv });
    if (!body.ok) {
      return body;
    }
    return { ok: true, value: body.value };
  }
  if (expr.kind === "array_literal") {
    const elements: number[] = [];
    for (const element of expr.elements) {
      const value = evaluateExpr(element, ctx);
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
    const target = evaluateExpr(expr.target, ctx);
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
    const index = evaluateExpr(expr.index, ctx);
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
      const value = evaluateExpr(field.value, ctx);
      if (!value.ok) {
        return value;
      }
      fields.set(field.name, value.value);
    }
    return { ok: true, value: { kind: "struct", fields } };
  }
  if (expr.kind === "field") {
    const target = evaluateExpr(expr.target, ctx);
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
    const value = evaluateExpr(expr.value, ctx);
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
    // A block expression keeps the caller's context so a 'NAME.this' inside
    // it still resolves through the environment chain.
    return evaluateProgramCtx(
      { statements: expr.statements, tail: expr.tail },
      ctx,
    );
  }
  if (expr.kind === "unary") {
    const operand = evaluateExpr(expr.operand, ctx);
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
    const operand = evaluateExpr(expr.operand, ctx);
    if (!operand.ok) {
      return operand;
    }
    return { ok: true, value: expr.resolved ? 1 : 0 };
  }
  if (expr.kind === "comparison") {
    const left = evaluateExpr(expr.left, ctx);
    if (!left.ok) {
      return left;
    }
    const right = evaluateExpr(expr.right, ctx);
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
    const left = evaluateExpr(expr.left, ctx);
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
    return evaluateExpr(expr.right, ctx);
  }
  if (expr.kind === "if") {
    const outcome = evaluateIf(expr, ctx);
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
    const left = evaluateExpr(expr.left, ctx);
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
    return evaluateExpr(expr.right, ctx);
  }
  if (expr.kind === "match") {
    const subject = evaluateExpr(expr.subject, ctx);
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
        return evaluateExpr(matchCase.body, ctx);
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
  const left = evaluateExpr(expr.left, ctx);
  if (!left.ok) {
    return left;
  }
  const right = evaluateExpr(expr.right, ctx);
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
  ctx: EvalContext,
): Result<Value | undefined, TuffError> {
  const condition = evaluateExpr(expr.condition, ctx);
  if (!condition.ok) {
    return condition;
  }
  const conditionValue = numberValue(condition.value, expr.position);
  if (!conditionValue.ok) {
    return conditionValue;
  }
  if (conditionValue.value === 1) {
    const thenBranch = evaluateExpr(expr.thenBranch, ctx);
    if (!thenBranch.ok) {
      return thenBranch;
    }
    return { ok: true, value: thenBranch.value };
  }
  if (expr.elseBranch === null) {
    return { ok: true, value: undefined };
  }
  const elseBranch = evaluateExpr(expr.elseBranch, ctx);
  if (!elseBranch.ok) {
    return elseBranch;
  }
  return { ok: true, value: elseBranch.value };
}
