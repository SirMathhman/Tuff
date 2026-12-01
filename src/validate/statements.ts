import type { Block, Expression, Program, Statement } from "../ast.ts";
import { typeNameToTuffType } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import { checkAssignmentTarget } from "./assignment.ts";
import { annotationToTuffType, paramTable, registerStruct, typesSatisfy } from "./helpers.ts";
import { registerPrepass, validateNamespace, validateObject } from "./namespaces.ts";
import { validateFieldAssign } from "./field-assign.ts";
import { validateIndexAssign } from "./index-assign.ts";
import {
  isFnScopeType,
  isScopeType,
  scopeContains,
  structError,
  typeMismatch,
  type TuffType,
  type ValidateContext,
} from "./types.ts";

/**
 * The expression rule a rule file receives instead of importing the
 * validator, keeping the dependency graph one-way.
 */
type ExprRule = (expr: Expression, ctx: ValidateContext) => Result<TuffType, TuffError>;
type ProgramRule = (
  program: Program,
  ctx: ValidateContext,
) => Result<TuffType | undefined, TuffError>;
type StmtRule = (
  statement: Statement,
  ctx: ValidateContext,
) => Result<TuffType | undefined, TuffError>;

/**
 * The mutually recursive body rules built by the factory.
 *
 * @purpose Names the pair so the factory's return type stays a plain reference; the two rules call each other through the closure.
 */
interface ValidatorRules {
  validateProgram: ProgramRule;
  validateStatement: StmtRule;
}

/**
 * Builds the mutually recursive program and statement rules closed over the
 * expression rule, so nested bodies (blocks, if branches, while loops)
 * recurse without an import cycle back into the validator.
 *
 * @param validateExpression - The expression rule used for initializers, conditions, and branch expressions.
 * @returns The program-body and statement rules shared by every body.
 * @purpose Keeps the statement rule next to the rules it delegates to (namespace, object, field and index assignment) while the validator keeps the entry points.
 */
export function makeValidatorRules(
  validateExpression: ExprRule,
): ValidatorRules {
  /**
   * Validates each statement in order, then the trailing expression.
   *
   * @param program - The program body to validate.
   * @param ctx - The validation context whose tables receive declarations.
   * @returns Ok on success, or the first validate diagnostic found.
   * @purpose Mirrors the evaluator's execution order so validation sees exactly the names evaluation would see.
   */
  function validateProgram(
    program: Program,
    ctx: ValidateContext,
  ): Result<TuffType | undefined, TuffError> {
    // A pre-pass registers every function signature and struct definition
    // before any statement is validated, so a body may call its own function
    // (recursion) or one defined later in the same body (forward call), and
    // use a struct defined later in the same body. Members inside namespaces
    // are registered under their qualified name ('Foo::get') so they never
    // collide with top-level names.
    registerPrepass(program.statements, "", ctx, validateExpression);
    for (const statement of program.statements) {
      const result = validateStatement(statement, ctx);
      if (!result.ok) {
        return result;
      }
    }
    if (program.tail !== null) {
      return validateExpression(program.tail, ctx);
    }
    return { ok: true, value: undefined };
  }

  /**
   * Validates a single statement, updating the binding table when the statement declares a name.
   *
   * @param statement - The statement to validate.
   * @param ctx - The validation context whose tables receive declarations.
   * @purpose Shares one statement rule between program bodies and if-statement branches so both read identically.
   */
  function validateStatement(
    statement: Statement,
    ctx: ValidateContext,
  ): Result<TuffType | undefined, TuffError> {
    const { bindings, functions, structs } = ctx;
    if (statement.kind === "struct") {
      // The definition was registered by the pre-pass; declaring it here again
      // is a no-op that keeps the table consistent for nested bodies.
      registerStruct(statement, structs);
      return { ok: true, value: undefined };
    }
    if (statement.kind === "let") {
      const initializer = validateExpression(
        statement.initializer,
        ctx
      );
      if (!initializer.ok) {
        return initializer;
      }
      // An annotation is a static constraint: the initializer must match it, and the binding takes the annotated type so a declared length travels with the name.
      let boundType = initializer.value;
      if (statement.annotation !== null) {
        // A struct annotation names a user-defined struct; an unknown name is
        // reported where the name appears, matching the primitive-name wording.
        if (
          typeof statement.annotation !== "string" &&
          !("element" in statement.annotation) &&
          !structs.has(statement.annotation.name)
        ) {
          return structError(
            "expected a type name after ':'",
            statement.annotation.position,
            "name the expected type: 'Int' or 'Bool'",
          );
        }
        const expected = annotationToTuffType(statement.annotation);
        if (!typesSatisfy(initializer.value, expected)) {
          return typeMismatch(
            initializer.value,
            expected,
            statement.position,
            "let annotation",
          );
        }
        boundType = expected;
      }
      bindings.set(statement.name, {
        type: boundType,
        mutable: statement.mutable,
      });
      return { ok: true, value: boundType };
    }
    if (statement.kind === "block") {
      const body = validateProgram(
        { statements: statement.statements, tail: statement.tail },
        ctx
      );
      if (!body.ok) {
        return body;
      }
      return { ok: true, value: body.value };
    }
    if (statement.kind === "fn") {
      // The signature was registered by the pre-pass; here the body is checked
      // with the parameters bound, and its inferred type must satisfy the
      // declared return type.
      const paramBindings = paramTable(bindings, statement.params);
      // Inside an object's own method body a bare 'this' names the object, so
      // the flag rides into the direct body but is cleared for a function
      // nested inside it (whose body snapshots as usual).
      const inObjectMethodBody =
        ctx.inObjectMethodBody === true && ctx.currentObject !== undefined;
      const body = validateExpression(statement.body, {
        ...ctx,
        bindings: paramBindings,
        inObjectMethodBody,
      });
      if (!body.ok) {
        return body;
      }
      // A self return type names the running frame the function snapshots. The
      // body may produce it two ways: a bare 'this' (a snapshot capturing at
      // least the declared parameters) or a 'NAME.this' naming the annotated
      // function. Anything else must satisfy the declared type as usual.
      if (statement.returnType === null) {
        // Inferred return type: a scope snapshot yields the function's own
        // open-ended frame shape; anything else yields the body's type.
        const inferred: TuffType = isScopeType(body.value)
          ? { kind: "fn_scope", fnName: statement.name }
          : body.value;
        functions.set(statement.name, {
          params: statement.params.map((param) => typeNameToTuffType[param.type]),
          returnType: inferred,
        });
        return { ok: true, value: undefined };
      }
      let annotatedName: string | undefined;
      if (typeof statement.returnType !== "string") {
        annotatedName = statement.returnType.name;
        // A self annotation naming the enclosing object yields the object's own
        // type, so a method can return the singleton itself for chaining.
        if (annotatedName === ctx.currentObject) {
          const expected = { kind: "object", name: annotatedName } as TuffType;
          if (!typesSatisfy(body.value, expected)) {
            return typeMismatch(body.value, expected, statement.position, "return");
          }
          return { ok: true, value: undefined };
        }
        if (!functions.has(annotatedName)) {
          return {
            ok: false,
            error: {
              kind: "validate",
              message: `undefined function '${annotatedName}'`,
              position: statement.returnType.position,
              hint: "name a function defined with 'fn' before using it as a return type",
            },
          };
        }
      }
      let expected: TuffType;
      if (typeof statement.returnType === "string") {
        expected = typeNameToTuffType[statement.returnType]!;
      } else {
        expected = { kind: "fn_scope", fnName: statement.returnType.name };
      }
      const satisfies =
        annotatedName === undefined
          ? typesSatisfy(body.value, expected)
          : isScopeType(body.value)
            ? scopeContains({ kind: "scope", bindings: paramBindings }, body.value)
            : isFnScopeType(body.value) && body.value.fnName === annotatedName;
      if (!satisfies) {
        return typeMismatch(body.value, expected, statement.position, "return");
      }
      return { ok: true, value: undefined };
    }
    if (statement.kind === "namespace") {
      return validateNamespace(statement, ctx, validateExpression, validateStatement);
    }
    if (statement.kind === "object") {
      return validateObject(statement, ctx, validateExpression, validateStatement);
    }
    if (statement.kind === "if") {
      const elseBranch = statement.elseBranch;
      if (
        (statement.thenBranch.kind === "block" &&
          (elseBranch === null || elseBranch.kind === "block")) ||
        (statement.thenBranch.kind !== "block" && elseBranch === null)
      ) {
        // An if-statement: a block then-branch with an absent or block else
        // branch, or an expression then-branch with no else. Each branch is a
        // statement body, so neither needs to produce a value nor share a type.
        const condition = validateExpression(
          statement.condition,
          ctx
        );
        if (!condition.ok) {
          return condition;
        }
        if (condition.value !== "bool") {
          return typeMismatch(
            condition.value,
            "bool",
            statement.position,
            "if condition",
          );
        }
        const thenBranch =
          statement.thenBranch.kind === "block"
            ? validateBlockBody(
                statement.thenBranch,
                ctx
              )
            : validateExpression(
                statement.thenBranch,
                ctx
              );
        if (!thenBranch.ok) {
          return thenBranch;
        }
        if (elseBranch !== null) {
          const validatedElse =
            elseBranch.kind === "block"
              ? validateBlockBody(elseBranch, ctx)
              : validateExpression(elseBranch, ctx);
          if (!validatedElse.ok) {
            return validatedElse;
          }
        }
        return { ok: true, value: undefined };
      }
      // Expression branches: this is an if-expression, so every branch must
      // yield a value. A block branch does so only when it ends in an
      // expression; flag a valueless one precisely instead of falling
      // through to the generic empty-program check.
      const valueless =
        statement.thenBranch.kind === "block" &&
        statement.thenBranch.tail === null
          ? statement.thenBranch
          : elseBranch !== null &&
              elseBranch.kind === "block" &&
              elseBranch.tail === null
            ? elseBranch
            : null;
      if (valueless !== null) {
        return {
          ok: false,
          error: {
            kind: "validate",
            message: "if-expression branch has no value",
            position: valueless.position,
            hint: "end the block with an expression, or make both branches blocks to use an if-statement",
          },
        };
      }
      return validateExpression(statement, ctx);
    }
    if (statement.kind === "while") {
      const condition = validateExpression(
        statement.condition,
        ctx
      );
      if (!condition.ok) {
        return condition;
      }
      if (condition.value !== "bool") {
        return typeMismatch(
          condition.value,
          "bool",
          statement.position,
          "while condition",
        );
      }
      const body = validateStatement(
        statement.body,
        ctx
      );
      if (!body.ok) {
        return body;
      }
      return { ok: true, value: undefined };
    }
    if (statement.kind === "field_assign") {
      return validateFieldAssign(statement, ctx, validateExpression);
    }
    if (statement.kind === "index_assign") {
      return validateIndexAssign(statement, ctx, validateExpression);
    }
    const value = validateExpression(statement.value, ctx);
    if (!value.ok) {
      return value;
    }
    const check = checkAssignmentTarget(
      statement.target.name,
      statement.position,
      value.value,
      bindings,
    );
    if (!check.ok) {
      return check;
    }
    return { ok: true, value: value.value };
  }

  /**
   * Validates a block's body as a statement sequence.
   *
   * @param block - The block whose body to validate.
   * @param ctx - The validation context forwarded to the body.
   * @returns Ok on success, or the first validate diagnostic found.
   * @purpose Validates an if-statement's block branch as a statement body; mirrors the block-statement rule so both read identically.
   */
  function validateBlockBody(
    block: Block,
    ctx: ValidateContext,
  ): Result<TuffType | undefined, TuffError> {
    return validateProgram({ statements: block.statements, tail: block.tail }, ctx);
  }

  return { validateProgram, validateStatement };
}
