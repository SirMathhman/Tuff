import type { Expression, QualifiedRef } from "../ast.ts";
import { joinPath } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import { typesSatisfy } from "./helpers.ts";
import {
  isObjectType,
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
  // 'obj::method()' on an object-typed variable resolves through the object
  // table; a method member carries its parameters, so the usual argument
  // checks apply.
  if (callee.path.length === 2) {
    const headBinding = ctx.bindings.get(callee.path[0]!);
    if (headBinding !== undefined && isObjectType(headBinding.type)) {
      const members = ctx.objects.get(headBinding.type.name);
      if (members !== undefined) {
        const objectMember = members.get(callee.path[1]!);
        if (objectMember === undefined) {
          return {
            ok: false,
            error: {
              kind: "validate",
              message: `object '${headBinding.type.name}' has no member '${callee.path[1]}'`,
              position,
              hint: "name a member declared inside the object",
            },
          };
        }
        const member = {
          type: objectMember.type,
          params: objectMember.params,
        };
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
        return { ok: true, value: member.type };
      }
    }
    const members = ctx.objects.get(callee.path[0]!);
    if (members !== undefined) {
      const objectMember = members.get(callee.path[1]!);
      if (objectMember === undefined) {
        return {
          ok: false,
          error: {
            kind: "validate",
            message: `object '${callee.path[0]}' has no member '${callee.path[1]}'`,
            position,
            hint: "name a member declared inside the object",
          },
        };
      }
      const member = {
        type: objectMember.type,
        params: objectMember.params,
      };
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
      return { ok: true, value: member.type };
    }
  }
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
  // 'obj::member' on an object-typed variable resolves through the object
  // table: a field yields its live type, a method its closure type.
  if (expr.path.length === 2) {
    const headBinding = ctx.bindings.get(expr.path[0]!);
    if (headBinding !== undefined && isObjectType(headBinding.type)) {
      const members = ctx.objects.get(headBinding.type.name);
      if (members !== undefined) {
        const objectMember = members.get(expr.path[1]!);
        if (objectMember !== undefined) {
          return { ok: true, value: objectMember.type };
        }
        return {
          ok: false,
          error: {
            kind: "validate",
            message: `object '${headBinding.type.name}' has no member '${expr.path[1]}'`,
            position: expr.position,
            hint: "name a member declared inside the object",
          },
        };
      }
    }
    const members = ctx.objects.get(expr.path[0]!);
    if (members !== undefined) {
      const objectMember = members.get(expr.path[1]!);
      if (objectMember !== undefined) {
        return { ok: true, value: objectMember.type };
      }
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `object '${expr.path[0]}' has no member '${expr.path[1]}'`,
          position: expr.position,
          hint: "name a member declared inside the object",
        },
      };
    }
  }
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
