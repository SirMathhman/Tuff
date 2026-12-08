import { Ok, type Result } from "../../result.ts";
import type {
  BinaryNode,
  IfNode,
  LiteralNode,
  StatementNode,
  UnaryNode,
} from "../../parser/ast.ts";
import { emit, link, lookup, newBlock, newLocal } from "../core/context.ts";
import type { CheckContext, VariableInfo } from "../core/context.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import { BOOL, hasInferred, sameType, typeName, UNIT, type Type } from "../core/types.ts";
import { deferInference, fail, type Checked, type RefOrigin, type Value } from "../core/shared.ts";
import { adoptable, checkAdopted, numericDemand, type LiteralCore } from "./literals.ts";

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
 * Finds the variable an 'if (name != 0)' condition newly proves nonzero.
 * @param context - The checking context.
 * @param condition - The if's condition.
 * @returns The immutable variable, or undefined when nothing new is proven.
 */
function provenNonzero(context: CheckContext, condition: StatementNode): VariableInfo | undefined {
  if (condition.kind !== "binary" || condition.operator !== "!=") return undefined;
  const { left, right } = condition;
  if (left.kind !== "variableRef" || right.kind !== "literal" || right.value !== 0)
    return undefined;
  const found = lookup(context, left.name, left.span);
  if (!found.ok || found.value.mutable || context.position.nonzero.has(found.value))
    return undefined;
  return found.value;
}

/**
 * Tests whether a branch is bare numeric syntax, which can demand or adopt a
 * width.
 * @param node - The branch.
 * @returns Whether it is a literal, negation or binary operation.
 */
function isNumericSyntax(
  node: StatementNode | undefined,
): node is LiteralNode | UnaryNode | BinaryNode {
  return node?.kind === "literal" || node?.kind === "unary" || node?.kind === "binary";
}

/**
 * Finds the narrow width one branch of a valued if demands of the other, so
 * unsuffixed arithmetic there can adopt it.
 * @param context - The checking context.
 * @param node - The if node.
 * @returns The demanded width, or undefined.
 */
function branchWidth(context: CheckContext, node: IfNode): Type | undefined {
  const { consequent, alternate } = node;
  if (!isNumericSyntax(consequent) || !isNumericSyntax(alternate)) return undefined;
  return numericDemand(context, consequent) ?? numericDemand(context, alternate);
}

/**
 * Checks one branch of an if and copies a reference result into a shared temporary.
 * @param context - The checking context.
 * @param node - The branch.
 * @param core - The core checker callbacks.
 * @param width - The narrow width a sibling branch demands, if any.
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
  let value: Checked = Ok<Value>({ type: UNIT });
  if (node) {
    value =
      width !== undefined && isNumericSyntax(node) && adoptable(node)
        ? checkAdopted(core, context, node, width, "If branch")
        : core.checkNode(context, node);
  }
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
 * @returns The value or a diagnostic.
 */
export function checkIf(context: CheckContext, node: IfNode, core: LiteralCore): Checked {
  const condition = core.expectType(context, node.condition, BOOL, "If condition");
  if (!condition.ok) return condition;
  const from = context.current;
  const result = newLocal(context);
  const width = branchWidth(context, node);
  const proven = provenNonzero(context, node.condition);
  if (proven) context.position.nonzero.add(proven);
  const then = checkArm(context, node.consequent, core, width, from, result);
  if (proven) context.position.nonzero.delete(proven);
  if (!then.ok) return then;
  const other = checkArm(context, node.alternate, core, width, from, result);
  if (!other.ok) return other;

  context.current = newBlock(context);
  link(context, then.value.end, context.current);
  link(context, other.value.end, context.current);

  if (node.alternate === undefined) return Ok({ type: UNIT });
  return joinArms(context, node, then.value, other.value, result);
}
