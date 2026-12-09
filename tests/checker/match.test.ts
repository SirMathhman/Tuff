import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("executeTuff match expressions", () => {
  test("selects the first matching arm", () => {
    expect(executeTuff("let x = match (true) { case true => 1; case _ => 2; }; x")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("match (false) { case true => 1; case _ => 2; }")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("matches number literals in order", () => {
    expect(executeTuff("match (2) { case 1 => 10; case 2 => 20; case _ => 0; }")).toEqual({
      ok: true,
      value: 20,
    });
    expect(executeTuff("match (9) { case 1 => 10; case 2 => 20; case _ => 0; }")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("requires an exhaustive match", () => {
    const result = executeTuff("match (true) { case true => 1; }");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("not exhaustive");
      expect(result.error.detail).toBe("match.notExhaustive");
    }
  });

  test("accepts both bool cases as exhaustive", () => {
    expect(executeTuff("let b = true; match (b) { case true => 1; case false => 0; }")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("match (true) { case true => 1; case false => 0; }")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("let b = true; match (b) { case false => 1; case true => 0; }")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("matches character patterns", () => {
    expect(executeTuff("let c = 'a'; match (c) { case 'a' => 1; case _ => 0; }")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("let c = 'b'; match (c) { case 'a' => 1; case _ => 0; }")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("rejects a char pattern that disagrees with the scrutinee type", () => {
    const result = executeTuff("match (1) { case 'a' => 1; case _ => 0; }");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.detail).toBe("match.patternTypeMismatch");
  });

  test("rejects a duplicate character arm", () => {
    const result = executeTuff(
      "let c = 'a'; match (c) { case 'a' => 1; case 'a' => 2; case _ => 0; }",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.detail).toBe("match.duplicateArm");
  });

  test("rejects patterns that disagree with the scrutinee type", () => {
    const result = executeTuff("match (1) { case true => 1; case _ => 2; }");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.detail).toBe("match.patternTypeMismatch");
  });

  test("requires every arm to have the same type", () => {
    const result = executeTuff("match (1) { case 1 => true; case _ => 2; }");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.detail).toBe("match.armTypeMismatch");
  });

  test("rejects a duplicate arm", () => {
    const result = executeTuff(
      "let c : I32 = 1; match (c) { case 1 => 1; case 1 => 2; case _ => 0; }",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.detail).toBe("match.duplicateArm");
      expect(result.error.message).toContain("Duplicate match arm");
    }
  });

  test("rejects an arm after the wildcard", () => {
    const result = executeTuff("let c : I32 = 1; match (c) { case _ => 1; case 1 => 2; }");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.detail).toBe("match.unreachableArm");
      expect(result.error.message).toContain("Unreachable match arm");
    }
  });

  test("requires at least one arm", () => {
    expect(executeTuff("match (1) { }").ok).toBe(false);
  });
});
