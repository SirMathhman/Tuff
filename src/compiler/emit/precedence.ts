/**
 * The precedence tiers the emission respects, loosest first, mirroring
 * the parser's TIERS table: sequence, conditional and assignment, then
 * the binary operators ||, &&, equality, relational, additive, and
 * multiplicative, then unary, postfix, and primary. Conditional and
 * assignment share a tier: every value position — return, initializer,
 * argument, property, sequence element, ternary branch — takes both
 * bare, and the rule flags parens around either there. The project's
 * no-extra-parens rule rejects every paren a position does not require,
 * and the lint gate applies it to the generated code, so a subexpression
 * is wrapped only when its tier is looser than the slot's minimum. The
 * slots: a binary's left operand at the operator's tier, its right one
 * tier tighter — a same-tier right operand needs the parens for
 * associativity, and the rule never flags them — a base or callee at
 * postfix, a typeof operand at unary, a ternary's condition one tier
 * above the conditional, and an is check wraps its own form.
 */
export const TIERS = {
  sequence: 1,
  conditional: 3,
  assignment: 3,
  or: 4,
  and: 5,
  equality: 6,
  comparison: 7,
  additive: 8,
  multiplicative: 9,
  unary: 10,
  postfix: 11,
  primary: 12,
};

/**
 * The tier a binary operator's expression sits at, from the parser's
 * TIERS table.
 * @param op - the binary operator
 * @returns its precedence tier
 */
export function binaryTier(op: string): number {
  switch (op) {
    case "||":
      return TIERS.or;
    case "&&":
      return TIERS.and;
    case "==":
    case "!=":
      return TIERS.equality;
    case "<":
    case ">":
    case "<=":
    case ">=":
      return TIERS.comparison;
    case "+":
    case "-":
      return TIERS.additive;
    case "*":
    case "/":
    case "%":
      return TIERS.multiplicative;
  }
  // The parser's operator set is closed; an op outside it cannot reach
  // emission. The fallback sits at the loosest tier so an unexpected
  // op wraps maximally rather than emit too little.
  return TIERS.sequence;
}

/**
 * Wraps emitted text only when its tier is looser than the slot's
 * minimum requires.
 * @param text - the emitted expression text
 * @param tier - the expression's tier
 * @param minTier - the slot's minimum tier
 * @returns the text, parenthesized when its tier is looser than the slot
 */
export function wrapIfLooser(text: string, tier: number, minTier: number): string {
  return tier < minTier ? `(${text})` : text;
}

/**
 * Wraps an object-literal emission only where the expression stands at
 * a statement start, where a bare brace would read as a block; every
 * other position takes the literal bare, and the rule flags parens
 * around it there.
 * @param object - the emitted object-literal text
 * @param statementStart - whether the expression stands at a statement start
 * @returns the text, parenthesized at a statement start
 */
export function guardStatementStart(object: string, statementStart: boolean): string {
  return statementStart ? `(${object})` : object;
}