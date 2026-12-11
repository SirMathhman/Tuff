import type { FunctionDeclaration, Tag } from "../ast.ts";
import type { Callable } from "../kinds.ts";

/**
 * The tag environment's one binding: each contributes its own tag, the
 * variable it borrows when its initializer was a borrow of a variable,
 * the tag a specific integer annotation pins it to, if any, and whether
 * it holds a reference box, so an index through the name auto-derefs.
 * Scope-introducing constructs (blocks, block expressions, loop bodies)
 * copy the environment, so their bindings stay inside; an assignment
 * mutates the shared binding, which is correct — assignment updates the
 * binding itself.
 */
export interface TaggedBinding {
  tag: Tag | undefined;
  borrowedFrom: string | undefined;
  pinnedTag: Tag | undefined;
  // Whether the binding holds a reference box: set from the initializer's
  // shape (a borrow or a reference copied from another binding) or a
  // reference-type annotation. An assignment does not update it,
  // mirroring borrowedFrom's staleness.
  isRef: boolean;
}

/** The tag environment: each binding's tag, keyed by name. */
export type TagEnv = Map<string, TaggedBinding>;

/**
 * The function map: the names of the callables in the statement list
 * being emitted, mapped to what a call of each resolves to — a function
 * declaration, or a function value bound to a name. A statement list's
 * callables are visible to every statement in the list — including the
 * ones before their declaration — mirroring the checker's hoisting, and
 * a nested list sees the enclosing lists' callables too.
 */
export type FnDecls = Map<string, Callable>;

/**
 * The name-to-tag lookup tagOf takes, over the emitter's environment.
 * @param env - the tag environment
 * @returns a tag lookup by name
 */
export function tagLookup(env: TagEnv): (name: string) => Tag | undefined {
  return (name) => env.get(name)?.tag;
}

/**
 * The name-to-callable lookup tagOf takes for a call's tag, over the
 * emitter's function map.
 * @param fns - the function map
 * @returns a callable lookup by name
 */
export function fnLookup(
  fns: FnDecls
): (name: string) => Callable | undefined {
  return (name) => fns.get(name);
}

/**
 * The function emission frames: one per fn declaration being emitted,
 * innermost last, so a reference inside a function body knows the fn it
 * stands in. A frame records the declaration and — for an out fn member
 * — the declaration of the record fn whose body it was declared in: the
 * record the member belongs to, the fn X.this reads inside it. Emission
 * is a single synchronous pass with balanced pushes, so the stack is
 * empty between programs.
 */
export interface FnFrame {
  decl: FunctionDeclaration;
  memberRecord: FunctionDeclaration | undefined;
}

/**
 * The frames stack: the emitter pushes a frame around each fn body it
 * emits and pops it on the way out, and the expression emission reads
 * the innermost frame's member record where X.this stands in a member.
 */
export const fnFrames: FnFrame[] = [];

/**
 * The object declarations an emission has passed, mapped from the
 * object's name to the getter function its record machinery emits. The
 * identifier and record-form emissions route an object's name through
 * the getter call — the one cached instance. The map is filled where
 * the object declaration emits, and the checker's registration order —
 * the name registers where the object stands — keeps every use after
 * its declaration, so the map holds the name by the time any use
 * emits. Emission is a single synchronous pass, so the map is written
 * and read between programs without overlap; each program's emission
 * clears it before the statements emit.
 */
export const objectGetters: Map<string, string> = new Map();