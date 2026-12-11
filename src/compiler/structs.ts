import type { CheckResult } from "./kinds.ts";
import type {
  BaseType,
  Expression,
  FnType,
  FunctionDeclaration,
  ObjectDeclaration,
  Statement,
  StructDeclaration,
  TypeAliasDeclaration,
} from "./ast.ts";
import type { Binding } from "./scopes.ts";
import { callableLookup, lookup } from "./scopes.ts";
import { fail } from "./kinds.ts";
import { isQualified, qualifierOf } from "./namespace.ts";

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

// The stack of enclosing namespaces the walk maintains — the path of the
// namespace surrounding the node being visited, with the innermost last.
// The namespace case pushes and pops it as the walk descends into and
// leaves a namespace body; validatePass reads it to decide whether a
// qualified name's declaring namespace encloses the reference. Checking
// is a single synchronous pass, so the stack is written and read between
// programs without overlap; the pop rides a finally block, so even a
// throw escaping a descent — a deeply nested program overflowing the
// stack — leaves the stack empty, and no stale entry survives for a
// later program's walk to read.
const namespaceStack: string[] = [];

/**
 * The namespace visibility the validate pass reads: the qualified names
 * of the namespace declarations marked without `out` — private to their
 * namespace's body — mapped to the kind word each defect names. The
 * enclosing-namespace stack the walk maintains decides reachability; see
 * namespaceStack.
 */
interface Visibility {
  private: Map<string, string>;
}

/**
 * Checks that a qualified name the program writes is reachable from where
 * it stands. A bare name is never private; a name no declaration marks
 * private is reachable; a private name resolves only inside the namespace
 * that declares it — the namespace module's qualifier reads the declaring
 * namespace from the name's path, and the reference passes when the walk's
 * stack carries it.
 * @param name - the qualified name the program writes
 * @param visibility - the private namespace declaration names
 * @returns a failure when the name is private and the reference stands
 *          outside its namespace, otherwise success
 */
function checkVisible(
  name: string,
  visibility: Visibility
): CheckResult<undefined> {
  const namespace = qualifierOf(name);
  if (namespace === undefined) return { isOk: true, value: undefined };
  const kind = visibility.private.get(name);
  if (kind === undefined) return { isOk: true, value: undefined };
  if (namespaceStack.includes(namespace)) {
    return { isOk: true, value: undefined };
  }
  return fail(
    `The Tuff program refers to the private ${kind} '${name}' from outside the namespace '${namespace}' that declares it`,
    `A declaration inside a namespace is private unless it is marked out: only the body of the namespace that declares it may refer to it, and this reference to '${name}' stands outside namespace '${namespace}'`,
    `Mark the declaration out where it stands to expose it outside the namespace, or refer to it from inside namespace '${namespace}'`
  );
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
  const collected = walkStatements(
    statements,
    collectPass(structs, aliases, declared, namespaces, privateNames)
  );
  if (!collected.isOk) return collected;
  const visibility: Visibility = { private: privateNames };
  const validated = walkStatements(
    statements,
    validatePass(structs, aliases, declared, visibility)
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
  pass: TraversalPass
): CheckResult<undefined> {
  for (const statement of statements) {
    const visited = pass.onStatement(statement);
    if (!visited.isOk) return visited;
    const walked = walkStatement(statement, pass);
    if (!walked.isOk) return walked;
  }
  return { isOk: true, value: undefined };
}

function walkStatement(
  statement: Statement,
  pass: TraversalPass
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
    namespaceStack.push(statement.name);
    try {
      return walkStatements(statement.declarations, pass);
    } finally {
      namespaceStack.pop();
    }
  }
  if (statement.kind === "let") {
    // A declaration written without an initializer holds no expression
    // to walk: the pass has already seen the statement itself.
    return statement.init !== undefined
      ? walkExpression(statement.init, pass)
      : { isOk: true, value: undefined };
  }
  if (statement.kind === "fn") {
    return walkExpression(statement.body, pass);
  }
  if (statement.kind === "object") {
    // An object's declarations stand where the object stands, like the
    // statements of a fn body's list: the walk reaches each in turn, and
    // the enclosing-namespace stack — when a namespace encloses the
    // object — rides the descent for the visibility gate.
    return walkStatements(statement.declarations, pass);
  }
  if (statement.kind === "expr") {
    return walkExpression(statement.expression, pass);
  }
  if (statement.kind === "block") {
    return walkStatements(statement.statements, pass);
  }
  if (statement.kind === "while") {
    const condition = walkExpression(statement.condition, pass);
    if (!condition.isOk) return condition;
    return walkStatement(statement.body, pass);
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
  pass: TraversalPass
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
      return walkStatements(expression.statements, pass);
    case "borrow":
    case "deref":
    case "unary":
    case "is":
      return walkExpression(expression.operand, pass);
    case "binary": {
      const left = walkExpression(expression.left, pass);
      if (!left.isOk) return left;
      return walkExpression(expression.right, pass);
    }
    case "assign": {
      const target = walkExpression(expression.target, pass);
      if (!target.isOk) return target;
      return walkExpression(expression.value, pass);
    }
    case "call": {
      const callee = walkExpression(expression.callee, pass);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const walked = walkExpression(arg, pass);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return walkExpression(expression.object, pass);
    case "index": {
      const object = walkExpression(expression.object, pass);
      if (!object.isOk) return object;
      return walkExpression(expression.index, pass);
    }
    case "array": {
      for (const element of expression.elements) {
        const walked = walkExpression(element, pass);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "structLiteral": {
      for (const field of expression.fields) {
        const walked = walkExpression(field.value, pass);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = walkExpression(expression.condition, pass);
      if (!condition.isOk) return condition;
      const then = walkExpression(expression.then, pass);
      if (!then.isOk) return then;
      return walkExpression(expression.alternative, pass);
    }
    case "match": {
      const scrutinee = walkExpression(expression.scrutinee, pass);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const walked = walkExpression(clause.body, pass);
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

// A namespace declaration marked without out is private to its namespace's
// body: only a reference inside the namespace resolves it. The qualified
// name — which carries the namespace's path — is the key, and the kind word
// names the declaration in the defect. A declaration no namespace encloses
// — its stamped namespace path empty — is never private.
function collectPrivate(
  statement:
    | StructDeclaration
    | TypeAliasDeclaration
    | FunctionDeclaration
    | ObjectDeclaration,
  privateNames: Map<string, string>
): void {
  if (statement.namespacePath.length === 0) return;
  if (statement.out) return;
  const kind =
    statement.kind === "struct"
      ? "struct"
      : statement.kind === "typeAlias"
        ? "type alias"
        : statement.kind === "object"
          ? "object"
          : "fn";
  privateNames.set(statement.name, kind);
}

// The validate pass: every type name a program writes resolves — the
// field types of a struct declaration and the target of a type alias,
// the annotations and signatures that name a type, an is operand's type —
// and a struct literal's name constructs a declared struct. A name
// resolves as a declared struct or alias; the sole exception is the is
// operator's member-exposure form, whose bare target a let or fn may
// declare instead. Every qualified name a program writes — a type, a
// literal's name, a fn's path — is checked reachable where it stands: a
// private namespace declaration resolves only inside its namespace.
function validatePass(
  table: StructTable,
  aliases: AliasTable,
  declared: Set<string>,
  visibility: Visibility
): TraversalPass {
  return {
    onStatement: (statement) => {
      if (statement.kind === "typeAlias") {
        // A type parameter's name is a type inside the alias's own target
        // — the substitution happens at every use — so the struct and
        // alias demand does not reach it, as in a struct's field list.
        const target = statement.target;
        if (
          typeof target !== "string" &&
          target.kind === "structType" &&
          statement.typeParams.includes(target.name)
        ) {
          return { isOk: true, value: undefined };
        }
        return validateType(target, table, aliases, visibility);
      }
      if (statement.kind === "struct") {
        // A type parameter's name is a type inside its own declaration's
        // field annotations — the substitution happens at every literal —
        // so the struct and alias demand does not reach it, as in a
        // function's parameter and return annotations.
        const isTypeParam = (type: BaseType | FnType): boolean =>
          typeof type !== "string" &&
          type.kind === "structType" &&
          statement.typeParams.includes(type.name);
        for (const field of statement.fields) {
          if (isTypeParam(field.type)) continue;
          const checked = validateType(
            field.type,
            table,
            aliases,
            visibility
          );
          if (!checked.isOk) return checked;
        }
        return { isOk: true, value: undefined };
      }
      if (statement.kind === "let") {
        if (statement.type !== undefined) {
          return validateType(statement.type, table, aliases, visibility);
        }
        return { isOk: true, value: undefined };
      }
      if (statement.kind === "fn") {
        // A type parameter's name is a type inside its own declaration's
        // annotations — the substitution happens at every call — so the
        // struct and alias demand does not reach it.
        const isTypeParam = (type: BaseType | FnType): boolean =>
          typeof type !== "string" &&
          type.kind === "structType" &&
          statement.typeParams.includes(type.name);
        for (const param of statement.params) {
          if (isTypeParam(param.type)) continue;
          const checked = validateType(param.type, table, aliases, visibility);
          if (!checked.isOk) return checked;
        }
        if (
          statement.returnType !== undefined &&
          !isTypeParam(statement.returnType)
        ) {
          // The record-return promise: a return annotation may name a
          // declared fn — the record its body declares out bindings
          // for is the value a member returns, and the checker owns
          // the name's validity. Every other type position still
          // demands a struct or an alias.
          const returnType = statement.returnType;
          const isRecordPromise =
            typeof returnType !== "string" &&
            returnType.kind === "structType" &&
            !table.has(returnType.name) &&
            !aliases.has(returnType.name) &&
            declared.has(returnType.name);
          if (!isRecordPromise) {
            const checked = validateType(
              returnType,
              table,
              aliases,
              visibility
            );
            if (!checked.isOk) return checked;
          }
        }
        return { isOk: true, value: undefined };
      }
      return { isOk: true, value: undefined };
    },
    onExpression: (expression) => {
      if (expression.kind === "is") {
        // The member-exposure exception: a bare structType target the
        // struct table and the aliases do not name is admitted when a let
        // or fn declares it — the checker stamps the node, and the emitter
        // asks whether the operand exposes the name as a member. Every
        // other position — an annotation, an array element, a pointee, a
        // nested is target — still demands a struct or alias.
        const target = expression.type;
        if (
          typeof target !== "string" &&
          target.kind === "structType" &&
          !table.has(target.name) &&
          !aliases.has(target.name) &&
          declared.has(target.name)
        ) {
          return { isOk: true, value: undefined };
        }
        return validateType(expression.type, table, aliases, visibility);
      }
      if (expression.kind === "match") {
        // A struct case's target is a type position like any other: it
        // demands a struct or alias reachable where it stands — the
        // exposure exception is the is-check's alone, a case deciding
        // by a declared struct's brand — and its type arguments gate
        // on visibility as a literal's do. The entries bind names,
        // which gate nothing.
        for (const clause of expression.cases) {
          const pattern = clause.pattern;
          if (pattern.kind !== "structCase") continue;
          const checked = validateType(pattern.type, table, aliases, visibility);
          if (!checked.isOk) return checked;
          const typeArgs =
            typeof pattern.type !== "string" &&
            pattern.type.kind === "structType"
              ? pattern.type.typeArgs
              : undefined;
          const visible = checkTypeArgsVisible(typeArgs, visibility);
          if (!visible.isOk) return visible;
        }
        return { isOk: true, value: undefined };
      }
      if (expression.kind === "identifier") {
        // A qualified name in expression position — a namespaced fn's
        // path, read as a value or as a call's callee — resolves only
        // where the declaration is reachable.
        if (isQualified(expression.name)) {
          return checkVisible(expression.name, visibility);
        }
        return { isOk: true, value: undefined };
      }
      if (expression.kind === "namedView") {
        // The qualified X.this form names the value a declaration
        // carries: an object's record reads only where the object is
        // reachable, like every other qualified name; a qualified
        // function name passes the gate to the checker's view-form
        // error, and a bare name reaches no declaration's privacy.
        if (isQualified(expression.name)) {
          return checkVisible(expression.name, visibility);
        }
        return { isOk: true, value: undefined };
      }
      if (expression.kind === "call") {
        // The callee's qualified path is checked where the identifier
        // stands; a type argument naming a private struct is checked
        // here, as in a struct literal's.
        return checkTypeArgsVisible(expression.typeArgs, visibility);
      }
      if (expression.kind === "structLiteral") {
        if (!table.has(expression.name)) {
          return fail(
            `The Tuff program constructs the unknown struct '${expression.name}'`,
            "A struct literal's name must name a struct declared in the program; this one names none",
            "Declare the struct, or construct a value of a declared type"
          );
        }
        const visible = checkVisible(expression.name, visibility);
        if (!visible.isOk) return visible;
        return checkTypeArgsVisible(expression.typeArgs, visibility);
      }
      return { isOk: true, value: undefined };
    },
  };
}

// Checks that no type argument names a private namespace declaration
// outside its namespace: a type argument instantiates a type parameter,
// and a concrete struct name the program may write is checked reachable
// like every other qualified name.
function checkTypeArgsVisible(
  typeArgs: BaseType[] | undefined,
  visibility: Visibility
): CheckResult<undefined> {
  if (typeArgs === undefined) return { isOk: true, value: undefined };
  for (const typeArg of typeArgs) {
    if (typeof typeArg !== "string" && typeArg.kind === "structType") {
      const checked = checkVisible(typeArg.name, visibility);
      if (!checked.isOk) return checked;
    }
  }
  return { isOk: true, value: undefined };
}

// Checks that every name in a type position resolves: a struct type's
// name — which may stand for a declared alias — and, inside a function
// type, its parameters' and return's types. Plain type names, array
// types, and reference types name nothing the tables decide. A struct
// type's name is checked reachable where it stands: a private namespace
// declaration resolves only inside its namespace.
function validateType(
  type: BaseType | FnType,
  table: StructTable,
  aliases: AliasTable,
  visibility: Visibility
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
    return checkVisible(type.name, visibility);
  }
  if (type.kind === "fnType") {
    for (const param of type.params) {
      const checked = validateType(param, table, aliases, visibility);
      if (!checked.isOk) return checked;
    }
    return validateType(type.returnType, table, aliases, visibility);
  }
  if (type.kind === "unionType") {
    // A union's members are type positions like any other: each is
    // validated, so a member naming an unknown struct is a defect the
    // union does not hide.
    for (const member of type.members) {
      const checked = validateType(member, table, aliases, visibility);
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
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
  return walkStatements(statements, resolvePass(aliases));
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