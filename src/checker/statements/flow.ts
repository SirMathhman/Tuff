import { Ok } from "../../result.ts";
import type { BreakNode, ContinueNode, ForNode, Sequence, WhileNode } from "../../parser/ast.ts";
import type { CheckContext } from "../core/context.ts";
import { emit, link, newBlock, newLocal } from "../core/context.ts";
import { BOOL, UNIT, typeName } from "../core/types.ts";
import { fail, failCoded, isBuiltinArgs, type Checked, type Value } from "../core/shared.ts";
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
 * Checks a 'for' loop over an array or slice: the target resolves to an array
 * or slice, the loop variable binds each element (a copy, immutable) in the
 * body, and the body runs once per element. The loop's own index is internal —
 * proven below the length by construction — so no user guard is needed; the
 * flow graph carries the loop's edges, the target's element reads, and the
 * loop variable's store, which is what borrow analysis sees.
 * @param context - The checking context.
 * @param node - The for node.
 * @param core - The core checker callbacks for the target and body.
 * @returns No value, or a diagnostic.
 */
export function checkFor(context: CheckContext, node: ForNode, core: LiteralCore): Checked {
  const base = core.checkPlace(context, node.target);
  if (!base.ok) return base;
  const kind = base.value.type.kind;
  if (kind !== "array" && kind !== "slice") {
    const described =
      node.target.kind === "variableRef"
        ? `variable '${node.target.name}'`
        : "the iterated expression";
    return fail(
      "Only arrays and slices can be iterated",
      `${described} has type ${typeName(base.value.type)}, not an array or slice`,
      "iterate an array, e.g. 'for (x in xs)' where 'let xs = [1, 2, 3]'",
      node.span,
    );
  }
  // A slice's storage is the borrowed array's cell, so the loop's element and
  // length reads step through it; the builtin 'args' stores the bare argv array.
  if (kind === "slice" && !isBuiltinArgs(context, base.value)) {
    context.borrowedBases.add(node.target);
  }
  const element = base.value.type.element;

  // A later iteration runs after every write in the body, so none of the
  // body's variables stays proven inside it.
  forgetWritten(context, node);

  // The head holds the bound — for a slice, its length read — and branches to
  // the iteration block or the exit; the iteration block reads one element and
  // stores it in the loop variable, then the body runs and flows back to the
  // head for the next element.
  const head = newBlock(context);
  link(context, context.current, head);
  context.current = head;
  if (kind === "slice") {
    emit(context, { kind: "access", place: base.value.place, write: false, span: node.span });
  }
  const iteration = newBlock(context);
  link(context, head, iteration);
  context.current = iteration;
  emit(context, { kind: "access", place: base.value.place, write: false, span: node.span });
  const loopLocal = newLocal(context, node.name);
  emit(context, { kind: "store", dest: { local: loopLocal, derefs: 0 }, span: node.span });

  const body = newBlock(context);
  link(context, iteration, body);
  context.current = body;
  const exit = newBlock(context);
  context.position.loops.push({ exit, next: head });

  // The loop variable is bound to each element in the body's own scope, so it
  // shadows any enclosing name only within the body.
  const outerScope = context.scope;
  context.scope = {
    names: new Map([[node.name, { local: loopLocal, type: element, mutable: false }]]),
    locals: [],
    parent: outerScope,
  };
  const checked = core.checkNode(context, node.body);
  context.scope = outerScope;
  context.position.loops.pop();
  if (!checked.ok) return checked;

  link(context, context.current, head);
  context.current = exit;
  link(context, head, exit);
  return Ok({ type: UNIT });
}

/**
 * Checks a 'break' or 'continue' statement. Break exits the innermost enclosing
 * loop — a 'while' or a 'for' — in the same body, so it links the current block
 * to that loop's exit; continue skips to that loop's next iteration, so it links
 * to the head the loop re-tests. Outside any loop, including across a function
 * boundary, both are rejected, and a value position rejects them because they
 * produce no value.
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
        ? "break exits the innermost enclosing loop, no loop encloses this point, and a call boundary never carries a break outward"
        : "continue skips to the next iteration of the innermost enclosing loop, no loop encloses this point, and a call boundary never carries a continue outward",
      `move the '${keyword}' inside a loop body — a 'while' or a 'for' — or remove it`,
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
