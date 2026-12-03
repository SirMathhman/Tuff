import { expect, test } from "bun:test";
import { interpretTuff } from "../../interpreter.ts";

/**
 * Expects a division-by-zero error at the only "/" in a source, which holds one literal division.
 * @param source The Tuff source with one "/" that divides by a literal zero.
 */
function expectLiteralDivision(source: string): void {
  expect(interpretTuff(source)).toMatchObject({ ok: false, error: { kind: "division-by-zero", position: source.indexOf("/") } });
}

test("the literal division check reaches every kind of expression", () => {
  expectLiteralDivision("!(1 / 0 == 1)");
  expectLiteralDivision("1 + 2 / 0");
  expectLiteralDivision("1 / 0 == 1");
  expectLiteralDivision("let y = { 1 / 0 }; 2");
  expectLiteralDivision("if (1 / 0 == 1) 1 else 2");
  expectLiteralDivision("if (true) 1 / 0 else 2");
  expectLiteralDivision("if (true) 2 else 1 / 0");
});

test("the literal division check reaches every kind of statement", () => {
  expectLiteralDivision("let x = 1 / 0; 2");
  expectLiteralDivision("let mut x = 0; x = 1 / 0; x");
  expectLiteralDivision("let mut x = 0; let r = &mut x; *r = 1 / 0; x");
  expectLiteralDivision("let mut x = 0; while (1 / 0 == 1) { x += 1; } x");
  expectLiteralDivision("let mut x = 0; if (false) { x = 1 / 0; } else { x = 2; } x");
  expectLiteralDivision("{ let y = 1 / 0; } 3");
});

test("the literal division check skips references and leaves a non-literal zero lazy", () => {
  expect(interpretTuff("let mut x = 1; let r = &mut x; *r = 2; x")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("let mut x = 0; while (false) { x += 1 / (0 + 0); } x")).toEqual({ ok: true, value: 0 });
});

test("the literal division check reaches a let inside an untaken if branch", () => {
  expectLiteralDivision("let mut x = 0; if (false) { let z = 1 / 0; x = 1; } else { x = 1; } x");
});

test("the literal division check reaches a while body that never runs", () => {
  expectLiteralDivision("let mut x = 0; while (false) { x += 1 / 0; } x");
  expectLiteralDivision("let mut x = 0; while (false) { let z = 1 / 0; x += 1; } x");
});
