import { describe, expect, test } from "bun:test";
import { tokenize } from "../../src/parser/lexer.ts";
import { parse } from "../../src/parser/parser.ts";
import { createDepthBudget } from "../../src/depth.ts";

describe("parse", () => {
  test("parses a program of statements", () => {
    const tokens = tokenize("let x = 1; x + 2");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body).toHaveLength(2);
    expect(program.value.body[0]!.kind).toBe("variableDecl");
    expect(program.value.body[1]!.kind).toBe("binary");
  });

  test("parses while loops", () => {
    const tokens = tokenize("while (x < 4) { x += 1; }");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body[0]!.kind).toBe("while");
  });

  const transferKeywords: ("break" | "continue")[] = ["break", "continue"];
  for (const keyword of transferKeywords) {
    test(`parses ${keyword} statements`, () => {
      const tokens = tokenize(`while (true) { ${keyword}; }`);
      expect(tokens.ok).toBe(true);
      if (!tokens.ok) return;
      const program = parse(tokens.value, createDepthBudget());
      if (!program.ok) return;
      const loop = program.value.body[0]!;
      if (loop.kind !== "while") return;
      const body = loop.body;
      if (body.kind !== "block") return;
      expect(body.body[0]!.kind).toBe(keyword);
    });

    test(`rejects ${keyword} where a value is required`, () => {
      const declared = tokenize(`let x = ${keyword};`);
      const branch = tokenize(`if (true) ${keyword} else 2`);
      expect(declared.ok && branch.ok).toBe(true);
      if (!declared.ok || !branch.ok) return;
      expect(parse(declared.value, createDepthBudget()).ok).toBe(false);
      expect(parse(branch.value, createDepthBudget()).ok).toBe(false);
    });
  }

  test("parses an is type test with pointer levels", () => {
    const tokens = tokenize("x is *mut Int");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const node = program.value.body[0]!;
    expect(node.kind).toBe("isType");
    if (node.kind !== "isType") return;
    expect(node.name).toBe("Int");
    expect(node.pointers).toEqual([{ mutable: true }]);
    expect(node.operand.kind).toBe("variableRef");
  });

  test("rejects unknown type names after is", () => {
    const tokens = tokenize("1 is Foo");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(false);
    if (program.ok) return;
    expect(program.error.message).toContain("type name");
  });
});

describe("parse separators and diagnostics", () => {
  test("requires separators after non-exempt statements", () => {
    // If constructs require ';' — adjacency is a parse error, not a silent drop
    const adjacent = tokenize("if (true) 1 2");
    expect(adjacent.ok).toBe(true);
    if (!adjacent.ok) return;
    expect(parse(adjacent.value, createDepthBudget()).ok).toBe(false);

    const swallowed = tokenize("if (true) 1 else 2 3");
    expect(swallowed.ok).toBe(true);
    if (!swallowed.ok) return;
    expect(parse(swallowed.value, createDepthBudget()).ok).toBe(false);
  });

  test("exempts blocks and while loops from trailing separators", () => {
    const blockThenStmt = tokenize("{ 1; } 2");
    expect(blockThenStmt.ok).toBe(true);
    if (!blockThenStmt.ok) return;
    const blockProgram = parse(blockThenStmt.value, createDepthBudget());
    expect(blockProgram.ok).toBe(true);

    const whileThenStmt = tokenize("while (false) {} 2");
    expect(whileThenStmt.ok).toBe(true);
    if (!whileThenStmt.ok) return;
    const whileProgram = parse(whileThenStmt.value, createDepthBudget());
    expect(whileProgram.ok).toBe(true);
  });

  test("rejects missing separator before closing brace for non-exempt statements", () => {
    const tokens = tokenize("{ 1 2 }");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    expect(parse(tokens.value, createDepthBudget()).ok).toBe(false);
  });

  test("returns a diagnostic for unexpected end of input", () => {
    const tokens = tokenize("let");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(false);
  });

  test("names the unexpected token the source spells", () => {
    const tokens = tokenize("fn get() => 100\nget()");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(false);
    if (program.ok) return;
    expect(program.error.why).toBe("identifier 'get' cannot appear here");
    expect(program.error.span).toEqual({ start: 16, end: 19 });
  });

  test("lets a function ending in '}' omit ';' before the next statement", () => {
    const tokens = tokenize("fn get() => {\n  100\n}\n\nget()");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body.map((stmt) => stmt.kind)).toEqual(["functionDecl", "call"]);
  });

  test("still requires ';' after a function whose body is an expression", () => {
    const tokens = tokenize("fn get() => 100\nget()");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value, createDepthBudget());
    expect(program.ok).toBe(false);
  });
});
