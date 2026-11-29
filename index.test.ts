import { describe, expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

describe("interpretTuff", () => {
  test("interprets an integer literal", () => {
    expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
  });

  test("returns an error for non-integer source", () => {
    expect(interpretTuff("abc")).toEqual({
      ok: false,
      error: 'invalid Tuff source: expected an integer literal, got "abc"',
    });
  });
});
