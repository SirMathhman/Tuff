import type { SourceSpan } from "./diagnostic.ts";

/** A 1-based line and column locating one character offset in a source. */
export interface Location {
  /** The 1-based line number. */
  line: number;
  /** The 1-based column, counted in characters from the start of the line. */
  column: number;
}

/**
 * Locates a character offset as a 1-based line and column. Both '\n' and
 * '\r\n' end a line, so a CRLF file counts lines the same as an LF one.
 * @param source - The full source text.
 * @param offset - The character offset to locate, clamped to the source.
 * @returns The line and column of the offset.
 */
export function locate(source: string, offset: number): Location {
  const target = Math.min(Math.max(offset, 0), source.length);
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < target; i++) {
    if (source[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: target - lineStart + 1 };
}

/**
 * Renders a span as a location line followed by the source line it starts on,
 * with a caret row underlining the span. A span running past its first line
 * is clipped to that line, and a span with no width still gets one caret.
 * @param source - The full source text the span indexes.
 * @param span - The span to render.
 * @param name - The source's name shown in the location line.
 * @returns The rendered lines, joined by newlines and without a trailing newline.
 */
export function formatLocation(source: string, span: SourceSpan, name: string): string {
  const start = Math.min(Math.max(span.start, 0), source.length);
  const { line, column } = locate(source, start);
  const lineStart = start === 0 ? 0 : source.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = source.indexOf("\n", lineStart);
  const text = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd).replace(/\r$/, "");
  const caretStart = start - lineStart;
  const caretEnd = Math.min(Math.max(span.end, start), lineStart + text.length);
  const carets = "^".repeat(Math.max(1, caretEnd - start));
  // Tabs in the prefix stay tabs so the caret lines up under a tab-indented line.
  const padding = text.slice(0, caretStart).replace(/[^\t]/g, " ");
  const gutter = " ".repeat(String(line).length);
  return [
    `  --> ${name}:${line}:${column}`,
    `${gutter} |`,
    `${line} | ${text}`,
    `${gutter} | ${padding}${carets}`,
  ].join("\n");
}
