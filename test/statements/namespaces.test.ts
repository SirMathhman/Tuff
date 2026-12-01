import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";

describe("namespaces", () => {
  test("calls a function declared in a namespace", () => {
    expect(
      interpretTuff("namespace Foo { fn get() : Int => 100; } Foo::get()"),
    ).toEqual({ ok: true, value: 100 });
  });

  test("reads a constant declared in a namespace", () => {
    expect(
      interpretTuff("namespace Foo { let x = 7; } Foo::x + 1"),
    ).toEqual({ ok: true, value: 8 });
  });

  test("reads a boolean constant declared in a namespace", () => {
    expect(
      interpretTuff("namespace Foo { let flag = true; } if (Foo::flag) { 1 } else { 0 }"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("resolves members of a nested namespace", () => {
    expect(
      interpretTuff(
        "namespace A { namespace B { fn get() : Int => 42; } } A::B::get()",
      ),
    ).toEqual({ ok: true, value: 42 });
  });

  test("checks a qualified call's argument count", () => {
    expect(
      interpretTuff(
        "namespace Foo { fn add(a : Int, b : Int) : Int => a + b; } Foo::add(1, 2)",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("rejects a qualified call with the wrong argument count", () => {
    expect(
      interpretTuff(
        "namespace Foo { fn add(a : Int, b : Int) : Int => a + b; } Foo::add(1)",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 67: Foo::add takes 2 arguments, got 1 (pass one argument per parameter)",
    });
  });

  test("uses a struct declared in a namespace", () => {
    expect(
      interpretTuff(
        "namespace Foo { struct Point { x : Int, y : Int } } let p = Foo::Point { x : 3, y : 4 }; p.x + p.y",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("rejects a reference to an unknown namespace member", () => {
    expect(interpretTuff("namespace Foo { let x = 1; } Foo::y")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 29: undefined member 'Foo::y' (name a member declared inside the namespace before using it)",
    });
  });

  test("rejects a reference to an unknown namespace", () => {
    expect(interpretTuff("Bar::get()")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 8: undefined member 'Bar::get' (name a member declared inside the namespace before calling it)",
    });
  });

  test("rejects a mutable constant in a namespace", () => {
    expect(interpretTuff("namespace Foo { let mut x = 1; } Foo::x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 16: 'mut' is not allowed in a namespace (namespace constants are immutable: drop 'mut')",
    });
  });

  test("rejects a non-literal constant in a namespace", () => {
    expect(
      interpretTuff("let n = 1; namespace Foo { let x = n; } Foo::x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 35: namespace constants must be literal values (initialize with an integer or boolean literal, e.g. 'let x = 10;')",
    });
  });

  test("rejects a statement that is not a namespace member", () => {
    expect(
      interpretTuff("namespace Foo { while (true) { } } Foo::x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 16: only 'fn', 'struct', 'namespace', and constant 'let' are allowed in a namespace (move this statement out of the namespace body)",
    });
  });
});
