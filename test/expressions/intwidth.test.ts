import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";
describe("interpretTuff", () => {
  test("interprets a fixed-width integer literal", () => {
    expect(interpretTuff("3U8")).toEqual({ ok: true, value: 3 });
  });

  test("rejects a suffixed literal that exceeds its width's range", () => {
    expect(interpretTuff("300U8")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: 300 does not fit in U8 (a U8 holds values from 0 to 255)",
    });
  });

  test("rejects an unknown integer width suffix", () => {
    expect(interpretTuff("3Z9")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 1: unknown integer width 'Z9' (use one of U8, U16, U32, U64, I8, I16, I32, or I64)",
    });
  });

  test("applies integer widening rules to arithmetic", () => {
    expect(interpretTuff("3U8 + 4")).toEqual({ ok: true, value: 7 });
    expect(interpretTuff("3I8 + 4I16")).toEqual({ ok: true, value: 7 });
    expect(interpretTuff("3U8 + 3I8")).toEqual({ ok: true, value: 6 });
    expect(interpretTuff("3U64 + 3I64")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 5: no common type for u64 and i64 (these integer widths cannot be combined in arithmetic)",
    });
  });

  test("rejects negating an unsigned width but keeps signed and plain", () => {
    expect(interpretTuff("-3U8")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: cannot negate u8 (unsigned integers have no negative values)",
    });
    expect(interpretTuff("-3I8")).toEqual({ ok: true, value: -3 });
    expect(interpretTuff("-3")).toEqual({ ok: true, value: -3 });
  });

  test("treats a fixed-width integer as a subtype of Int", () => {
    expect(interpretTuff("let x : Int = 3U8; x")).toEqual({
      ok: true,
      value: 3,
    });
    expect(interpretTuff("3U8 is Int")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("let x : U8 = 3; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got int, expected u8 (the initializer's type must match the declared type)",
    });
  });

  test("compares, indexes, and matches across integer widths", () => {
    expect(interpretTuff("3U8 == 4")).toEqual({ ok: true, value: 0 });
    expect(
      interpretTuff("let a : [U8; 3] = [1U8,2U8,3U8]; a[0]+a[1]+a[2]"),
    ).toEqual({ ok: true, value: 6 });
    expect(
      interpretTuff("let x = match (3) { case 3U8 => 1; case _ => 2; }; x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 25: type mismatch: got u8, expected int (a match pattern must be a value of the subject's type)",
    });
  });
});
