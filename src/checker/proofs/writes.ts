import type { AstNode, BlockNode, IfNode, MatchNode, StatementNode } from "../../parser/ast.ts";

/**
 * Lists the nodes directly inside an expression. The switch is exhaustive, so a
 * new kind of node cannot be skipped silently.
 * @param node - An expression without branches.
 * @returns Its child nodes.
 */
function expressionChildren(
  node: Exclude<AstNode, IfNode | MatchNode | BlockNode>,
): StatementNode[] {
  switch (node.kind) {
    case "literal":
    case "booleanLiteral":
    case "charLiteral":
    case "stringLiteral":
    case "variableRef":
    case "ref":
    case "lambda":
      return [];
    case "unary":
    case "deref":
    case "isType":
      return [node.operand];
    case "binary":
      return [node.left, node.right];
    case "index":
      return [node.target, node.index];
    case "fieldAccess":
    case "tupleAccess":
      return [node.target];
    case "arrayLiteral":
    case "tupleLiteral":
      return node.elements;
    case "structLiteral":
      return node.entries.map((entry) => entry.value);
    case "call":
      return node.args;
  }
}

/**
 * Lists the nodes directly inside any node.
 * @param node - The node.
 * @returns Its child nodes.
 */
function children(node: StatementNode): StatementNode[] {
  switch (node.kind) {
    // A function body cannot reach the variables around its declaration, and
    // a lambda body writes nothing that reaches around it: captured names are
    // read-only copies, so neither body contributes written names here.
    case "functionDecl":
    case "lambda":
    case "structDecl":
    case "typeAlias":
    case "break":
    case "continue":
      return [];
    case "variableDecl":
      return [node.init];
    case "assign":
      return [node.value];
    case "compoundAssign":
    case "derefAssign":
    case "indexAssign":
    case "fieldAssign":
    case "tupleAssign":
      return [node.target, node.value];
    case "while":
      return [node.condition, node.body];
    case "for":
      return [node.target, node.body];
    case "if":
      return [node.condition, node.consequent, ...(node.alternate ? [node.alternate] : [])];
    case "match":
      return [node.scrutinee, ...node.arms.map((arm) => arm.body)];
    case "block":
      return node.body;
    default:
      return expressionChildren(node);
  }
}

/**
 * Names the variable a node itself assigns or mutably borrows.
 * @param node - The node.
 * @returns The name, or undefined when the node writes no variable directly.
 */
function writtenName(node: StatementNode): string | undefined {
  if (node.kind === "assign") return node.name;
  if (node.kind === "ref") return node.mutable ? node.name : undefined;
  if (node.kind !== "compoundAssign" || node.target.kind !== "variableRef") return undefined;
  return node.target.name;
}

/**
 * Collects the names a subtree assigns or mutably borrows.
 * @param root - The subtree.
 * @returns The names.
 */
export function writtenNames(root: StatementNode): Set<string> {
  const names = new Set<string>();
  const pending: StatementNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const name = writtenName(node);
    if (name !== undefined) names.add(name);
    pending.push(...children(node));
  }
  return names;
}
