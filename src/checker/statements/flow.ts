import { Ok } from "../../result.ts";
import type { BreakNode, ContinueNode, Sequence, WhileNode } from "../../parser/ast.ts";
import type { CheckContext } from "../core/context.ts";
import { emit, link, newBlock } from "../core/context.ts";
import { BOOL, UNIT } from "../core/types.ts";
import { fail, failCoded, type Checked, type Value } from "../core/shared.ts";
import { forgetWritten, guardFacts } from "../proofs/proofs.ts";
import type { LiteralCore } from "../expressions/literals.ts";
import type { CheckNodeFn } from "../expressions/match.ts";

/**
 * Checks a while loop: the condition is re-tested in the head block, the body
 * links back to it, and transfer statements inside the body jump to the
 * loop's exit or next-iteration target.
 * @param context - The checking context.
 * @param node - The while node.
 * @param core - The core checker callbacks for the condition and body.
 * @returns The value or a diagnostic.
 */
export function checkWhile(context: CheckContext, node: WhileNode, core: LiteralCore): Checked {
  forgetWritten(context, node);
  const head = newBlock(context);
  link(context, context.current, head);
  context.current = head;
  const condition = core.expectType(context, node.condition, BOOL, "While condition");
  if (!condition.ok) return condition;
  const test = context.current;

  context.current = newBlock(context);
  link(context, test, context.current);
  // The loop's jump targets exist before the body is checked, so a 'break' or
  // 'continue' inside the body can link directly to where control resumes.
  const exit = newBlock(context);
  context.position.loops.push({ exit, next: head });
  // The body runs only after the condition holds, so its guards apply inside
  // the body; any write in the body drops the facts it undoes.
  const proven = guardFacts(context, node.condition);
  for (const fact of proven) context.position.facts.add(fact);
  const body = core.checkNode(context, node.body);
  for (const fact of proven) context.position.facts.delete(fact);
  context.position.loops.pop();
  if (!body.ok) return body;
  link(context, context.current, head);

  context.current = exit;
  link(context, test, context.current);
  return Ok({ type: UNIT });
}

/**
 * Checks a 'break' or 'continue' statement. Break exits the innermost 'while'
 * enclosing it in the same body, so it links the current block to that loop's
 * exit; continue skips to that loop's next iteration, so it links to the
 * condition re-test. Outside any loop, including across a function boundary,
 * both are rejected, and a value position rejects them because they produce
 * no value.
 * @param context - The checking context.
 * @param node - The break or continue node.
 * @returns No value, or a diagnostic.
 */
export function checkTransfer(context: CheckContext, node: BreakNode | ContinueNode): Checked {
  const keyword = node.kind;
  const targets = context.position.loops.at(-1);
  if (targets === undefined) {
    return fail(
      `'${keyword}' used outside a loop`,
      keyword === "break"
        ? "break exits the innermost enclosing 'while', no while encloses this point, and a call boundary never carries a break outward"
        : "continue skips to the next iteration of the innermost enclosing 'while', no while encloses this point, and a call boundary never carries a continue outward",
      `move the '${keyword}' inside a 'while' body, or remove it`,
      node.span,
    );
  }
  if (context.position.valuePosition) {
    return failCoded(
      "type.valuePosition",
      `'${keyword}' used where a value is required`,
      `${keyword} produces no value, and a position that must produce one cannot contain it`,
      `produce a value in that position, or move the '${keyword}' into statement position`,
      node.span,
    );
  }
  link(context, context.current, keyword === "break" ? targets.exit : targets.next);
  // Code after the transfer never runs, so lowering continues in a fresh block
  // that no edge reaches.
  context.current = newBlock(context);
  return Ok({ type: UNIT });
}

/**
 * Checks the statements of a program or block in a new scope.
 * @param context - The checking context.
 * @param node - The sequence.
 * @param checkNode - The core checker's recursive entry point.
 * @returns The value of the tail expression, or no value.
 */
export function checkSequence(
  context: CheckContext,
  node: Sequence,
  checkNode: CheckNodeFn,
): Checked {
  const parent = context.scope;
  context.scope = { names: new Map(), locals: [], parent };
  let result: Value = { type: UNIT };
  for (const [index, statement] of node.body.entries()) {
    const value = checkNode(context, statement);
    if (!value.ok) return value;
    if (node.hasTail && index === node.body.length - 1) result = value.value;
  }
  for (const local of context.scope.locals.reverse()) {
    emit(context, { kind: "drop", local, span: node.span });
  }
  context.scope = parent;
  return Ok(result);
}
