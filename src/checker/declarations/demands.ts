import type {
  ArrayLiteralNode,
  AstNode,
  MatchNode,
  ProgramNode,
  StatementNode,
  VariableDeclNode,
} from "../../parser/ast.ts";
import type { CheckContext } from "../core/context.ts";
import { bare, isNumeric, type Type } from "../core/types.ts";
import { resolveAnnotationType } from "../core/annotations.ts";

/** The unannotated array-literal initializer each visible name currently denotes. */
type Candidates = Map<string, ArrayLiteralNode>;

/**
 * Collects the element widths an unannotated array literal is later demanded to
 * hold, keyed by the literal node. A declaration annotated with a numeric slice
 * element type ('let s: *[I32] = &array') or a numeric-typed read through the
 * array ('let y: I32 = array[0]') demands that width, an integer width or a
 * float; the declaration pass then checks the literal as if it carried the
 * annotation. Sites the walk does not model leave the literal at its default
 * width, and resolution failures are skipped because the real check reports
 * them.
 * @param context - The checking context whose demand map is filled.
 * @param program - The parsed program to walk.
 */
export function collectElementDemands(context: CheckContext, program: ProgramNode): void {
  visitSequence(program.body, new Map(), context);
}

/**
 * Walks a statement sequence in order, tracking which name denotes which
 * unannotated array-literal initializer.
 * @param body - The statements to visit.
 * @param names - The candidate bindings visible at this point.
 * @param context - The checking context.
 */
function visitSequence(
  body: readonly StatementNode[],
  names: Candidates,
  context: CheckContext,
): void {
  for (const statement of body) visitStatement(statement, names, context);
}

/**
 * Walks one statement: declarations bind or shadow candidates and may carry
 * demands, blocks and function bodies scope their declarations, and branches
 * and arms are visited with the bindings they see.
 * @param node - The statement to visit.
 * @param names - The candidate bindings visible here.
 * @param context - The checking context.
 */
function visitStatement(node: StatementNode, names: Candidates, context: CheckContext): void {
  switch (node.kind) {
    case "variableDecl":
      visitVariableDecl(node, names, context);
      return;
    case "block":
      visitSequence(node.body, new Map(names), context);
      return;
    case "if":
      visitStatement(node.consequent, names, context);
      if (node.alternate !== undefined) visitStatement(node.alternate, names, context);
      return;
    case "while":
      visitStatement(node.body, names, context);
      return;
    case "for":
      visitNested(node.target, names, context);
      visitStatement(node.body, names, context);
      return;
    case "match":
      visitMatch(node, names, context);
      return;
    case "functionDecl":
      visitNested(node.body, new Map(), context);
      return;
    default:
      return;
  }
}

/**
 * Walks a match expression, visiting each arm body with a copy of the bindings
 * it sees.
 * @param node - The match expression to visit.
 * @param names - The candidate bindings visible here.
 * @param context - The checking context.
 */
function visitMatch(node: MatchNode, names: Candidates, context: CheckContext): void {
  for (const arm of node.arms) visitNested(arm.body, new Map(names), context);
}

/**
 * Walks a body expression that may hold nested declarations, descending into
 * blocks and match expressions and ignoring every other shape.
 * @param node - The body expression to visit.
 * @param names - The candidate bindings visible here.
 * @param context - The checking context.
 */
function visitNested(node: AstNode, names: Candidates, context: CheckContext): void {
  if (node.kind === "block") visitSequence(node.body, names, context);
  else if (node.kind === "match") visitMatch(node, names, context);
}

/**
 * Walks one variable declaration. An unannotated array-literal initializer
 * becomes the visible candidate for its name; any other declaration shadows it.
 * An annotated declaration first loses its own candidate, then records any
 * demand its initializer places on a visible candidate.
 * @param node - The declaration to visit.
 * @param names - The candidate bindings visible here.
 * @param context - The checking context.
 */
function visitVariableDecl(node: VariableDeclNode, names: Candidates, context: CheckContext): void {
  if (node.annotation === undefined) {
    if (node.init.kind === "arrayLiteral") names.set(node.name, node.init);
    else names.delete(node.name);
    visitNested(node.init, new Map(names), context);
    return;
  }
  names.delete(node.name);
  recordDemand(node, names, context);
  visitNested(node.init, new Map(names), context);
}

/**
 * Records the numeric width an annotated declaration demands from a visible
 * candidate: a slice binding borrowed from it ('let s: *[I32] = &array')
 * demands the slice's element type, and a read through it ('let y: I32 =
 * array[0]') demands the declared type — either an integer width or a float.
 * The first demand recorded for a literal wins; a later conflicting site fails
 * in the real check.
 * @param node - The annotated declaration carrying the demand.
 * @param names - The candidate bindings visible here.
 * @param context - The checking context.
 */
function recordDemand(node: VariableDeclNode, names: Candidates, context: CheckContext): void {
  const annotation = node.annotation;
  if (annotation === undefined) return;
  if (annotation.slice !== undefined && node.init.kind === "ref") {
    const candidate = names.get(node.init.name);
    if (candidate === undefined) return;
    const element = resolveAnnotationType(context, annotation.slice, node.span);
    if (!element.ok || !isNumeric(element.value)) return;
    record(context, candidate, element.value);
    return;
  }
  if (node.init.kind === "index" && node.init.target.kind === "variableRef") {
    const candidate = names.get(node.init.target.name);
    if (candidate === undefined) return;
    const demanded = resolveAnnotationType(context, annotation, node.span);
    if (!demanded.ok || !isNumeric(demanded.value)) return;
    // A read demands a width only: a condition on the copy says nothing of the array.
    record(context, candidate, bare(demanded.value));
  }
}

/**
 * Records one demand, keeping the first demand a literal received so earlier
 * sites stay authoritative.
 * @param context - The checking context.
 * @param candidate - The literal the demand applies to.
 * @param element - The demanded element width.
 */
function record(context: CheckContext, candidate: ArrayLiteralNode, element: Type): void {
  if (!context.declarations.arrayDemands.has(candidate))
    context.declarations.arrayDemands.set(candidate, element);
}
