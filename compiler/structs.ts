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

/**
 * Prepares a program's struct table: collects every struct declaration in
 * the program — hoisted and program-wide, like function declarations —
 * then checks that every struct name the program writes, in a type
 * position or as a literal's name, resolves to a declared struct.
 * @param statements - the parsed statements
 * @returns the struct table, or a check error
 */
export function prepareStructs(
  statements: Statement[]
): CheckResult<StructTable> {
  const table: StructTable = new Map();
  const collected = collectDecls(statements, table);
  if (!collected.isOk) return collected;
  const validated = validateUses(statements, table);
  if (!validated.isOk) return validated;
  return { isOk: true, value: table };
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

// Collects every struct declaration in a statement list into the table,
// recursing through every position a declaration can hide: nested
// statement lists and expression operands.
function collectDecls(
  statements: Statement[],
  table: StructTable
): CheckResult<undefined> {
  for (const statement of statements) {
    const collected = collectFromStatement(statement, table);
    if (!collected.isOk) return collected;
  }
  return { isOk: true, value: undefined };
}

function collectFromStatement(
  statement: Statement,
  table: StructTable
): CheckResult<undefined> {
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
    return collectFromExpr(statement.init, table);
  }
  if (statement.kind === "fn") {
    return collectFromExpr(statement.body, table);
  }
  if (statement.kind === "expr") {
    return collectFromExpr(statement.expression, table);
  }
  if (statement.kind === "block") {
    return collectDecls(statement.statements, table);
  }
  if (statement.kind === "while") {
    const condition = collectFromExpr(statement.condition, table);
    if (!condition.isOk) return condition;
    return collectFromStatement(statement.body, table);
  }
  return { isOk: true, value: undefined };
}

function collectFromExpr(
  expression: Expression,
  table: StructTable
): CheckResult<undefined> {
  switch (expression.kind) {
    case "blockExpr":
      return collectDecls(expression.statements, table);
    case "borrow":
    case "deref":
    case "unary":
    case "is":
      return collectFromExpr(expression.operand, table);
    case "binary": {
      const left = collectFromExpr(expression.left, table);
      if (!left.isOk) return left;
      return collectFromExpr(expression.right, table);
    }
    case "assign": {
      const target = collectFromExpr(expression.target, table);
      if (!target.isOk) return target;
      return collectFromExpr(expression.value, table);
    }
    case "call": {
      const callee = collectFromExpr(expression.callee, table);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const checked = collectFromExpr(arg, table);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return collectFromExpr(expression.object, table);
    case "index": {
      const object = collectFromExpr(expression.object, table);
      if (!object.isOk) return object;
      return collectFromExpr(expression.index, table);
    }
    case "array": {
      for (const element of expression.elements) {
        const checked = collectFromExpr(element, table);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = collectFromExpr(expression.condition, table);
      if (!condition.isOk) return condition;
      const then = collectFromExpr(expression.then, table);
      if (!then.isOk) return then;
      return collectFromExpr(expression.alternative, table);
    }
    case "match": {
      const scrutinee = collectFromExpr(expression.scrutinee, table);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const checked = collectFromExpr(clause.body, table);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "structLiteral": {
      for (const field of expression.fields) {
        const checked = collectFromExpr(field.value, table);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    default:
      return { isOk: true, value: undefined };
  }
}

// Checks every struct name a program writes resolves: the field types of
// a struct declaration, the annotations and signatures that name a type,
// an is operand's type, and a struct literal's name.
function validateUses(
  statements: Statement[],
  table: StructTable
): CheckResult<undefined> {
  for (const statement of statements) {
    const checked = validateFromStatement(statement, table);
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

function validateFromStatement(
  statement: Statement,
  table: StructTable
): CheckResult<undefined> {
  if (statement.kind === "struct") {
    for (const field of statement.fields) {
      const checked = validateType(field.type, table);
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "let") {
    if (statement.type !== undefined) {
      const annotation = validateType(statement.type, table);
      if (!annotation.isOk) return annotation;
    }
    return validateFromExpr(statement.init, table);
  }
  if (statement.kind === "fn") {
    for (const param of statement.params) {
      const checked = validateType(param.type, table);
      if (!checked.isOk) return checked;
    }
    if (statement.returnType !== undefined) {
      const returnType = validateType(statement.returnType, table);
      if (!returnType.isOk) return returnType;
    }
    return validateFromExpr(statement.body, table);
  }
  if (statement.kind === "expr") {
    return validateFromExpr(statement.expression, table);
  }
  if (statement.kind === "block") {
    return validateUses(statement.statements, table);
  }
  if (statement.kind === "while") {
    const condition = validateFromExpr(statement.condition, table);
    if (!condition.isOk) return condition;
    return validateFromStatement(statement.body, table);
  }
  return { isOk: true, value: undefined };
}

function validateFromExpr(
  expression: Expression,
  table: StructTable
): CheckResult<undefined> {
  switch (expression.kind) {
    case "blockExpr":
      return validateUses(expression.statements, table);
    case "borrow":
    case "deref":
    case "unary":
      return validateFromExpr(expression.operand, table);
    case "is": {
      const operand = validateFromExpr(expression.operand, table);
      if (!operand.isOk) return operand;
      return validateType(expression.type, table);
    }
    case "binary": {
      const left = validateFromExpr(expression.left, table);
      if (!left.isOk) return left;
      return validateFromExpr(expression.right, table);
    }
    case "assign": {
      const target = validateFromExpr(expression.target, table);
      if (!target.isOk) return target;
      return validateFromExpr(expression.value, table);
    }
    case "call": {
      const callee = validateFromExpr(expression.callee, table);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const checked = validateFromExpr(arg, table);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return validateFromExpr(expression.object, table);
    case "index": {
      const object = validateFromExpr(expression.object, table);
      if (!object.isOk) return object;
      return validateFromExpr(expression.index, table);
    }
    case "array": {
      for (const element of expression.elements) {
        const checked = validateFromExpr(element, table);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = validateFromExpr(expression.condition, table);
      if (!condition.isOk) return condition;
      const then = validateFromExpr(expression.then, table);
      if (!then.isOk) return then;
      return validateFromExpr(expression.alternative, table);
    }
    case "match": {
      const scrutinee = validateFromExpr(expression.scrutinee, table);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const checked = validateFromExpr(clause.body, table);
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
        const checked = validateFromExpr(field.value, table);
        if (!checked.isOk) return checked;
      }
      return { isOk: true, value: undefined };
    }
    default:
      return { isOk: true, value: undefined };
  }
}

// Checks that every struct name in a type position resolves: a struct
// type's name, and — inside a function type — its parameters' and return's
// types. Plain type names, array types, and reference types name nothing
// a struct table decides.
function validateType(
  type: BaseType | FnType,
  table: StructTable
): CheckResult<undefined> {
  if (typeof type === "string") return { isOk: true, value: undefined };
  if (type.kind === "structType") {
    if (!table.has(type.name)) {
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
      const checked = validateType(param, table);
      if (!checked.isOk) return checked;
    }
    return validateType(type.returnType, table);
  }
  return { isOk: true, value: undefined };
}