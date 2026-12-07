import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { createDepthBudget, depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import type { AstNode, StatementNode, ProgramNode } from "../parser/ast.ts";

/** Environment for variable bindings with lexical scoping support. */
interface Environment {
  /** Map of variable names to their values. */
  variables: Map<string, number>;
  /** Parent environment for nested scopes. */
  parent?: Environment;
}

/**
 * Creates a new empty environment.
 * @param parent - Optional parent environment for nested scopes.
 * @returns A fresh environment with no variables.
 */
function createEnvironment(parent?: Environment): Environment {
  return { variables: new Map(), parent };
}

/**
 * Looks up a variable in the environment chain.
 * @param env - The environment to search.
 * @param name - The variable name to find.
 * @returns The variable value or undefined if not found.
 */
function lookupVariable(env: Environment, name: string): number | undefined {
  if (env.variables.has(name)) {
    return env.variables.get(name);
  }
  return env.parent ? lookupVariable(env.parent, name) : undefined;
}

/**
 * Evaluates a program and returns the numeric result or a diagnostic error.
 * @param program - The program to evaluate.
 * @param budget - Optional depth budget for tracking recursion.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function evaluateProgram(
  program: ProgramNode,
  budget = createDepthBudget(),
): Result<number, Diagnostic> {
  const env = createEnvironment();
  let lastValue = 0;
  for (const stmt of program.body) {
    const result = evaluateStatement(stmt, budget, env);
    if (!result.ok) return result;
    lastValue = result.value;
  }
  return Ok(lastValue);
}

/**
 * Evaluates an AST node and returns the numeric result or a diagnostic error.
 * @param node - The AST node to evaluate.
 * @param budget - Optional depth budget for tracking recursion.
 * @param env - Optional environment for variable bindings.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function evaluate(
  node: AstNode,
  budget = createDepthBudget(),
  env = createEnvironment(),
): Result<number, Diagnostic> {
  switch (node.kind) {
    case "literal":
      return Ok(node.value);
    case "variableRef": {
      const value = lookupVariable(env, node.name);
      if (value === undefined) {
        return Err({ message: `Undefined variable '${node.name}'` });
      }
      return Ok(value);
    }
    case "block": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const blockEnv = createEnvironment(env);
      let lastValue = 0;
      for (const stmt of node.body) {
        const result = evaluateStatement(stmt, budget, blockEnv);
        if (!result.ok) {
          depthExit(budget);
          return result;
        }
        lastValue = result.value;
      }
      depthExit(budget);
      return Ok(lastValue);
    }
    case "unary": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const operand = evaluate(node.operand, budget);
      depthExit(budget);
      if (!operand.ok) return operand;
      return Ok(-operand.value);
    }
    case "binary": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const left = evaluate(node.left, budget, env);
      if (!left.ok) {
        depthExit(budget);
        return left;
      }
      const right = evaluate(node.right, budget, env);
      if (!right.ok) {
        depthExit(budget);
        return right;
      }
      let result: Result<number, Diagnostic>;
      switch (node.operator) {
        case "+":
          result = Ok(left.value + right.value);
          break;
        case "-":
          result = Ok(left.value - right.value);
          break;
        case "*":
          result = Ok(left.value * right.value);
          break;
        case "/":
          result =
            right.value === 0
              ? Err({ message: "Division by zero" })
              : Ok(Math.trunc(left.value / right.value));
          break;
        case "%":
          result =
            right.value === 0
              ? Err({ message: "Modulo by zero" })
              : Ok(Math.trunc(left.value) % Math.trunc(right.value));
          break;
      }
      depthExit(budget);
      return result;
    }
  }
}

/**
 * Evaluates a statement and returns the numeric result or a diagnostic error.
 * @param stmt - The statement to evaluate.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
function evaluateStatement(
  stmt: StatementNode,
  budget: DepthBudget,
  env: Environment,
): Result<number, Diagnostic> {
  if (stmt.kind === "variableDecl") {
    const value = evaluate(stmt.init, budget, env);
    if (!value.ok) return value;
    env.variables.set(stmt.name, value.value);
    return Ok(value.value);
  }
  if (stmt.kind === "assign") {
    // Check if variable exists
    if (!env.variables.has(stmt.name)) {
      return Err({ message: `Undefined variable '${stmt.name}'` });
    }
    const value = evaluate(stmt.value, budget, env);
    if (!value.ok) return value;
    env.variables.set(stmt.name, value.value);
    return Ok(value.value);
  }
  return evaluate(stmt, budget, env);
}
