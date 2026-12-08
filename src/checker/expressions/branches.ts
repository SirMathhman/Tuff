import { Ok, type Result } from "../../result.ts";
import { recordRange } from "../proofs/ranges.ts";
import type { IfNode, StatementNode } from "../../parser/ast.ts";
import { emit, link, newBlock, newLocal } from "../core/context.ts";
import type { CheckContext } from "../core/context.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import { BOOL, hasInferred, sameType, typeName, UNIT, type Type } from "../core/types.ts";
import { deferInference, fail, type Checked, type RefOrigin, type Value } from "../core/shared.ts";
import { adoptable, checkAdopted, valueDemand, type LiteralCore } from "./literals.ts";
import { checkMatch } from "./match.ts";
import { guardFacts } from "../proofs/proofs.ts";
import { checkSequence } from "../statements/flow.ts";
import { depthEnter, depthExit } from "../../depth.ts";

/** The outcome of checking an if branch. */
interface ArmValue {
  /** The branch type. */
  type: Type;
  /** The block in which the branch finishes. */
  end: number;
  /** Which frame a reference-typed branch result points into. */
  origin?: RefOrigin;
}

/**
 * Checks one branch of an if and copies a reference result into a shared temporary.
 * @param context - The checking context.
 * @param node - The branch.
 * @param core - The core checker callbacks.
 * @param width - The width expected of the branch, if any.
 * @param from - The block that jumps to the branch.
 * @param result - The temporary receiving a reference result.
 * @returns The branch value and the block it ends in.
 */
function checkArm(
  context: CheckContext,
  node: StatementNode | undefined,
  core: LiteralCore,
  width: Type | undefined,
  from: number,
  result: number,
): Result<ArmValue, Diagnostic> {
  context.current = newBlock(context);
  link(context, from, context.current);
  const value = node ? core.checkExpecting(context, node, width) : Ok<Value>({ type: UNIT });
  if (!value.ok) return value;
  const { temp, type, origin } = value.value;
  if (node && temp !== undefined) {
    const dest = { local: result, derefs: 0 };
    emit(context, { kind: "store", dest, src: temp, span: node.span });
  }
  return Ok({ type, end: context.current, ...(origin === undefined ? {} : { origin }) });
}

/**
 * Merges two branch origins: a result may escape only when every branch
 * produces a caller-derived reference.
 * @param first - The consequent's origin.
 * @param second - The alternate's origin.
 * @returns 'local' when either branch may dangle, otherwise 'caller'.
 */
function mergeOrigin(first: RefOrigin | undefined, second: RefOrigin | undefined): RefOrigin {
  return first === "caller" && second === "caller" ? "caller" : "local";
}

/**
 * Decides the type and origin of a valued if from its two checked branches.
 * @param context - The checking context.
 * @param node - The if node.
 * @param then - The consequent's outcome.
 * @param other - The alternate's outcome.
 * @param result - The temporary holding a reference result.
 * @returns The value or a diagnostic.
 */
function joinArms(
  context: CheckContext,
  node: IfNode,
  then: ArmValue,
  other: ArmValue,
  result: number,
): Checked {
  // Inside an inference window a pinned branch type absorbs the placeholder,
  // so an anchor on any path resolves the construct regardless of order.
  let absorbedFrom: "first" | "second" | undefined;
  const firstType = then.type;
  const secondType = other.type;
  if (
    context.position.inferring &&
    !sameType(firstType, secondType) &&
    (hasInferred(firstType) || hasInferred(secondType))
  ) {
    if (hasInferred(firstType) && hasInferred(secondType)) return deferInference();
    absorbedFrom = hasInferred(firstType) ? "first" : "second";
  }
  const type = absorbedFrom === "first" ? secondType : firstType;
  // An absorbed survivor needs no comparison; the placeholder side spoke last.
  if (absorbedFrom === undefined && !sameType(type, secondType)) {
    return fail(
      `If branches have types ${typeName(type)} and ${typeName(secondType)}`,
      "both branches of an if with 'else' must have the same type",
      "make the branches end in values of one type, or end both with ';'",
      node.span,
    );
  }
  // An absorbed construct speaks only through its surviving branch; a merged
  // pair of concrete branches keeps the conservative both-sides rule.
  const single = absorbedFrom === "first" ? other.origin : then.origin;
  const origin =
    absorbedFrom === undefined ? mergeOrigin(then.origin, other.origin) : (single ?? "local");
  return type.kind === "ref" || type.kind === "slice"
    ? Ok({ type, temp: result, origin })
    : Ok({ type });
}

/**
 * Checks an if construct: the condition, both branches, their shared result
 * type, and where control rejoins afterwards.
 * @param context - The checking context.
 * @param node - The if node.
 * @param core - The core checker callbacks for recursion and typing.
 * @param expected - The width the surroundings expect, if any.
 * @returns The value or a diagnostic.
 */
export function checkIf(
  context: CheckContext,
  node: IfNode,
  core: LiteralCore,
  expected?: Type,
): Checked {
  const condition = core.expectType(context, node.condition, BOOL, "If condition");
  if (!condition.ok) return condition;
  const from = context.current;
  const result = newLocal(context);
  const width = expected ?? valueDemand(context, node);
  const proven = guardFacts(context, node.condition);
  for (const fact of proven) context.position.facts.add(fact);
  const then = checkArm(context, node.consequent, core, width, from, result);
  for (const fact of proven) context.position.facts.delete(fact);
  if (!then.ok) return then;
  const other = checkArm(context, node.alternate, core, width, from, result);
  if (!other.ok) return other;

  context.current = newBlock(context);
  link(context, then.value.end, context.current);
  link(context, other.value.end, context.current);

  if (node.alternate === undefined) return Ok({ type: UNIT });
  return joinArms(context, node, then.value, other.value, result);
}

/**
 * Checks a node whose surroundings expect a numeric width, passing it down
 * through blocks, 'if' branches and 'match' arms until unsuffixed arithmetic
 * adopts it. Every other shape is checked on its own.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The node to check.
 * @param width - The expected width, or undefined when nothing expects one.
 * @returns The value or a diagnostic.
 */
function checkWithWidth(
  core: LiteralCore,
  context: CheckContext,
  node: StatementNode,
  width: Type | undefined,
): Checked {
  if (width === undefined) return core.checkNode(context, node);
  if (node.kind !== "if" && node.kind !== "match" && node.kind !== "block") {
    const numeric = node.kind === "literal" || node.kind === "unary" || node.kind === "binary";
    return numeric && adoptable(node)
      ? checkAdopted(core, context, node, width, "Value")
      : core.checkNode(context, node);
  }
  // This replaces the checkNode call, so it tracks the depth budget itself.
  if (!depthEnter(context.budget)) return core.tooDeep(node.span, context.budget.max);
  let value: Checked;
  if (node.kind === "if") value = checkIf(context, node, core, width);
  else if (node.kind === "match") value = checkMatch(context, node, core, width);
  else {
    const tail = node.hasTail ? node.body.at(-1) : undefined;
    value = checkSequence(context, node, (inner, statement) =>
      statement === tail
        ? core.checkExpecting(inner, statement, width)
        : core.checkNode(inner, statement),
    );
  }
  depthExit(context.budget);
  return value;
}

/**
 * Checks a node under an expected width and records its range.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The node to check.
 * @param width - The expected width, or undefined when nothing expects one.
 * @returns The value or a diagnostic.
 */
export function checkExpecting(
  core: LiteralCore,
  context: CheckContext,
  node: StatementNode,
  width: Type | undefined,
): Checked {
  const value = checkWithWidth(core, context, node, width);
  // A node checked through 'checkNode' already holds the range its place's
  // condition gives, which its bare type here would lose.
  const joins = node.kind === "if" || node.kind === "block" || node.kind === "match";
  if (value.ok && (joins || !context.ranges.has(node))) {
    recordRange(context, node, value.value.type);
  }
  return value;
}
