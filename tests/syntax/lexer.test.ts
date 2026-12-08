import { describe, expect, test } from "bun:test";
import { tokenize } from "../../src/parser/lexer.ts";

describe("tokenize", () => {
  test("tokenizes numbers and operators", () => {
    const result = tokenize("1 + 2");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toEqual(["number", "operator", "number"]);
  });

  test("recognizes keywords", () => {
    const result = tokenize("let mut x = 1; if (x) {} else {} while (x) {}");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toContain("while");
  });

  test("recognizes the break keyword", () => {
    const result = tokenize("while (true) { break; }");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toContain("break");
  });

  test("recognizes the continue keyword", () => {
    const result = tokenize("while (true) { continue; }");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toContain("continue");
  });

  test("recognizes match and case keywords", () => {
    const result = tokenize("match (x) { case 1 => 2; }");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const kinds = result.value.map((t) => t.kind);
    expect(kinds).toContain("match");
    expect(kinds).toContain("case");
  });

  test("recognizes the is keyword", () => {
    const result = tokenize("true is Bool");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toEqual(["boolean", "is", "identifier"]);
  });

  test("tokenizes the arrow and wildcard", () => {
    const result = tokenize("case _ => 1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toEqual(["case", "wildcard", "arrow", "number"]);
  });

  test("keeps leading-underscore words as identifiers", () => {
    const result = tokenize("_foo");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([{ kind: "identifier", name: "_foo", start: 0, end: 4 }]);
  });

  test("recognizes boolean literals", () => {
    const result = tokenize("true false");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { kind: "boolean", value: true, start: 0, end: 4 },
      { kind: "boolean", value: false, start: 5, end: 10 },
    ]);
  });
  test("records token positions", () => {
    const result = tokenize("12 + 3");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0]).toEqual({ kind: "number", value: 12, start: 0, end: 2 });
  });

  test("attaches integer type suffixes to numeric literals", () => {
    const result = tokenize("100U8 200 I32x");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { kind: "number", value: 100, suffix: "U8", start: 0, end: 5 },
      { kind: "number", value: 200, start: 6, end: 9 },
      { kind: "identifier", name: "I32x", start: 10, end: 14 },
    ]);
  });

  test("returns a diagnostic for unexpected characters", () => {
    const result = tokenize("@");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Unexpected character");
    expect(result.error.span).toBeDefined();
  });

  test("tokenizes two-character and compound assignment operators", () => {
    const result = tokenize("== != <= >= += -= *= /= %=");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.filter((t) => t.kind === "operator")).toHaveLength(4);
    expect(result.value.filter((t) => t.kind === "compoundAssign")).toHaveLength(5);
  });
});

describe("tokenize character literals", () => {
  test("recognizes character literals with escapes and code points", () => {
    const result = tokenize("'a' '\\n' 'é'");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { kind: "char", value: 97, start: 0, end: 3 },
      { kind: "char", value: 10, start: 4, end: 8 },
      { kind: "char", value: 233, start: 9, end: 12 },
    ]);
  });

  test("rejects an empty character literal", () => {
    const result = tokenize("''");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Empty character literal");
  });

  test("rejects an unterminated character literal", () => {
    const result = tokenize("'a");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Unterminated character literal");
  });

  test("rejects a character literal longer than one character", () => {
    const result = tokenize("'ab'");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("longer than one character");
  });

  test("rejects an unknown escape sequence in a character literal", () => {
    const result = tokenize("'\\q'");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Unknown escape sequence");
  });
});

describe("tokenize string literals", () => {
  test("recognizes string literals with escapes and code points", () => {
    const result = tokenize('"hello"');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([{ kind: "string", value: "hello", start: 0, end: 7 }]);
    const escapes = tokenize('"a\\nb"');
    expect(escapes.ok).toBe(true);
    if (!escapes.ok) return;
    expect(escapes.value).toEqual([{ kind: "string", value: "a\nb", start: 0, end: 6 }]);
  });

  test("accepts the empty string literal", () => {
    const result = tokenize('""');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([{ kind: "string", value: "", start: 0, end: 2 }]);
  });

  test("rejects an unterminated string literal", () => {
    const result = tokenize('"abc');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Unterminated string literal");
  });

  test("rejects an unknown escape sequence in a string literal", () => {
    const result = tokenize('"\\q"');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Unknown escape sequence");
  });
});

describe("tokenize floats", () => {
  test("scans a fractional literal as one float-form number", () => {
    const result = tokenize("13.0 2.5");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { kind: "number", value: 13, isFloat: true, start: 0, end: 4 },
      { kind: "number", value: 2.5, isFloat: true, start: 5, end: 8 },
    ]);
  });

  test("attaches float width suffixes to numeric literals", () => {
    const result = tokenize("13.0F32 2.5F64 7F64");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { kind: "number", value: 13, suffix: "F32", isFloat: true, start: 0, end: 7 },
      { kind: "number", value: 2.5, suffix: "F64", isFloat: true, start: 8, end: 14 },
      { kind: "number", value: 7, suffix: "F64", isFloat: true, start: 15, end: 19 },
    ]);
  });

  test("rejects an integer width suffix on a fractional literal", () => {
    const result = tokenize("13.0U8");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("fractional literal cannot carry");
    expect(result.error.span).toEqual({ start: 4, end: 6 });
  });

  test("lexes chained tuple indexes without scanning a fraction", () => {
    const result = tokenize("t.0.1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { kind: "identifier", name: "t", start: 0, end: 1 },
      { kind: "dot", start: 1, end: 2 },
      { kind: "number", value: 0, start: 2, end: 3 },
      { kind: "dot", start: 3, end: 4 },
      { kind: "number", value: 1, start: 4, end: 5 },
    ]);
  });

  test("leaves a dot with no fractional digits out of the number", () => {
    const result = tokenize("13.length");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { kind: "number", value: 13, start: 0, end: 2 },
      { kind: "dot", start: 2, end: 3 },
      { kind: "identifier", name: "length", start: 3, end: 9 },
    ]);
  });
});

describe("tokenize comments", () => {
  test("skips a single-line comment to the end of the line", () => {
    const result = tokenize("1 // two\n+ 3");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toEqual(["number", "operator", "number"]);
  });

  test("skips a multi-line comment across lines", () => {
    const result = tokenize("1 /* two\nlines */ + 3");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toEqual(["number", "operator", "number"]);
  });

  test("accepts empty comments and a comment at the end of the source", () => {
    const empty = tokenize("/**/ 1 //\n");
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.value.map((t) => t.kind)).toEqual(["number"]);
    const done = tokenize("// done");
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.value).toEqual([]);
  });

  test("rejects an unterminated multi-line comment", () => {
    const result = tokenize("1 /* x");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Unterminated multi-line comment");
    expect(result.error.span).toEqual({ start: 2, end: 6 });
  });

  test("keeps /= compound assignment distinct from a comment", () => {
    const assign = tokenize("x /= 2");
    expect(assign.ok).toBe(true);
    if (!assign.ok) return;
    expect(assign.value.map((t) => t.kind)).toEqual(["identifier", "compoundAssign", "number"]);
    // '//' greedily opens a comment, so the rest of the line is trivia.
    const comment = tokenize("x //= 2");
    expect(comment.ok).toBe(true);
    if (!comment.ok) return;
    expect(comment.value.map((t) => t.kind)).toEqual(["identifier"]);
  });

  test("does not treat comment syntax inside a string literal as a comment", () => {
    const result = tokenize('"// not a comment"');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toEqual(["string"]);
  });

  test("skips comments between adjacent tokens", () => {
    const result = tokenize("1+/*c*/2");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.kind)).toEqual(["number", "operator", "number"]);
  });
});
