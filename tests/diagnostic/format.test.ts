import { describe, expect, test } from "bun:test";
import { formatLocation, locate } from "../../src/diagnostic/format.ts";

describe("locate", () => {
  test("reports line and column for an offset on the first line", () => {
    expect(locate("abc", 2)).toEqual({ line: 1, column: 3 });
  });

  test("counts LF and CRLF line endings the same way", () => {
    expect(locate("a\nbc", 3)).toEqual({ line: 2, column: 2 });
    expect(locate("a\r\nbc", 4)).toEqual({ line: 2, column: 2 });
  });

  test("locates the start of a line and the end of input", () => {
    expect(locate("a\nb", 2)).toEqual({ line: 2, column: 1 });
    expect(locate("a\nb", 3)).toEqual({ line: 2, column: 2 });
  });

  test("clamps offsets outside the source", () => {
    expect(locate("ab", -5)).toEqual({ line: 1, column: 1 });
    expect(locate("ab", 99)).toEqual({ line: 1, column: 3 });
  });
});

describe("formatLocation", () => {
  test("shows the location, the source line, and a caret under the span", () => {
    const source = "let a = 1;\nget()";
    const text = formatLocation(source, { start: 11, end: 14 }, "prog.tuff");
    expect(text).toBe(["  --> prog.tuff:2:1", "  |", "2 | get()", "  | ^^^"].join("\n"));
  });

  test("handles CRLF files without a stray carriage return in the excerpt", () => {
    const source = "let a = 1;\r\nget()\r\n";
    const text = formatLocation(source, { start: 12, end: 15 }, "crlf.tuff");
    expect(text).toContain("  --> crlf.tuff:2:1");
    expect(text).toContain("2 | get()\n");
    expect(text).not.toContain("\r");
  });

  test("keeps tabs in the padding so the caret lines up", () => {
    const source = "fn f() => {\n\tx y\n}";
    const start = source.indexOf("y");
    const text = formatLocation(source, { start, end: start + 1 }, "tab.tuff");
    expect(text.split("\n")[3]).toBe("  | \t  ^");
  });

  test("clips a span running past its line and gives a zero-width span one caret", () => {
    const source = "ab\ncd";
    expect(formatLocation(source, { start: 1, end: 5 }, "p").split("\n")[3]).toBe("  |  ^");
    expect(formatLocation(source, { start: 3, end: 3 }, "p").split("\n")[3]).toBe("  | ^");
  });

  test("renders an empty source at line 1, column 1", () => {
    expect(formatLocation("", { start: 0, end: 0 }, "<eval>")).toContain("--> <eval>:1:1");
  });
});
