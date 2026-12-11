import type { CheckResult } from "../kinds.ts";
import type {
  BaseType,
  Expression,
  FnType,
  Statement,
  StructDeclaration,
} from "../ast.ts";
import type { Binding } from "../scopes.ts";
import { callableLookup, lookup } from "../scopes.ts";
import { fail } from "../kinds.ts";
import type { Visibility } from "./visibility.ts";
import {
  collectPrivate,
  validateExpression,
  validateStatement,
} from "./visibility.ts";

/** The program's struct table: every struct declaration, keyed by name. */
export type StructTable = Map<string, StructDeclaration>;

/**
 * A type alias's table entry: the target type it stands for and the type
 * parameter names its declaration lists — empty when it lists none. The
 * resolution pass reads both when it resolves a use.
 */
export interface AliasEntry {
  target: BaseType | FnType;
  typeParams: string[];
}

/** The program's alias table: every type alias declaration, keyed by name. */
export type AliasTable = Map<string, AliasEntry>;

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
 * or alias, and that every qualified name resolves where it stands — a
 * private namespace declaration is reachable only inside its namespace.
 * @param statements - the parsed statements
 * @returns both tables, or a check error
 */
export function prepareTypes(
  statements: Statement[]
): CheckResult<PreparedTypes> {
  const structs: StructTable = new Map();
  const aliases: AliasTable = new Map();
  // Every let and fn name the program declares, at any scope: the set
  // the is operator's member-exposure form admits as a target name.
  const declared = new Set<string>();
  // Every namespace path the program declares: a path is declared once
  // per program, like a struct name.
  const namespaces = new Set<string>();
  // The qualified names of the namespace declarations marked without
  // out — private to their namespace's body — mapped to the kind word
  // each defect names.
  const privateNames = new Map<string, string>();
  // The enclosing-namespace stack, threaded through the walks as a
  // parameter rather than held as module state: the collect walk
  // maintains it unread, the validate walk maintains and reads it, and
  // the stack both walks leave is this call's own — no later program's
  // walk reads what an earlier one left.
  const stack: string[] = [];
  const collected = walkStatements(
    statements,
    collectPass(structs, aliases, declared, namespaces, privateNames),
    stack
  );
  if (!collected.isOk) return collected;
  const visibility: Visibility = { private: privateNames };
  // The tables' membership, injected as predicates: the visibility
  // module reaches no table type — structs.ts imports it, so a type
  // edge back would close a cycle — and asks membership alone.
  const structHas = (name: string): boolean => structs.has(name);
  const aliasHas = (name: string): boolean => aliases.has(name);
  const validated = walkStatements(
    statements,
    {
      onStatement: (statement) =>
        validateStatement(
          statement,
          structHas,
          aliasHas,
          declared,
          visibility,
          stack
        ),
      onExpression: (expression) =>
        validateExpression(
          expression,
          structHas,
          aliasHas,
          declared,
          visibility,
          stack
        ),
    },
    stack
  );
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

/** What one traversal pass does with each node it visits: the first
 * callback failure stops the walk. Passes carry their tables by closure;
 * the walker decides order and coverage alone. */
interface TraversalPass {
  onStatement: (statement: Statement) => CheckResult<undefined>;
  onExpression: (expression: Expression) => CheckResult<undefined>;
}

// The shared traversal: every statement and expression of a program, in
// source order — a node's callback runs before its children are walked.
// Both switches are exhaustive with no default: a new Statement or
// Expression kind fails the build here, instead of silently escaping
// every pass. Match patterns are literals or the wildcard; they hold
// nothing to visit.
function walkStatements(
  statements: Statement[],
  pass: TraversalPass,
  stack: string[]
): CheckResult<undefined> {
  for (const statement of statements) {
    const visited = pass.onStatement(statement);
    if (!visited.isOk) return visited;
    const walked = walkStatement(statement, pass, stack);
    if (!walked.isOk) return walked;
  }
  return { isOk: true, value: undefined };
}

function walkStatement(
  statement: Statement,
  pass: TraversalPass,
  stack: string[]
): CheckResult<undefined> {
  if (statement.kind === "namespace") {
    // A namespace's declarations stand where the namespace stands: the
    // walk reaches them like the statements they sit among, so every
    // pass sees a namespaced struct, alias, and fn where it sees a bare
    // one — with the qualified names the parser stamped on them. The
    // namespace's path joins the enclosing-namespace stack for the
    // descent, so a validate-pass reference inside the body resolves
    // against it; the pop rides the finally block, leaving the stack as
    // the walk found it whether the descent fails, returns, or throws.
    stack.push(statement.name);
    try {
      return walkStatements(statement.declarations, pass, stack);
    } finally {
      stack.pop();
    }
  }
  if (statement.kind === "let") {
    // A declaration written without an initializer holds no expression
    // to walk: the pass has already seen the statement itself.
    return statement.init !== undefined
      ? walkExpression(statement.init, pass, stack)
      : { isOk: true, value: undefined };
  }
  if (statement.kind === "fn") {
    return walkExpression(statement.body, pass, stack);
  }
  if (statement.kind === "object") {
    // An object's declarations stand where the object stands, like the
    // statements of a fn body's list: the walk reaches each in turn, and
    // the enclosing-namespace stack — when a namespace encloses the
    // object — rides the descent for the visibility gate.
    return walkStatements(statement.declarations, pass, stack);
  }
  if (statement.kind === "expr") {
    return walkExpression(statement.expression, pass, stack);
  }
  if (statement.kind === "block") {
    return walkStatements(statement.statements, pass, stack);
  }
  if (statement.kind === "while") {
    const condition = walkExpression(statement.condition, pass, stack);
    if (!condition.isOk) return condition;
    return walkStatement(statement.body, pass, stack);
  }
  if (statement.kind === "struct" || statement.kind === "typeAlias") {
    // A declaration holds types, not statements or expressions; the pass
    // callback has already seen it.
    return { isOk: true, value: undefined };
  }
  const unvisited: never = statement;
  return unvisited;
}

function walkExpression(
  expression: Expression,
  pass: TraversalPass,
  stack: string[]
): CheckResult<undefined> {
  const visited = pass.onExpression(expression);
  if (!visited.isOk) return visited;
  switch (expression.kind) {
    case "number":
    case "boolean":
    case "character":
    case "string":
    case "identifier":
      return { isOk: true, value: undefined };
    case "namedView":
      // The resolved viewOf rides the declaration's own node, already
      // visited where the declaration stands; no source remains to walk.
      return { isOk: true, value: undefined };
    case "blockExpr":
      return walkStatements(expression.statements, pass, stack);
    case "borrow":
    case "deref":
    case "unary":
    case "is":
      return walkExpression(expression.operand, pass, stack);
    case "binary": {
      const left = walkExpression(expression.left, pass, stack);
      if (!left.isOk) return left;
      return walkExpression(expression.right, pass, stack);
    }
    case "assign": {
      const target = walkExpression(expression.target, pass, stack);
      if (!target.isOk) return target;
      return walkExpression(expression.value, pass, stack);
    }
    case "call": {
      const callee = walkExpression(expression.callee, pass, stack);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const walked = walkExpression(arg, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return walkExpression(expression.object, pass, stack);
    case "index": {
      const object = walkExpression(expression.object, pass, stack);
      if (!object.isOk) return object;
      return walkExpression(expression.index, pass, stack);
    }
    case "array": {
      for (const element of expression.elements) {
        const walked = walkExpression(element, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "structLiteral": {
      for (const field of expression.fields) {
        const walked = walkExpression(field.value, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = walkExpression(expression.condition, pass, stack);
      if (!condition.isOk) return condition;
      const then = walkExpression(expression.then, pass, stack);
      if (!then.isOk) return then;
      return walkExpression(expression.alternative, pass, stack);
    }
    case "match": {
      const scrutinee = walkExpression(expression.scrutinee, pass, stack);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const walked = walkExpression(clause.body, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
  }
  const unvisited: never = expression;
  return unvisited;
}

// The collect pass: every struct and type alias declaration joins its
// table, a name declared twice is a defect, every namespace path joins
// the namespace set, every let and fn name joins the declared set the
// member-exposure is form admits, and every namespace declaration marked
// without out joins the private names the validate pass gates.
function collectPass(
  table: StructTable,
  aliases: AliasTable,
  declared: Set<string>,
  namespaces: Set<string>,
  privateNames: Map<string, string>
): TraversalPass {
  return {
    onStatement: (statement) => {
      if (statement.kind === "namespace") {
        if (namespaces.has(statement.name)) {
          return fail(
            `The Tuff program declares the namespace '${statement.name}' twice`,
            "A namespace path is declared once per program; a second declaration would collide with the first",
            "Use a different name, or remove the second declaration"
          );
        }
        namespaces.add(statement.name);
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
        collectPrivate(statement, privateNames);
        return { isOk: true, value: undefined };
      }
      if (statement.kind === "typeAlias") {
        if (aliases.has(statement.name)) {
          return fail(
            `The Tuff program declares the type alias '${statement.name}' twice`,
            "A type alias name is declared once per program; a second declaration would collide with the first",
            "Use a different name, or remove the second declaration"
          );
        }
        aliases.set(statement.name, {
          target: statement.target,
          typeParams: statement.typeParams,
        });
        collectPrivate(statement, privateNames);
        return { isOk: true, value: undefined };
      }
      if (statement.kind === "let" || statement.kind === "fn") {
        // A declaration name at any scope joins the set: the
        // member-exposure form is legal for any target the struct table
        // and the aliases do not name. A duplicate within one scope stays
        // the checker's twice-declared defect, not this pass's. A fn a
        // namespace encloses — its stamped namespace path non-empty —
        // joins no set: the form names a declaration by the bare name a
        // let or fn is declared with. A namespaced fn marked without out
        // joins the private names; a let is never namespaced, so none is
        // private.
        const namespaced =
          statement.kind === "fn" && statement.namespacePath.length > 0;
        if (!namespaced) {
          declared.add(statement.name);
        }
        if (statement.kind === "fn") {
          collectPrivate(statement, privateNames);
        }
      }
      if (statement.kind === "object") {
        // An object name joins the value space, not the declared set:
        // the member-exposure is form and the record promise name fns,
        // and an object is neither. A namespaced object marked without
        // out joins the private names like every other namespaced
        // declaration — collectPrivate gates on the stamped path.
        collectPrivate(statement, privateNames);
      }
      return { isOk: true, value: undefined };
    },
    onExpression: () => ({ isOk: true, value: undefined }),
  };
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
  // The resolve pass reads no namespace: the stack rides the descent
  // unread, and an empty one serves.
  return walkStatements(statements, resolvePass(aliases), []);
}

// The resolve pass: every type position that names an alias becomes the
// type the alias stands for, mutated in place.
function resolvePass(aliases: AliasTable): TraversalPass {
  return {
    onStatement: (statement) => {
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
        return { isOk: true, value: undefined };
      }
      if (statement.kind === "fn") {
        for (const param of statement.params) {
          const resolved = resolveType(param.type, aliases, new Set());
          if (!resolved.isOk) return resolved;
          param.type = resolved.value;
        }
        if (statement.returnType !== undefined) {
          const returnType = resolveType(
            statement.returnType,
            aliases,
            new Set()
          );
          if (!returnType.isOk) return returnType;
          statement.returnType = returnType.value;
        }
        return { isOk: true, value: undefined };
      }
      if (statement.kind === "struct") {
        for (const field of statement.fields) {
          const resolved = resolveType(field.type, aliases, new Set());
          if (!resolved.isOk) return resolved;
          field.type = resolved.value;
        }
        return { isOk: true, value: undefined };
      }
      return { isOk: true, value: undefined };
    },
    onExpression: (expression) => {
      if (expression.kind === "is") {
        const resolved = resolveType(expression.type, aliases, new Set());
        if (!resolved.isOk) return resolved;
        expression.type = resolved.value;
      }
      if (expression.kind === "match") {
        // A struct case's target is a type position like any other:
        // an alias name resolves to the struct it stands for — or to
        // the form the alias stands for, which the checker then
        // guards — before the checker sees the case. The entries bind
        // names, which resolve no type.
        for (const clause of expression.cases) {
          const pattern = clause.pattern;
          if (pattern.kind !== "structCase") continue;
          const resolved = resolveType(pattern.type, aliases, new Set());
          if (!resolved.isOk) return resolved;
          pattern.type = resolved.value;
        }
      }
      return { isOk: true, value: undefined };
    },
  };
}

// Resolves one type position: an alias name becomes the type it stands
// for, followed through chains; a chain that returns to a name already
// followed is a cycle, and a defect. A function type's parameters and
// return resolve too, and so does a union's members; an array's element
// and a reference's pointee hold plain type names only, so those types
// resolve to themselves.
function resolveType(
  type: BaseType | FnType,
  aliases: AliasTable,
  visited: Set<string>
): CheckResult<BaseType | FnType> {
  if (typeof type === "string") return { isOk: true, value: type };
  if (type.kind === "structType") {
    const entry = aliases.get(type.name);
    if (entry === undefined) return { isOk: true, value: type };
    if (visited.has(type.name)) {
      return fail(
        `The Tuff program's type aliases form a cycle at '${type.name}'`,
        "A type alias stands for a concrete type; a chain of aliases that returns to a name already followed never resolves",
        "Break the cycle by pointing one of the aliases at a type that is not an alias"
      );
    }
    visited.add(type.name);
    const given = type.typeArgs ?? [];
    if (entry.typeParams.length === 0) {
      if (given.length > 0) {
        const givenWord = given.length === 1 ? "" : "s";
        return fail(
          `The Tuff program uses the type alias '${type.name}' with ${given.length} type argument${givenWord}, which declares no type parameters`,
          `'${type.name}' stands for a concrete type — it declares no type parameters — so a use supplies no type arguments`,
          `Use the bare '${type.name}' form, which names the concrete type the alias stands for`
        );
      }
      return resolveType(entry.target, aliases, visited);
    }
    if (given.length !== entry.typeParams.length) {
      const givenWord = given.length === 1 ? "" : "s";
      const expectedWord = entry.typeParams.length === 1 ? "" : "s";
      const supplied =
        given.length === 0
          ? "without type arguments"
          : `with ${given.length} type argument${givenWord}`;
      return fail(
        `The Tuff program uses the type alias '${type.name}' ${supplied}, which declares ${entry.typeParams.length} type parameter${expectedWord}`,
        `'${type.name}' declares ${entry.typeParams.length} type parameter${expectedWord} — ${entry.typeParams.join(", ")} — and a use of a generic alias supplies one type argument per declared parameter; with no argument the parameter would stand unresolved, and an unresolved parameter names no struct`,
        `Pass ${entry.typeParams.length} type argument${expectedWord}, one for each declared parameter`
      );
    }
    const target = entry.target;
    const substituted =
      typeof target !== "string" && target.kind !== "fnType"
        ? substituteAliasParams(target, entry.typeParams, given)
        : target;
    return resolveType(substituted, aliases, visited);
  }
  if (type.kind === "unionType") {
    // A union's members are type positions like any other: each
    // resolves through the aliases it names, and the union stands for
    // the resolved members. A member resolving to a function type is no
    // defect here — a union is not a function type, so the no-nesting
    // rule does not reach it.
    const members: BaseType[] = [];
    for (const member of type.members) {
      const resolved = resolveType(member, aliases, visited);
      if (!resolved.isOk) return resolved;
      members.push(resolved.value as BaseType);
    }
    return { isOk: true, value: { kind: "unionType", members } };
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

// The type-argument substitution for a generic alias's use: every
// type-parameter name the alias declares becomes its argument,
// recursively — a parameter standing as the target itself, or inside an
// instantiated struct's type arguments — so one alias declaration serves
// every instantiation. The substitution produces fresh nodes: the
// table's target is never mutated. Only struct type positions can carry a
// type-parameter name — an array element or a reference pointee rejects
// one at parse time — so every other shape passes through, and a
// function-type target can only declare parameters it never uses, since
// the validate pass walks a function type's parameters and return.
// generics.ts carries the same substitution for generic calls, which
// structs.ts cannot import — generics.ts imports structs.ts — so the two
// live side by side.
function substituteAliasParams(
  type: BaseType,
  params: string[],
  given: BaseType[]
): BaseType {
  if (typeof type === "string") return type;
  if (type.kind === "structType") {
    const index = params.indexOf(type.name);
    if (index !== -1) return given[index] ?? type;
    if (type.typeArgs !== undefined) {
      return {
        kind: "structType",
        name: type.name,
        typeArgs: type.typeArgs.map((arg) =>
          substituteAliasParams(arg, params, given)
        ),
      };
    }
  }
  if (type.kind === "unionType") {
    return {
      kind: "unionType",
      members: type.members.map((member) =>
        substituteAliasParams(member, params, given)
      ),
    };
  }
  return type;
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