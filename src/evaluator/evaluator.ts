import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import type {
  ArithmeticOperator,
  AssignNode,
  AstNode,
  BinaryNode,
  BlockNode,
  BreakNode,
  CallNode,
  CompoundAssignNode,
  ContinueNode,
  DerefAssignNode,
  DerefNode,
  FieldAssignNode,
  FunctionDeclNode,
  IsTypeNode,
  MatchNode,
  PatternNode,
  ProgramNode,
  RefNode,
  Sequence,
  StatementNode,
  StructDeclNode,
  VariableDeclNode,
  VariableRefNode,
  WhileNode,
} from "../parser/ast.ts";
import {
  breakSignal,
  continueSignal,
  copyValue,
  createCallFrame,
  createEnvironment,
  isBreakSignal,
  isContinueSignal,
  findCell,
  lookupCell,
  lookupFunction,
  makeCell,
  rejectUnwindInValue,
} from "./environment.ts";
import type { Cell, Environment, Value } from "./environment.ts";
import { evalArrayLiteral, evalIndexRead, evalIndexedSlot, type ArrayEvalCore } from "./arrays.ts";
import { evalTupleLiteral, evalTupleRead, evalTupleSlot, type TupleEvalCore } from "./tuples.ts";
import {
  evalFieldRead,
  evalStructLiteral,
  evalStructRecord,
  type StructEvalCore,
} from "./structs.ts";

/** Limits a host may impose on execution. */
export interface ExecuteOptions {
  /** Maximum iterations of any single loop. Unlimited when omitted. */
  maxIterations?: number;
  /** Maximum nested calls in flight. Defaults to {@link DEFAULT_MAX_CALL_DEPTH}. */
  maxCallDepth?: number;
}

/** The call depth allowed when the host sets no limit of its own. */
export const DEFAULT_MAX_CALL_DEPTH = 512;

/** An evaluated value or a runtime diagnostic. */
export type Evaluated = Result<Value, Diagnostic>;

/** The evaluator callbacks struct evaluation needs; its functions hoist. */
const structCore: StructEvalCore = { evalPlace, evaluate };

/** The evaluator callbacks array evaluation needs; its functions hoist. */
const arrayCore: ArrayEvalCore = { evalPlace, evaluate };

/** The evaluator callbacks tuple evaluation needs; its functions hoist. */
const tupleCore: TupleEvalCore = { evalPlace, evaluate };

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
 * @param folded - The statically folded 'is' results.
 * @returns The result or a runtime diagnostic.
 */
function evalBinary(
  node: BinaryNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const left = evaluate(node.left, options, env, folded);
  if (!left.ok) return left;
  const right = evaluate(node.right, options, env, folded);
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
 * @param folded - The statically folded 'is' results.
 * @returns The matched arm's value, or a runtime diagnostic.
 */
function evalMatch(
  node: MatchNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const scrutinee = evaluate(node.scrutinee, options, env, folded);
  if (!scrutinee.ok) return scrutinee;
  for (const arm of node.arms) {
    if (patternMatches(arm.pattern, scrutinee.value)) {
      // An arm body is a value position: the checker rejects a break or
      // continue there.
      return rejectUnwindInValue(evaluate(arm.body, options, env, folded), node.span);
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
 * @param folded - The statically folded 'is' results from the checker.
 * @returns The folded boolean result, or a runtime diagnostic from the operand.
 */
function evalIsType(
  node: IsTypeNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const operand = evaluate(node.operand, options, env, folded);
  if (!operand.ok) return operand;
  return Ok(folded.get(node) === true);
}

/**
 * Evaluates a while loop.
 * @param node - The while node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns No value, or a runtime diagnostic.
 */
function evalWhile(
  node: WhileNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const limit = options.maxIterations ?? Infinity;
  for (let iterations = 0; ; iterations++) {
    const condition = evaluate(node.condition, options, env, folded);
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
    const body = evaluate(node.body, options, env, folded);
    if (!body.ok) return body;
    // A 'break' in the body unwinds to here, ending the loop.
    if (isBreakSignal(body.value)) return Ok(undefined);
    // A 'continue' in the body unwinds to here, starting the next iteration.
    if (isContinueSignal(body.value)) continue;
  }
}

/**
 * Evaluates a call: the arguments run in the caller's environment, then the
 * body runs in a frame nested lexically inside the caller, one level deeper.
 * The host's call-depth cap turns runaway recursion into a diagnostic instead
 * of exhausting the JavaScript stack. A reference argument evaluates to the
 * caller's cell, so the callee reads and writes the original storage.
 * @param node - The call expression.
 * @param options - Host limits.
 * @param env - The caller's bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The body's tail value, or a runtime diagnostic.
 */
function evalCall(
  node: CallNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  // A variable in scope shadows a declared function in call position, the
  // same precedence reads use: the text a function value stores is the
  // function's name in the flat namespace.
  const cell = findCell(env, node.callee);
  const decl =
    cell !== undefined
      ? typeof cell.value === "string"
        ? lookupFunction(env, cell.value)
        : undefined
      : lookupFunction(env, node.callee);
  if (!decl)
    return Err(
      diagnostic(
        `Undefined function '${node.callee}'`,
        "the checker should have rejected a call to an undeclared function, or through a variable that holds no function name",
        "report this as an internal fault",
        node.span,
      ),
    );
  const args: Value[] = [];
  for (const arg of node.args) {
    const value = rejectUnwindInValue(evaluate(arg, options, env, folded), node.span);
    if (!value.ok) return value;
    args.push(value.value);
  }
  const limit = options.maxCallDepth ?? DEFAULT_MAX_CALL_DEPTH;
  const frame = createCallFrame(env);
  if (frame.depth > limit) {
    return Err(
      diagnostic(
        `Call depth exceeded (${limit}) calling '${node.callee}'`,
        "calls nest deeper than the host's maxCallDepth allows, which keeps runaway recursion from exhausting the host stack",
        "make the recursion terminate sooner, or raise maxCallDepth",
        node.span,
      ),
    );
  }
  decl.params.forEach((param, index) => {
    frame.variables.set(param.name, makeCell(args[index]));
  });
  // A call's result is a value: an unwinding signal past this point is an
  // internal fault, because a call boundary never carries one outward.
  return rejectUnwindInValue(evaluate(decl.body, options, frame, folded), node.span);
}

/**
 * Evaluates the statements of a program or block in a new scope.
 * @param node - The sequence.
 * @param options - Host limits.
 * @param env - The enclosing bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The tail value, or no value.
 */
function evalSequence(
  node: Sequence,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const scope = createEnvironment(env);
  let last: Value;
  for (const statement of node.body) {
    const result = evaluate(statement, options, scope, folded);
    if (!result.ok) return result;
    // A 'break' or 'continue' unwinds through enclosing sequences toward its loop.
    if (isBreakSignal(result.value) || isContinueSignal(result.value)) return result;
    last = result.value;
  }
  return Ok(node.hasTail ? last : undefined);
}

/**
 * Finds the cell named by a variable or by a dereference of a reference value.
 * @param node - The place expression.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The cell or a runtime diagnostic.
 */
function evalPlace(
  node: AstNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Result<Cell, Diagnostic> {
  if (node.kind === "variableRef") return Ok(lookupCell(env, node.name));
  if (node.kind !== "deref") {
    // A non-place expression already evaluated to its value, so wrap it as the
    // temporary storage the place protocol expects.
    const value = evaluate(node, options, env, folded);
    return value.ok ? Ok(makeCell(value.value)) : value;
  }
  const operand = evalPlace(node.operand, options, env, folded);
  if (!operand.ok) return operand;
  // A variable or dereference names a cell holding the reference; other
  // expressions already evaluate to the referenced cell.
  const isPlace = node.operand.kind === "variableRef" || node.operand.kind === "deref";
  return Ok(isPlace ? (operand.value.value as Cell) : operand.value);
}

/**
 * Evaluates a compound assignment, updating a variable, reference path, or
 * indexed element in place. The right side runs first, matching the checker's
 * order of evaluation.
 * @param node - The compound assignment.
 * @param value - The already-evaluated right-side value.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns No value, or a runtime diagnostic.
 */
function evalCompoundAssign(
  node: CompoundAssignNode,
  value: Value,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const { operator, span } = node;
  const combine = (base: number): Result<number, Diagnostic> =>
    arithmetic(operator, base, value as number, span);
  if (node.target.kind === "index") {
    const slot = evalIndexedSlot(arrayCore, node.target, options, env, folded);
    if (!slot.ok) return slot;
    const result = combine(slot.value.array[slot.value.position] as number);
    if (!result.ok) return result;
    slot.value.array[slot.value.position] = result.value;
    return Ok(undefined);
  }
  if (node.target.kind === "fieldAccess") {
    const fields = evalStructRecord(structCore, node.target, options, env, folded);
    if (!fields.ok) return fields;
    const result = combine(fields.value[node.target.field] as number);
    if (!result.ok) return result;
    fields.value[node.target.field] = result.value;
    return Ok(undefined);
  }
  if (node.target.kind === "tupleAccess") {
    const slot = evalTupleSlot(tupleCore, node.target, options, env, folded);
    if (!slot.ok) return slot;
    const result = combine(slot.value.tuple[slot.value.position] as number);
    if (!result.ok) return result;
    slot.value.tuple[slot.value.position] = result.value;
    return Ok(undefined);
  }
  const cell = evalPlace(node.target, options, env, folded);
  if (!cell.ok) return cell;
  const result = combine(cell.value.value as number);
  if (!result.ok) return result;
  cell.value.value = result.value;
  return Ok(undefined);
}

/**
 * Evaluates the value of an expression, then stores it.
 * @param source - The value expression.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @param store - Receives the value.
 * @returns No value, or a runtime diagnostic.
 */
function evalStore(
  source: AstNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
  store: (value: Value) => Evaluated,
): Evaluated {
  const value = evaluate(source, options, env, folded);
  return value.ok ? store(value.value) : value;
}

/**
 * The expression kinds evaluated by evaluateValueNode: every structural kind
 * that evaluate handles directly is excluded from this union.
 */
type ValueNode = Exclude<
  StatementNode,
  | VariableDeclNode
  | FunctionDeclNode
  | StructDeclNode
  | AssignNode
  | CompoundAssignNode
  | DerefAssignNode
  | FieldAssignNode
  | VariableRefNode
  | RefNode
  | DerefNode
  | BlockNode
  | WhileNode
  | BreakNode
  | ContinueNode
  | MatchNode
  | IsTypeNode
  | CallNode
>;

/**
 * Evaluates a checked expression or array statement: the leaves, arithmetic,
 * branches, and the array literal, read, and write forms.
 * @param node - The node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The value or a runtime diagnostic.
 */
function evaluateValueNode(
  node: ValueNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  switch (node.kind) {
    case "literal":
    case "booleanLiteral":
    case "charLiteral":
      return Ok(node.value);
    case "stringLiteral":
      return Ok(node.value);
    case "unary":
      return evalStore(node.operand, options, env, folded, (value) => Ok(0 - (value as number)));
    case "binary":
      return evalBinary(node, options, env, folded);
    case "if":
      return evalStore(node.condition, options, env, folded, (condition) => {
        const branch = condition ? node.consequent : node.alternate;
        const result = branch ? evaluate(branch, options, env, folded) : Ok(undefined);
        if (!result.ok) return result;
        // A 'break' or 'continue' in the taken branch unwinds even without an 'else'.
        if (isBreakSignal(result.value) || isContinueSignal(result.value)) return result;
        return node.alternate === undefined ? Ok(undefined) : result;
      });
    case "arrayLiteral":
      return evalArrayLiteral(arrayCore, node, options, env, folded);
    case "structLiteral":
      return evalStructLiteral(structCore, node, options, env, folded);
    case "fieldAccess":
      return evalFieldRead(structCore, node, options, env, folded);
    case "index":
      return evalIndexRead(arrayCore, node, options, env, folded);
    case "indexAssign":
      return evalStore(node.value, options, env, folded, (written) => {
        const slot = evalIndexedSlot(arrayCore, node.target, options, env, folded);
        if (!slot.ok) return slot;
        // The checker guarantees the stored value matches the element type.
        slot.value.array[slot.value.position] = written as number | boolean | string;
        return Ok(undefined);
      });
    case "tupleLiteral":
      return evalTupleLiteral(tupleCore, node, options, env, folded);
    case "tupleAccess":
      return evalTupleRead(tupleCore, node, options, env, folded);
    case "tupleAssign":
      return evalStore(node.value, options, env, folded, (written) => {
        const slot = evalTupleSlot(tupleCore, node.target, options, env, folded);
        if (!slot.ok) return slot;
        // The checker guarantees the stored value matches the element type.
        slot.value.tuple[slot.value.position] = written;
        return Ok(undefined);
      });
  }
}

/**
 * Reads a variable reference. Reading an array, tuple, or struct copies it
 * recursively, so assignment and passing give them value semantics; storage
 * itself is only reached through places.
 * @param env - Variable bindings.
 * @param name - The variable to read.
 * @returns The variable's value, copied for composite values.
 */
/**
 * Reads a variable or a bare function name: a bound cell yields its copied
 * value, and an unbound name that the flat function table declares denotes the
 * function itself, whose value is its name.
 * @param env - The environment to search.
 * @param node - The variable reference.
 * @returns The copied value or an internal-fault diagnostic.
 */
function evalVariableRef(env: Environment, node: VariableRefNode): Evaluated {
  const cell = findCell(env, node.name);
  if (cell !== undefined) return Ok(copyValue(cell.value));
  // A bare function name denotes the function itself: the text it stores is
  // the name, and the flat function table resolves it at every call.
  if (lookupFunction(env, node.name) !== undefined) return Ok(node.name);
  return Err(
    diagnostic(
      `Undefined name '${node.name}'`,
      "the checker should have rejected a read of a name that is neither in scope nor a declared function",
      "report this as an internal fault",
      node.span,
    ),
  );
}

/**
 * Reads a dereference: the place the operand names yields its stored value.
 * @param node - The dereference node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The stored value or a runtime diagnostic.
 */
function evalDerefRead(
  node: DerefNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const cell = evalPlace(node, options, env, folded);
  return cell.ok ? Ok(cell.value.value) : cell;
}

/**
 * Evaluates a checked statement or expression.
 * @param node - The node.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The value or a runtime diagnostic.
 */
function evaluate(
  node: StatementNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  switch (node.kind) {
    case "variableRef":
      return evalVariableRef(env, node);
    case "ref":
      return Ok(lookupCell(env, node.name));
    case "deref":
      return evalDerefRead(node, options, env, folded);
    case "while":
      return evalWhile(node, options, env, folded);
    case "break":
      return Ok(breakSignal);
    case "continue":
      return Ok(continueSignal);
    case "match":
      return evalMatch(node, options, env, folded);
    case "isType":
      return evalIsType(node, options, env, folded);
    case "call":
      return evalCall(node, options, env, folded);
    case "block":
      return evalSequence(node, options, env, folded);
    case "variableDecl":
      return evalStore(node.init, options, env, folded, (value) => {
        env.variables.set(node.name, makeCell(value));
        return Ok(undefined);
      });
    case "assign":
      return evalStore(node.value, options, env, folded, (value) => {
        lookupCell(env, node.name).value = value;
        return Ok(undefined);
      });
    case "compoundAssign":
      return evalStore(node.value, options, env, folded, (value) =>
        evalCompoundAssign(node, value, options, env, folded),
      );
    case "derefAssign":
      return evalStore(node.value, options, env, folded, (value) => {
        const cell = evalPlace(node.target, options, env, folded);
        if (!cell.ok) return cell;
        cell.value.value = value;
        return Ok(undefined);
      });
    case "fieldAssign":
      return evalStore(node.value, options, env, folded, (written) => {
        const fields = evalStructRecord(structCore, node.target, options, env, folded);
        if (!fields.ok) return fields;
        // The checker guarantees the field exists and the value matches it.
        fields.value[node.target.field] = written as number | boolean;
        return Ok(undefined);
      });
    case "functionDecl":
      // Declarations lower into flow-graph regions at check time and build
      // their frames at call time; executing one binds nothing.
      return Ok(undefined);
    case "structDecl":
      // Declarations register their shape in the checker's registry before
      // checking begins; executing one binds nothing.
      return Ok(undefined);
    default:
      return evaluateValueNode(node, options, env, folded);
  }
}

/**
 * Evaluates a type- and borrow-checked program to its exit code.
 * @param program - The program.
 * @param options - Host limits.
 * @param folded - The checker's statically folded 'is' results.
 * @param functions - The checker's declared functions, keyed by name.
 * @param argv - The program's argument list, led by the placeholder program
 * name; seeded as the builtin 'args' variable.
 * @returns The exit code or a runtime diagnostic.
 */
export function evaluateProgram(
  program: ProgramNode,
  options: ExecuteOptions,
  folded: ReadonlyMap<IsTypeNode, boolean>,
  functions: ReadonlyMap<string, FunctionDeclNode>,
  argv: readonly string[],
): Result<number, Diagnostic> {
  const root = createEnvironment();
  root.functions = new Map(functions);
  // The builtins live in a namespace the program cannot write to: variable
  // resolution ends at the root environment or a call frame and consults this
  // map, so a declaration shadows a builtin only within its own scope, and no
  // body ever reaches a caller's bindings.
  root.builtins = new Map([["args", makeCell([...argv])]]);
  const result = evalSequence(program, options, root, folded);
  return result.ok ? Ok(Number(result.value ?? 0)) : result;
}
