import type {
  Expression,
  MemberAccess,
  ObjectDef,
  QualifiedRef,
  ScopeExpression,
  Statement,
} from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import type {
  Binding,
  Env,
  EvalContext,
  FunctionValue,
  ObjectValue,
  Value,
} from "./types.ts";

type ExprRule = (expr: Expression, ctx: EvalContext) => Result<Value, TuffError>;
type StmtRule = (
  statement: Statement,
  ctx: EvalContext,
) => Result<Value | undefined, TuffError>;

/**
 * Narrows a runtime value to an object value.
 *
 * @param value - The value to check.
 * @returns The object value, or undefined when the value is not one.
 * @purpose Gives every object site one spelling of the kind check, which also narrows the union for TypeScript.
 */
function asObject(value: Value | undefined): ObjectValue | undefined {
  return typeof value === "object" && !Array.isArray(value) && value.kind === "object"
    ? value
    : undefined;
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
  let scope: Env | undefined = env;
  while (scope !== undefined && scope.bindings.get(name) === undefined) {
    scope = scope.parent;
  }
  (scope ?? env).bindings.set(name, binding);
}

/**
 * Registers an object: evaluates its body once into a shared environment,
 * then binds the object under its own name so member access can find it.
 *
 * @param statement - The object definition to register.
 * @param ctx - The evaluation context whose environment receives the binding.
 * @param evaluateExpr - The expression rule used for initializers and the tail.
 * @param evaluateStatement - The statement rule used for non-member body statements.
 * @returns Ok on success, or the first eval diagnostic from a body initializer.
 * @purpose Gives every method call one shared environment to chain to, so a mutation made through one call is visible through the next; the object's own name resolves to the live singleton itself.
 */
export function registerObject(
  statement: ObjectDef,
  ctx: EvalContext,
  evaluateExpr: ExprRule,
  evaluateStatement: StmtRule,
): Result<Value | undefined, TuffError> {
  const env = ctx.env;
  // The body environment holds every member's live value; method calls
  // chain to it, so mutations land where member reads look.
  const bodyEnv: Env = {
    bindings: new Map(),
    parent: env,
    root: env.root ?? env,
  };
  const objectValue: ObjectValue = {
    kind: "object",
    name: statement.name,
    env: bodyEnv,
  };
  envSet(env, statement.name, { value: objectValue, mutable: false });
  for (const member of statement.statements) {
    if (member.kind === "let") {
      const value = evaluateExpr(member.initializer, { env: bodyEnv });
      if (!value.ok) {
        return value;
      }
      envSet(bodyEnv, member.name, {
        value: value.value,
        mutable: member.mutable,
      });
    } else if (member.kind === "fn") {
      // The closure captures the body environment by reference and carries
      // the object so a bare `this` inside it yields the singleton.
      envSet(bodyEnv, member.name, {
        value: {
          kind: "function",
          name: member.name,
          params: member.params.map((param) => param.name),
          body: member.body,
          env: bodyEnv,
          objectValue,
        },
        mutable: false,
      });
    } else {
      // Any other statement runs once at declaration, in the body
      // environment so it sees the members declared before it.
      const outcome = evaluateStatement(member, { env: bodyEnv });
      if (!outcome.ok) {
        return outcome;
      }
    }
  }
  if (statement.tail !== null) {
    const tail = evaluateExpr(statement.tail, { env: bodyEnv });
    if (!tail.ok) {
      return tail;
    }
  }
  return { ok: true, value: undefined };
}

/**
 * Resolves a qualified reference whose head names an object: 'obj::member'
 * reads the member from the object's shared environment, a field yielding its
 * live value and a method the closure.
 *
 * @param expr - The qualified reference to resolve.
 * @param ctx - The evaluation context whose environment resolves the head.
 * @returns The member's value on success, or undefined when the head is not an object and the caller should fall back to namespace resolution.
 * @purpose Gives object member access one rule shared by a bare object name and a variable holding the singleton.
 */
export function evalQualifiedObject(
  expr: QualifiedRef,
  ctx: EvalContext,
): Result<Value, TuffError> | undefined {
  // Only a two-part path can be an object member; longer paths are
  // namespaces and fall through to the joined-key lookup.
  if (expr.path.length !== 2) {
    return undefined;
  }
  const head = envGet(ctx.env, expr.path[0]!);
  const record = asObject(head?.value);
  if (record === undefined) {
    return undefined;
  }
  const member = envGet(record.env, expr.path[1]!);
  if (member !== undefined) {
    return { ok: true, value: member.value };
  }
  return {
    ok: false,
    error: {
      kind: "eval",
      message: `object '${record.name}' has no member '${expr.path[1]}'`,
      position: expr.position,
      hint: "name a member declared inside the object",
    },
  };
}

/**
 * Evaluates a postfix member read ('expr::member') on an object value.
 *
 * @param expr - The member access to evaluate.
 * @param ctx - The evaluation context used to evaluate the target.
 * @param evaluateExpr - The expression rule used for the target.
 * @returns The member's value on success, or an eval diagnostic for a non-object target or a missing member.
 * @purpose Chained calls like 'Foo::addOnce()::counter' reach this rule: the target evaluates to the singleton, then the member is read from its shared environment.
 */
export function evalMember(
  expr: MemberAccess,
  ctx: EvalContext,
  evaluateExpr: ExprRule,
): Result<Value, TuffError> {
  const target = evaluateExpr(expr.target, ctx);
  if (!target.ok) {
    return target;
  }
  const record = asObject(target.value);
  if (record === undefined) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "cannot read a member from a non-object",
        position: expr.position,
        hint: "only object values have members",
      },
    };
  }
  const member = envGet(record.env, expr.member);
  if (member === undefined) {
    return {
      ok: false,
      error: {
        kind: "eval",
        message: `object '${record.name}' has no member '${expr.member}'`,
        position: expr.position,
        hint: "name a member declared inside the object",
      },
    };
  }
  return { ok: true, value: member.value };
}

/**
 * Evaluates a scope expression that names an object: 'Name::this' yields the
 * live singleton itself, and a bare 'this' inside an object method does the
 * same through the call frame's tag.
 *
 * @param expr - The scope expression to evaluate.
 * @param ctx - The evaluation context whose environment resolves the name.
 * @returns The object value on success, or undefined when the expression is a plain snapshot the caller should handle.
 * @purpose Gives both spellings of the singleton one rule; a plain snapshot (no object name) stays in the main expression rule.
 */
export function evalScopeObject(
  expr: ScopeExpression,
  ctx: EvalContext,
): Result<Value, TuffError> | undefined {
  if (expr.objectName !== undefined) {
    const bound = envGet(ctx.env, expr.objectName);
    const value = asObject(bound?.value);
    if (value === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `'${expr.objectName}::this' needs the object '${expr.objectName}'`,
          position: expr.position,
          hint: "'Name::this' is only valid inside Name's own methods",
        },
      };
    }
    return { ok: true, value };
  }
  if (ctx.env.objectValue !== undefined) {
    return { ok: true, value: ctx.env.objectValue };
  }
  return undefined;
}

/**
 * Builds the fresh environment a call runs its body in.
 *
 * @param callee - The function value being called.
 * @param args - The evaluated argument values, bound to the parameters in order.
 * @param env - The caller's environment, used to locate the root.
 * @returns The call environment with the arguments bound.
 * @purpose Arguments bind in a fresh scope whose parent is the closure's captured environment, so parameters shadow captured bindings while everything else resolves through the capture; a method's frame carries the object so a bare `this` in the body yields the singleton, and nested functions inherit the frame but not the tag, so their bare `this` reverts to scope-snapshot semantics.
 */
export function makeCallEnv(
  callee: FunctionValue,
  args: Value[],
  env: Env,
): Env {
  const callEnv: Env = {
    bindings: new Map(),
    parent: callee.env,
    root: callee.env.root ?? env.root ?? env,
    // Tagged so a closure over this frame can later find it via its
    // capture chain when no running frame of this name exists.
    frameName: callee.name,
    objectValue: callee.objectValue,
  };
  for (let i = 0; i < callee.params.length; i += 1) {
    callEnv.bindings.set(callee.params[i]!, {
      value: args[i]!,
      mutable: false,
    });
  }
  return callEnv;
}
