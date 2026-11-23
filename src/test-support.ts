import { expect } from "bun:test";
import { interpretTuff, type TuffError } from "./index.ts";

/**
 * Asserts that a source fails with the given error kind.
 * @param source - The Tuff source to interpret.
 * @param kind - The error kind the failure must have.
 */
export function expectErrorKind(source: string, kind: TuffError["kind"]): void {
  const result = interpretTuff(source);

  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.kind).toBe(kind);
}

/**
 * Asserts that a source fails with the given error kind, at the given token.
 * @param source - The Tuff source to interpret.
 * @param kind - The error kind the failure must have.
 * @param text - The text of the token where the failure is reported.
 * @param index - The index of that token.
 */
export function expectWhere(
  source: string,
  kind: TuffError["kind"],
  text: string,
  index: number,
): void {
  const result = interpretTuff(source);

  expect(!result.ok && result.error.kind).toBe(kind);
  expect(!result.ok && result.error.where.text).toBe(text);
  expect(!result.ok && result.error.where.index).toBe(index);
}

