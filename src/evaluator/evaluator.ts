import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { createDepthBudget, depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import type { AstNode, StatementNode, ProgramNode } from "../parser/ast.ts";

/** An internal value that can be either a number or a reference. */
type InternalValue = number | Reference;

/** A reference to a variable in an environment. */
interface Reference {
  /** The environment containing the variable. */
  env: Environment;
  /** The variable name. */
  name: string;
  /** Whether this is a mutable reference. */
  mutable: boolean;
}

/** Environment for variable bindings with lexical scoping support. */
interface Environment {
  /** Map of variable names to their values. */
  variables: Map<string, InternalValue>;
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
function lookupVariable(env: Environment, name: string): InternalValue | undefined {
  if (env.variables.has(name)) {
    return env.variables.get(name);
  }
  return env.parent ? lookupVariable(env.parent, name) : undefined;
}

/**
 * Resolves a value by following references until reaching a non-reference value.
 * @param value - The value to resolve.
 * @returns The resolved numeric value.
 */
function resolveValue(value: InternalValue): Result<number, Diagnostic> {
  if (typeof value === "number") {
    return Ok(value);
  }
  // It's a reference - look up the actual value
  const referenced = lookupVariable(value.env, value.name);
  if (referenced === undefined) {
    return Err({ message: `Dangling reference to '${value.name}'` });
  }
  return resolveValue(referenced);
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
  let lastValue: InternalValue = 0;
  for (const stmt of program.body) {
    const result = evaluateStatement(stmt, budget, env);
    if (!result.ok) return result;
    lastValue = result.value;
  }
  if (typeof lastValue === "number") {
    return Ok(lastValue);
  }
  return Err({ message: "Expected a numeric value, got a reference" });
}

/**
 * Evaluates an AST node and returns the internal value or a diagnostic error.
 * @param node - The AST node to evaluate.
 * @param budget - Optional depth budget for tracking recursion.
 * @param env - Optional environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evaluateInternal(
  node: AstNode,
  budget = createDepthBudget(),
  env = createEnvironment(),
): Result<InternalValue, Diagnostic> {
  switch (node.kind) {
    case "literal":
      return Ok(node.value);
    case "variableRef": {
      const value = lookupVariable(env, node.name);
      if (value === undefined) {
        return Err({ message: `Undefined variable '${node.name}'` });
      }
      // Return the value as-is without resolving references
      // References should only be resolved when explicitly dereferenced
      return Ok(value);
    }
    case "ref": {
      // Find the environment that contains this variable and create a reference to it
      let currentEnv: Environment | undefined = env;
      while (currentEnv) {
        if (currentEnv.variables.has(node.name)) {
          return Ok({ env: currentEnv, name: node.name, mutable: node.mutable });
        }
        currentEnv = currentEnv.parent;
      }
      return Err({ message: `Undefined variable '${node.name}'` });
    }
    case "deref": {
      // Evaluate the operand which should give us a reference, then dereference it
      const operandResult = evaluateInternal(node.operand, budget, env);
      if (!operandResult.ok) return operandResult;
      const value = operandResult.value;
      if (typeof value === "number") {
        return Err({ message: "Cannot dereference a non-reference value" });
      }
      return resolveValue(value);
    }
    case "block": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const blockEnv = createEnvironment(env);
      let lastValue: InternalValue = 0;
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
      const operand = evaluateInternal(node.operand, budget, env);
      depthExit(budget);
      if (!operand.ok) return operand;
      if (typeof operand.value !== "number") {
        return Err({ message: "Cannot negate a non-numeric value" });
      }
      return Ok(-operand.value);
    }
    case "binary": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const left = evaluateInternal(node.left, budget, env);
      if (!left.ok) {
        depthExit(budget);
        return left;
      }
      const right = evaluateInternal(node.right, budget, env);
      if (!right.ok) {
        depthExit(budget);
        return right;
      }
      if (typeof left.value !== "number" || typeof right.value !== "number") {
        depthExit(budget);
        return Err({ message: "Arithmetic operations require numeric operands" });
      }
      let result: Result<InternalValue, Diagnostic>;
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
  const result = evaluateInternal(node, budget, env);
  if (!result.ok) return result;
  if (typeof result.value === "number") {
    return Ok(result.value);
  }
  return Err({ message: "Expected a numeric value, got a reference" });
}

/**
 * Evaluates a statement and returns the internal value or a diagnostic error.
 * @param stmt - The statement to evaluate.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evaluateStatement(
  stmt: StatementNode,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
  if (stmt.kind === "variableDecl") {
    const value = evaluateInternal(stmt.init, budget, env);
    if (!value.ok) return value;
    // Store the value as-is (could be a number or a reference)
    env.variables.set(stmt.name, value.value);
    return Ok(value.value);
  }
  if (stmt.kind === "assign") {
    // Check if variable exists
    if (!env.variables.has(stmt.name)) {
      return Err({ message: `Undefined variable '${stmt.name}'` });
    }
    const value = evaluateInternal(stmt.value, budget, env);
    if (!value.ok) return value;
    env.variables.set(stmt.name, value.value);
    return Ok(value.value);
  }
  if (stmt.kind === "derefAssign") {
    // Evaluate the target expression which should give us a reference
    const targetResult = evaluateInternal(stmt.target, budget, env);
    if (!targetResult.ok) return targetResult;
    
    const targetValue = targetResult.value;
    if (typeof targetValue === "number") {
      return Err({ message: "Cannot assign through a non-reference value" });
    }
    
    // Check if the reference is mutable
    if (!targetValue.mutable) {
      return Err({ message: "Cannot assign through an immutable reference" });
    }
    
    // Evaluate the value to assign
    const value = evaluateInternal(stmt.value, budget, env);
    if (!value.ok) return value;
    
    // Assign through the reference
    const refEnv = targetValue.env;
    if (!refEnv.variables.has(targetValue.name)) {
      return Err({ message: `Dangling reference to '${targetValue.name}'` });
    }
    refEnv.variables.set(targetValue.name, value.value);
    
    return Ok(value.value);
  }
  return evaluateInternal(stmt, budget, env);
}
