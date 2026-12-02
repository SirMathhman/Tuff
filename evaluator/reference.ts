import { type Result } from "../core/result.ts";
import { invalidSource, type TuffError } from "../core/tuff-error.ts";
import type { IdentifierToken } from "../lexer/tokenize.ts";
import { describeFound, isReference, lookup, type Cursor, type Reference, type Scalar } from "./cursor.ts";

/** A name that holds a reference, checked for the use it is about to get. */
export interface ResolvedReference {
  /** The name token, which the caller consumes. */
  token: IdentifierToken;
  /** The reference the name holds. */
  reference: Reference;
}

/**
 * Parses `&name` or `&mut name` into a reference to the named binding.
 * @param cursor The read position, at the ampersand.
 * @returns Ok with the reference, or Err describing the failure.
 */
export function reference(cursor: Cursor): Result<Reference, TuffError> {
  cursor.index++;
  const mutable = cursor.tokens[cursor.index]?.kind === "mut";
  if (mutable) cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(
      nameToken?.position ?? cursor.sourceLength,
      `Expected a name after "&", but found ${describeFound(nameToken)}.`,
      'Write "&" or "&mut" followed by a declared name, such as &x.',
    );
  }
  const binding = lookup(cursor.scopes, nameToken.name);

  if (binding === undefined) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is not declared.`,
      `Declare it with "let ${nameToken.name} = ...;" before referencing it.`,
    );
  }

  if (mutable && !binding.mutable) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is immutable, so it cannot be borrowed with &mut.`,
      `Declare it with "let mut ${nameToken.name} = ...;" to allow &mut.`,
    );
  }

  cursor.index++;
  return { ok: true, value: { target: binding, mutable } };
}

/**
 * Looks up the name after a `*` and checks that it holds a reference usable for the given purpose.
 * Does not move the cursor.
 * @param cursor The read position, at the name after the star.
 * @param purpose "read" for `*name`, or "write" for `*name = ...;`.
 * @returns Ok with the name and its reference, or Err describing why it cannot be used that way.
 */
export function resolveReference(cursor: Cursor, purpose: "read" | "write"): Result<ResolvedReference, TuffError> {
  const nameToken = cursor.tokens[cursor.index];
  const reading = purpose === "read";

  if (nameToken?.kind !== "identifier") {
    return invalidSource(
      nameToken?.position ?? cursor.sourceLength,
      `Expected a reference name after "*", but found ${describeFound(nameToken)}.`,
      reading
        ? 'Write "*" followed by a name bound to a reference, such as *r.'
        : 'Write "*" followed by a name bound to a &mut reference, such as *r = 1;.',
    );
  }
  const binding = lookup(cursor.scopes, nameToken.name);

  if (binding === undefined) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is not declared.`,
      "Declare a reference first, such as let r = &x;, before dereferencing it.",
    );
  }
  const held = binding.value;

  if (!isReference(held)) {
    return invalidSource(
      nameToken.position,
      reading
        ? `Name "${nameToken.name}" holds a ${typeof held}, not a reference, so "*" has nothing to read.`
        : `Name "${nameToken.name}" holds a ${typeof held}, not a reference, so "*" has nothing to assign through.`,
      reading
        ? `Remove the "*", or bind a reference to it with let r = &${nameToken.name};.`
        : `Assign to "${nameToken.name}" directly, such as ${nameToken.name} = 1;, or bind a reference with let r = &mut ${nameToken.name};.`,
    );
  }

  if (!reading && !held.mutable) {
    return invalidSource(
      nameToken.position,
      `Reference "${nameToken.name}" is shared (&), so it cannot be assigned through.`,
      "Create the reference with &mut, such as let r = &mut x;, where x is declared with let mut.",
    );
  }

  return { ok: true, value: { token: nameToken, reference: held } };
}

/**
 * Reads the value that a reference points at, for `*name`.
 * @param cursor The read position, at the `*`.
 * @returns Ok with the referenced value, or Err if the name is not a reference to a value.
 */
export function dereference(cursor: Cursor): Result<Scalar, TuffError> {
  cursor.index++;
  const resolved = resolveReference(cursor, "read");
  if (!resolved.ok) return resolved;

  const { token, reference: held } = resolved.value;
  const target = held.target.value;

  if (isReference(target)) {
    return invalidSource(
      token.position,
      `Name "${token.name}" refers to a reference, and only a value can be read here.`,
      "Point the reference at a binding that holds a value.",
    );
  }
  cursor.index++;
  return { ok: true, value: target };
}
