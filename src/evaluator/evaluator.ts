import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, MAX_DEPTH, MAX_ITERATIONS, type DepthBudget } from "../depth.ts";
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

/** A discriminated-union member selector: `{ kind: K }`. */
interface KindSelector<K extends string> {
  /** The discriminant tag to select. */
  kind: K;
}

/** A statement node narrowed to a specific kind. */
type NodeOf<K extends StatementNode["kind"]> = Extract<StatementNode, KindSelector<K>>;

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

/** A fully collapsed reference pointing at the underlying variable slot. */
interface ResolvedReference {
  /** The environment containing the underlying variable. */
  env: Environment;
  /** The underlying variable name. */
  name: string;
  /** Whether the underlying binding is mutable. */
  mutable: boolean;
}

/**
 * Collapses a chain of references into the single underlying variable slot.
 * Shared by reads, writes, and reference creation so all three paths traverse
 * chains identically. Mutability is derived from the underlying binding.
 * @param value - The value to resolve; must be a Reference.
 * @returns The resolved slot or a diagnostic error.
 */
function resolveChain(value: Reference): Result<ResolvedReference, Diagnostic> {
  let current = value;
  // Bound the chain walk so a self-referential cycle cannot loop forever.
  for (let hops = 0; hops <= MAX_DEPTH; hops++) {
    const binding = lookupVariable(current.env, current.name);
    if (binding === undefined) {
      return Err({ message: `Dangling reference to '${current.name}'` });
    }
    if (typeof binding.value === "object" && binding.value !== null && "env" in binding.value) {
      current = binding.value as Reference;
      continue;
    }
    return Ok({ env: current.env, name: current.name, mutable: binding.mutable });
  }
  return Err({ message: `Reference chain too deep (max ${MAX_DEPTH})` });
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
  const resolved = resolveChain(value);
  if (!resolved.ok) return resolved;
  const binding = lookupVariable(resolved.value.env, resolved.value.name);
  if (binding === undefined) {
    return Err({ message: `Dangling reference to '${resolved.value.name}'` });
  }
  return resolveValue(binding.value);
}

/**
 * Evaluates a variable declaration statement.
 * @param node - The declaration node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalVariableDecl(
  node: NodeOf<"variableDecl">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
  const value = evaluateNode(node.init, budget, env);
  if (!value.ok) return value;
  env.variables.set(node.name, { value: value.value, mutable: node.mutable });
  return Ok(value.value);
}

/**
 * Evaluates a simple assignment statement.
 * @param node - The assignment node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalAssign(
  node: NodeOf<"assign">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

/**
 * Applies a compound assignment operator to the current and new values.
 * @param operator - The compound assignment operator.
 * @param left - The current value of the variable.
 * @param right - The value being combined.
 * @returns The combined value or a diagnostic error.
 */
function applyCompoundOperator(
  operator: "+" | "-" | "*" | "/" | "%",
  left: number,
  right: number,
): Result<number, Diagnostic> {
  switch (operator) {
    case "+":
      return Ok(left + right);
    case "-":
      return Ok(left - right);
    case "*":
      return Ok(left * right);
    case "/":
      return right === 0 ? Err({ message: "Division by zero" }) : Ok(Math.trunc(left / right));
    case "%":
      return right === 0
        ? Err({ message: "Modulo by zero" })
        : Ok(Math.trunc(left) % Math.trunc(right));
  }
}

/**
 * Evaluates a compound assignment statement.
 * @param node - The compound assignment node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalCompoundAssign(
  node: NodeOf<"compoundAssign">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

  const combined = applyCompoundOperator(node.operator, binding.value, value.value);
  if (!combined.ok) return combined;
  binding.value = combined.value;
  return Ok(binding.value);
}

/**
 * Evaluates a dereference assignment statement (*target = value).
 * @param node - The dereference assignment node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalDerefAssign(
  node: NodeOf<"derefAssign">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

  // Collapse the full reference chain so writes land on the underlying slot.
  const resolved = resolveChain(targetValue);
  if (!resolved.ok) return resolved;
  const refBinding = lookupVariable(resolved.value.env, resolved.value.name);
  if (refBinding === undefined) {
    return Err({ message: `Dangling reference to '${resolved.value.name}'` });
  }
  if (!refBinding.mutable) {
    return Err({
      message: `Cannot assign through mutable reference to immutable variable '${resolved.value.name}'`,
    });
  }
  refBinding.value = value.value;

  return Ok(value.value);
}

/**
 * Evaluates a variable reference statement.
 * @param node - The variable reference node.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalVariableRef(
  node: NodeOf<"variableRef">,
  env: Environment,
): Result<InternalValue, Diagnostic> {
  const binding = lookupVariable(env, node.name);
  if (binding === undefined) {
    return Err({ message: `Undefined variable '${node.name}'` });
  }
  return Ok(binding.value);
}

/**
 * Evaluates a reference-taking expression (&x or &mut x).
 * @param node - The reference node.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalRef(node: NodeOf<"ref">, env: Environment): Result<InternalValue, Diagnostic> {
  let currentEnv: Environment | undefined = env;
  while (currentEnv) {
    const binding = currentEnv.variables.get(node.name);
    if (binding !== undefined) {
      // If the binding holds a reference, collapse the whole chain to the
      // underlying variable via the shared resolver.
      if (typeof binding.value === "object" && binding.value !== null && "env" in binding.value) {
        const resolved = resolveChain(binding.value as Reference);
        if (!resolved.ok) return resolved;
        if (node.mutable && !resolved.value.mutable) {
          return Err({
            message: `Cannot create mutable reference to immutable variable '${node.name}'`,
          });
        }
        return Ok({
          env: resolved.value.env,
          name: resolved.value.name,
          mutable: resolved.value.mutable,
        });
      }

      if (node.mutable && !binding.mutable) {
        return Err({
          message: `Cannot create mutable reference to immutable variable '${node.name}'`,
        });
      }
      return Ok({ env: currentEnv, name: node.name, mutable: binding.mutable });
    }
    currentEnv = currentEnv.parent;
  }
  return Err({ message: `Undefined variable '${node.name}'` });
}

/**
 * Evaluates a dereference expression (*operand).
 * @param node - The dereference node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalDeref(
  node: NodeOf<"deref">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
  const operandResult = evaluateNode(node.operand, budget, env);
  if (!operandResult.ok) return operandResult;
  const value = operandResult.value;
  if (typeof value === "number") {
    return Err({ message: "Cannot dereference a non-reference value" });
  }
  return resolveValue(value);
}

/**
 * Evaluates an if-else expression.
 * @param node - The if-else node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalIfElse(
  node: NodeOf<"ifElse">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

/**
 * Evaluates an if statement. Statements produce no value, so the result is 0.
 * @param node - The if statement node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalIfStatement(
  node: NodeOf<"ifStatement">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

  if (isTruthy || node.alternate !== undefined) {
    const branchToEvaluate = isTruthy ? node.consequent : node.alternate!;
    const result = evaluateNode(branchToEvaluate, budget, env);
    depthExit(budget);
    if (!result.ok) return result;
  } else {
    depthExit(budget);
  }
  // Statements produce no value
  return Ok(0);
}

/**
 * Evaluates a while loop statement. The condition must evaluate to a boolean.
 * Loops produce no value, so the result is 0.
 * @param node - The while node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalWhile(
  node: NodeOf<"while">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
  if (!depthEnter(budget)) {
    return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
  }
  let iterations = 0;
  while (true) {
    const conditionResult = evaluateNode(node.condition, budget, env);
    if (!conditionResult.ok) {
      depthExit(budget);
      return conditionResult;
    }
    if (!isBoolean(conditionResult.value)) {
      depthExit(budget);
      return Err({ message: "While condition must be a boolean" });
    }
    if (!conditionResult.value.value) break;

    const bodyResult = evaluateNode(node.body, budget, env);
    if (!bodyResult.ok) {
      depthExit(budget);
      return bodyResult;
    }
    iterations++;
    if (iterations > MAX_ITERATIONS) {
      depthExit(budget);
      return Err({ message: `While loop exceeded maximum iteration count (${MAX_ITERATIONS})` });
    }
  }
  depthExit(budget);
  // Statements produce no value
  return Ok(0);
}

/**
 * Evaluates a block statement.
 * @param node - The block node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalBlock(
  node: NodeOf<"block">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

/**
 * Evaluates a unary negation expression.
 * @param node - The unary node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalUnary(
  node: NodeOf<"unary">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

/**
 * Evaluates a comparison binary expression.
 * @param operator - The comparison operator.
 * @param left - The left operand value.
 * @param right - The right operand value.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalComparison(
  operator: "==" | "!=" | "<" | "<=" | ">" | ">=",
  left: InternalValue,
  right: InternalValue,
): Result<InternalValue, Diagnostic> {
  const leftIsBool = isBoolean(left);
  const rightIsBool = isBoolean(right);
  const leftIsNum = typeof left === "number";
  const rightIsNum = typeof right === "number";

  if ((leftIsBool && rightIsNum) || (leftIsNum && rightIsBool)) {
    return Err({ message: "Cannot compare boolean with number" });
  }

  switch (operator) {
    case "==":
      if (leftIsBool && rightIsBool) {
        return Ok({
          kind: "boolean",
          value: (left as BooleanValue).value === (right as BooleanValue).value,
        });
      }
      return Ok({ kind: "boolean", value: left === right });
    case "!=":
      if (leftIsBool && rightIsBool) {
        return Ok({
          kind: "boolean",
          value: (left as BooleanValue).value !== (right as BooleanValue).value,
        });
      }
      return Ok({ kind: "boolean", value: left !== right });
    default: {
      if (!leftIsNum || !rightIsNum) {
        return Err({ message: "Ordering comparisons require numeric operands" });
      }
      const l = left as number;
      const r = right as number;
      switch (operator) {
        case "<":
          return Ok({ kind: "boolean", value: l < r });
        case "<=":
          return Ok({ kind: "boolean", value: l <= r });
        case ">":
          return Ok({ kind: "boolean", value: l > r });
        case ">=":
          return Ok({ kind: "boolean", value: l >= r });
        default:
          return Err({ message: `Unknown comparison operator: ${operator}` });
      }
    }
  }
}

/**
 * Evaluates an arithmetic binary expression.
 * @param operator - The arithmetic operator.
 * @param left - The left operand value.
 * @param right - The right operand value.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalArithmetic(
  operator: "+" | "-" | "*" | "/" | "%",
  left: InternalValue,
  right: InternalValue,
): Result<InternalValue, Diagnostic> {
  if (typeof left !== "number" || typeof right !== "number") {
    return Err({ message: "Arithmetic operations require numeric operands" });
  }
  return applyCompoundOperator(operator, left, right);
}

/**
 * Evaluates a binary expression.
 * @param node - The binary node.
 * @param budget - Depth budget for tracking recursion.
 * @param env - Environment for variable bindings.
 * @returns The evaluation result containing either an internal value or a diagnostic error.
 */
function evalBinary(
  node: NodeOf<"binary">,
  budget: DepthBudget,
  env: Environment,
): Result<InternalValue, Diagnostic> {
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

  const comparisonOperators: readonly string[] = ["==", "!=", "<", "<=", ">", ">="];
  const result = comparisonOperators.includes(node.operator)
    ? evalComparison(
        node.operator as "==" | "!=" | "<" | "<=" | ">" | ">=",
        left.value,
        right.value,
      )
    : evalArithmetic(node.operator as "+" | "-" | "*" | "/" | "%", left.value, right.value);

  depthExit(budget);
  return result;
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
    case "variableDecl":
      return evalVariableDecl(node, budget, env);
    case "assign":
      return evalAssign(node, budget, env);
    case "compoundAssign":
      return evalCompoundAssign(node, budget, env);
    case "derefAssign":
      return evalDerefAssign(node, budget, env);
    case "literal":
      return Ok(node.value);
    case "booleanLiteral":
      return Ok({ kind: "boolean", value: node.value });
    case "variableRef":
      return evalVariableRef(node, env);
    case "ref":
      return evalRef(node, env);
    case "deref":
      return evalDeref(node, budget, env);
    case "ifElse":
      return evalIfElse(node, budget, env);
    case "ifStatement":
      return evalIfStatement(node, budget, env);
    case "while":
      return evalWhile(node, budget, env);
    case "block":
      return evalBlock(node, budget, env);
    case "unary":
      return evalUnary(node, budget, env);
    case "binary":
      return evalBinary(node, budget, env);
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
