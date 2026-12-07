import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import type {
  ArithmeticOperator,
  AstNode,
  BinaryNode,
  IsTypeNode,
  MatchNode,
  PatternNode,
  ProgramNode,
  Sequence,
  StatementNode,
  WhileNode,
} from "../parser/ast.ts";
import { createEnvironment, lookupCell } from "./environment.ts";
import type { Cell, Environment, Value } from "./environment.ts";

/** Limits a host may impose on execution. */
export interface ExecuteOptions {
  /** Maximum iterations of any single loop. Unlimited when omitted. */
  maxIterations?: number;
}

/** An evaluated value or a runtime diagnostic. */
type Evaluated = Result<Value, Diagnostic>;

/**
 * Applies an arithmetic operator.
 * @param operator - The operator.
 * @param left - The left operand.
 * @param right - The right operand.
 * @param span - The source of the operation.
 * @returns The result or a runtime diagnostic.
 */
function arithmetic(
  operator: ArithmeticOperator,
  left: number,
  right: number,
  span: SourceSpan,
): Result<number, Diagnostic> {
  if (right === 0 && (operator === "/" || operator === "%")) {
    return Err(
      diagnostic(
        operator === "/" ? "Division by zero" : "Modulo by zero",
        `the right side of '${left} ${operator} 0' evaluated to zero`,
        "guard the operation with 'if (divisor != 0)'",
        span,
      ),
    );
  }
  const operations = {
    "+": () => left + right,
    "-": () => left - right,
    "*": () => left * right,
    "/": () => Math.trunc(left / right),
    "%": () => left % right,
  };
  const result = operations[operator]();
  if (!Number.isSafeInteger(result)) {
    return Err(
      diagnostic(
        `Integer overflow in ${left} ${operator} ${right}`,
        `the result's magnitude exceeds ${Number.MAX_SAFE_INTEGER}`,
        "keep intermediate values within that range",
        span,
      ),
    );
  }
  // Adding zero turns -0 into 0.
  return Ok(result + 0);
}

/**
 * Evaluates a binary expression. References compare by target.
 * @param node - The binary node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @returns The result or a runtime diagnostic.
 */
function evalBinary(node: BinaryNode, options: ExecuteOptions, env: Environment): Evaluated {
  const left = evaluate(node.left, options, env);
  if (!left.ok) return left;
  const right = evaluate(node.right, options, env);
  if (!right.ok) return right;
  const a = left.value;
  const b = right.value;
  switch (node.operator) {
    case "==":
      return Ok(a === b);
    case "!=":
      return Ok(a !== b);
    case "<":
      return Ok((a as number) < (b as number));
    case "<=":
      return Ok((a as number) <= (b as number));
    case ">":
      return Ok((a as number) > (b as number));
    case ">=":
      return Ok((a as number) >= (b as number));
    default:
      return arithmetic(node.operator, a as number, b as number, node.span);
  }
}

/**
 * Tests whether a pattern matches a scrutinee value. The checker guarantees
 * the pattern's type agrees with the scrutinee, so only equality is needed.
 * @param pattern - The arm pattern.
 * @param value - The scrutinee value.
 * @returns True when the pattern matches.
 */
function patternMatches(pattern: PatternNode, value: Value): boolean {
  if (pattern.kind === "wildcardPattern") return true;
  return pattern.value === value;
}

/**
 * Evaluates a match expression: the first arm whose pattern matches wins.
 * Exhaustiveness is checked statically, so a match always finds an arm.
 * @param node - The match node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @returns The matched arm's value, or a runtime diagnostic.
 */
function evalMatch(node: MatchNode, options: ExecuteOptions, env: Environment): Evaluated {
  const scrutinee = evaluate(node.scrutinee, options, env);
  if (!scrutinee.ok) return scrutinee;
  for (const arm of node.arms) {
    if (patternMatches(arm.pattern, scrutinee.value)) {
      return evaluate(arm.body, options, env);
    }
  }
  // Unreachable: the checker requires an exhaustive match.
  return Err(
    diagnostic(
      "No match arm applied",
      "the checker should have required an exhaustive match",
      "report this as an internal fault",
      node.span,
    ),
  );
}

/**
 * Evaluates an 'is' type test. The result is folded statically by the checker,
 * because runtime values carry no type information and cannot distinguish '&T'
 * from '&mut T'. The operand is still evaluated so its runtime behaviour, such
 * as division by zero, is preserved.
 * @param node - The is-type node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @returns The folded boolean result, or a runtime diagnostic from the operand.
 */
function evalIsType(node: IsTypeNode, options: ExecuteOptions, env: Environment): Evaluated {
  const operand = evaluate(node.operand, options, env);
  if (!operand.ok) return operand;
  return Ok(node.result === true);
}

/**
 * Evaluates a while loop.
 * @param node - The while node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @returns No value, or a runtime diagnostic.
 */
function evalWhile(node: WhileNode, options: ExecuteOptions, env: Environment): Evaluated {
  const limit = options.maxIterations ?? Infinity;
  for (let iterations = 0; ; iterations++) {
    const condition = evaluate(node.condition, options, env);
    if (!condition.ok) return condition;
    if (!condition.value) return Ok(undefined);
    if (iterations >= limit) {
      return Err(
        diagnostic(
          `While loop exceeded maximum iteration count (${limit})`,
          "the host limits loop iterations",
          "make the loop terminate sooner or raise maxIterations",
          node.span,
        ),
      );
    }
    const body = evaluate(node.body, options, env);
    if (!body.ok) return body;
  }
}

/**
 * Evaluates the statements of a program or block in a new scope.
 * @param node - The sequence.
 * @param options - Host limits.
 * @param env - The enclosing bindings.
 * @returns The tail value, or no value.
 */
function evalSequence(node: Sequence, options: ExecuteOptions, env: Environment): Evaluated {
  const scope = createEnvironment(env);
  let last: Value;
  for (const statement of node.body) {
    const result = evaluate(statement, options, scope);
    if (!result.ok) return result;
    last = result.value;
  }
  return Ok(node.hasTail ? last : undefined);
}

/**
 * Finds the cell named by a variable or by a dereference of a reference value.
 * @param node - The place expression.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @returns The cell or a runtime diagnostic.
 */
function evalPlace(
  node: AstNode,
  options: ExecuteOptions,
  env: Environment,
): Result<Cell, Diagnostic> {
  if (node.kind === "variableRef") return Ok(lookupCell(env, node.name));
  if (node.kind !== "deref") return evaluate(node, options, env) as Result<Cell, Diagnostic>;
  const operand = evalPlace(node.operand, options, env);
  if (!operand.ok) return operand;
  // A variable or dereference names a cell holding the reference; other
  // expressions already evaluate to the referenced cell.
  const isPlace = node.operand.kind === "variableRef" || node.operand.kind === "deref";
  return Ok(isPlace ? (operand.value.value as Cell) : operand.value);
}

/**
 * Evaluates the value of an expression, then stores it.
 * @param source - The value expression.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param store - Receives the value.
 * @returns No value, or a runtime diagnostic.
 */
function evalStore(
  source: AstNode,
  options: ExecuteOptions,
  env: Environment,
  store: (value: Value) => Evaluated,
): Evaluated {
  const value = evaluate(source, options, env);
  return value.ok ? store(value.value) : value;
}

/**
 * Evaluates a checked statement or expression.
 * @param node - The node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @returns The value or a runtime diagnostic.
 */
function evaluate(node: StatementNode, options: ExecuteOptions, env: Environment): Evaluated {
  switch (node.kind) {
    case "literal":
    case "booleanLiteral":
      return Ok(node.value);
    case "variableRef":
      return Ok(lookupCell(env, node.name).value);
    case "ref":
      return Ok(lookupCell(env, node.name));
    case "deref": {
      const cell = evalPlace(node, options, env);
      return cell.ok ? Ok(cell.value.value) : cell;
    }
    case "unary":
      return evalStore(node.operand, options, env, (value) => Ok(0 - (value as number)));
    case "binary":
      return evalBinary(node, options, env);
    case "if":
      return evalStore(node.condition, options, env, (condition) => {
        const branch = condition ? node.consequent : node.alternate;
        const result = branch ? evaluate(branch, options, env) : Ok(undefined);
        return result.ok && !node.alternate ? Ok(undefined) : result;
      });
    case "match":
      return evalMatch(node, options, env);
    case "isType":
      return evalIsType(node, options, env);
    case "while":
      return evalWhile(node, options, env);
    case "block":
      return evalSequence(node, options, env);
    case "variableDecl":
      return evalStore(node.init, options, env, (value) => {
        env.variables.set(node.name, { value });
        return Ok(undefined);
      });
    case "assign":
      return evalStore(node.value, options, env, (value) => {
        lookupCell(env, node.name).value = value;
        return Ok(undefined);
      });
    case "compoundAssign":
      return evalStore(node.value, options, env, (value) => {
        const cell = evalPlace(node.target, options, env);
        if (!cell.ok) return cell;
        const { operator, span } = node;
        const result = arithmetic(operator, cell.value.value as number, value as number, span);
        if (!result.ok) return result;
        cell.value.value = result.value;
        return Ok(undefined);
      });
    case "derefAssign":
      return evalStore(node.value, options, env, (value) => {
        const cell = evalPlace(node.target, options, env);
        if (!cell.ok) return cell;
        cell.value.value = value;
        return Ok(undefined);
      });
  }
}

/**
 * Evaluates a type- and borrow-checked program to its exit code.
 * @param program - The program.
 * @param options - Host limits.
 * @returns The exit code or a runtime diagnostic.
 */
export function evaluateProgram(
  program: ProgramNode,
  options: ExecuteOptions,
): Result<number, Diagnostic> {
  const result = evalSequence(program, options, createEnvironment());
  return result.ok ? Ok(Number(result.value ?? 0)) : result;
}
