import { expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

test("interpretTuff interprets an integer literal", () => {
  expect(interpretTuff("1")).toBe(1);
});
