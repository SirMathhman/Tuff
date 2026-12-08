/** A source span indicating the location of a diagnostic in the input. */
export interface SourceSpan {
  /** The starting character offset (inclusive). */
  start: number;
  /** The ending character offset (exclusive). */
  end: number;
}

/** The stage that rejected a program. */
export type DiagnosticCode = "syntax" | "type" | "borrow" | "runtime";

/**
 * A fine-grained code naming one specific diagnostic condition, so callers can
 * branch on it instead of matching message text. The stage {@link DiagnosticCode}
 * stays coarse; this refines it.
 */
export type DiagnosticDetail =
  | "syntax.typeNameExpected"
  | "match.notExhaustive"
  | "match.patternTypeMismatch"
  | "match.armTypeMismatch"
  | "type.mismatch"
  | "type.widthConflict"
  | "type.undefinedFunction"
  | "type.arityMismatch"
  | "type.referenceEscape"
  | "type.returnTypeUnknown"
  | "type.indexOutOfBounds"
  | "type.divisionByZero"
  | "type.overflow"
  | "type.refinement"
  | "runtime.compilerMismatch"
  | "runtime.hostStackExhausted"
  | "type.arrayUnsupported"
  | "type.arrayLengthMismatch"
  | "type.structUnsupported"
  | "type.tupleUnsupported"
  | "type.tupleLengthMismatch"
  | "type.valuePosition"
  | "runtime.internalFault";

/** A diagnostic message produced during parsing, checking, or evaluation. */
export interface Diagnostic {
  /** What is wrong. */
  what: string;
  /** Why it is an error. */
  why: string;
  /** How to fix it. */
  fix: string;
  /** The human-readable message composed from what, why, and fix. */
  message: string;
  /** Optional source span indicating where the error occurred. */
  span?: SourceSpan;
  /** Optional error code for programmatic handling. */
  code?: DiagnosticCode;
  /** Optional fine-grained condition code for programmatic handling. */
  detail?: DiagnosticDetail;
}

/**
 * Composes the human-readable message from a diagnostic's parts.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @returns The rendered message.
 */
function composeMessage(what: string, why: string, fix: string): string {
  return `${what}: ${why}. Fix: ${fix}.`;
}

/**
 * Builds a diagnostic stating what is wrong, why, and how to fix it; the span
 * locates the offending source. The parts stay distinct fields so callers can
 * read them programmatically, and {@link Diagnostic.message} composes them.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @param span - Where it is.
 * @returns The diagnostic.
 */
export function diagnostic(what: string, why: string, fix: string, span: SourceSpan): Diagnostic {
  return { what, why, fix, message: composeMessage(what, why, fix), span };
}

/**
 * Builds a diagnostic carrying a fine-grained condition code in addition to its
 * message, so callers can branch on {@link Diagnostic.detail} rather than text.
 * @param detail - The specific condition.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @param span - Where it is.
 * @returns The diagnostic.
 */
export function codedDiagnostic(
  detail: DiagnosticDetail,
  what: string,
  why: string,
  fix: string,
  span: SourceSpan,
): Diagnostic {
  return { ...diagnostic(what, why, fix, span), detail };
}

/** The marker branding a thrown runtime diagnostic carrier. */
const runtimeCarrierTag: unique symbol = Symbol("tuff.runtimeCarrier");

/**
 * A thrown value branding one genuine Tuff runtime failure raised by generated
 * code. The execution boundary recognises a carrier and recovers its diagnostic
 * instead of misreading the throw as an internal fault.
 */
export interface RuntimeCarrier {
  /** The marker distinguishing a carrier from every other thrown value. */
  [runtimeCarrierTag]: true;
  /** The runtime diagnostic the generated code raised. */
  diagnostic: Diagnostic;
}

/**
 * Brands a runtime diagnostic as a carrier generated code can throw.
 * @param diagnostic - The runtime diagnostic to carry.
 * @returns The carrier value.
 */
export function makeRuntimeCarrier(diagnostic: Diagnostic): RuntimeCarrier {
  return { [runtimeCarrierTag]: true, diagnostic };
}

/**
 * Tests whether a thrown value is a runtime diagnostic carrier.
 * @param value - The thrown value.
 * @returns True when the value carries a runtime diagnostic.
 */
export function isRuntimeCarrier(value: unknown): value is RuntimeCarrier {
  return typeof value === "object" && value !== null && runtimeCarrierTag in value;
}

/**
 * Throws a runtime diagnostic carrier, so generated code can raise a genuine
 * Tuff runtime failure the execution boundary recovers as a diagnostic.
 * @param diagnostic - The runtime diagnostic to raise.
 * @returns Never returns; always throws the carrier.
 */
export function throwRuntimeCarrier(diagnostic: Diagnostic): never {
  // The one sanctioned throw: unwinding out of generated code to the execution
  // boundary has no Result-returning alternative.
  // eslint-disable-next-line no-restricted-syntax
  throw makeRuntimeCarrier(diagnostic);
}
