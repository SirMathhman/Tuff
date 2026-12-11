import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test("executeTuff('let a = [1]; let b = a; a[0]') => Err (a moved binding is dead: the read is the use-after-move defect)", () => {
  const result = executeTuff("let a = [1]; let b = a; a[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("moved");
  }
});
test("executeTuff('let a = [1]; let b = a; b[0]') => 1 (the destination owns the moved array)", () => {
  expect(executeTuff("let a = [1]; let b = a; b[0]")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('let mut a = [1]; let b = a; a = [2]; a[0]') => 2 (reassignment revives a moved binding)", () => {
  expect(executeTuff("let mut a = [1]; let b = a; a = [2]; a[0]")).toEqual({
    isOk: true,
    value: 2,
  });
});
test("executeTuff('struct A { x : I32 } let v = A { x : 3 }; let w = v; v.x') => Err (structs move too)", () => {
  const result = executeTuff(
    "struct A { x : I32 } let v = A { x : 3 }; let w = v; v.x"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('fn f(x : [I32; 1]) => x[0]; let a = [1]; f(a); a[0]') => Err (call passing moves the argument)", () => {
  const result = executeTuff(
    "fn f(x : [I32; 1]) => x[0]; let a = [1]; f(a); a[0]"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let mut b = [0]; let a = [1]; b = a; a[0]') => Err (assignment moves the source into the target)", () => {
  const result = executeTuff("let mut b = [0]; let a = [1]; b = a; a[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let a = [1]; let b = a; let c = b; b[0]') => Err (the move's kind metadata carries to the next hop)", () => {
  const result = executeTuff("let a = [1]; let b = a; let c = b; b[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let s = \"x\"; let t = s; s.length') => 1 (strings alias: they do not move)", () => {
  expect(executeTuff('let s = "x"; let t = s; s.length')).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('let a = [1]; let b = a; let c = a; 0') => Err (a moved binding cannot feed another transfer)", () => {
  const result = executeTuff("let a = [1]; let b = a; let c = a; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let a = [1]; let r = &a; let b = a; r[0]') => Err (a borrowed binding cannot move: the borrow would read moved storage)", () => {
  const result = executeTuff("let a = [1]; let r = &a; let b = a; r[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('fn g(x : [I32; 1]) => x[0]; let a = [1]; let r = &a; g(a); 0') => Err (a call argument that a live borrow names cannot move)", () => {
  const result = executeTuff(
    "fn g(x : [I32; 1]) => x[0]; let a = [1]; let r = &a; g(a); 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let a = [1]; { let r = &a; } let b = a; b[0]') => 1 (a borrow dies with its block: the later move is free)", () => {
  expect(
    executeTuff("let a = [1]; { let r = &a; } let b = a; b[0]")
  ).toEqual({ isOk: true, value: 1 });
});
