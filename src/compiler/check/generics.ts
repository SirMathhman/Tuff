import type {
  BaseType,
  Expression,
  FnType,
  StructDeclaration,
  StructField,
  StructLiteral,
} from "../ast.ts";
import type { CheckResult } from "../kinds.ts";
import type { Binding } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { elementKind, fail, tagOf } from "../kinds.ts";
import { callableLookup, lookup, structTypeArgsOf } from "../scopes.ts";

/**
 * The instantiation a generic call resolves to: each type parameter's
 * instantiated type — undefined when no argument resolved it — and the
 * set of names that stayed unresolved.
 */
export interface Instantiation {
  given: (BaseType | undefined)[];
  unresolved: Set<string>;
}

// The type-argument substitution for generic calls: every type-parameter
// name the callee declares becomes its instantiated type — an explicit
// argument's or an inferred one's — and an unresolved parameter's name
// stands, so the caller can see the position stayed untypeable. The
// substitution produces fresh nodes: one declaration serves calls of
// every instantiation, so the declaration's own types are never mutated.
function substituteBaseType(
  type: BaseType,
  params: string[],
  given: (BaseType | undefined)[]
): BaseType {
  if (typeof type === "string") return type;
  if (type.kind === "structType") {
    const index = params.indexOf(type.name);
    if (index === -1) return type;
    return given[index] ?? type;
  }
  // Array and reference pointee grammars never carry a type-parameter
  // name, so nothing else substitutes.
  return type;
}

/**
 * The substituted form of any annotation type: a function type recurses
 * into its plain-type parameters and return, and every other shape is a
 * base type's substitution.
 * @param type - the annotation type to substitute into
 * @param params - the declaration's type-parameter names
 * @param given - each parameter's instantiated type, undefined when unresolved
 * @returns the substituted type — fresh nodes; the input is never mutated
 */
export function substituteTypeParams(
  type: BaseType | FnType,
  params: string[],
  given: (BaseType | undefined)[]
): BaseType | FnType {
  if (typeof type === "string") return type;
  if (type.kind === "fnType") {
    return {
      kind: "fnType",
      params: type.params.map((param) =>
        substituteBaseType(param, params, given)
      ),
      returnType: substituteBaseType(type.returnType, params, given),
    };
  }
  return substituteBaseType(type, params, given);
}

/**
 * Whether a type still contains an unresolved type-parameter name: the
 * substitution left it standing, so the position stays untypeable.
 * @param type - the substituted type to inspect
 * @param unresolved - the type-parameter names no argument resolved
 * @returns whether an unresolved name stands inside the type
 */
export function containsTypeParam(
  type: BaseType | FnType,
  unresolved: Set<string>
): boolean {
  if (typeof type === "string") return false;
  if (type.kind === "structType") return unresolved.has(type.name);
  if (type.kind === "fnType") {
    return (
      type.params.some((param) => containsTypeParam(param, unresolved)) ||
      containsTypeParam(type.returnType, unresolved)
    );
  }
  return false;
}

/**
 * The type a value infers a type parameter from: its tag when it carries
 * one — a specific integer name or the generic Int — else the name for
 * its element kind: Bool for a boolean, Str for a string, Int for a
 * number, and an array literal's inferred element type and exact length
 * for an array. A value the checker cannot type infers nothing.
 * @param arg - the argument at the type parameter's position
 * @param scopes - the scope stack, for binding tags
 * @returns the inferred type name, or undefined when nothing infers
 */
export function inferTypeFrom(
  arg: Expression,
  scopes: Map<string, Binding>[]
): BaseType | undefined {
  const tag = tagOf(arg, (n) => lookup(n, scopes)?.tag, callableLookup(scopes));
  if (tag !== undefined) return tag;
  if (arg.kind === "array") {
    const first = arg.elements[0];
    if (first === undefined) return undefined;
    const elementTag = tagOf(
      first,
      (n) => lookup(n, scopes)?.tag,
      callableLookup(scopes)
    );
    const elementKindOfFirst = elementKind(first, callableLookup(scopes));
    const element =
      elementTag ??
      (elementKindOfFirst === "boolean"
        ? "Bool"
        : elementKindOfFirst === "string"
          ? "Str"
          : "Int");
    return {
      kind: "arrayType",
      element: element,
      length: arg.elements.length,
    };
  }
  const kind = elementKind(arg, callableLookup(scopes));
  if (kind === "boolean") return "Bool";
  if (kind === "string") return "Str";
  if (kind === "number") return "Int";
  return undefined;
}

/**
 * The type-argument validity: a concrete type name — an integer name,
 * Bool, or Str, which the parser reads as a type-name literal, or a
 * struct the program declares. A type parameter of another declaration
 * cannot be forwarded as an argument, and an array, reference, or
 * literal type names no instantiation.
 * @param typeArg - the type argument the call or literal was written with
 * @param targetName - the called function's or constructed struct's name, for the error
 * @param structs - the program's struct table
 * @param inferAdvice - the phrase naming what infers the parameters when the type arguments are omitted — a call infers them from its arguments, a struct literal from its field initializers
 * @returns a failure when the argument names no concrete type
 */
export function validateTypeArg(
  typeArg: BaseType,
  targetName: string,
  structs: StructTable,
  inferAdvice: string
): CheckResult<undefined> {
  if (typeof typeArg === "string") return { isOk: true, value: undefined };
  if (typeArg.kind === "structType" && structs.has(typeArg.name)) {
    return { isOk: true, value: undefined };
  }
  const described =
    typeArg.kind === "structType"
      ? `the name '${typeArg.name}'`
      : typeArg.kind === "arrayType"
        ? "an array type"
        : typeArg.kind === "literalType"
          ? "a literal type"
          : "a reference type";
  return fail(
    `The Tuff program passes ${described} as a type argument to '${targetName}', which is not a concrete type name`,
    `A type argument instantiates a type parameter and must be a name — an integer name, Bool, Str, or a struct the program declares — and ${described} names none`,
    `Pass a concrete type name as the type argument, or omit the type arguments so ${inferAdvice}`
  );
}

/**
 * The field's instantiated type for a member read: the declared type
 * itself when the struct declares no type parameters, the substituted
 * type when the object's instantiation resolved every parameter inside
 * the field's type, and undefined when a parameter stayed unresolved —
 * an unchecked position, like a call's. The object's instantiation comes
 * from a generic struct literal's stamp or the binding it initialized;
 * anything else carries none, so a generic struct's field read stays
 * untagged.
 * @param object - the member read's object, whose instantiation the field's parameters substitute through
 * @param field - the struct's declared field the read names
 * @param decl - the struct declaration the field belongs to
 * @param scopes - the scope stack, for the object's binding
 * @returns the instantiated field type, or undefined when the read stays untagged
 */
export function instantiatedFieldType(
  object: Expression,
  field: StructField,
  decl: StructDeclaration,
  scopes: Map<string, Binding>[]
): BaseType | FnType | undefined {
  if (decl.typeParams.length === 0) return field.type;
  const given = structTypeArgsOf(object, scopes);
  if (given === undefined) return undefined;
  const substituted = substituteTypeParams(
    field.type,
    decl.typeParams,
    given
  );
  const unresolved = new Set(
    decl.typeParams.filter((_, i) => given[i] === undefined)
  );
  return containsTypeParam(substituted, unresolved) ? undefined : substituted;
}

/**
 * A generic struct literal's instantiation: the literal's explicit type
 * arguments when it carries them — validated as concrete type names, one
 * per declared parameter — or inference from the field initializers. The
 * first field declaring a parameter infers it from its initializer; a
 * parameter no initializer resolves infers nothing. A struct that
 * declares no type parameters takes no type arguments at all.
 * @param expression - the struct literal being checked
 * @param decl - the struct declaration the literal constructs
 * @param scopes - the scope stack, for the initializers' inference
 * @param structs - the program's struct table, for the type arguments' validation
 * @returns the instantiation, or a failure when the type arguments name no concrete type or miscount the parameters
 */
export function instantiateStructTypeParams(
  expression: StructLiteral,
  decl: StructDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<Instantiation> {
  if (expression.typeArgs !== undefined && decl.typeParams.length === 0) {
    const givenCount = expression.typeArgs.length;
    const givenWord = givenCount === 1 ? "" : "s";
    return fail(
      `The Tuff program passes ${givenCount} type argument${givenWord} to '${decl.name}', which declares no type parameters`,
      `'${decl.name}' declares a concrete field list — no type parameters — so a literal constructing it carries no type arguments`,
      `Remove the type arguments from the literal, or declare type parameters on '${decl.name}'`
    );
  }
  const given: (BaseType | undefined)[] = decl.typeParams.map(
    () => undefined
  );
  const typeArgs = expression.typeArgs;
  if (typeArgs !== undefined) {
    if (typeArgs.length !== decl.typeParams.length) {
      const givenCount = typeArgs.length;
      const expected = decl.typeParams.length;
      const givenWord = givenCount === 1 ? "" : "s";
      const expectedWord = expected === 1 ? "" : "s";
      return fail(
        `The Tuff program passes ${givenCount} type argument${givenWord} to '${decl.name}', which declares ${expected} type parameter${expectedWord}`,
        `'${decl.name}' declares ${expected} type parameter${expectedWord} — ${decl.typeParams.join(", ")} — and a struct literal supplies either one type argument per parameter or none at all, so the initializers can infer them`,
        `Pass ${expected} type argument${expectedWord}, or omit the type arguments entirely`
      );
    }
    for (let i = 0; i < typeArgs.length; i++) {
      const valid = validateTypeArg(
        typeArgs[i] as BaseType,
        decl.name,
        structs,
        "the literal infers them from its field initializers"
      );
      if (!valid.isOk) return valid;
      given[i] = typeArgs[i];
    }
  } else {
    for (const field of decl.fields) {
      if (
        typeof field.type !== "string" &&
        field.type.kind === "structType"
      ) {
        const index = decl.typeParams.indexOf(field.type.name);
        if (index === -1 || given[index] !== undefined) continue;
        const init = expression.fields.find(
          (literalField) => literalField.name === field.name
        );
        if (init === undefined) continue;
        const inferred = inferTypeFrom(init.value, scopes);
        if (inferred !== undefined) given[index] = inferred;
      }
    }
  }
  const unresolved = new Set(
    decl.typeParams.filter((_, i) => given[i] === undefined)
  );
  return { isOk: true, value: { given: given, unresolved: unresolved } };
}