import type { Token } from "../../../lexer/tokens.ts";
import type { Cursor } from "../base/cursor";
import { ifShape, startsBlockStatement } from "./shape";

/**
 * Reports whether the token at an index is of a given bracket kind.
 * @param tokens The tokens.
 * @param index Index of the token to check.
 * @param bracket The bracket character.
 * @returns True if that token is the bracket.
 */
export function isBracket(tokens: Token[], index: number, bracket: "[" | "]"): boolean {
  const token = tokens[index];
  return token?.kind === "bracket" && token.bracket === bracket;
}

/**
 * Reports whether a module path starts at an index: a name, then one or more `::name`, then a field read `.name`, as in lib::bar.x.
 * A path without the field read is an enum variant, such as Color::Red, so it does not start a module path.
 * @param tokens The tokens.
 * @param index Index of the first name's token.
 * @returns True if a module path starts there.
 */
export function startsModulePath(tokens: Token[], index: number): boolean {
  let next = index + 1;
  while (tokens[next]?.kind === "doubleColon" && tokens[next + 1]?.kind === "identifier") next += 2;
  return next > index + 1 && tokens[next]?.kind === "dot" && tokens[next + 1]?.kind === "identifier";
}

/**
 * Reports whether a statement that starts with a name is an assignment to one of its fields or elements, `name.field = ...`
 * or `name[index] = ...`: at least one accessor, then `=`.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the statement assigns to a field or element.
 */
export function startsPlaceAssignment(tokens: Token[], index: number): boolean {
  let next = index + 1;
  let accessors = 0;

  for (let end = accessorEnd(tokens, next); end !== undefined; end = accessorEnd(tokens, next)) {
    next = end;
    accessors++;
  }
  return accessors > 0 && (tokens[next]?.kind === "equals" || tokens[next]?.kind === "compoundAssign");
}

/**
 * Finds the index just past the accessor that starts at an index: a field, `.name`, or an element, `[index]`.
 * @param tokens The tokens.
 * @param index Index of the accessor's first token.
 * @returns The index after the accessor, or undefined if no accessor starts there.
 */
export function accessorEnd(tokens: Token[], index: number): number | undefined {
  if (tokens[index]?.kind === "dot" && tokens[index + 1]?.kind === "identifier") return index + 2;
  if (!isBracket(tokens, index, "[")) return undefined;

  let depth = 0;

  for (let i = index; i < tokens.length; i++) {
    if (isBracket(tokens, i, "[")) depth++;
    if (isBracket(tokens, i, "]")) depth--;
    if (depth === 0) return i + 1;
  }
  return undefined;
}

/**
 * Reports whether a name is followed by an opening parenthesis, which starts a call.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the name starts a call.
 */
export function startsCall(tokens: Token[], index: number): boolean {
  const next = tokens[index + 1];
  return next?.kind === "paren" && next.paren === "(";
}

/**
 * Reports whether a name is followed by two colons, which starts a variant such as Color::Red.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the name starts a variant.
 */
export function startsVariant(tokens: Token[], index: number): boolean {
  return tokens[index + 1]?.kind === "doubleColon";
}

/**
 * Reports whether a name is followed by a brace and a field initialiser, `Name { field :`, which starts a struct literal.
 * A brace after a name on its own, as in `match x { ... }`, does not.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the name starts a struct literal.
 */
export function startsStructLiteral(tokens: Token[], index: number): boolean {
  if (!isBrace(tokens, index + 1, "{")) return false;
  if (isBrace(tokens, index + 2, "}")) return true;
  return tokens[index + 2]?.kind === "identifier" && tokens[index + 3]?.kind === "colon";
}

/**
 * Reports whether the token at an index is a brace of the given character.
 * @param tokens The tokens.
 * @param index Index of the token to check.
 * @param brace The brace character.
 * @returns True if that token is the brace.
 */
export function isBrace(tokens: Token[], index: number, brace: "{" | "}"): boolean {
  const token = tokens[index];
  return token?.kind === "brace" && token.brace === brace;
}

/**
 * Reports whether the tokens at a position begin a function written as an expression, `(name : ...` or `() : ...` or `() => ...`.
 * A parenthesis followed by a parameter name and a colon can never be a group, so this lookahead is unambiguous.
 * @param tokens The tokens of the source.
 * @param index The index of the token that may open the function.
 * @returns True if the parenthesis at the index opens a parameter list.
 */
export function startsParenFunction(tokens: Token[], index: number): boolean {
  const open = tokens[index];
  if (open?.kind !== "paren" || open.paren !== "(") return false;
  const first = tokens[index + 1];
  const second = tokens[index + 2];
  if (first?.kind === "identifier") return second?.kind === "colon";
  if (first?.kind === "paren" && first.paren === ")") return second?.kind === "colon" || second?.kind === "arrow";
  return false;
}

/**
 * Reports whether the next tokens start a statement: a let declaration, an assignment `name =`, `*name =`,
 * a block statement, or an if whose branches are statement blocks.
 * @param cursor The read position.
 * @returns True if the next statement is a declaration, an assignment, a block or an if statement.
 */
export function startsStatement(cursor: Cursor): boolean {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "let" || token?.kind === "out") return true;
  const next = cursor.tokens[cursor.index + 1];

  if (token?.kind === "identifier") {
    return next?.kind === "equals" || next?.kind === "compoundAssign" || startsPlaceAssignment(cursor.tokens, cursor.index);
  }
  if (token?.kind === "fn") return next?.kind === "identifier";
  if (token?.kind === "struct" || token?.kind === "enum" || token?.kind === "type") return true;

  if (token?.kind === "op" && token.op === "*" && next?.kind === "identifier") {
    return cursor.tokens[cursor.index + 2]?.kind === "equals";
  }
  if (token?.kind === "brace" && token.brace === "{") return startsBlockStatement(cursor);
  if (token?.kind === "if") return ifShape(cursor.tokens, cursor.index) !== "expression";
  if (token?.kind === "while") return true;
  return false;
}

/**
 * Reports whether the token at an index opens a parenthesis, which after a call starts another call of the function it returns.
 * @param tokens The tokens.
 * @param index Index of the token.
 * @returns True if an opening parenthesis is there.
 */
export function startsInvocation(tokens: Token[], index: number): boolean {
  const next = tokens[index];
  return next?.kind === "paren" && next.paren === "(";
}
