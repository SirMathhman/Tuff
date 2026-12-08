import { describe, expect, test } from "bun:test";
import { tokenize } from "../../src/parser/lexer.ts";
import { parse } from "../../src/parser/parser.ts";

describe("parse", () => {
  test("parses a program of statements", () => {
    const tokens = tokenize("let x = 1; x + 2");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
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
    const program = parse(tokens.value);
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
      const program = parse(tokens.value);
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
      expect(parse(declared.value).ok).toBe(false);
      expect(parse(branch.value).ok).toBe(false);
    });
  }

  test("parses an is type test with pointer levels", () => {
    const tokens = tokenize("x is *mut Int");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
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
    const program = parse(tokens.value);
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
    expect(parse(adjacent.value).ok).toBe(false);

    const swallowed = tokenize("if (true) 1 else 2 3");
    expect(swallowed.ok).toBe(true);
    if (!swallowed.ok) return;
    expect(parse(swallowed.value).ok).toBe(false);
  });

  test("exempts blocks and while loops from trailing separators", () => {
    const blockThenStmt = tokenize("{ 1; } 2");
    expect(blockThenStmt.ok).toBe(true);
    if (!blockThenStmt.ok) return;
    const blockProgram = parse(blockThenStmt.value);
    expect(blockProgram.ok).toBe(true);

    const whileThenStmt = tokenize("while (false) {} 2");
    expect(whileThenStmt.ok).toBe(true);
    if (!whileThenStmt.ok) return;
    const whileProgram = parse(whileThenStmt.value);
    expect(whileProgram.ok).toBe(true);
  });

  test("rejects missing separator before closing brace for non-exempt statements", () => {
    const tokens = tokenize("{ 1 2 }");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    expect(parse(tokens.value).ok).toBe(false);
  });

  test("returns a diagnostic for unexpected end of input", () => {
    const tokens = tokenize("let");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(false);
  });

  test("names the unexpected token the source spells", () => {
    const tokens = tokenize("fn get() => 100\nget()");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(false);
    if (program.ok) return;
    expect(program.error.why).toBe("identifier 'get' cannot appear here");
    expect(program.error.span).toEqual({ start: 16, end: 19 });
  });

  test("lets a function ending in '}' omit ';' before the next statement", () => {
    const tokens = tokenize("fn get() => {\n  100\n}\n\nget()");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body.map((stmt) => stmt.kind)).toEqual(["functionDecl", "call"]);
  });

  test("still requires ';' after a function whose body is an expression", () => {
    const tokens = tokenize("fn get() => 100\nget()");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(false);
  });
});

describe("parse type aliases", () => {
  test("parses a type alias declaration and an annotation naming it", () => {
    const tokens = tokenize("type Count = I32; let x : Count = 1");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body.map((stmt) => stmt.kind)).toEqual(["typeAlias", "variableDecl"]);
  });

  test("parses aliases naming arrays, tuples, function types, pointers, and structs", () => {
    const tokens = tokenize(
      "type Row = [I32; 3]; type Pair = (I32, I32); type Op = (I32) => I32; " +
        "type P = *mut I32; struct Point { mut x : I32 } type P2 = Point;",
    );
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body.map((stmt) => stmt.kind)).toEqual([
      "typeAlias",
      "typeAlias",
      "typeAlias",
      "typeAlias",
      "structDecl",
      "typeAlias",
    ]);
  });

  test("rejects a malformed type alias declaration", () => {
    const noAssign = tokenize("type Count I32;");
    expect(noAssign.ok).toBe(true);
    if (!noAssign.ok) return;
    const first = parse(noAssign.value);
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.message).toContain("Expected '=' after type name 'Count'");
    const noName = tokenize("type = I32;");
    expect(noName.ok).toBe(true);
    if (!noName.ok) return;
    const second = parse(noName.value);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.message).toContain("Expected identifier after 'type'");
  });

  test("no longer accepts 'type' as a variable name", () => {
    const tokens = tokenize("let type = 1;");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(false);
  });

  test("rejects a lifetime sharing an alias name", () => {
    const tokens = tokenize("type Foo = I32; lifetimes Foo { 1 }");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(false);
    if (program.ok) return;
    expect(program.error.message).toContain("already a type name");
  });

  test("rejects an alias name in an is-test", () => {
    const tokens = tokenize("type Count = I32; let x = 1; x is Count");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(false);
    if (program.ok) return;
    expect(program.error.message).toContain("Expected a type name after 'is'");
  });
});

describe("parse generic functions", () => {
  test("parses type parameters on a function and type arguments on a call", () => {
    const tokens = tokenize("fn id<T>(x : T) => x; id<I32>(5)");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body.map((stmt) => stmt.kind)).toEqual(["functionDecl", "call"]);
    const decl = program.value.body[0]!;
    if (decl.kind !== "functionDecl") return;
    expect(decl.typeParams).toEqual(["T"]);
    const call = program.value.body[1]!;
    if (call.kind !== "call") return;
    expect(call.typeArgs).toEqual(["I32"]);
  });

  test("parses several type parameters and type arguments", () => {
    const tokens = tokenize("fn g<T, U>(a : T) => a; g<I32, F64>(1)");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const decl = program.value.body[0]!;
    if (decl.kind !== "functionDecl") return;
    expect(decl.typeParams).toEqual(["T", "U"]);
    const call = program.value.body[1]!;
    if (call.kind !== "call") return;
    expect(call.typeArgs).toEqual(["I32", "F64"]);
  });

  test("leaves '<' a comparison unless a generic call shape follows", () => {
    const plain = tokenize("let v = a < b; v");
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    const parsed = parse(plain.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.body[0]!.kind).toBe("variableDecl");
    // 'f < I32 > (5)' is a chained comparison today — a parse error — so the
    // lookahead reclaims it as a generic call and changes no valid program.
    const reclaimed = tokenize("let v = f < I32 > (5); v");
    expect(reclaimed.ok).toBe(true);
    if (!reclaimed.ok) return;
    const parsedReclaimed = parse(reclaimed.value);
    expect(parsedReclaimed.ok).toBe(true);
    if (!parsedReclaimed.ok) return;
    const decl = parsedReclaimed.value.body[0]!;
    expect(decl.kind).toBe("variableDecl");
    if (decl.kind !== "variableDecl") return;
    expect(decl.init.kind).toBe("call");
    if (decl.init.kind !== "call") return;
    expect(decl.init.typeArgs).toEqual(["I32"]);
  });
});

describe("parse generic type aliases", () => {
  test("parses type parameters on an alias and type arguments at a use", () => {
    const tokens = tokenize("type Pair<T> = (T, T); let p : Pair<I32> = (1, 2); p");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body.map((stmt) => stmt.kind)).toEqual([
      "typeAlias",
      "variableDecl",
      "variableRef",
    ]);
    const decl = program.value.body[0]!;
    if (decl.kind !== "typeAlias") return;
    expect(decl.typeParams).toEqual(["T"]);
    const use = program.value.body[1]!;
    if (use.kind !== "variableDecl") return;
    expect(use.annotation?.typeArgs).toEqual(["I32"]);
  });

  test("parses several type parameters and type arguments", () => {
    const tokens = tokenize("type Both<T, U> = (T, U); let b : Both<I32, F64> = (1, 2.5); b");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const decl = program.value.body[0]!;
    if (decl.kind !== "typeAlias") return;
    expect(decl.typeParams).toEqual(["T", "U"]);
    const use = program.value.body[1]!;
    if (use.kind !== "variableDecl") return;
    expect(use.annotation?.typeArgs).toEqual(["I32", "F64"]);
  });

  test("parses an instantiation in a function parameter annotation", () => {
    const tokens = tokenize("type Pair<T> = (T, T); fn f(p : Pair<I32>) => 1; f((1, 2))");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const decl = program.value.body[1]!;
    if (decl.kind !== "functionDecl") return;
    expect(decl.params[0]!.annotation.typeArgs).toEqual(["I32"]);
  });

  test("leaves '<' a condition or comparison unless an instantiation shape follows", () => {
    // A condition's bound is a constant, never a bare name, so 'I32 < 10' keeps
    // parsing as a refinement on the width.
    const refined = tokenize("let x : I32 < 10 = 5; x");
    expect(refined.ok).toBe(true);
    if (!refined.ok) return;
    const parsedRefined = parse(refined.value);
    expect(parsedRefined.ok).toBe(true);
    if (!parsedRefined.ok) return;
    const decl = parsedRefined.value.body[0]!;
    if (decl.kind !== "variableDecl") return;
    expect(decl.annotation?.typeArgs).toBeUndefined();
    expect(decl.annotation?.refinements?.length).toBe(1);
    // 'Pair < I32 >' is a refinement whose bound is not a constant — a parse
    // error — so the lookahead reclaims it as an instantiation and changes no
    // valid program.
    const reclaimed = tokenize("type Pair<T> = (T, T); let p : Pair < I32 > = (1, 2); p");
    expect(reclaimed.ok).toBe(true);
    if (!reclaimed.ok) return;
    const parsedReclaimed = parse(reclaimed.value);
    expect(parsedReclaimed.ok).toBe(true);
    if (!parsedReclaimed.ok) return;
    const use = parsedReclaimed.value.body[1]!;
    if (use.kind !== "variableDecl") return;
    expect(use.annotation?.typeArgs).toEqual(["I32"]);
  });

  test("rejects a generic instantiation in an is-test", () => {
    const alias = tokenize("type Pair<T> = (T, T); let b = true; b is Pair<I32>");
    expect(alias.ok).toBe(true);
    if (!alias.ok) return;
    const first = parse(alias.value);
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.message).toContain("Expected a type name after 'is'");
    // A base name written with type arguments leaves '<' to the expression
    // grammar, where the stray list rejects the shape.
    const base = tokenize("let b = true; b is I32<I32>");
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    const second = parse(base.value);
    expect(second.ok).toBe(false);
  });
});

describe("parse generic structs", () => {
  test("parses type parameters on a struct and type arguments on a literal", () => {
    const tokens = tokenize(
      "struct Pair<T> { mut first : T, mut second : T } let p = Pair<I32> { first : 1, second : 2 }; p.first",
    );
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    expect(program.value.body.map((stmt) => stmt.kind)).toEqual([
      "structDecl",
      "variableDecl",
      "fieldAccess",
    ]);
    const decl = program.value.body[0]!;
    if (decl.kind !== "structDecl") return;
    expect(decl.typeParams).toEqual(["T"]);
    const use = program.value.body[1]!;
    if (use.kind !== "variableDecl") return;
    if (use.init.kind !== "structLiteral") return;
    expect(use.init.typeArgs).toEqual(["I32"]);
  });

  test("parses several type parameters and type arguments", () => {
    const tokens = tokenize(
      "struct Both<T, U> { mut x : T, mut y : U } let b = Both<I32, F64> { x : 1, y : 2.5 }; b.x",
    );
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(true);
    if (!program.ok) return;
    const decl = program.value.body[0]!;
    if (decl.kind !== "structDecl") return;
    expect(decl.typeParams).toEqual(["T", "U"]);
    const use = program.value.body[1]!;
    if (use.kind !== "variableDecl") return;
    if (use.init.kind !== "structLiteral") return;
    expect(use.init.typeArgs).toEqual(["I32", "F64"]);
  });

  test("leaves '<' a comparison unless a literal shape follows", () => {
    const compared = tokenize("let a = 1; let b = 2; a < b");
    expect(compared.ok).toBe(true);
    if (!compared.ok) return;
    const parsed = parse(compared.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.body[2]!.kind).toBe("binary");
    // 'Pair < I32 > { ... }' is a chained comparison today — a parse error —
    // so the lookahead reclaims it as an instantiation and changes no valid
    // program.
    const reclaimed = tokenize("struct Pair<T> { mut x : T } let p = Pair < I32 > { x : 1 }; p.x");
    expect(reclaimed.ok).toBe(true);
    if (!reclaimed.ok) return;
    const parsedReclaimed = parse(reclaimed.value);
    expect(parsedReclaimed.ok).toBe(true);
    if (!parsedReclaimed.ok) return;
    const use = parsedReclaimed.value.body[1]!;
    if (use.kind !== "variableDecl") return;
    if (use.init.kind !== "structLiteral") return;
    expect(use.init.typeArgs).toEqual(["I32"]);
  });

  test("rejects malformed type-parameter lists on structs", () => {
    const empty = tokenize("struct Pair<> { mut x : I32 }");
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    const first = parse(empty.value);
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.message).toContain("Expected a type-parameter name");
    const duplicate = tokenize("struct Pair<T, T> { mut x : T }");
    expect(duplicate.ok).toBe(true);
    if (!duplicate.ok) return;
    const second = parse(duplicate.value);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.message).toContain("declared twice");
    const namesBase = tokenize("struct Pair<I32> { mut x : I32 }");
    expect(namesBase.ok).toBe(true);
    if (!namesBase.ok) return;
    const third = parse(namesBase.value);
    expect(third.ok).toBe(false);
    if (third.ok) return;
    expect(third.error.message).toContain("cannot use a base type, struct, or alias name");
  });
});

describe("reject generic malformations", () => {
  test("rejects malformed type-parameter lists", () => {
    const empty = tokenize("fn f<>(x : I32) => x");
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    const first = parse(empty.value);
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.message).toContain("Expected a type-parameter name");
    const duplicate = tokenize("fn f<T, T>(x : T) => x");
    expect(duplicate.ok).toBe(true);
    if (!duplicate.ok) return;
    const second = parse(duplicate.value);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.message).toContain("declared twice");
    const unclosed = tokenize("fn f<T(x : I32) => x");
    expect(unclosed.ok).toBe(true);
    if (!unclosed.ok) return;
    const third = parse(unclosed.value);
    expect(third.ok).toBe(false);
    if (third.ok) return;
    expect(third.error.message).toContain("Expected ',' or '>' between type parameters");
  });

  test("rejects type parameters naming existing types", () => {
    const base = tokenize("fn f<I32>(x : I32) => x");
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    const first = parse(base.value);
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.message).toContain("cannot use a base type, struct, or alias name");
    const viaStruct = tokenize("struct P { mut x : I32 } fn f<P>(p : P) => p");
    expect(viaStruct.ok).toBe(true);
    if (!viaStruct.ok) return;
    const second = parse(viaStruct.value);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.message).toContain("cannot use a base type, struct, or alias name");
    const viaAlias = tokenize("type A = I32; fn f<A>(x : A) => x");
    expect(viaAlias.ok).toBe(true);
    if (!viaAlias.ok) return;
    const third = parse(viaAlias.value);
    expect(third.ok).toBe(false);
    if (third.ok) return;
    expect(third.error.message).toContain("cannot use a base type, struct, or alias name");
  });

  test("rejects a type parameter in an is-test", () => {
    const tokens = tokenize("fn f<T>(x : T) => x is T");
    expect(tokens.ok).toBe(true);
    if (!tokens.ok) return;
    const program = parse(tokens.value);
    expect(program.ok).toBe(false);
    if (program.ok) return;
    expect(program.error.message).toContain("Expected a type name after 'is'");
  });

  test("rejects malformed type-parameter lists on aliases", () => {
    const empty = tokenize("type Pair<> = (I32, I32);");
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    const first = parse(empty.value);
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.message).toContain("Expected a type-parameter name");
    const duplicate = tokenize("type Pair<T, T> = (T, T);");
    expect(duplicate.ok).toBe(true);
    if (!duplicate.ok) return;
    const second = parse(duplicate.value);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.message).toContain("declared twice");
    const namesBase = tokenize("type Pair<I32> = (I32, I32);");
    expect(namesBase.ok).toBe(true);
    if (!namesBase.ok) return;
    const third = parse(namesBase.value);
    expect(third.ok).toBe(false);
    if (third.ok) return;
    expect(third.error.message).toContain("cannot use a base type, struct, or alias name");
  });
});
