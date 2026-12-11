// The qualified-name convention in one leaf: how a namespace path joins
// to a declaration's own name, which namespace a qualified name's path
// declares it in, whether a name carries a path at all, and the
// JavaScript identifier emission gives a qualified name. Every stage
// consults this module instead of re-deriving the `::` convention by
// string test: the parser joins paths through it, the type tables and
// the checker read qualifiers and qualifiedness through it, and the
// emitter maps names through it. Declarations carry their namespace's
// path segments as a field — see ast.ts — so a declaration's
// qualifiedness reads from the field; a written name still arrives as
// one string, and the tests below answer for it.

// The separator joining a path's segments into a qualified name. Tuff
// identifiers carry no '$', so the emitted mapping's replacement cannot
// collide with a name the language writes.
const SEPARATOR = "::";

/**
 * Joins a path's segments into the qualified name the tables key and the
 * program writes: `["Foo", "Bar"]` joins to `Foo::Bar`. A single segment
 * joins to itself — a bare name.
 * @param segments - the path's segments, outermost first
 * @returns the qualified name
 */
export function joinPath(segments: string[]): string {
  return segments.join(SEPARATOR);
}

/**
 * The namespace a qualified name's path declares it in — every segment
 * before the name's own — or undefined when the name is bare and no
 * namespace carries it. The validate pass reads the declaring namespace
 * against the enclosing-namespace stack to decide reachability.
 * @param name - a name the program writes, qualified or bare
 * @returns the declaring namespace's path, or undefined for a bare name
 */
export function qualifierOf(name: string): string | undefined {
  const cut = name.lastIndexOf(SEPARATOR);
  if (cut === -1) return undefined;
  return name.slice(0, cut);
}

/**
 * Whether a name carries a namespace path — a qualified name — rather
 * than standing as a bare name.
 * @param name - a name the program writes
 * @returns true when the name carries a path
 */
export function isQualified(name: string): boolean {
  return name.includes(SEPARATOR);
}

/**
 * The JavaScript identifier a Tuff name maps to: a qualified name's
 * `::` becomes `$`, which no Tuff identifier carries, so a namespaced
 * declaration's emitted name — an interface, a fn — cannot collide with
 * a bare one, and a call's qualified path reads the fn its declaration
 * emits. A bare name maps to itself.
 * @param name - a name the program writes, qualified or bare
 * @returns the emitted identifier
 */
export function emittedName(name: string): string {
  return name.replaceAll(SEPARATOR, "$");
}