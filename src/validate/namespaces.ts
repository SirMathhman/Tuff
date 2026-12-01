import type {
  Expression,
  NamespaceDef,
  ObjectDef,
  Statement,
} from "../ast.ts";
import { typeNameToTuffType } from "../ast.ts";
import { type TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import { paramTable, registerStruct, syntacticScopeType } from "./helpers.ts";
import { type ObjectMember, type TuffType, type ValidateContext } from "./types.ts";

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
  validateExpression: ExprRule,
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
        validateExpression,
      );
    }
    if (statement.kind === "object") {
      registerObject(statement, ctx, validateExpression);
    }
  }
}

/**
 * Registers an object's members in the object table before any statement is
 * validated: each `let` member under its initializer's type, each `fn` member
 * under its parameter and return types. A method whose return annotation names
 * the object itself yields the object's own type, so a call can chain onto it.
 *
 * @param statement - The object definition whose members to register.
 * @param ctx - The validation context whose object table receives the registrations.
 * @purpose Gives member access and self-return annotations one shared pre-pass, mirroring the function and struct registration; field initializers are checked here against the enclosing scope since they run at declaration.
 */
export function registerObject(
  statement: ObjectDef,
  ctx: ValidateContext,
  validateExpression: ExprRule,
): void {
  const members = new Map<string, ObjectMember>();
  for (const member of statement.statements) {
    if (member.kind === "let") {
      const initializer = validateExpression(member.initializer, ctx);
      if (!initializer.ok) {
        return;
      }
      members.set(member.name, { type: initializer.value });
    }
  }
  for (const member of statement.statements) {
    if (member.kind !== "fn") {
      continue;
    }
    const returnType =
      member.returnType === null
        ? undefined
        : typeof member.returnType === "string"
          ? typeNameToTuffType[member.returnType]
          : member.returnType.name === statement.name
            ? ({ kind: "object", name: statement.name } as TuffType)
            : undefined;
    if (returnType !== undefined) {
      members.set(member.name, {
        type: returnType,
        params: member.params.map((param) => typeNameToTuffType[param.type]),
      });
    }
  }
  ctx.objects.set(statement.name, members);
}

/**
 * Validates an object definition: its body is checked with the object's own
 * name as the current object (so `Name::this` and self-return annotations
 * resolve), and each `let` member becomes a binding visible to later members.
 *
 * @param statement - The object definition to validate.
 * @param ctx - The validation context whose tables receive the registrations.
 * @param validateExpression - The expression rule used for member bodies and initializers.
 * @param validateStatement - The statement rule used for non-member body statements.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Gives the object's body one shared scope: field initializers run at declaration against the enclosing scope, while methods see the fields declared before them and may return the singleton itself.
 */
export function validateObject(
  statement: ObjectDef,
  ctx: ValidateContext,
  validateExpression: ExprRule,
  validateStatement: (
    statement: Statement,
    ctx: ValidateContext,
  ) => Result<TuffType | undefined, TuffError>,
): Result<TuffType | undefined, TuffError> {
  const bodyCtx: ValidateContext = { ...ctx, currentObject: statement.name };
  for (const member of statement.statements) {
    if (member.kind === "let") {
      const initializer = validateExpression(member.initializer, bodyCtx);
      if (!initializer.ok) {
        return initializer;
      }
      bodyCtx.bindings.set(member.name, {
        type: initializer.value,
        mutable: member.mutable,
      });
      continue;
    }
    // A method's direct body sees a bare 'this' as the object itself; the
    // flag is set here (not on bodyCtx) so a function nested inside the
    // method clears it and snapshots as usual.
    const memberCtx =
      member.kind === "fn" ? { ...bodyCtx, inObjectMethodBody: true } : bodyCtx;
    const result = validateStatement(member, memberCtx);
    if (!result.ok) {
      return result;
    }
  }
  if (statement.tail !== null) {
    const tail = validateExpression(statement.tail, bodyCtx);
    if (!tail.ok) {
      return tail;
    }
  }
  return { ok: true, value: undefined };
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
