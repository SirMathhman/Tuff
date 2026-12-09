import { Ok } from "../result.ts";
import type { IsTypeNode, LambdaNode, StatementNode } from "../parser/ast.ts";
import {
  copyValue,
  createCallFrame,
  lookupCellCaptured,
  makeCell,
  makeLambdaValue,
  type Environment,
  type Evaluated,
  type LambdaValue,
  type Value,
} from "./environment.ts";

/**
 * The core evaluator callbacks lambda evaluation needs, injected so this module
 * and the main evaluator keep acyclic imports.
 */
export interface LambdaEvalCore {
  /** Evaluates any statement node under the main evaluator. */
  evaluate: (
    node: StatementNode,
    env: Environment,
    folded: ReadonlyMap<IsTypeNode, boolean>,
  ) => Evaluated;
}

/**
 * Evaluates a lambda expression into its value: the copies of the bindings the
 * body captured, taken now, and the environment the lambda was created in.
 * A capture resolves through the lexical chain — past any intermediate call
 * frame — to the binding the checker resolved, so a lambda nested inside
 * another captures exactly the names around where it is written. Composites
 * copy element-wise exactly as a read does, so the capture never shares
 * storage with the variable around it. A miss would mean the stages disagree.
 * @param node - The lambda node being created.
 * @param env - The environment the lambda expression stands in.
 * @returns The lambda value.
 */
export function evalLambda(node: LambdaNode, env: Environment): Evaluated {
  const captures = new Map<string, Value>();
  for (const name of env.lambdaCaptures?.get(node) ?? []) {
    captures.set(name, copyValue(lookupCellCaptured(env, name).value));
  }
  return Ok(makeLambdaValue(node, captures, env));
}

/**
 * Evaluates a call through a lambda value: the frame holds the captured
 * copies beneath the arguments, sealed exactly as a named function's frame is,
 * so the body resolves its parameters, its captures, the flat function table,
 * and the builtins — and nothing else. The caller has already proven the
 * callee is a lambda value.
 * @param core - The injected evaluator callbacks.
 * @param lambda - The callee value, proven to be a lambda's.
 * @param args - The evaluated argument values, in written order.
 * @param folded - The statically folded 'is' results.
 * @returns The body's tail value, or a runtime diagnostic.
 */
export function evalLambdaCall(
  core: LambdaEvalCore,
  lambda: LambdaValue,
  args: readonly Value[],
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const frame = createCallFrame(lambda.defEnv);
  for (const [name, value] of lambda.captures) {
    frame.variables.set(name, makeCell(value));
  }
  lambda.lambda.params.forEach((param, index) => {
    frame.variables.set(param.name, makeCell(args[index]!));
  });
  return core.evaluate(lambda.lambda.body, frame, folded);
}
