import type { CheckResult } from "./kinds.ts";
import type {
  BaseType,
  Expression,
  FnType,
  Statement,
  StructDeclaration,
} from "./ast.ts";
import type { Binding } from "./scopes.ts";
import { callableLookup, lookup } from "./scopes.ts";
import { fail } from "./kinds.ts";

/** The program's struct table: every struct declaration, keyed by name. */
export type StructTable = Map<string, StructDeclaration>;

/** The program's alias table: every type alias declaration, keyed by name. */
export type AliasTable = Map<string, BaseType | FnType>;

/** What preparing a program's type declarations yields: both tables. */
export interface PreparedTypes {
  structs: StructTable;
  aliases: AliasTable;
}

/**
 * Prepares a program's type declarations: collects every struct and type
 * alias declaration — hoisted and program-wide, like function
 * declarations — then checks that every type name the program writes, in
 * a type position or as a literal's name, resolves to a declared struct
 * or alias.
 * @param statements - the parsed statements
 * @returns both tables, or a check error
 */
export function prepareTypes(
  statements: Statement[]
): CheckResult<PreparedTypes> {
  const structs: StructTable = new Map();
  const aliases: AliasTable = new Map();
  const collected = collectDecls(statements, structs, aliases);
  if (!collected.isOk) return collected;
  const validated = validateUses(statements, structs, aliases);
  if (!validated.isOk) return validated;
  return { isOk: true, value: { structs: structs, aliases: aliases } };
}

/**
 * Resolves the struct an expression's value is: a literal names its
 * struct, a variable carries the struct its binding records, a call
 * carries its callee's return struct, a dereference reaches the struct
 * through the variable the reference borrows, an if, a match, or an
 * array-literal index resolves when every branch, arm, or element is the
 * same struct, and a field read resolves through the field's declared
 * type when the struct table is supplied. Anything else — or a mismatch —
 * resolves to no struct.
 * @param expression - the expression to resolve
 * @param scopes - the scope stack, innermost last
 * @param structs - the struct table, needed to resolve a field read
 * @returns the struct's name, or undefined
 */
export function structOf(
  expression: Expression,
  scopes: Map<string, Binding>[],
  structs?: StructTable
): string | undefined {
  switch (expression.kind) {
    case "structLiteral":
      return expression.name;
    case "identifier":
      return lookup(expression.name, scopes)?.structName;
    case "call": {
      if (expression.callee.kind !== "identifier") return undefined;
      const returnType = callableLookup(scopes)(
        expression.callee.name
      )?.returnType;
      return returnType !== undefined &&
        typeof returnType !== "string" &&
        returnType.kind === "structType"
        ? returnType.name
        : undefined;
    }
    case "deref": {
      // The dereferenced reference records the variable it borrows; that
      // variable's struct is the pointee's struct.
      if (expression.operand.kind === "identifier") {
        const borrowed = lookup(expression.operand.name, scopes)?.type
          ?.borrowedFrom;
        if (borrowed !== undefined) {
          return lookup(borrowed, scopes)?.structName;
        }
      }
      return undefined;
    }
    case "member": {
      // A field read: the object's struct declares the field, and the
      // field's declared type names the struct the read is. Resolving
      // needs the table; without one the read resolves to no struct.
      if (structs === undefined) return undefined;
      const objectStruct = structOf(expression.object, scopes, structs);
      if (objectStruct === undefined) return undefined;
      const decl = structs.get(objectStruct);
      if (decl === undefined) return undefined;
      const field = decl.fields.find(
        (declared) => declared.name === expression.property
      );
      if (field === undefined) return undefined;
      return typeof field.type !== "string" &&
        field.type.kind === "structType"
        ? field.type.name
        : undefined;
    }
    case "if": {
      const then = structOf(expression.then, scopes, structs);
      const alternative = structOf(expression.alternative, scopes, structs);
      return then !== undefined && then === alternative ? then : undefined;
    }
    case "match":
      return oneStructOf(
        expression.cases.map((clause) => clause.body),
        scopes,
        structs
      );
    case "index": {
      if (expression.object.kind !== "array") return undefined;
      return oneStructOf(expression.object.elements, scopes, structs);
    }
    default:
      return undefined;
  }
}

// The one struct every expression in the list is, or undefined when any
// expression resolves to no struct or the structs differ.
function oneStructOf(
  expressions: Expression[],
  scopes: Map<string, Binding>[],
  structs?: StructTable
): string | undefined {
  let resolved: string | undefined;
  for (const expression of expressions) {
    const name = structOf(expression, scopes, structs);
    if (name === undefined) return undefined;
    if (resolved === undefined) resolved = name;
    else if (resolved !== name) return undefined;
  }
  return resolved;
}

// Collects every struct and type alias declaration in a statement list
// into the tables, recursing through every position a declaration can
// hide: nested statement lists and expression operands.
function collectDecls(
  statements: Statement[],
  table: StructTable,
  aliases: AliasTable
): CheckResult<undefined> {
  for (const statement of statements) {
    const collected = collectFromStatement(statement, table, aliases);
    if (!collected.isOk) return collected;
  }
  return { isOk: true, value: undefined };
}

function collectFromStatement(
  statement: Statement,
  table: StructTable,
  aliases: AliasTable
): CheckResult<undefined> {
  if (statement.kind === "typeAlias") {
    if (aliases.has(statement.name)) {
      return fail(
        `The Tuff program declares the type alias '${statement.name}' twice`,
        "A type alias name is declared once per program; a second declaration would collide with the first",
        "Use a different name, or remove the second declaration"
      );
    }
    aliases.set(statement.name, statement.target);
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "struct") {
    if (table.has(statement.name)) {
      return fail(
        `The Tuff program declares the struct '${statement.name}' twice`,
        "A struct name is declared once per program; a second declaration would collide with the first",
        "Use a different name, or remove the second declaration"
      );
    }
    const seen = new Set<string>();
    for (const field of statement.fields) {
      if (seen.has(field.name)) {
        return fail(
          `The Tuff program declares the field '${field.name}' of struct '${statement.name}' twice`,
          "A struct declares each field name once; a second declaration would collide with the first",
          "Use a different field name, or remove the second declaration"
        );
      }
      seen.add(field.name);
    }
    table.set(statement.name, statement);
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "let") {
    return collectFromExpr(statement.init, table, aliases);
  }
  if (statement.kind === "fn") {
    return collectFromExpr(statement.body, table, aliases);
  }
  if (statement.kind === "expr") {
    return collectFromExpr(statement.expression, table, aliases);
  }
  if (statement.kind === "block") {
    return collectDecls(statement.statements, table, aliases);
  }
  if (statement.kind === "while") {
    const condition = collectFromExpr(statement.condition, table, aliases);
    if (!condition.isOk) return condition;
    return collectFromStatement(statement.body, table, aliases);
  }
  return { isOk: true, value: undefined };
}

function collectFromExpr(
  expression: Expression,
  table: StructTable,
  aliases: AliasTable
): CheckResult<undefined> {
  switch (expression.kind) {
    case "blockExpr":
      return collectDecls(expression.statements, table, aliases);
    case "borrow":
    case "deref":
    case "unary":
    case "is":
      return collectFromExpr(expression.operand, table, aliases);
    case "binary": {
      const left = collectFromExpr(expression.left, table, aliases);
      if (!left.isOk) return left;
      return collectFromExpr(expression.right, table, aliases);
    }
    case "assign": {
      const target = collectFromExpr(expression.target, table, aliases);
      if (!target.isOk) return target;
      return collectFromExpr(expression.value, table, aliases);
    }
    case "call": {
      const callee = collectFromExpr(expression.callee, table, aliases);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const checked = collectFromExpr(arg, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return collectFromExpr(expression.object, table, aliases);
    case "index": {
      const object = collectFromExpr(expression.object, table, aliases);
      if (!object.isOk) return object;
      return collectFromExpr(expression.index, table, aliases);
    }
    case "array": {
      for (const element of expression.elements) {
        const checked = collectFromExpr(element, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = collectFromExpr(expression.condition, table, aliases);
      if (!condition.isOk) return condition;
      const then = collectFromExpr(expression.then, table, aliases);
      if (!then.isOk) return then;
      return collectFromExpr(expression.alternative, table, aliases);
    }
    case "match": {
      const scrutinee = collectFromExpr(expression.scrutinee, table, aliases);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const checked = collectFromExpr(clause.body, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "structLiteral": {
      for (const field of expression.fields) {
        const checked = collectFromExpr(field.value, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    default:
      return { isOk: true, value: undefined };
  }
}

// Checks every type name a program writes resolves: the field types of a
// struct declaration and the target of a type alias, the annotations and
// signatures that name a type, an is operand's type, and a struct
// literal's name. A name resolves as a declared struct or alias.
function validateUses(
  statements: Statement[],
  table: StructTable,
  aliases: AliasTable
): CheckResult<undefined> {
  for (const statement of statements) {
    const checked = validateFromStatement(statement, table, aliases);
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

function validateFromStatement(
  statement: Statement,
  table: StructTable,
  aliases: AliasTable
): CheckResult<undefined> {
  if (statement.kind === "typeAlias") {
    return validateType(statement.target, table, aliases);
  }
  if (statement.kind === "struct") {
    for (const field of statement.fields) {
      const checked = validateType(field.type, table, aliases);
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "let") {
    if (statement.type !== undefined) {
      const annotation = validateType(statement.type, table, aliases);
      if (!annotation.isOk) return annotation;
    }
    return validateFromExpr(statement.init, table, aliases);
  }
  if (statement.kind === "fn") {
    for (const param of statement.params) {
      const checked = validateType(param.type, table, aliases);
      if (!checked.isOk) return checked;
    }
    if (statement.returnType !== undefined) {
      const returnType = validateType(statement.returnType, table, aliases);
      if (!returnType.isOk) return returnType;
    }
    return validateFromExpr(statement.body, table, aliases);
  }
  if (statement.kind === "expr") {
    return validateFromExpr(statement.expression, table, aliases);
  }
  if (statement.kind === "block") {
    return validateUses(statement.statements, table, aliases);
  }
  if (statement.kind === "while") {
    const condition = validateFromExpr(statement.condition, table, aliases);
    if (!condition.isOk) return condition;
    return validateFromStatement(statement.body, table, aliases);
  }
  return { isOk: true, value: undefined };
}

function validateFromExpr(
  expression: Expression,
  table: StructTable,
  aliases: AliasTable
): CheckResult<undefined> {
  switch (expression.kind) {
    case "blockExpr":
      return validateUses(expression.statements, table, aliases);
    case "borrow":
    case "deref":
    case "unary":
      return validateFromExpr(expression.operand, table, aliases);
    case "is": {
      const operand = validateFromExpr(expression.operand, table, aliases);
      if (!operand.isOk) return operand;
      return validateType(expression.type, table, aliases);
    }
    case "binary": {
      const left = validateFromExpr(expression.left, table, aliases);
      if (!left.isOk) return left;
      return validateFromExpr(expression.right, table, aliases);
    }
    case "assign": {
      const target = validateFromExpr(expression.target, table, aliases);
      if (!target.isOk) return target;
      return validateFromExpr(expression.value, table, aliases);
    }
    case "call": {
      const callee = validateFromExpr(expression.callee, table, aliases);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const checked = validateFromExpr(arg, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return validateFromExpr(expression.object, table, aliases);
    case "index": {
      const object = validateFromExpr(expression.object, table, aliases);
      if (!object.isOk) return object;
      return validateFromExpr(expression.index, table, aliases);
    }
    case "array": {
      for (const element of expression.elements) {
        const checked = validateFromExpr(element, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = validateFromExpr(expression.condition, table, aliases);
      if (!condition.isOk) return condition;
      const then = validateFromExpr(expression.then, table, aliases);
      if (!then.isOk) return then;
      return validateFromExpr(expression.alternative, table, aliases);
    }
    case "match": {
      const scrutinee = validateFromExpr(expression.scrutinee, table, aliases);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const checked = validateFromExpr(clause.body, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "structLiteral": {
      if (!table.has(expression.name)) {
        return fail(
          `The Tuff program constructs the unknown struct '${expression.name}'`,
          "A struct literal's name must name a struct declared in the program; this one names none",
          "Declare the struct, or construct a value of a declared type"
        );
      }
      for (const field of expression.fields) {
        const checked = validateFromExpr(field.value, table, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    default:
      return { isOk: true, value: undefined };
  }
}

// Checks that every name in a type position resolves: a struct type's
// name — which may stand for a declared alias — and, inside a function
// type, its parameters' and return's types. Plain type names, array
// types, and reference types name nothing the tables decide.
function validateType(
  type: BaseType | FnType,
  table: StructTable,
  aliases: AliasTable
): CheckResult<undefined> {
  if (typeof type === "string") return { isOk: true, value: undefined };
  if (type.kind === "structType") {
    if (!table.has(type.name) && !aliases.has(type.name)) {
      return fail(
        `The Tuff program refers to the unknown struct '${type.name}'`,
        "A struct name in a type must name a struct declared in the program; this one names none",
        "Declare the struct, or use a type that resolves"
      );
    }
    return { isOk: true, value: undefined };
  }
  if (type.kind === "fnType") {
    for (const param of type.params) {
      const checked = validateType(param, table, aliases);
      if (!checked.isOk) return checked;
    }
    return validateType(type.returnType, table, aliases);
  }
  return { isOk: true, value: undefined };
}

/**
 * Resolves every type alias use in a program's statements, in place: each
 * alias name written in a type position — an annotation, a signature, a
 * struct field, an is operand's type, or an alias target — becomes the
 * type it stands for, followed through chains. Runs after prepareTypes
 * and before checking, so every later stage sees concrete types.
 * @param statements - the parsed statements, mutated in place
 * @param aliases - the alias table from prepareTypes
 * @returns undefined, or a check error
 */
export function resolveTypeAliases(
  statements: Statement[],
  aliases: AliasTable
): CheckResult<undefined> {
  return resolveStatements(statements, aliases);
}

// Resolves one statement list, in order.
function resolveStatements(
  statements: Statement[],
  aliases: AliasTable
): CheckResult<undefined> {
  for (const statement of statements) {
    const resolved = resolveStatement(statement, aliases);
    if (!resolved.isOk) return resolved;
  }
  return { isOk: true, value: undefined };
}

// Resolves one statement's type positions, then walks wherever statements
// can hide: an expression's block expressions, a fn or let initializer, a
// while body.
function resolveStatement(
  statement: Statement,
  aliases: AliasTable
): CheckResult<undefined> {
  if (statement.kind === "typeAlias") {
    const target = resolveType(statement.target, aliases, new Set());
    if (!target.isOk) return target;
    statement.target = target.value;
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "let") {
    if (statement.type !== undefined) {
      const annotation = resolveType(statement.type, aliases, new Set());
      if (!annotation.isOk) return annotation;
      statement.type = annotation.value;
    }
    return resolveExpression(statement.init, aliases);
  }
  if (statement.kind === "fn") {
    for (const param of statement.params) {
      const resolved = resolveType(param.type, aliases, new Set());
      if (!resolved.isOk) return resolved;
      param.type = resolved.value;
    }
    if (statement.returnType !== undefined) {
      const returnType = resolveType(statement.returnType, aliases, new Set());
      if (!returnType.isOk) return returnType;
      statement.returnType = returnType.value;
    }
    return resolveExpression(statement.body, aliases);
  }
  if (statement.kind === "struct") {
    for (const field of statement.fields) {
      const resolved = resolveType(field.type, aliases, new Set());
      if (!resolved.isOk) return resolved;
      field.type = resolved.value;
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "expr") {
    return resolveExpression(statement.expression, aliases);
  }
  if (statement.kind === "block") {
    return resolveStatements(statement.statements, aliases);
  }
  if (statement.kind === "while") {
    const condition = resolveExpression(statement.condition, aliases);
    if (!condition.isOk) return condition;
    return resolveStatement(statement.body, aliases);
  }
  return { isOk: true, value: undefined };
}

// Resolves an expression's type positions — an is operand's type — and
// walks every child, reaching the block expressions statements hide in.
function resolveExpression(
  expression: Expression,
  aliases: AliasTable
): CheckResult<undefined> {
  switch (expression.kind) {
    case "blockExpr":
      return resolveStatements(expression.statements, aliases);
    case "is": {
      const resolved = resolveType(expression.type, aliases, new Set());
      if (!resolved.isOk) return resolved;
      expression.type = resolved.value;
      return resolveExpression(expression.operand, aliases);
    }
    case "borrow":
    case "deref":
    case "unary":
      return resolveExpression(expression.operand, aliases);
    case "binary": {
      const left = resolveExpression(expression.left, aliases);
      if (!left.isOk) return left;
      return resolveExpression(expression.right, aliases);
    }
    case "assign": {
      const target = resolveExpression(expression.target, aliases);
      if (!target.isOk) return target;
      return resolveExpression(expression.value, aliases);
    }
    case "call": {
      const callee = resolveExpression(expression.callee, aliases);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const checked = resolveExpression(arg, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return resolveExpression(expression.object, aliases);
    case "index": {
      const object = resolveExpression(expression.object, aliases);
      if (!object.isOk) return object;
      return resolveExpression(expression.index, aliases);
    }
    case "array": {
      for (const element of expression.elements) {
        const checked = resolveExpression(element, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = resolveExpression(expression.condition, aliases);
      if (!condition.isOk) return condition;
      const then = resolveExpression(expression.then, aliases);
      if (!then.isOk) return then;
      return resolveExpression(expression.alternative, aliases);
    }
    case "match": {
      const scrutinee = resolveExpression(expression.scrutinee, aliases);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const checked = resolveExpression(clause.body, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "structLiteral": {
      for (const field of expression.fields) {
        const checked = resolveExpression(field.value, aliases);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    default:
      return { isOk: true, value: undefined };
  }
}

// Resolves one type position: an alias name becomes the type it stands
// for, followed through chains; a chain that returns to a name already
// followed is a cycle, and a defect. A function type's parameters and
// return resolve too; an array's element and a reference's pointee hold
// plain type names only, so those types resolve to themselves.
function resolveType(
  type: BaseType | FnType,
  aliases: AliasTable,
  visited: Set<string>
): CheckResult<BaseType | FnType> {
  if (typeof type === "string") return { isOk: true, value: type };
  if (type.kind === "structType") {
    const target = aliases.get(type.name);
    if (target === undefined) return { isOk: true, value: type };
    if (visited.has(type.name)) {
      return fail(
        `The Tuff program's type aliases form a cycle at '${type.name}'`,
        "A type alias stands for a concrete type; a chain of aliases that returns to a name already followed never resolves",
        "Break the cycle by pointing one of the aliases at a type that is not an alias"
      );
    }
    visited.add(type.name);
    return resolveType(target, aliases, visited);
  }
  if (type.kind === "fnType") {
    const params: BaseType[] = [];
    for (const param of type.params) {
      const resolved = resolveType(param, aliases, visited);
      if (!resolved.isOk) return resolved;
      // Function types do not nest: a parameter or return that resolves
      // to a function type is a defect.
      if (
        typeof resolved.value !== "string" &&
        resolved.value.kind === "fnType"
      ) {
        return fnNestingFail(param);
      }
      params.push(resolved.value);
    }
    const returnType = resolveType(type.returnType, aliases, visited);
    if (!returnType.isOk) return returnType;
    if (
      typeof returnType.value !== "string" &&
      returnType.value.kind === "fnType"
    ) {
      return fnNestingFail(type.returnType);
    }
    return {
      isOk: true,
      value: {
        kind: "fnType",
        params: params,
        returnType: returnType.value,
      },
    };
  }
  return { isOk: true, value: type };
}

// The defect of an alias standing for a function type where function
// types do not nest: a function type's parameters and its return.
function fnNestingFail(position: BaseType): CheckResult<never> {
  return fail(
    typeof position !== "string" && position.kind === "structType"
      ? `The Tuff program's type alias '${position.name}' expands to a function type inside a function type`
      : "The Tuff program places a function type inside a function type",
    "Function types do not nest: a function type's parameters and its return are plain types",
    "Use the alias where a function type is accepted, or point it at a plain type"
  );
}