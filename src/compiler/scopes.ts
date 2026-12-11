import type { Callable, CheckResult, ElementKind } from "./kinds.ts";
import { fail } from "./kinds.ts";
import type {
  BaseType,
  Expression,
  FnType,
  FunctionDeclaration,
  ObjectDeclaration,
  Tag,
} from "./ast.ts";

/**
 * The names the runtime provides beyond let declarations: the host
 * bindings and the numeric globals. A reference to one never dies, and
 * none joins a function's scope view — the views list declarations, not
 * host bindings, the same rule at both levels.
 */
export const HOST_NAMES = ["process", "args", "NaN", "Infinity"];

/**
 * A reference to a variable at some scope depth (-1 for host/global
 * bindings, which never die). A mutable reference can additionally be
 * assigned through. borrowedFrom names the variable the reference borrows
 * when it borrows one, so an annotation check can resolve the pointee
 * through the reference; a snapshot of a non-variable borrows no variable.
 */
export interface Reference {
  depth: number;
  mutable: boolean;
  borrowedFrom: string | undefined;
}

/** A value type: undefined for a plain value, or a reference. */
export type ValueType = undefined | Reference;

/**
 * A name's state in a scope: where it was declared, what it holds, whether
 * it can be assigned, and the type information the checker and emitter
 * track for it — its array element kind, its numeric tag, and the type
 * annotation its declaration carried, if any. A name bound to a function
 * declaration, or to a function value, carries the declaration.
 */
export interface Binding {
  depth: number;
  type: ValueType;
  mutable: boolean;
  arrayKind: ElementKind | undefined;
  /**
   * Whether this name's value is a string: a string-literal initializer,
   * or a name bound to one. A string value has one member, length; the
   * checker rejects other members of a value it can see is a string.
   */
  isString: boolean;
  tag: Tag | undefined;
  /**
   * The name's type annotation — from a let, a parameter, or a return —
   * or undefined when unannotated.
   */
  annotation: BaseType | FnType | undefined;
  /**
   * The function declaration when this name is a function, or is bound
   * to a function value; undefined otherwise.
   */
  functionDecl: FunctionDeclaration | undefined;
  /**
   * The object declaration when this name is an object's name — the
   * binding its record stands behind — or undefined for every other
   * binding kind. X.this resolving through the binding stamps the
   * object's record, the reads of the name yield the record value, and
   * the call check rejects the name: an object's name is its one
   * instance, never a callable.
   */
  objectDecl: ObjectDeclaration | undefined;
  /**
   * The name of the struct this name's value is — the struct its
   * annotation or initializer names — or undefined when the value is not
   * a struct. A struct annotation's check resolves a variable initializer
   * through this to its struct.
   */
  structName: string | undefined;
  /**
   * Each type parameter's instantiated type when this name's value was
   * initialized by a generic struct literal, carried from the literal's
   * checker stamp, or undefined when the value is no struct or the struct
   * declares no type parameters. A member read of the name substitutes
   * the field types through it, so the read satisfies the instantiated
   * field's annotation; a position no initializer resolved stands
   * undefined, and the read stays untagged.
   */
  structTypeArgs?: (BaseType | undefined)[];
  /**
   * The name this binding moved its array or struct into — a let
   * initializer, an assignment target, or a call it was passed to — or
   * undefined while the binding holds its value. A moved binding is
   * dead: every use is a compile error until reassignment revives it.
   */
  movedInto: string | undefined;
  /**
   * Whether the binding holds a value: a let written with an initializer
   * starts initialized, one written without starts uninitialized until
   * its first assignment initializes it — the checker rejects every read
   * of it before that. Every other binding kind — parameters, function
   * declarations, host names — is initialized, for none starts empty.
   */
  initialized: boolean;
  /**
   * The export list when this name is a module's record in the module
   * set: the names the module's body marks out, in declaration order. A
   * member read of the name gates against the list — a member outside
   * it is a defect the checker can see — and the record's value is no
   * Tuff type, untypeable like any other record. Undefined for every
   * other binding kind.
   */
  moduleExports?: string[];
}

/**
 * Resolve a name to its binding, searching the scope stack from the
 * innermost scope outward.
 * @param name - the name to resolve
 * @param scopes - the scope stack, innermost last
 * @returns the binding, or undefined when no scope declares the name
 */
export function lookup(
  name: string,
  scopes: Map<string, Binding>[]
): Binding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    const binding = scope?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

// The name of a live borrow of the named variable: any binding on the
// scope stack whose reference record names it. A block-local borrow dies
// with its block and the scan stops seeing it.
function findBorrower(
  name: string,
  scopes: Map<string, Binding>[]
): string | undefined {
  for (const scope of scopes) {
    for (const [borrower, binding] of scope) {
      if (binding.type?.borrowedFrom === name) return borrower;
    }
  }
  return undefined;
}

/**
 * One transfer point's move marking. When the expression is an identifier
 * naming — at another name than the destination — a binding that holds a
 * movable value, an array or a struct, and has not moved yet, the transfer
 * moves the source: unless a live borrow names it, the source records the
 * destination it moved into. A borrow blocks the move — a moved binding
 * holds nothing, and the borrow would read or write storage the move took.
 * The moved binding is returned so the destination can carry the moved
 * value's kind metadata; a move's kinds are what make the next hop see a
 * movable source.
 * @param expression - the transfer's source expression
 * @param into - the destination name, for the diagnostic
 * @param scopes - the scope stack, innermost last
 * @returns the failure when a live borrow blocks the move; otherwise
 *          success, carrying the moved source binding when one occurred
 */
export function markMove(
  expression: Expression,
  into: string,
  scopes: Map<string, Binding>[]
): CheckResult<Binding | undefined> {
  if (expression.kind !== "identifier") {
    return { isOk: true, value: undefined };
  }
  if (expression.name === into) return { isOk: true, value: undefined };
  const source = lookup(expression.name, scopes);
  if (source === undefined) return { isOk: true, value: undefined };
  if (source.movedInto !== undefined) return { isOk: true, value: undefined };
  if (source.arrayKind === undefined && source.structName === undefined) {
    return { isOk: true, value: undefined };
  }
  const borrower = findBorrower(expression.name, scopes);
  if (borrower !== undefined) {
    return fail(
      `The Tuff program moves '${expression.name}' while '${borrower}' borrows it`,
      `'${borrower}' borrows '${expression.name}': a moved binding holds nothing, and the borrow would read or write the storage the move took — the move is rejected while the borrow is live`,
      `End the borrow's block before the move, or read through '${borrower}' instead of moving '${expression.name}'`
    );
  }
  source.movedInto = into;
  return { isOk: true, value: source };
}

/**
 * The struct instantiation a value carries: a generic struct literal's
 * checker stamp, or the stamp the binding an identifier names carries.
 * Anything else — a call, a member read, a plain literal — carries no
 * instantiation, so a member of such a value substitutes no field type.
 * @param expression - the value to inspect
 * @param scopes - the scope stack, innermost last
 * @returns each type parameter's instantiated type, or undefined
 */
export function structTypeArgsOf(
  expression: Expression,
  scopes: Map<string, Binding>[]
): (BaseType | undefined)[] | undefined {
  if (expression.kind === "structLiteral") {
    return expression.instantiatedTypeArgs;
  }
  if (expression.kind === "identifier") {
    return lookup(expression.name, scopes)?.structTypeArgs;
  }
  return undefined;
}

/**
 * Whether an expression's value is a string: a string literal, a name
 * whose binding records a string value, or a block expression whose
 * final expression is one. A name the checker cannot see the value of is
 * not one; anything else is not one.
 * @param expression - the expression to inspect
 * @param scopes - the scope stack, innermost last
 * @returns whether the expression's value is a string
 */
export function isStringExpression(
  expression: Expression,
  scopes: Map<string, Binding>[]
): boolean {
  if (expression.kind === "string") return true;
  if (expression.kind === "identifier") {
    const binding = lookup(expression.name, scopes);
    return binding !== undefined && binding.isString;
  }
  if (expression.kind === "blockExpr") {
    // A block expression's value is its final expression's value, so its
    // string-ness is that expression's — mirroring how elementKind
    // resolves a block expression's kind.
    const last = expression.statements[expression.statements.length - 1];
    return last !== undefined && last.kind === "expr"
      ? isStringExpression(last.expression, scopes)
      : false;
  }
  return false;
}

/**
 * Resolve a name to what a call of it is callable: its function
 * declaration, or — for a binding annotated with a function type — the
 * annotation's return type. The result feeds tagOf and elementKind, so a
 * call's value carries the callee's return tag and kind.
 * @param scopes - the scope stack, innermost last
 * @returns the callable lookup
 */
export function callableLookup(
  scopes: Map<string, Binding>[]
): (name: string) => Callable | undefined {
  return (name) => {
    const binding = lookup(name, scopes);
    if (binding === undefined) return undefined;
    if (binding.functionDecl !== undefined) return binding.functionDecl;
    const annotation = binding.annotation;
    return annotation !== undefined &&
      typeof annotation !== "string" &&
      annotation.kind === "fnType"
      ? { returnType: annotation.returnType }
      : undefined;
  };
}