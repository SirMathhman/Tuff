import { Ok, type Result } from "../../result.ts";
import type { IfNode, StatementNode } from "../../parser/ast.ts";
import { emit, link, newBlock, newLocal } from "../core/context.ts";
import type { CheckContext } from "../core/context.ts";
import type { CheckNodeFn } from "./match.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import { BOOL, hasInferred, sameType, typeName, UNIT, type Type } from "../core/types.ts";
import { deferInference, fail, type Checked, type RefOrigin, type Value } from "../core/shared.ts";
import type { LiteralCore } from "./literals.ts";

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
 * @param checkNode - The core checker's recursive entry point.
 * @param from - The block that jumps to the branch.
 * @param result - The temporary receiving a reference result.
 * @returns The branch value and the block it ends in.
 */
function checkArm(
  context: CheckContext,
  node: StatementNode | undefined,
  checkNode: CheckNodeFn,
  from: number,
  result: number,
): Result<ArmValue, Diagnostic> {
  context.current = newBlock(context);
  link(context, from, context.current);
  const value = node ? checkNode(context, node) : Ok<Value>({ type: UNIT });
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
 * Checks an if construct: the condition, both branches, their shared result
 * type, and where control rejoins afterwards.
 * @param context - The checking context.
 * @param node - The if node.
 * @param core - The core checker callbacks for recursion and typing.
 * @returns The value or a diagnostic.
 */
export function checkIf(context: CheckContext, node: IfNode, core: LiteralCore): Checked {
  const checkNode = core.checkNode;
  const condition = core.expectType(context, node.condition, BOOL, "If condition");
  if (!condition.ok) return condition;
  const from = context.current;
  const result = newLocal(context);
  const then = checkArm(context, node.consequent, checkNode, from, result);
  if (!then.ok) return then;
  const other = checkArm(context, node.alternate, checkNode, from, result);
  if (!other.ok) return other;

  context.current = newBlock(context);
  link(context, then.value.end, context.current);
  link(context, other.value.end, context.current);

  if (node.alternate === undefined) return Ok({ type: UNIT });
  // Inside an inference window a pinned branch type absorbs the placeholder,
  // so an anchor on any path resolves the construct regardless of order.
  let absorbedFrom: "first" | "second" | undefined;
  const firstType = then.value.type;
  const secondType = other.value.type;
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
  const single = absorbedFrom === "first" ? other.value.origin : then.value.origin;
  const origin =
    absorbedFrom === undefined
      ? mergeOrigin(then.value.origin, other.value.origin)
      : (single ?? "local");
  return type.kind === "ref" || type.kind === "slice"
    ? Ok({ type, temp: result, origin })
    : Ok({ type });
}
