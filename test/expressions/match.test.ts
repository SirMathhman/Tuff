import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";
describe("interpretTuff", () => {
  test("selects the matching arm of a boolean match", () => {
    expect(
      interpretTuff(
        "let x = match (true) { case true => 1; case false => 2; }; x",
      ),
    ).toEqual({ ok: true, value: 1 });
  });

  test("selects the false arm of a boolean match", () => {
    expect(
      interpretTuff("match (false) { case true => 1; case false => 2; }"),
    ).toEqual({ ok: true, value: 2 });
  });

  test("matches an integer subject against literals and a wildcard", () => {
    expect(interpretTuff("match (5) { case 5 => 10; case _ => 0; }")).toEqual({
      ok: true,
      value: 10,
    });
    expect(interpretTuff("match (7) { case 5 => 10; case _ => 0; }")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("uses a wildcard as the only arm", () => {
    expect(interpretTuff("match (true) { case _ => 42; }")).toEqual({
      ok: true,
      value: 42,
    });
  });

  test("uses a match inside arithmetic", () => {
    expect(
      interpretTuff("1 + match (true) { case true => 2; case false => 3; }"),
    ).toEqual({ ok: true, value: 3 });
  });

  test("rejects a non-exhaustive boolean match", () => {
    expect(interpretTuff("match (true) { case true => 1; }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: match is not exhaustive (cover both 'true' and 'false', or add a '_' case)",
    });
  });

  test("rejects an integer match without a wildcard", () => {
    expect(interpretTuff("match (5) { case 5 => 10; }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: match is not exhaustive (integer matches need a '_' case to cover every value)",
    });
  });

  test("rejects a pattern that does not name the subject's type", () => {
    expect(
      interpretTuff("match (true) { case 1 => 1; case false => 2; }"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 20: type mismatch: got int, expected bool (a match pattern must be a value of the subject's type)",
    });
  });

  test("requires every case body to share a type", () => {
    expect(
      interpretTuff("match (true) { case true => 1; case false => true; }"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 31: type mismatch: got bool, expected int (every case body of a match must share a type)",
    });
  });

  test("requires a semicolon after every case body", () => {
    expect(
      interpretTuff("match (true) { case true => 1 case false => 2; }"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 30: expected ';' after the case body (end every case body with ';')",
    });
  });

  test("matches a variable subject", () => {
    expect(
      interpretTuff("let x = 5; match (x) { case 5 => 1; case _ => 0; }"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("never evaluates a non-matching arm", () => {
    expect(
      interpretTuff("match (false) { case true => 1 / 0; case false => 2; }"),
    ).toEqual({ ok: true, value: 2 });
  });

  test("rejects an empty case list as not exhaustive", () => {
    expect(interpretTuff("match (1) { }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: match is not exhaustive (integer matches need a '_' case to cover every value)",
    });
  });

  test("rejects an identifier where a pattern is required", () => {
    expect(interpretTuff("match (1) { case x => 1; }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 17: expected a pattern (a pattern is an integer literal, a boolean literal, or '_')",
    });
  });

  test("lets duplicate patterns fall through to the first match", () => {
    expect(
      interpretTuff(
        "match (true) { case true => 1; case true => 2; case false => 3; }",
      ),
    ).toEqual({ ok: true, value: 1 });
  });
});
