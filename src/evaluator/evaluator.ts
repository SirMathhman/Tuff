import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import type { AstNode, StatementNode, ProgramNode } from "../parser/ast.ts";

/** A boolean value wrapper to distinguish from numbers. */
interface BooleanValue {
  /** The discriminant tag for this value type. */
  readonly kind: "boolean";
  /** The boolean value. */
  value: boolean;
}

/** An internal value that can be a number, boolean, or reference. */
type InternalValue = number | BooleanValue | Reference;

/**
 * Type guard to check if a value is a BooleanValue.
 * @param value - The value to check.
 * @returns True if the value is a BooleanValue.
 */
function isBoolean(value: InternalValue): value is BooleanValue {
  return typeof value === "object" && value !== null && "kind" in value && value.kind === "boolean";
}

/** A reference to a variable in an environment. */
interface Reference {
  /** The environment containing the variable. */
  env: Environment;
  /** The variable name. */
  name: string;
  /** Whether this is a mutable reference. */
  mutable: boolean;
}

/** A variable binding with its value and mutability. */
interface Binding {
  /** The value stored in this binding. */
  value: InternalValue;
  /** Whether this binding is mutable. */
  mutable: boolean;
}

/** Environment for variable bindings with lexical scoping support. */
interface Environment {
  /** Map of variable names to their bindings. */
  variables: Map<string, Binding>;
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
 * @returns The variable binding or undefined if not found.
 */
function lookupVariable(env: Environment, name: string): Binding | undefined {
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
  if (isBoolean(value)) {
    return Err({ message: "Cannot dereference a boolean value" });
  }
  const binding = lookupVariable(value.env, value.name);
  if (binding === undefined) {
    return Err({ message: `Dangling reference to '${value.name}'` });
  }
  return resolveValue(binding.value);
}

/**
 * Evaluates a statement node and returns the internal value or a diagnostic error.
 * This is the single dispatch point handling both AstNode and StatementNode variants
 * without mutual recursion.
 * @param node - The AST node or statement to evaluate.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evaluateNode(
  node: StatementNode,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
  switch (node.kind) {
    case "variableDecl": {
      const value = evaluateNode(node.init, budget, env);
      if (!value.ok) return value;
      env.variables.set(node.name, { value: value.value, mutable: node.mutable });
      return Ok(value.value);
    }
    case "assign": {
      const binding = lookupVariable(env, node.name);
      if (binding === undefined) {
        return Err({ message: `Undefined variable '${node.name}'` });
      }
      if (!binding.mutable) {
        return Err({ message: `Cannot assign to immutable variable '${node.name}'` });
      }
      const value = evaluateNode(node.value, budget, env);
      if (!value.ok) return value;
      binding.value = value.value;
      return Ok(value.value);
    }
    case "compoundAssign": {
      const binding = lookupVariable(env, node.name);
      if (binding === undefined) {
        return Err({ message: `Undefined variable '${node.name}'` });
      }
      if (!binding.mutable) {
        return Err({ message: `Cannot assign to immutable variable '${node.name}'` });
      }
      const value = evaluateNode(node.value, budget, env);
      if (!value.ok) return value;

      // Compound assignment requires numeric operands
      if (typeof binding.value !== "number" || typeof value.value !== "number") {
        return Err({ message: "Compound assignment requires numeric operands" });
      }

      const left = binding.value;
      const right = value.value;

      switch (node.operator) {
        case "+":
          binding.value = left + right;
          break;
        case "-":
          binding.value = left - right;
          break;
        case "*":
          binding.value = left * right;
          break;
        case "/":
          if (right === 0) {
            return Err({ message: "Division by zero" });
          }
          binding.value = Math.trunc(left / right);
          break;
        case "%":
          if (right === 0) {
            return Err({ message: "Modulo by zero" });
          }
          binding.value = Math.trunc(left) % Math.trunc(right);
          break;
      }

      return Ok(binding.value);
    }
    case "derefAssign": {
      const targetResult = evaluateNode(node.target, budget, env);
      if (!targetResult.ok) return targetResult;

      const targetValue = targetResult.value;
      if (typeof targetValue === "number" || isBoolean(targetValue)) {
        return Err({ message: "Cannot assign through a non-reference value" });
      }

      if (!targetValue.mutable) {
        return Err({ message: "Cannot assign through an immutable reference" });
      }

      const value = evaluateNode(node.value, budget, env);
      if (!value.ok) return value;

      const refBinding = targetValue.env.variables.get(targetValue.name);
      if (refBinding === undefined) {
        return Err({ message: `Dangling reference to '${targetValue.name}'` });
      }
      if (!refBinding.mutable) {
        return Err({
          message: `Cannot assign through mutable reference to immutable variable '${targetValue.name}'`,
        });
      }
      refBinding.value = value.value;

      return Ok(value.value);
    }
    case "literal":
      return Ok(node.value);
    case "booleanLiteral":
      return Ok({ kind: "boolean", value: node.value });
    case "variableRef": {
      const binding = lookupVariable(env, node.name);
      if (binding === undefined) {
        return Err({ message: `Undefined variable '${node.name}'` });
      }
      return Ok(binding.value);
    }
    case "ref": {
      let currentEnv: Environment | undefined = env;
      while (currentEnv) {
        const binding = currentEnv.variables.get(node.name);
        if (binding !== undefined) {
          // If the binding holds a reference, resolve it to get the underlying reference
          if (
            typeof binding.value === "object" &&
            binding.value !== null &&
            "env" in binding.value
          ) {
            const refValue = binding.value as Reference;
            // For nested references, we need to check mutability of the original binding
            const originalBinding = lookupVariable(refValue.env, refValue.name);
            if (originalBinding === undefined) {
              return Err({ message: `Dangling reference to '${refValue.name}'` });
            }
            if (node.mutable && !originalBinding.mutable) {
              return Err({
                message: `Cannot create mutable reference to immutable variable '${node.name}'`,
              });
            }
            // Return a reference to the original variable, not the intermediate reference
            return Ok({ env: refValue.env, name: refValue.name, mutable: node.mutable });
          }

          if (node.mutable && !binding.mutable) {
            return Err({
              message: `Cannot create mutable reference to immutable variable '${node.name}'`,
            });
          }
          return Ok({ env: currentEnv, name: node.name, mutable: node.mutable });
        }
        currentEnv = currentEnv.parent;
      }
      return Err({ message: `Undefined variable '${node.name}'` });
    }
    case "deref": {
      const operandResult = evaluateNode(node.operand, budget, env);
      if (!operandResult.ok) return operandResult;
      const value = operandResult.value;
      if (typeof value === "number") {
        return Err({ message: "Cannot dereference a non-reference value" });
      }
      return resolveValue(value);
    }
    case "ifElse": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const conditionResult = evaluateNode(node.condition, budget, env);
      if (!conditionResult.ok) {
        depthExit(budget);
        return conditionResult;
      }

      let isTruthy: boolean;
      if (typeof conditionResult.value === "number") {
        isTruthy = conditionResult.value !== 0;
      } else if (isBoolean(conditionResult.value)) {
        isTruthy = conditionResult.value.value;
      } else {
        depthExit(budget);
        return Err({ message: "If condition must be a boolean or number" });
      }

      if (!isTruthy && node.alternate === undefined) {
        // No 'else' branch and condition is false: the if-else evaluates to 0
        depthExit(budget);
        return Ok(0);
      }
      const branchToEvaluate = isTruthy ? node.consequent : node.alternate!;
      const result = evaluateNode(branchToEvaluate, budget, env);
      depthExit(budget);
      return result;
    }
    case "block": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const blockEnv = createEnvironment(env);
      let lastValue: InternalValue = 0;
      for (const stmt of node.body) {
        const result = evaluateNode(stmt, budget, blockEnv);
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
      const operand = evaluateNode(node.operand, budget, env);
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
      const left = evaluateNode(node.left, budget, env);
      if (!left.ok) {
        depthExit(budget);
        return left;
      }
      const right = evaluateNode(node.right, budget, env);
      if (!right.ok) {
        depthExit(budget);
        return right;
      }
      const isComparison = ["==", "!=", "<", "<=", ">", ">="].includes(node.operator);

      if (isComparison) {
        const leftIsBool = isBoolean(left.value);
        const rightIsBool = isBoolean(right.value);
        const leftIsNum = typeof left.value === "number";
        const rightIsNum = typeof right.value === "number";

        if ((leftIsBool && rightIsNum) || (leftIsNum && rightIsBool)) {
          depthExit(budget);
          return Err({ message: "Cannot compare boolean with number" });
        }

        let result: Result<InternalValue, Diagnostic>;
        switch (node.operator) {
          case "==":
            if (leftIsBool && rightIsBool) {
              result = Ok(
                (left.value as BooleanValue).value === (right.value as BooleanValue).value ? 1 : 0,
              );
            } else {
              result = Ok(left.value === right.value ? 1 : 0);
            }
            break;
          case "!=":
            if (leftIsBool && rightIsBool) {
              result = Ok(
                (left.value as BooleanValue).value !== (right.value as BooleanValue).value ? 1 : 0,
              );
            } else {
              result = Ok(left.value !== right.value ? 1 : 0);
            }
            break;
          case "<":
          case "<=":
          case ">":
          case ">=": {
            if (!leftIsNum || !rightIsNum) {
              depthExit(budget);
              return Err({ message: "Ordering comparisons require numeric operands" });
            }
            const l = left.value as number;
            const r = right.value as number;
            switch (node.operator) {
              case "<":
                result = Ok(l < r ? 1 : 0);
                break;
              case "<=":
                result = Ok(l <= r ? 1 : 0);
                break;
              case ">":
                result = Ok(l > r ? 1 : 0);
                break;
              case ">=":
                result = Ok(l >= r ? 1 : 0);
                break;
              default:
                depthExit(budget);
                return Err({ message: `Unknown comparison operator: ${node.operator}` });
            }
            break;
          }
          default:
            depthExit(budget);
            return Err({ message: `Unknown comparison operator: ${node.operator}` });
        }
        depthExit(budget);
        return result;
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
        default:
          depthExit(budget);
          return Err({ message: `Unknown arithmetic operator: ${node.operator}` });
      }
      depthExit(budget);
      return result;
    }
  }
}

/**
 * Evaluates a program and returns the numeric result or a diagnostic error.
 * @param program - The program to evaluate.
 * @param budget - Depth budget for tracking recursion.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function evaluateProgram(
  program: ProgramNode,
  budget: DepthBudget,
): Result<number, Diagnostic> {
  const env = createEnvironment();
  let lastValue: InternalValue = 0;
  for (const stmt of program.body) {
    const result = evaluateNode(stmt, budget, env);
    if (!result.ok) return result;
    lastValue = result.value;
  }
  if (typeof lastValue === "number") {
    return Ok(lastValue);
  }
  if (isBoolean(lastValue)) {
    return Ok(lastValue.value ? 1 : 0);
  }
  return Err({ message: "Expected a numeric value, got a reference" });
}

/**
 * Evaluates an AST node and returns the numeric result or a diagnostic error.
 * @param node - The AST node to evaluate.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Optional environment for variable bindings.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function evaluate(
  node: AstNode,
  budget: DepthBudget,
  env?: Environment,
): Result<number, Diagnostic> {
  const evalEnv = env ?? createEnvironment();
  const result = evaluateNode(node, budget, evalEnv);
  if (!result.ok) return result;
  if (typeof result.value === "number") {
    return Ok(result.value);
  }
  if (isBoolean(result.value)) {
    return Ok(result.value.value ? 1 : 0);
  }
  return Err({ message: "Expected a numeric value, got a reference" });
}
