import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkText, main } from "../../tools/doccheck.ts";

describe("the markdown doc linter", () => {
  test("passes a clean document", () => {
    const text = [
      "# Title",
      "",
      "A short paragraph with a [link](https://example.com) in it.",
      "",
      "- one",
      "- two",
      "",
      "```bash",
      "fn add(a : Int) : Int => a",
      "```",
      "",
    ].join("\n");
    expect(checkText(text, "clean.md")).toEqual([]);
  });

  test("flags a section over the visible-word limit", () => {
    const words = Array.from({ length: 251 }, () => "word").join(" ");
    const text = `# Title\n\n## Section\n\n${words}\n`;
    const violations = checkText(text, "long.md");
    expect(violations).toHaveLength(1);
    expect(violations[0]!.what).toContain("251 visible words");
    expect(violations[0]!.line).toBe(3);
  });

  test("excludes subsections, bullet markers, and link URLs from the count", () => {
    // The parent holds 100 words; the subsection holds 251, so only the
    // subsection violates. URL and marker padding never counts.
    const parent = Array.from({ length: 100 }, () => "word").join(" ");
    const child = Array.from({ length: 250 }, () => "[a](https://b.c)").join(" ") + " extra";
    const text = `# Title\n\n${parent}\n\n## Sub\n\n${child}\n`;
    const violations = checkText(text, "nested.md");
    expect(violations).toHaveLength(1);
    expect(violations[0]!.what).toContain("251 visible words");
    expect(violations[0]!.line).toBe(5);
  });

  test("flags a list over ten items but passes exactly ten", () => {
    const items = (count: number) =>
      Array.from({ length: count }, (_, i) => `- item ${i}`).join("\n");
    expect(checkText(`# T\n\n${items(11)}\n`, "many.md")).toHaveLength(1);
    expect(checkText(`# T\n\n${items(10)}\n`, "ten.md")).toEqual([]);
  });

  test("flags mermaid and ASCII diagrams but not ordinary code", () => {
    const mermaid = checkText("# T\n\n```mermaid\ngraph TD;\nA --> B;\n```\n", "m.md");
    expect(mermaid).toHaveLength(1);
    expect(mermaid[0]!.what).toContain("mermaid");
    const ascii = checkText("# T\n\n```text\nA --> B\n```\n", "a.md");
    expect(ascii).toHaveLength(1);
    expect(ascii[0]!.what).toContain("ASCII-art arrows");
    const code = checkText("# T\n\n```ts\nconst f = (x : Int) => x;\n```\n", "c.md");
    expect(code).toEqual([]);
  });

  test("keeps fenced content out of section counts", () => {
    const words = Array.from({ length: 200 }, () => "word").join(" ");
    const text = `# T\n\n100 words: ${Array.from({ length: 100 }, () => "w").join(" ")}\n\n\`\`\`text\n${words}\n\`\`\`\n`;
    expect(checkText(text, "fenced.md")).toEqual([]);
  });

  test("main reports exit codes for clean and violating files", async () => {
    const dir = join(tmpdir(), `doccheck-${Date.now()}`);
    const clean = join(dir, "clean.md");
    const bad = join(dir, "bad.md");
    await Bun.write(clean, "# T\n\nfine\n");
    await Bun.write(bad, `# T\n\n${Array.from({ length: 251 }, () => "word").join(" ")}\n`);
    expect(await main([clean])).toBe(0);
    expect(await main([bad])).toBe(1);
  });
});
