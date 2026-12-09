import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { ArithmeticOperator, AstNode, BinaryNode, UnaryNode } from "../../parser/ast.ts";
import { isFloatTypeName } from "../../type-names.ts";
import type { CheckContext, Range } from "../core/context.ts";
import { applyArithmetic } from "../../runtime/arithmetic.ts";
import { ARITHMETIC_OPERATORS, constantValue } from "../proofs/constants.ts";
import {
  isMaxQuotient,
  rejectQuotientOverflow,
  rejectUnprovenDivisor,
  rejectUnprovenOverflow,
  type Overflowable,
} from "../proofs/proofs.ts";
import { combine, known, point, typeRange } from "../proofs/ranges.ts";
import { failCoded, type Checked, type Value } from "../core/shared.ts";
import {
  FLOAT_TYPES,
  isFloatScalar,
  isNarrowInteger,
  isTypeParam,
  narrowRange,
  typeName,
  type Type,
} from "../core/types.ts";
import {
  adoptOperand,
  checkAdopted,
  defaultWidth,
  fitWidth,
  narrowOverflow,
  numericDemand,
  peekPlaceType,
  unsafeLiteral,
  type LiteralCore,
} from "./literals.ts";

/** The ranges the checked operands of a binary operation carry. */
interface OperandRanges {
  /** The left operand's range. */
  leftRange: Range | undefined;
  /** The right operand's range. */
  rightRange: Range | undefined;
}

/**
 * Rejects an operation on two constants whose result leaves its width, or the
 * safe-integer range every width is held in.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param operator - Its arithmetic operator.
 * @param target - The shared numeric type.
 * @param range - The width's bounds.
 * @returns The diagnostic, or undefined when nothing constant is out of range.
 */
function rejectConstantResult(
  context: CheckContext,
  node: BinaryNode,
  operator: ArithmeticOperator,
  target: Type,
  range: readonly [number, number],
): Result<never, Diagnostic> | undefined {
  const left = constantValue(context, node.left);
  const right = constantValue(context, node.right);
  if (left === undefined || right === undefined) return undefined;
  const folded = applyArithmetic(operator, left, right);
  if (!Number.isSafeInteger(folded)) {
    // On '/' and '%' an unsafe result can only come from a zero divisor,
    // which the divisor check already rejects.
    if (operator === "/" || operator === "%") return undefined;
    return failCoded(
      "type.overflow",
      `Integer overflow in ${left} ${operator} ${right}`,
      `the result's magnitude exceeds ${Number.MAX_SAFE_INTEGER}`,
      "use smaller constants",
      node.span,
    );
  }
  if (folded >= range[0] && folded <= range[1]) return undefined;
  return narrowOverflow(folded, typeName(target), range, node.span);
}

/**
 * Rejects an arithmetic binary whose operands fold to a constant zero
 * divisor, or whose constant operands overflow the operation's shared narrow
 * width. Every other pair folds to nothing and passes.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The shared numeric type.
 * @param operands - The ranges the operands' values carry.
 * @returns The fault's diagnostic, or undefined when the pair is sound.
 */
function rejectFoldedFaults(
  context: CheckContext,
  node: BinaryNode,
  target: Type,
  operands: OperandRanges,
): Result<never, Diagnostic> | undefined {
  const { operator } = node;
  const bound = operator === "/" && isMaxQuotient(context, node.left, node.right, target);
  if (!bound && (operator === "/" || operator === "%")) {
    const { rightRange } = operands;
    const unproven = rejectUnprovenDivisor(context, operator, node.right, node.span, rightRange);
    if (unproven !== undefined) return unproven;
  }
  if (
    operator !== "+" &&
    operator !== "-" &&
    operator !== "*" &&
    operator !== "/" &&
    operator !== "%"
  )
    return undefined;
  const range = isNarrowInteger(target) ? narrowRange(target) : undefined;
  if (range === undefined) return undefined;
  const outside = rejectConstantResult(context, node, operator, target, range);
  if (outside !== undefined) return outside;
  const { span } = node;
  if (operator === "%") return undefined;
  if (operator === "/") {
    return rejectQuotientOverflow(context, {
      ...operands,
      left: node.left,
      right: node.right,
      type: target,
      span,
    });
  }
  return rejectUnprovenOverflow(context, {
    ...operands,
    op: operator,
    left: node.left,
    right: node.right,
    type: target,
    span,
  });
}

/**
 * Finds what a checked arithmetic binary evaluates to.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The width it computes in.
 * @param operands - The ranges its operands' values carry.
 * @returns The combined range, or the width's when nothing narrows it.
 */
function resultRange(
  context: CheckContext,
  node: BinaryNode,
  target: Type,
  operands: OperandRanges,
): Range | undefined {
  const { operator } = node;
  const left = known(context, node.left, operands.leftRange);
  const right = known(context, node.right, operands.rightRange);
  const additive = operator === "+" || operator === "-" || operator === "*";
  return additive && left && right ? combine(operator, left, right) : typeRange(target);
}

/**
 * Builds the diagnostic for an arithmetic operation on an operand of the
 * symbolic kind: a type parameter names no width, so no proof of the result
 * can ever hold, and the strict rule rejects the operation outright.
 * @param operator - The operation's operator, as written; '-' for negation.
 * @param type - The operand's type-parameter type, named in the message.
 * @param span - Where the operation is written.
 * @returns The fault's diagnostic.
 */
function paramOperationFault(
  operator: string,
  type: Type,
  span: SourceSpan,
): Result<never, Diagnostic> {
  return failCoded(
    "type.overflow",
    `Overflow of ${typeName(type)} is not ruled out for '${operator}'`,
    "a type parameter names no width, so no constant, condition, or guard can prove the result fits",
    "move the operation outside the generic function, where every width is concrete",
    span,
  );
}

/**
 * Checks both operands of an arithmetic binary against their shared numeric
 * type, producing that type as the operation's result. The operands adopt
 * without individual range checks — an operation range-checks its folded
 * result, not its pieces, so '128 - 256' may lawfully yield -128 in I8.
 * An operand of the symbolic kind — a type parameter — names no width, so the
 * operation is rejected outright. Constant operands still fold for the
 * zero-divisor and overflow checks. A float-typed division records its site
 * as a runtime fact, since a truncating quotient would diverge between the
 * execution strategies.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The shared numeric type unsuffixed literals adopt.
 * @returns The checked pair's result or a diagnostic.
 */
export function checkBinaryPair(
  core: LiteralCore,
  context: CheckContext,
  node: BinaryNode,
  target: Type,
): Result<Value, Diagnostic> {
  // An operand of the symbolic kind names no width: the strict rule rejects
  // every operation on it before adoption can pick a width for the result.
  for (const side of [node.left, node.right]) {
    const found = peekPlaceType(context, side);
    if (found !== undefined && isTypeParam(found)) {
      return paramOperationFault(node.operator, found, node.span);
    }
  }
  // A float-typed division keeps its fraction: record the site so both
  // execution strategies compute it without truncation, since runtime values
  // carry no types.
  if (node.operator === "/" && isFloatScalar(target)) context.floatDivision.add(node);
  const left = adoptOperand(core, context, node.left, target, `Left operand of '${node.operator}'`);
  if (!left.ok) return left;
  const right = adoptOperand(
    core,
    context,
    node.right,
    target,
    `Right operand of '${node.operator}'`,
  );
  if (!right.ok) return right;
  const operands = { leftRange: left.value.range, rightRange: right.value.range };
  const fault = rejectFoldedFaults(context, node, target, operands);
  return fault ?? Ok({ type: target, range: resultRange(context, node, target, operands) });
}

/**
 * Adopts a compound arithmetic operand — a negation or a nested arithmetic
 * binary — against the operation's shared target. A negated suffixed literal
 * folds through the same definition the negation check uses, so '-128I8'
 * adopts I8 instead of failing on 128; a nested binary re-checks against the
 * target; a negation of anything else proves its result against the guards
 * standing. The literals module reaches this through the core callbacks, so
 * the two modules never import each other in a cycle.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The operand expression.
 * @param target - The shared numeric type.
 * @returns The adopted value, or undefined when the node is not compound.
 */
export function adoptCompoundOperand(
  core: LiteralCore,
  context: CheckContext,
  node: AstNode,
  target: Type,
): Result<Value, Diagnostic> | undefined {
  if (!(
    (node.kind === "unary" && node.operator === "-") ||
    (node.kind === "binary" && ARITHMETIC_OPERATORS.includes(node.operator))
  )) {
    return undefined;
  }
  if (node.kind === "unary") {
    const folded = negatedSuffixedLiteral(node);
    if (folded !== undefined) return folded;
  }
  let value =
    node.kind === "unary"
      ? adoptOperand(core, context, node.operand, target, `Operand of '-'`)
      : checkBinaryPair(core, context, node, target);
  if (value.ok && node.kind === "unary") {
    const { operand, span } = node;
    const leftRange = value.value.range;
    const inner = known(context, operand, leftRange);
    const range = inner ? combine("-", point(0), inner) : typeRange(target);
    const negation: Overflowable = { op: "neg", left: operand, leftRange, type: target, span };
    value = rejectUnprovenOverflow(context, negation) ?? Ok({ type: target, range });
  }
  return value;
}

/**
 * Checks unary negation. Negation folds into a directly suffixed literal, so
 * '-128I8' checks the negated value against the width; otherwise the operand
 * adopts the width it demands, defaulting to the float default when the
 * operand is float-form and 'I32' otherwise. An operand of the symbolic kind
 * — a type parameter — names no width, so the negation is rejected outright.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The negation node.
 * @returns The typed value or a diagnostic.
 */
export function checkNegation(core: LiteralCore, context: CheckContext, node: UnaryNode): Checked {
  const folded = negatedSuffixedLiteral(node);
  if (folded !== undefined) return folded;
  const operand = peekPlaceType(context, node.operand);
  if (operand !== undefined && isTypeParam(operand)) {
    return paramOperationFault("-", operand, node.span);
  }
  const target = numericDemand(context, node.operand) ?? defaultWidth(node.operand);
  const checked = checkAdopted(core, context, node, target, "Cannot negate: operand");
  return checked.ok ? Ok({ type: target }) : checked;
}

/**
 * Folds a negated directly suffixed literal into its declared width — the one
 * definition both the negation check and operand adoption share.
 * @param node - The unary node.
 * @returns The typed value or an out-of-range diagnostic, or undefined when
 * the operand is not a directly suffixed literal.
 */
function negatedSuffixedLiteral(node: UnaryNode): Checked | undefined {
  const { operand } = node;
  if (operand.kind !== "literal" || operand.suffix === undefined) return undefined;
  const { suffix } = operand;
  // A negated float-form literal takes its width as written: '-13.0F32' is
  // the F32 value -13, and no range check applies to floats.
  if (isFloatTypeName(suffix)) return Ok({ type: FLOAT_TYPES[suffix] });
  if (!Number.isSafeInteger(-operand.value)) return unsafeLiteral(node.span);
  return fitWidth(-operand.value, suffix, node.span);
}
