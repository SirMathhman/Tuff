import type { Token } from "../../../lexer/tokenize.ts";
import type { Cursor } from "../cursor.ts";

/** How an `if` at statement position is parsed: as a statement, as an expression, or as an error when its branches differ. */
export type IfShape = "statement" | "mixed" | "elseIf" | "expression";

/**
 * Reports whether a token is a brace of the given kind.
 * @param token The token to check, if any.
 * @param brace The brace character.
 * @returns True if the token is that brace.
 */
function isBrace(token: Token | undefined, brace: "{" | "}"): boolean {
  return token?.kind === "brace" && token.brace === brace;
}

/**
 * Finds the index of the parenthesis that closes the one opened at an index.
 * @param tokens The tokens being parsed.
 * @param open Index of the opening parenthesis.
 * @returns The index of the matching closing parenthesis, or undefined if the source never closes it.
 */
function closingParenOf(tokens: Token[], open: number): number | undefined {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind !== "paren") continue;

    if (token.paren === "(") depth++;
    else {
      depth--;
      if (depth === 0) return i;
    }
  }
  return undefined;
}

/**
 * Finds the `else` that pairs with an `if` whose first branch starts at an index, skipping nested groups and ifs.
 * @param tokens The tokens being parsed.
 * @param start Index of the first token of the first branch.
 * @returns The index of the else, or undefined if a semicolon or an unmatched closer comes first.
 */
function elseAfter(tokens: Token[], start: number): number | undefined {
  let depth = 0;
  let pendingIfs = 0;

  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) return undefined;

    if (token.kind === "paren" || token.kind === "brace") {
      const opens = token.kind === "paren" ? token.paren === "(" : token.brace === "{";
      depth += opens ? 1 : -1;
      if (depth < 0) return undefined;
      continue;
    }
    if (depth > 0) continue;
    if (token.kind === "semicolon") return undefined;
    if (token.kind === "if") pendingIfs++;

    if (token.kind === "else") {
      if (pendingIfs === 0) return i;
      pendingIfs--;
    }
  }
  return undefined;
}

/**
 * Reports whether the brace at an index opens a block that ends as a statement.
 * @param tokens The tokens being parsed.
 * @param index Index of the token that may open the block.
 * @returns True if the token opens a block statement.
 */
function opensBlockStatement(tokens: Token[], index: number): boolean {
  if (!isBrace(tokens[index], "{")) return false;
  const close = closingBraceOf(tokens, index);
  return close !== undefined && endsAsStatement(tokens, close);
}

/**
 * Classifies an `if` at statement position by its branches: both statement blocks, both expressions, or mixed.
 * @param tokens The tokens being parsed.
 * @param index Index of the `if` keyword.
 * @returns The shape. An `if` that is malformed is an expression, so the expression parser reports the error.
 */
export function ifShape(tokens: Token[], index: number): IfShape {
  const open = tokens[index + 1];
  if (open?.kind !== "paren" || open.paren !== "(") return "expression";
  const close = closingParenOf(tokens, index + 1);
  if (close === undefined) return "expression";

  const thenStart = close + 1;
  let thenStatement = false;
  let elseAt: number | undefined;

  if (isBrace(tokens[thenStart], "{")) {
    const thenClose = closingBraceOf(tokens, thenStart);
    if (thenClose === undefined) return "expression";
    thenStatement = endsAsStatement(tokens, thenClose);
    elseAt = tokens[thenClose + 1]?.kind === "else" ? thenClose + 1 : undefined;
  } else {
    elseAt = elseAfter(tokens, thenStart);
  }
  if (elseAt === undefined) return "expression";

  if (tokens[elseAt + 1]?.kind === "if") return thenStatement ? "elseIf" : "expression";

  const elseStatement = opensBlockStatement(tokens, elseAt + 1);
  if (thenStatement !== elseStatement) return "mixed";
  return thenStatement ? "statement" : "expression";
}

/**
 * Finds the brace that closes the brace opened at an index.
 * @param tokens The tokens being parsed.
 * @param open Index of the opening brace.
 * @returns The index of the matching closing brace, or undefined if the source never closes it.
 */
export function closingBraceOf(tokens: Token[], open: number): number | undefined {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind !== "brace") continue;

    if (token.brace === "{") depth++;
    else {
      depth--;
      if (depth === 0) return i;
    }
  }
  return undefined;
}

/**
 * Reports whether a block ends with a statement: a semicolon comes right before its closing brace,
 * or the block ends with a nested block that does.
 * @param tokens The tokens being parsed.
 * @param close Index of the block's closing brace.
 * @returns True if the block ends as a statement.
 */
export function endsAsStatement(tokens: Token[], close: number): boolean {
  const before = tokens[close - 1];
  if (before?.kind === "semicolon") return true;
  if (before?.kind === "brace" && before.brace === "}") return endsAsStatement(tokens, close - 1);
  return false;
}

/**
 * Reports whether the brace at the cursor opens a block statement rather than a block expression.
 * @param cursor The read position, at the opening brace.
 * @returns True if the block ends as a statement.
 */
export function startsBlockStatement(cursor: Cursor): boolean {
  const close = closingBraceOf(cursor.tokens, cursor.index);
  return close !== undefined && endsAsStatement(cursor.tokens, close);
}









