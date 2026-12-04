import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** The most visible words that one section may hold, not counting its subsections. */
const WORD_LIMIT = 250;

/** The most items that one list may hold. */
const ITEM_LIMIT = 10;

const DOCUMENT = resolve(import.meta.dir, "..", "ARCHITECTURE.md");

/** One section of the document: its heading and the visible words directly under it. */
interface Section {
  heading: string;
  words: number;
}

/** Matches a list item marker: a bullet or a number followed by a period. */
const ITEM_PATTERN = /^\s*(?:[-*]|\d+\.)\s/;

/**
 * Counts the visible words in a line of Markdown, leaving out heading markers, list bullets and link URLs.
 * @param line One line of the document.
 * @returns The number of words the reader sees.
 */
function visibleWords(line: string): number {
  const text = line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#+|[-*]|\d+\.)\s*/, "")
    .trim();
  return text === "" ? 0 : text.split(/\s+/).length;
}

/**
 * Finds the sections of a document: each heading with the visible words directly under it, before the next heading of any level.
 * @param lines The lines of the document.
 * @returns The heading text and word count of each section.
 */
function sectionsOf(lines: string[]): Section[] {
  const sections: Section[] = [{ heading: "(before the first heading)", words: 0 }];

  for (const line of lines) {
    if (/^#+\s/.test(line)) {
      sections.push({ heading: line.trim(), words: 0 });
      continue;
    }
    const current = sections[sections.length - 1];
    if (current !== undefined) current.words += visibleWords(line);
  }
  return sections;
}

/**
 * Finds the lists of a document: each run of consecutive list items, counted in items.
 * @param lines The lines of the document.
 * @returns The number of items in each list.
 */
function listsOf(lines: string[]): number[] {
  const lists: number[] = [];
  let count = 0;

  for (const line of lines) {
    if (ITEM_PATTERN.test(line)) {
      count++;
      continue;
    }
    if (count > 0) lists.push(count);
    count = 0;
  }
  if (count > 0) lists.push(count);
  return lists;
}

test("no section of the architecture document exceeds the word limit", () => {
  const lines = readFileSync(DOCUMENT, "utf8").split("\n");
  const over = sectionsOf(lines).filter((section) => section.words > WORD_LIMIT);
  expect(over.map((section) => `${section.heading} (${section.words} words)`)).toEqual([]);
});

test("no list in the architecture document exceeds the item limit", () => {
  const lines = readFileSync(DOCUMENT, "utf8").split("\n");
  const over = listsOf(lines).filter((items) => items > ITEM_LIMIT);
  expect(over).toEqual([]);
});
