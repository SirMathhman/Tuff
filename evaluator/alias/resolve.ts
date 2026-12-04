import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { TypeAnnotation } from "../ast/annotation.ts";
import type { Body, Expr, FunctionDeclaration, LetStatement, Statement } from "../ast/ast.ts";
import { isVariantValue, type FunctionParam } from "../ast/atoms.ts";
import { childExprs } from "../ast/walk.ts";
import { aliasConflict, arrayAliasAsElement } from "./errors.ts";

/**
 * The names bound in each enclosing block, outermost first. An alias maps to the type it stands for; any other name binding maps to
 * undefined, which hides an alias of the same name in outer blocks.
 */
type Scopes = Map<string, TypeAnnotation | undefined>[];

/** Something with an optional type annotation, which an alias use may sit in. */
interface Annotated {
  /** The type written after a colon, if any. */
  annotation?: TypeAnnotation;
}

/**
 * Visits each item in order, stopping at the first failure.
 * @param items The items to visit.
 * @param visit Resolves one item.
 * @returns Ok if every item resolves, or the first Err.
 */
function each<T>(items: T[], visit: (item: T) => Result<null, TuffError>): Result<null, TuffError> {
  for (const item of items) {
    const done = visit(item);
    if (!done.ok) return done;
  }
  return { ok: true, value: null };
}

/**
 * Finds the alias a name stands for in the innermost block that declares it.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The type the alias stands for, or undefined if the innermost block that binds the name does not bind an alias.
 */
function lookupAlias(scopes: Scopes, name: string): TypeAnnotation | undefined {
  for (const scope of [...scopes].reverse()) {
    if (scope.has(name)) return scope.get(name);
  }
  return undefined;
}

/**
 * Replaces a type annotation that names an alias with the type the alias stands for, keeping where the annotation was written.
 * An array alias gives its length, and a reference written at the use is kept.
 * @param annotation The annotation written at the use.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok with the annotation to use, or Err if an array alias is the element type of an array.
 */
function resolvedType(annotation: TypeAnnotation, scopes: Scopes): Result<TypeAnnotation, TuffError> {
  const target = lookupAlias(scopes, annotation.name);
  if (target === undefined) return { ok: true, value: annotation };

  if (annotation.length !== undefined && target.length !== undefined) {
    return arrayAliasAsElement(annotation.name, annotation.position);
  }
  const length = annotation.length ?? target.length;
  return { ok: true, value: { ...annotation, name: target.name, length, reference: annotation.reference } };
}

/**
 * Replaces the annotation of a declaration or parameter, if it names an alias.
 * @param holder The declaration or parameter, which may have no annotation.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok if the annotation is resolved or absent, or Err describing the failure.
 */
function resolveAnnotation(holder: Annotated, scopes: Scopes): Result<null, TuffError> {
  if (holder.annotation === undefined) return { ok: true, value: null };
  const type = resolvedType(holder.annotation, scopes);
  if (!type.ok) return type;
  holder.annotation = type.value;
  return { ok: true, value: null };
}

/**
 * Replaces a name that an alias stands for with the name of the type it stands for.
 * @param name The name written, which may be an alias.
 * @param scopes The enclosing blocks, outermost first.
 * @returns The type's name, or the name itself if it is not an alias.
 */
function aliasedName(name: string, scopes: Scopes): string {
  return lookupAlias(scopes, name)?.name ?? name;
}

/**
 * Resolves the type names an expression holds itself, not those inside its children: a struct literal's name, an enum variant's
 * enum name, and the type after is.
 * @param expr The expression.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok if the names are resolved, or Err describing the failure.
 */
function resolveOwnNames(expr: Expr, scopes: Scopes): Result<null, TuffError> {
  switch (expr.kind) {
    case "structLiteral":
      expr.name = aliasedName(expr.name, scopes);
      return { ok: true, value: null };
    case "variant":
      expr.enumName = aliasedName(expr.enumName, scopes);
      return { ok: true, value: null };

    case "is": {
      const type = resolvedType(expr.target, scopes);
      if (!type.ok) return type;
      expr.target = type.value;
      return { ok: true, value: null };
    }
    case "match":
      for (const matchCase of expr.cases) {
        if (matchCase.pattern !== "_" && isVariantValue(matchCase.pattern)) {
          matchCase.pattern.enum = aliasedName(matchCase.pattern.enum, scopes);
        }
      }
      return { ok: true, value: null };
    default:
      return { ok: true, value: null };
  }
}

/**
 * Resolves every alias use inside an expression, including those in its nested expressions and blocks.
 * @param expr The expression.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok if every use is resolved, or Err describing the failure.
 */
function resolveExpr(expr: Expr, scopes: Scopes): Result<null, TuffError> {
  const own = resolveOwnNames(expr, scopes);
  if (!own.ok) return own;
  if (expr.kind === "block") return resolveBlock(expr.body.statements, expr.body.result, scopes);
  if (expr.kind === "fn") return resolveFunction(expr, scopes);
  return each(childExprs(expr), (child) => resolveExpr(child, scopes));
}

/**
 * Reports the name a statement binds in its block, if it binds one.
 * @param statement The statement.
 * @returns The bound name, or undefined for a statement that binds none.
 */
function boundName(statement: Statement): string | undefined {
  switch (statement.kind) {
    case "let":
    case "struct":
    case "enum":
    case "fn":
    case "typeAlias":
      return statement.name;
    default:
      return undefined;
  }
}

/**
 * Reports a name declared twice in one block where one of the declarations is a type alias.
 * @param statements The statements of the block, in source order.
 * @returns Ok if no alias shares its name, or Err at the second declaration.
 */
function checkAliasNames(statements: Statement[]): Result<null, TuffError> {
  const seen = new Map<string, Statement>();

  for (const statement of statements) {
    const name = boundName(statement);
    if (name === undefined) continue;
    const first = seen.get(name);

    if (first !== undefined && (first.kind === "typeAlias" || statement.kind === "typeAlias")) {
      return aliasConflict(name, statement.position);
    }
    seen.set(name, statement);
  }
  return { ok: true, value: null };
}

/**
 * Records each alias of a block in the block's scope, in source order, so an alias may name a type declared before it.
 * @param statements The statements of the block.
 * @param scope The block's scope, which receives the aliases.
 * @param scopes The enclosing blocks and the block itself, outermost first.
 * @returns Ok if every alias target resolves, or Err describing the failure.
 */
function declareAliases(statements: Statement[], scope: Map<string, TypeAnnotation | undefined>, scopes: Scopes): Result<null, TuffError> {
  for (const statement of statements) {
    if (statement.kind !== "typeAlias") continue;
    const target = resolvedType(statement.target, scopes);
    if (!target.ok) return target;
    statement.target = target.value;
    scope.set(statement.name, target.value);
  }
  return { ok: true, value: null };
}

/**
 * Resolves a let statement's annotation and value.
 * @param statement The let statement.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok if resolved, or Err describing the failure.
 */
function resolveLet(statement: LetStatement, scopes: Scopes): Result<null, TuffError> {
  const annotated = resolveAnnotation(statement, scopes);
  if (!annotated.ok) return annotated;
  if (statement.value.kind === "ref") return { ok: true, value: null };
  return resolveExpr(statement.value, scopes);
}

/**
 * Resolves a function's parameter types, return type and body.
 * @param statement The function declaration.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok if resolved, or Err describing the failure.
 */
function resolveFunction(statement: FunctionDeclaration, scopes: Scopes): Result<null, TuffError> {
  const params = each<FunctionParam>(statement.params, (param) => resolveAnnotation(param, scopes));
  if (!params.ok) return params;

  if (statement.returnType !== undefined) {
    const returned = resolvedType(statement.returnType, scopes);
    if (!returned.ok) return returned;
    statement.returnType = returned.value;
  }
  return resolveExpr(statement.body, scopes);
}

/**
 * Resolves one statement, and any block it holds, in the scopes around it.
 * @param statement The statement.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok if resolved, or Err describing the failure.
 */
function resolveStatement(statement: Statement, scopes: Scopes): Result<null, TuffError> {
  switch (statement.kind) {
    case "let":
      return resolveLet(statement, scopes);
    case "assign":
    case "assignThrough":
      return resolveExpr(statement.value, scopes);
    case "assignPlace":
      return each<Expr>([statement.target, statement.value], (expr) => resolveExpr(expr, scopes));
    case "struct":
      return each(statement.fields, (field) => resolveAnnotation(field, scopes));
    case "fn":
      return resolveFunction(statement, scopes);
    case "block":
      return resolveBlock(statement.statements, undefined, scopes);

    case "if": {
      const condition = resolveExpr(statement.condition, scopes);
      if (!condition.ok) return condition;
      const then = resolveStatement(statement.then, scopes);
      if (!then.ok) return then;
      return resolveStatement(statement.otherwise, scopes);
    }

    case "while": {
      const condition = resolveExpr(statement.condition, scopes);
      if (!condition.ok) return condition;
      return resolveStatement(statement.body, scopes);
    }
    case "enum":
    case "typeAlias":
      return { ok: true, value: null };
  }
}

/**
 * Resolves a block: its aliases are declared first, so each use may come before its alias, then its statements and final expression.
 * @param statements The statements of the block, in source order.
 * @param result The block's final expression, if it has one.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok if every alias use is resolved, or Err describing the failure.
 */
function resolveBlock(statements: Statement[], result: Expr | undefined, scopes: Scopes): Result<null, TuffError> {
  const scope = new Map<string, TypeAnnotation | undefined>();
  const inner: Scopes = [...scopes, scope];
  const checked = checkAliasNames(statements);
  if (!checked.ok) return checked;

  for (const statement of statements) {
    const name = boundName(statement);
    if (name !== undefined && statement.kind !== "typeAlias") scope.set(name, undefined);
  }
  const declared = declareAliases(statements, scope, inner);
  if (!declared.ok) return declared;
  const resolved = each(statements, (statement) => resolveStatement(statement, inner));
  if (!resolved.ok || result === undefined) return resolved;
  return resolveExpr(result, inner);
}

/**
 * Replaces every use of a type alias in a program or module with the type the alias stands for, in place. Each alias is visible in the
 * block that declares it and the blocks inside that one, and a name declared twice in one block is an error if either is an alias.
 * Alias declarations stay in the body and do nothing when run.
 * @param body The parsed body of a program or module.
 * @returns Ok if every alias use resolves, or Err describing the first failure.
 */
export function resolveAliases(body: Body): Result<null, TuffError> {
  return resolveBlock(body.statements, body.result, []);
}
