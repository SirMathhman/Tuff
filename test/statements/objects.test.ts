import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";

describe("objects", () => {
  test("chains self-returning method calls on shared state", () => {
    expect(
      interpretTuff(
        "object MySingleton { let mut counter = 0; fn addOnce() : MySingleton => { counter += 1; MySingleton::this } } MySingleton::addOnce()::addOnce()::counter",
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  test("reads a field declared in an object", () => {
    expect(interpretTuff("object Foo { let mut x = 5; } Foo::x + 1")).toEqual({
      ok: true,
      value: 6,
    });
  });

  test("calls a method with arguments and reads the mutated field", () => {
    expect(
      interpretTuff(
        "object Foo { let mut x = 5; fn bump(n : Int) : Foo => { x += n; Foo::this } } Foo::bump(3)::x",
      ),
    ).toEqual({ ok: true, value: 8 });
  });

  test("persists state across separate calls through different variables", () => {
    expect(
      interpretTuff(
        "object Foo { let mut x = 5; fn bump(n : Int) : Foo => { x += n; Foo::this } } let a = Foo::bump(1); let b = Foo::bump(2); a::x + b::x",
      ),
    ).toEqual({ ok: true, value: 16 });
  });

  test("returns the singleton from a bare this in a method body", () => {
    expect(
      interpretTuff(
        "object Foo { let mut x = 5; fn getThis() : Foo => this } Foo::getThis()::x",
      ),
    ).toEqual({ ok: true, value: 5 });
  });

  test("rejects a reference to an unknown object member", () => {
    expect(interpretTuff("object Foo { let mut x = 5; } Foo::y")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 30: object 'Foo' has no member 'y' (name a member declared inside the object)",
    });
  });

  test("rejects a Name::this outside the object's own methods", () => {
    expect(interpretTuff("Foo::this")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: 'Foo::this' is only valid inside Foo's own methods (use 'Name::this' only within a method declared in object Name)",
    });
  });

  test("rejects a method call with the wrong argument count", () => {
    expect(
      interpretTuff(
        "object Foo { let mut x = 5; fn bump(n : Int) : Foo => { x += n; Foo::this } } Foo::bump(1, 2)",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 87: Foo::bump takes 1 argument, got 2 (pass one argument per parameter)",
    });
  });
});
