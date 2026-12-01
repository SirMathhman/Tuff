import type {
  Expression,
  NamespaceDef,
  QualifiedRef,
  Statement,
} from "../ast.ts";
import { joinPath, typeNameToTuffType } from "../ast.ts";
import { type TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import { paramTable, registerStruct, syntacticScopeType, typesSatisfy } from "./helpers.ts";
import {
  typeMismatch,
  type TuffType,
  type ValidateContext,
} from "./types.ts";

/**
 * The expression rule a rule file receives instead of importing the
 * validator, keeping the dependency graph one-way.
 */
type ExprRule = (expr: Expression, ctx: ValidateContext) => Result<TuffType, TuffError>;

/**
 * Registers every function signature and struct definition in a statement
 * sequence before any statement is validated, recursing into namespaces.
 *
 * @param statements - The statements whose declarations to register.
 * @param prefix - The enclosing namespace path joined with '::' (empty at the top level); a member's qualified name is `${prefix}::${name}`.
 * @param ctx - The context whose tables receive the registrations.
 * @purpose Gives recursion, forward calls, and later-defined structs one shared pre-pass; namespaced members live under their qualified name so they never collide with top-level names.
 */
export function registerPrepass(
  statements: Statement[],
  prefix: string,
  ctx: ValidateContext,
): void {
  const { functions, structs, namespaces } = ctx;
  for (const statement of statements) {
    if (statement.kind === "fn") {
      // A self return type names the running frame the function snapshots,
      // so calls yield the open-ended function-scope shape; the pre-pass
      // cannot know the body's locals, so the frame stays open-ended here.
      // An omitted annotation is inferred: a body ending in a scope
      // expression is known up front; any other type is registered when the
      // definition itself is validated.
      const returnType =
        statement.returnType === null
          ? syntacticScopeType(statement)
          : typeof statement.returnType === "string"
            ? typeNameToTuffType[statement.returnType]
            : ({ kind: "fn_scope", fnName: statement.returnType.name } as TuffType);
      if (returnType !== undefined) {
        const params = statement.params.map((param) => typeNameToTuffType[param.type]);
        if (prefix === "") {
          functions.set(statement.name, { params, returnType });
        } else {
          namespaces.set(`${prefix}::${statement.name}`, {
            type: returnType,
            params,
          });
        }
      }
    }
    if (statement.kind === "struct") {
      const key = prefix === "" ? statement.name : `${prefix}::${statement.name}`;
      registerStruct({ ...statement, name: key }, structs);
    }
    if (statement.kind === "namespace") {
      registerPrepass(
        statement.statements,
        prefix === "" ? statement.name : `${prefix}::${statement.name}`,
        ctx,
      );
    }
  }
}

/**
 * Validates a namespace definition: each member is checked in order, and
 * constant members are registered in the namespace table as their literal
 * initializers are validated.
 *
 * @param statement - The namespace definition to validate.
 * @param ctx - The validation context whose tables receive the registrations.
 * @param validateExpression - The expression rule used for member bodies and initializers.
 * @param validateStatement - The statement rule used for nested namespaces.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Members live under their qualified name ('Foo::get') in the namespace table, never in the binding tables: a member is reachable only through its path, and a member's body sees no enclosing locals. Function and struct signatures were registered by the pre-pass.
 */
export function validateNamespace(
  statement: NamespaceDef,
  ctx: ValidateContext,
  validateExpression: ExprRule,
  validateStatement: (
    statement: Statement,
    ctx: ValidateContext,
  ) => Result<TuffType | undefined, TuffError>,
): Result<TuffType | undefined, TuffError> {
  for (const member of statement.statements) {
    if (member.kind === "fn") {
      const paramBindings = paramTable(new Map(), member.params);
      const body = validateExpression(member.body, {
        ...ctx,
        bindings: paramBindings,
        globalBindings: new Map(),
      });
      if (!body.ok) {
        return body;
      }
      continue;
    }
    if (member.kind === "let") {
      const initializer = validateExpression(member.initializer, ctx);
      if (!initializer.ok) {
        return initializer;
      }
      ctx.namespaces.set(`${statement.name}::${member.name}`, {
        type: initializer.value,
      });
      continue;
    }
    const result = validateStatement(member, ctx);
    if (!result.ok) {
      return result;
    }
  }
  return { ok: true, value: undefined };
}

/**
 * Validates a call whose callee is a qualified reference ('Foo::get').
 *
 * @param callee - The qualified callee naming the called member.
 * @param args - The call's argument expressions.
 * @param position - The source position of the call.
 * @param ctx - The validation context holding the namespace table.
 * @param validateExpression - The expression rule used for the arguments.
 * @returns The member's type on success, or the first validate diagnostic.
 * @purpose A qualified callee resolves through the namespace table; a function member carries its parameters, so the usual argument checks apply.
 */
export function validateQualifiedCall(
  callee: QualifiedRef,
  args: Expression[],
  position: number,
  ctx: ValidateContext,
  validateExpression: ExprRule,
): Result<TuffType, TuffError> {
  const key = joinPath(callee.path);
  const member = ctx.namespaces.get(key);
  if (member === undefined) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `undefined member '${key}'`,
        position,
        hint: "name a member declared inside the namespace before calling it",
      },
    };
  }
  if (member.params !== undefined) {
    if (args.length !== member.params.length) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `${key} takes ${member.params.length} argument${member.params.length === 1 ? "" : "s"}, got ${args.length}`,
          position,
          hint: "pass one argument per parameter",
        },
      };
    }
    for (let i = 0; i < args.length; i += 1) {
      const arg = validateExpression(args[i]!, ctx);
      if (!arg.ok) {
        return arg;
      }
      if (!typesSatisfy(arg.value, member.params[i]!)) {
        return typeMismatch(
          arg.value,
          member.params[i]!,
          args[i]!.position,
          "function argument",
        );
      }
    }
    return { ok: true, value: member.type };
  }
  for (const arg of args) {
    const argResult = validateExpression(arg, ctx);
    if (!argResult.ok) {
      return argResult;
    }
  }
  return { ok: true, value: "int" };
}

/**
 * Resolves a qualified reference ('A::B::c') to its type.
 *
 * @param expr - The qualified reference to resolve.
 * @param ctx - The validation context holding the namespace and struct tables.
 * @returns The member's type on success, or the first validate diagnostic.
 * @purpose A function or constant member lives in the namespace table under its joined key; a struct member lives in the struct table under the same key.
 */
export function validateQualifiedRef(
  expr: QualifiedRef,
  ctx: ValidateContext,
): Result<TuffType, TuffError> {
  const key = joinPath(expr.path);
  const member = ctx.namespaces.get(key);
  if (member !== undefined) {
    return { ok: true, value: member.type };
  }
  // A struct member lives in the struct table under its joined key.
  if (ctx.structs.has(key)) {
    return { ok: true, value: { kind: "struct", name: key } };
  }
  return {
    ok: false,
    error: {
      kind: "validate",
      message: `undefined member '${key}'`,
      position: expr.position,
      hint: "name a member declared inside the namespace before using it",
    },
  };
}
