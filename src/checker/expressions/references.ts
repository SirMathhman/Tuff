import { Ok } from "../../result.ts";
import { forget } from "../proofs/proofs.ts";
import type { RefNode } from "../../parser/ast.ts";
import { emit, lookup, newLocal } from "../core/context.ts";
import type { CheckContext } from "../core/context.ts";
import { fail, type Checked } from "../core/shared.ts";
import type { RefOrigin } from "../core/ir.ts";

/**

/**
 * Checks a reference-taking expression.
 * @param context - The checking context.
 * @param node - The reference node.
 * @returns The value or a diagnostic.
 */
export function checkRef(context: CheckContext, node: RefNode): Checked {
  const found = lookup(context, node.name, node.span);
  if (!found.ok) return found;
  const { local, type, mutable } = found.value;
  if (node.mutable && !mutable) {
    return fail(
      `Cannot create mutable reference to immutable variable '${node.name}'`,
      "it was declared without 'mut'",
      `declare it as 'let mut ${node.name}' or use '&${node.name}'`,
      node.span,
    );
  }
  // A '*Str[N]' binding's length is proven on every direct write; a write
  // through a mutable reference bypasses that path, so the reference is
  // refused rather than the fact left unenforced.
  if (node.mutable && found.value.strLength !== undefined) {
    return fail(
      `Cannot take a mutable reference to '${node.name}'`,
      `its '*Str[${found.value.strLength}]' annotation demands a string of ${found.value.strLength} code points, and a write through a mutable reference bypasses the proof every direct assignment goes through`,
      `assign through '${node.name}' directly, or declare it '*Str' without a length`,
      node.span,
    );
  }
  if (node.mutable) forget(context, found.value);
  if (type.kind === "array") {
    // '&array' borrows the array's storage as a slice: the slice type carries
    // the array's element type and the borrow's mutability, and the borrow
    // instruction's loan lives on the array's local like any other.
    const temp = newLocal(context);
    emit(context, {
      kind: "borrow",
      dst: temp,
      target: local,
      mutable: node.mutable,
      span: node.span,
    });
    const origin: RefOrigin = context.position.fnDepth > 0 ? "local" : "caller";
    return Ok({
      type: { kind: "slice", mutable: node.mutable, element: type.element },
      temp,
      origin,
    });
  }
  if (type.kind === "tuple") {
    return fail(
      `Cannot take a reference to tuple '${node.name}'`,
      "references to tuples are not supported: a tuple is copied when it is read, so a reference would alias storage the language copies",
      `use the tuple directly instead of '&${node.name}'`,
      node.span,
    );
  }
  const temp = newLocal(context);
  const { span } = node;
  emit(context, { kind: "borrow", dst: temp, target: local, mutable: node.mutable, span });
  const origin: RefOrigin = context.position.fnDepth > 0 ? "local" : "caller";
  return Ok({
    type: { kind: "ref", mutable: node.mutable, inner: type },
    temp,
    origin,
  });
}
