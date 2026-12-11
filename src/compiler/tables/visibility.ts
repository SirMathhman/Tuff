import type { CheckResult } from "../kinds.ts";
import type {
  BaseType,
  Expression,
  FnType,
  FunctionDeclaration,
  ObjectDeclaration,
  Statement,
  StructDeclaration,
  TypeAliasDeclaration,
} from "../ast.ts";
import { fail } from "../kinds.ts";
import { isQualified, qualifierOf } from "../namespace.ts";

/**
 * Whether a name is a struct the program declares — the struct table's
 * membership, injected as a predicate so this module names no table type
 * and the file-level graph stays acyclic.
 */
export type StructHas = (name: string) => boolean;

/**
 * Whether a name is a type alias the program declares — the alias table's
 * membership, injected as a predicate for the same reason StructHas is.
 */
export type AliasHas = (name: string) => boolean;

/**
 * The namespace visibility the validate pass reads: the qualified names
 * of the namespace declarations marked without `out` — private to their
 * namespace's body — mapped to the kind word each defect names. The
 * enclosing-namespace stack the walk threads decides reachability.
 */
export interface Visibility {
  private: Map<string, string>;
}

/**
 * Checks that a qualified name the program writes is reachable from where
 * it stands. A bare name is never private; a name no declaration marks
 * private is reachable; a private name resolves only inside the namespace
 * that declares it — the namespace module's qualifier reads the declaring
 * namespace from the name's path, and the reference passes when the
 * threaded stack carries it.
 * @param name - the qualified name the program writes
 * @param visibility - the private namespace declaration names
 * @param stack - the enclosing-namespace stack the walk threads
 * @returns a failure when the name is private and the reference stands
 *          outside its namespace, otherwise success
 */
function checkVisible(
  name: string,
  visibility: Visibility,
  stack: string[]
): CheckResult<undefined> {
  const namespace = qualifierOf(name);
  if (namespace === undefined) return { isOk: true, value: undefined };
  const kind = visibility.private.get(name);
  if (kind === undefined) return { isOk: true, value: undefined };
  if (stack.includes(namespace)) {
    return { isOk: true, value: undefined };
  }
  return fail(
    `The Tuff program refers to the private ${kind} '${name}' from outside the namespace '${namespace}' that declares it`,
    `A declaration inside a namespace is private unless it is marked out: only the body of the namespace that declares it may refer to it, and this reference to '${name}' stands outside namespace '${namespace}'`,
    `Mark the declaration out where it stands to expose it outside the namespace, or refer to it from inside namespace '${namespace}'`
  );
}

/**
 * A namespace declaration marked without out is private to its namespace's
 * body: only a reference inside the namespace resolves it. The qualified
 * name — which carries the namespace's path — is the key, and the kind word
 * names the declaration in the defect. A declaration no namespace encloses
 * — its stamped namespace path empty — is never private.
 * @param statement - the declaration to collect
 * @param privateNames - the private names collected, keyed by qualified name
 */
export function collectPrivate(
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

/**
 * Validates one statement of the validate pass: every type name a program
 * writes in a declaration resolves — the field types of a struct
 * declaration and the target of a type alias, a let's annotation, a fn's
 * parameter and return annotations — and every qualified name those
 * positions carry is checked reachable where it stands.
 * @param statement - the statement to validate
 * @param structHas - whether the name is a struct the program declares
 * @param aliasHas - whether the name is a type alias the program declares
 * @param declared - every let and fn name the program declares
 * @param visibility - the private namespace declaration names
 * @param stack - the enclosing-namespace stack the walk threads
 * @returns undefined, or a check error
 */
export function validateStatement(
  statement: Statement,
  structHas: StructHas,
  aliasHas: AliasHas,
  declared: Set<string>,
  visibility: Visibility,
  stack: string[]
): CheckResult<undefined> {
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
    return validateType(target, structHas, aliasHas, visibility, stack);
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
        structHas,
        aliasHas,
        visibility,
        stack
      );
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "let") {
    if (statement.type !== undefined) {
      return validateType(
        statement.type,
        structHas,
        aliasHas,
        visibility,
        stack
      );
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
      const checked = validateType(
        param.type,
        structHas,
        aliasHas,
        visibility,
        stack
      );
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
        !structHas(returnType.name) &&
        !aliasHas(returnType.name) &&
        declared.has(returnType.name);
      if (!isRecordPromise) {
        const checked = validateType(
          returnType,
          structHas,
          aliasHas,
          visibility,
          stack
        );
        if (!checked.isOk) return checked;
      }
    }
    return { isOk: true, value: undefined };
  }
  return { isOk: true, value: undefined };
}

/**
 * Validates one expression of the validate pass: an is operand's type, a
 * match's struct cases, a struct literal's name and type arguments, a
 * qualified identifier or view name, and a call's type arguments. A name
 * resolves as a declared struct or alias; the sole exception is the is
 * operator's member-exposure form, whose bare target a let or fn may
 * declare instead. Every qualified name is checked reachable where it
 * stands: a private namespace declaration resolves only inside its
 * namespace.
 * @param expression - the expression to validate
 * @param structHas - whether the name is a struct the program declares
 * @param aliasHas - whether the name is a type alias the program declares
 * @param declared - every let and fn name the program declares
 * @param visibility - the private namespace declaration names
 * @param stack - the enclosing-namespace stack the walk threads
 * @returns undefined, or a check error
 */
export function validateExpression(
  expression: Expression,
  structHas: StructHas,
  aliasHas: AliasHas,
  declared: Set<string>,
  visibility: Visibility,
  stack: string[]
): CheckResult<undefined> {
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
      !structHas(target.name) &&
      !aliasHas(target.name) &&
      declared.has(target.name)
    ) {
      return { isOk: true, value: undefined };
    }
    return validateType(
      expression.type,
      structHas,
      aliasHas,
      visibility,
      stack
    );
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
      const checked = validateType(
        pattern.type,
        structHas,
        aliasHas,
        visibility,
        stack
      );
      if (!checked.isOk) return checked;
      const typeArgs =
        typeof pattern.type !== "string" &&
        pattern.type.kind === "structType"
          ? pattern.type.typeArgs
          : undefined;
      const visible = checkTypeArgsVisible(typeArgs, visibility, stack);
      if (!visible.isOk) return visible;
    }
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "identifier") {
    // A qualified name in expression position — a namespaced fn's
    // path, read as a value or as a call's callee — resolves only
    // where the declaration is reachable.
    if (isQualified(expression.name)) {
      return checkVisible(expression.name, visibility, stack);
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
      return checkVisible(expression.name, visibility, stack);
    }
    return { isOk: true, value: undefined };
  }
  if (expression.kind === "call") {
    // The callee's qualified path is checked where the identifier
    // stands; a type argument naming a private struct is checked
    // here, as in a struct literal's.
    return checkTypeArgsVisible(expression.typeArgs, visibility, stack);
  }
  if (expression.kind === "structLiteral") {
    if (!structHas(expression.name)) {
      return fail(
        `The Tuff program constructs the unknown struct '${expression.name}'`,
        "A struct literal's name must name a struct declared in the program; this one names none",
        "Declare the struct, or construct a value of a declared type"
      );
    }
    const visible = checkVisible(expression.name, visibility, stack);
    if (!visible.isOk) return visible;
    return checkTypeArgsVisible(expression.typeArgs, visibility, stack);
  }
  return { isOk: true, value: undefined };
}

// Checks that no type argument names a private namespace declaration
// outside its namespace: a type argument instantiates a type parameter,
// and a concrete struct name the program may write is checked reachable
// like every other qualified name.
function checkTypeArgsVisible(
  typeArgs: BaseType[] | undefined,
  visibility: Visibility,
  stack: string[]
): CheckResult<undefined> {
  if (typeArgs === undefined) return { isOk: true, value: undefined };
  for (const typeArg of typeArgs) {
    if (typeof typeArg !== "string" && typeArg.kind === "structType") {
      const checked = checkVisible(typeArg.name, visibility, stack);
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
  structHas: StructHas,
  aliasHas: AliasHas,
  visibility: Visibility,
  stack: string[]
): CheckResult<undefined> {
  if (typeof type === "string") return { isOk: true, value: undefined };
  if (type.kind === "structType") {
    if (!structHas(type.name) && !aliasHas(type.name)) {
      return fail(
        `The Tuff program refers to the unknown struct '${type.name}'`,
        "A struct name in a type must name a struct declared in the program; this one names none",
        "Declare the struct, or use a type that resolves"
      );
    }
    return checkVisible(type.name, visibility, stack);
  }
  if (type.kind === "fnType") {
    for (const param of type.params) {
      const checked = validateType(
        param,
        structHas,
        aliasHas,
        visibility,
        stack
      );
      if (!checked.isOk) return checked;
    }
    return validateType(
      type.returnType,
      structHas,
      aliasHas,
      visibility,
      stack
    );
  }
  if (type.kind === "unionType") {
    // A union's members are type positions like any other: each is
    // validated, so a member naming an unknown struct is a defect the
    // union does not hide.
    for (const member of type.members) {
      const checked = validateType(
        member,
        structHas,
        aliasHas,
        visibility,
        stack
      );
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  return { isOk: true, value: undefined };
}