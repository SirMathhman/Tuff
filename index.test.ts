import { describe, expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

describe("interpretTuff", () => {
  test("interprets an integer literal", () => {
    expect(interpretTuff("1")).toBe(1);
  });
});
