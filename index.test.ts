import { describe, expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

describe("interpretTuff", () => {
  test("interprets an integer literal", () => {
    expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
  });

  test("interprets a sum of integer literals", () => {
    expect(interpretTuff("1 + 2")).toEqual({ ok: true, value: 3 });
  });

  test("interprets a sum without spaces", () => {
    expect(interpretTuff("1+2")).toEqual({ ok: true, value: 3 });
  });

  test("ignores surrounding whitespace", () => {
    expect(interpretTuff(" 1 + 2 ")).toEqual({ ok: true, value: 3 });
  });

  test("interprets a sum with subtraction", () => {
    expect(interpretTuff("2 + 3 - 4")).toEqual({ ok: true, value: 1 });
  });

  test("applies multiplication before addition", () => {
    expect(interpretTuff("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
  });

  test("returns an error for a double plus", () => {
    expect(interpretTuff("1 + +2")).toEqual({
      ok: false,
      error: "invalid Tuff source at position 4: expected an integer literal after '+'",
    });
  });

  test("returns an error for non-integer source", () => {
    expect(interpretTuff("abc")).toEqual({
      ok: false,
      error: 'invalid Tuff source at position 0: unexpected character "a"',
    });
  });
});
