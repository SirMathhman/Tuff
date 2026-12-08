import assert from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { tokenize } from "../../src/parser/lexer.ts";
import { parse } from "../../src/parser/parser.ts";
import { createDepthBudget } from "../../src/depth.ts";

/**
 * Parses source, failing the test when tokenizing or parsing rejects it.
 * @param source - The Tuff program text.
 * @returns The parse result for assertions.
 */
function parseSource(source: string): ReturnType<typeof parse> {
  const tokens = tokenize(source);
  expect(tokens.ok).toBe(true);
  assert(tokens.ok, "tokenize failed");
  return parse(tokens.value, createDepthBudget());
}

describe("parse functions", () => {
  test("parses a declaration with annotated parameters and a return type", () => {
    const program = parseSource("fn add(first : I32, second : I32) : I32 => first + second");
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const decl = program.value.body[0]!;
    expect(decl.kind).toBe("functionDecl");
    if (decl.kind !== "functionDecl") return;
    expect(decl.name).toBe("add");
    expect(decl.params).toHaveLength(2);
    expect(decl.params[0]!.name).toBe("first");
    expect(decl.ret?.name).toBe("I32");
  });

  test("parses a braced block body", () => {
    const program = parseSource("fn f(x : I32) : I32 => { let y = x + 1; y * 2 }");
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const decl = program.value.body[0]!;
    expect(decl.kind).toBe("functionDecl");
    if (decl.kind !== "functionDecl") return;
    expect(decl.body.kind).toBe("block");
  });

  test("parses a call into an identifier followed by arguments", () => {
    const program = parseSource("f(1, 2 + 3)");
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body[0]!.kind).toBe("call");
  });

  test("still parses a bare identifier as a variable reference", () => {
    const program = parseSource("let f = 1; f");
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body[1]!.kind).toBe("variableRef");
  });

  test("requires ';' after a declaration inside a block", () => {
    const program = parseSource("{ fn f() : I32 => 1 }");
    expect(program.ok).toBe(false);
  });

  test("rejects an unbraced declaration in a branch", () => {
    const program = parseSource("if (true) fn f() : I32 => 1 else 0");
    expect(program.ok).toBe(false);
  });

  test("rejects missing parts of a declaration", () => {
    // name, parameter list, parameter annotation, and '=>' each matter.
    expect(parseSource("fn f : I32 => 1").ok).toBe(false);
    expect(parseSource("fn f(x Int) : I32 => x").ok).toBe(false);
    expect(parseSource("fn f(x) : I32 => x").ok).toBe(false);
    expect(parseSource("fn f(x : I32) Int => x").ok).toBe(false);
    expect(parseSource("fn f(x : I32) : => x").ok).toBe(false);
  });

  test("accepts a declaration whose return type is omitted", () => {
    const program = parseSource("fn id(x : I32) => x");
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const decl = program.value.body[0];
    expect(decl?.kind === "functionDecl" && decl.ret).toBeUndefined();
  });

  test("rejects malformed argument lists", () => {
    expect(parseSource("f(1 2)").ok).toBe(false);
    expect(parseSource("f(1,)").ok).toBe(false);
    expect(parseSource("f(1").ok).toBe(false);
  });

  test("parses functions declared after their use", () => {
    const program = parseSource("add(1, 2); fn add(a : I32, b : I32) : I32 => a + b");
    expect(program.ok).toBe(true);
  });
});
