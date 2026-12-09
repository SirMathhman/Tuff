import assert from "node:assert/strict";
import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import { applyArithmetic as arithmetic } from "../runtime/arithmetic.ts";
import type {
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
  ForNode,
  FunctionDeclNode,
  IsTypeNode,
  LambdaNode,
  MatchNode,
  PatternNode,
  ProgramNode,
  RefNode,
  Sequence,
  StatementNode,
  StructDeclNode,
  TypeAliasDeclNode,
  VariableDeclNode,
  VariableRefNode,
  WhileNode,
} from "../parser/ast.ts";
import { isPlaceNode } from "../parser/ast.ts";
import {
  breakSignal,
  continueSignal,
  copyValue,
  createCallFrame,
  createEnvironment,
  isBreakSignal,
  isContinueSignal,
  isLambdaValue,
  fieldValue,
  findCell,
  isCell,
  lookupCell,
  lookupFunction,
  makeCell,
  numberValue,
  rejectUnwindInValue,
  scalarValue,
} from "./environment.ts";
import type { Cell, Environment, Value, Evaluated } from "./environment.ts";
import { evalArrayLiteral, evalIndexRead, evalIndexedSlot, type ArrayEvalCore } from "./arrays.ts";
import { evalTupleLiteral, evalTupleRead, evalTupleSlot, type TupleEvalCore } from "./tuples.ts";
import {
  evalFieldRead,
  evalStructLiteral,
  evalStructRecord,
  type StructEvalCore,
} from "./structs.ts";
import { evalLambda, evalLambdaCall, type LambdaEvalCore } from "./lambdas.ts";

/** The evaluator callbacks struct evaluation needs; its functions hoist. */
const structCore: StructEvalCore = { evalPlace, evaluate };

/** The evaluator callbacks array evaluation needs; its functions hoist. */
const arrayCore: ArrayEvalCore = { evalPlace, evaluate };

/** The evaluator callbacks tuple evaluation needs; its functions hoist. */
const tupleCore: TupleEvalCore = { evalPlace, evaluate };

/** The evaluator callbacks lambda evaluation needs; its functions hoist. */
const lambdaCore: LambdaEvalCore = { evaluate };

/**
 * Evaluates a binary expression. References compare by target, and a
 * division the checker recorded as float width keeps its quotient's fraction
 * instead of truncating it. The logical operators short-circuit exactly as the
 * emitter's JavaScript '&&' / '||' do: a left operand that already decides the
 * result is returned without evaluating the right, so a diverging right operand
 * is unreachable under both strategies.
 * @param node - The binary node.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The result or a runtime diagnostic.
 */
function evalBinary(
  node: BinaryNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const left = evaluate(node.left, env, folded);
  if (!left.ok) return left;
  // '&&' decides on a false left, '||' on a true left; either way the right is
  // skipped, matching the generated JavaScript's short-circuit.
  if (node.operator === "&&" || node.operator === "||") {
    const decides = node.operator === "&&" ? !left.value : left.value;
    if (decides) return Ok(left.value);
    const right = evaluate(node.right, env, folded);
    if (!right.ok) return right;
    return Ok(right.value);
  }
  const right = evaluate(node.right, env, folded);
  if (!right.ok) return right;
  const a = left.value;
  const b = right.value;
  switch (node.operator) {
    case "==":
      return Ok(a === b);
    case "!=":
      return Ok(a !== b);
    case "<":
      return Ok(numberValue(a) < numberValue(b));
    case "<=":
      return Ok(numberValue(a) <= numberValue(b));
    case ">":
      return Ok(numberValue(a) > numberValue(b));
    case ">=":
      return Ok(numberValue(a) >= numberValue(b));
    default:
      return Ok(
        arithmetic(node.operator, numberValue(a), numberValue(b), env.floatDivision?.has(node)),
      );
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
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The matched arm's value, or a runtime diagnostic.
 */
function evalMatch(
  node: MatchNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const scrutinee = evaluate(node.scrutinee, env, folded);
  if (!scrutinee.ok) return scrutinee;
  for (const arm of node.arms) {
    if (patternMatches(arm.pattern, scrutinee.value)) {
      // An arm body is a value position: the checker rejects a break or
      // continue there.
      return rejectUnwindInValue(evaluate(arm.body, env, folded), node.span);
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
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results from the checker.
 * @returns The folded boolean result, or a runtime diagnostic from the operand.
 */
function evalIsType(
  node: IsTypeNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const operand = evaluate(node.operand, env, folded);
  if (!operand.ok) return operand;
  return Ok(folded.get(node) === true);
}

/**
 * Evaluates a while loop.
 * @param node - The while node.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns No value, or a runtime diagnostic.
 */
function evalWhile(
  node: WhileNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  for (;;) {
    const condition = evaluate(node.condition, env, folded);
    if (!condition.ok) return condition;
    if (!condition.value) return Ok(undefined);
    const body = evaluate(node.body, env, folded);
    if (!body.ok) return body;
    // A 'break' in the body unwinds to here, ending the loop.
    if (isBreakSignal(body.value)) return Ok(undefined);
    // A 'continue' in the body unwinds to here, starting the next iteration.
    if (isContinueSignal(body.value)) continue;
  }
}

/**
 * Evaluates a for loop over an array or slice: the target resolves to its
 * storage — a slice's borrowed array's cell, stepped through one level — and
 * the body runs once per element in a fresh scope binding the loop variable to
 * a copy of the element. A 'break' in the body ends the loop; a 'continue'
 * starts the next iteration.
 * @param node - The for node.
 * @param env - The caller's bindings.
 * @param folded - The statically folded 'is' results.
 * @returns No value, or a runtime diagnostic.
 */
function evalFor(
  node: ForNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const cell = evalPlace(node.target, env, folded);
  if (!cell.ok) return cell;
  const stored = cell.value.value;
  // A slice holds the borrowed array's cell, so element reads step through one
  // more level of storage than an array's direct read.
  const array = isCell(stored) ? stored.value : stored;
  if (!Array.isArray(array)) {
    return Err(
      diagnostic(
        "Iterated a value that is not an array or slice",
        "the checker should have rejected a for loop over a non-array, non-slice",
        "report this as an internal fault",
        node.span,
      ),
    );
  }
  for (let index = 0; index < array.length; index++) {
    const scope = createEnvironment(env);
    scope.variables.set(node.name, makeCell(copyValue(array[index])));
    const body = evaluate(node.body, scope, folded);
    if (!body.ok) return body;
    // A 'break' in the body unwinds to here, ending the loop.
    if (isBreakSignal(body.value)) return Ok(undefined);
    // A 'continue' in the body unwinds to here, starting the next iteration.
    if (isContinueSignal(body.value)) continue;
  }
  return Ok(undefined);
}

/**
 * Evaluates a call: the arguments run in the caller's environment, then the
 * body runs in a frame nested lexically inside the caller. A reference
 * argument evaluates to the caller's cell, so the callee reads and writes
 * the original storage.
 * @param node - The call expression.
 * @param env - The caller's bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The body's tail value, or a runtime diagnostic.
 */
function evalCall(
  node: CallNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  // A variable in scope shadows a declared function in call position, the
  // same precedence reads use: the text a function value stores is the
  // function's name in the flat namespace.
  const cell = findCell(env, node.callee);
  // A lambda value calls through its own frame instead: the captured copies
  // sit beneath the arguments, sealed exactly as a named function's frame is.
  if (cell !== undefined && isLambdaValue(cell.value)) {
    const args: Value[] = [];
    for (const arg of node.args) {
      const value = rejectUnwindInValue(evaluate(arg, env, folded), node.span);
      if (!value.ok) return value;
      args.push(value.value);
    }
    const result = evalLambdaCall(lambdaCore, cell.value, args, folded);
    return rejectUnwindInValue(result, node.span);
  }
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
    const value = rejectUnwindInValue(evaluate(arg, env, folded), node.span);
    if (!value.ok) return value;
    args.push(value.value);
  }
  const frame = createCallFrame(env);
  decl.params.forEach((param, index) => {
    frame.variables.set(param.name, makeCell(args[index]));
  });
  // A call's result is a value: an unwinding signal past this point is an
  // internal fault, because a call boundary never carries one outward.
  return rejectUnwindInValue(evaluate(decl.body, frame, folded), node.span);
}

/**
 * Evaluates the statements of a program or block in a new scope.
 * @param node - The sequence.
 * @param env - The enclosing bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The tail value, or no value.
 */
function evalSequence(
  node: Sequence,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const scope = createEnvironment(env);
  let last: Value;
  for (const statement of node.body) {
    const result = evaluate(statement, scope, folded);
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
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The cell or a runtime diagnostic.
 */
function evalPlace(
  node: AstNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Result<Cell, Diagnostic> {
  if (node.kind === "variableRef") return Ok(lookupCell(env, node.name));
  if (node.kind !== "deref") {
    // A non-place expression already evaluated to its value, so wrap it as the
    // temporary storage the place protocol expects.
    const value = evaluate(node, env, folded);
    return value.ok ? Ok(makeCell(value.value)) : value;
  }
  // A variable or dereference names a cell holding the reference; any other
  // expression evaluates to the reference itself, which names the cell.
  if (!isPlaceNode(node.operand)) {
    const reference = evaluate(node.operand, env, folded);
    if (!reference.ok) return reference;
    assert(isCell(reference.value), "Internal fault: a dereferenced value was not a reference");
    return Ok(reference.value);
  }
  const operand = evalPlace(node.operand, env, folded);
  if (!operand.ok) return operand;
  const stored = operand.value.value;
  assert(isCell(stored), "Internal fault: a place operand's storage did not hold a cell");
  return Ok(stored);
}

/**
 * Evaluates a compound assignment, updating a variable, reference path, or
 * indexed element in place. The right side runs first, matching the checker's
 * order of evaluation, and a division the checker recorded as float width
 * keeps its quotient's fraction instead of truncating it.
 * @param node - The compound assignment.
 * @param value - The already-evaluated right-side value.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns No value, or a runtime diagnostic.
 */
function evalCompoundAssign(
  node: CompoundAssignNode,
  value: Value,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const { operator } = node;
  const written = numberValue(value);
  const combine = (base: number): number =>
    arithmetic(operator, base, written, env.floatDivision?.has(node));
  if (node.target.kind === "index") {
    const slot = evalIndexedSlot(arrayCore, node.target, env, folded);
    if (!slot.ok) return slot;
    slot.value.array[slot.value.position] = combine(
      numberValue(slot.value.array[slot.value.position]),
    );
    return Ok(undefined);
  }
  if (node.target.kind === "fieldAccess") {
    const fields = evalStructRecord(structCore, node.target, env, folded);
    if (!fields.ok) return fields;
    fields.value[node.target.field] = combine(numberValue(fields.value[node.target.field]));
    return Ok(undefined);
  }
  if (node.target.kind === "tupleAccess") {
    const slot = evalTupleSlot(tupleCore, node.target, env, folded);
    if (!slot.ok) return slot;
    slot.value.tuple[slot.value.position] = combine(
      numberValue(slot.value.tuple[slot.value.position]),
    );
    return Ok(undefined);
  }
  const cell = evalPlace(node.target, env, folded);
  if (!cell.ok) return cell;
  cell.value.value = combine(numberValue(cell.value.value));
  return Ok(undefined);
}

/**
 * Evaluates the value of an expression, then stores it.
 * @param source - The value expression.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @param store - Receives the value.
 * @returns No value, or a runtime diagnostic.
 */
function evalStore(
  source: AstNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
  store: (value: Value) => Evaluated,
): Evaluated {
  const value = evaluate(source, env, folded);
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
  | TypeAliasDeclNode
  | AssignNode
  | CompoundAssignNode
  | DerefAssignNode
  | FieldAssignNode
  | VariableRefNode
  | RefNode
  | DerefNode
  | BlockNode
  | WhileNode
  | ForNode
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
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The value or a runtime diagnostic.
 */
function evaluateValueNode(
  node: ValueNode,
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
      return node.operator === "!"
        ? evalStore(node.operand, env, folded, (value) => Ok(!value))
        : evalStore(node.operand, env, folded, (value) => Ok(0 - numberValue(value)));
    case "binary":
      return evalBinary(node, env, folded);
    case "if":
      return evalStore(node.condition, env, folded, (condition) => {
        const branch = condition ? node.consequent : node.alternate;
        const result = branch ? evaluate(branch, env, folded) : Ok(undefined);
        if (!result.ok) return result;
        // A 'break' or 'continue' in the taken branch unwinds even without an 'else'.
        if (isBreakSignal(result.value) || isContinueSignal(result.value)) return result;
        return node.alternate === undefined ? Ok(undefined) : result;
      });
    case "arrayLiteral":
      return evalArrayLiteral(arrayCore, node, env, folded);
    case "structLiteral":
      return evalStructLiteral(structCore, node, env, folded);
    case "fieldAccess":
      return evalFieldRead(structCore, node, env, folded);
    case "index":
      return evalIndexRead(arrayCore, node, env, folded);
    case "indexAssign":
      return evalStore(node.value, env, folded, (written) => {
        const slot = evalIndexedSlot(arrayCore, node.target, env, folded);
        if (!slot.ok) return slot;
        // The checker guarantees the stored value matches the element type.
        slot.value.array[slot.value.position] = scalarValue(written);
        return Ok(undefined);
      });
    case "tupleLiteral":
      return evalTupleLiteral(tupleCore, node, env, folded);
    case "tupleAccess":
      return evalTupleRead(tupleCore, node, env, folded);
    case "tupleAssign":
      return evalStore(node.value, env, folded, (written) => {
        const slot = evalTupleSlot(tupleCore, node.target, env, folded);
        if (!slot.ok) return slot;
        // The checker guarantees the stored value matches the element type.
        slot.value.tuple[slot.value.position] = written;
        return Ok(undefined);
      });
    case "lambda":
      return evalLambda(node, env);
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
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The stored value or a runtime diagnostic.
 */
function evalDerefRead(
  node: DerefNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const cell = evalPlace(node, env, folded);
  return cell.ok ? Ok(cell.value.value) : cell;
}

/**
 * Evaluates a checked statement or expression.
 * @param node - The node.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The value or a runtime diagnostic.
 */
function evaluate(
  node: StatementNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  switch (node.kind) {
    case "variableRef":
      return evalVariableRef(env, node);
    case "ref":
      return Ok(lookupCell(env, node.name));
    case "deref":
      return evalDerefRead(node, env, folded);
    case "while":
      return evalWhile(node, env, folded);
    case "for":
      return evalFor(node, env, folded);
    case "break":
      return Ok(breakSignal);
    case "continue":
      return Ok(continueSignal);
    case "match":
      return evalMatch(node, env, folded);
    case "isType":
      return evalIsType(node, env, folded);
    case "call":
      return evalCall(node, env, folded);
    case "block":
      return evalSequence(node, env, folded);
    case "variableDecl":
      return evalStore(node.init, env, folded, (value) => {
        env.variables.set(node.name, makeCell(value));
        return Ok(undefined);
      });
    case "assign":
      return evalStore(node.value, env, folded, (value) => {
        lookupCell(env, node.name).value = value;
        return Ok(undefined);
      });
    case "compoundAssign":
      return evalStore(node.value, env, folded, (value) =>
        evalCompoundAssign(node, value, env, folded),
      );
    case "derefAssign":
      return evalStore(node.value, env, folded, (value) => {
        const cell = evalPlace(node.target, env, folded);
        if (!cell.ok) return cell;
        cell.value.value = value;
        return Ok(undefined);
      });
    case "fieldAssign":
      return evalStore(node.value, env, folded, (written) => {
        const fields = evalStructRecord(structCore, node.target, env, folded);
        if (!fields.ok) return fields;
        // The checker guarantees the field exists and the value matches it.
        fields.value[node.target.field] = fieldValue(written);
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
    case "typeAlias":
      // The alias registry carries the definition; executing one binds nothing.
      return Ok(undefined);
    default:
      return evaluateValueNode(node, env, folded);
  }
}

/**
 * Evaluates a type- and borrow-checked program to its exit code.
 * @param program - The program.
 * @param folded - The checker's statically folded 'is' results.
 * @param functions - The checker's declared functions, keyed by name.
 * @param argv - The program's argument list, led by the placeholder program
 * name; seeded as the builtin 'args' variable.
 * @param floatDivision - The checker's float-division sites, shared by
 * reference with every environment so a recorded division computes its
 * quotient without truncation.
 * @param lambdaCaptures - The checker's capture lists, shared by reference
 * with every environment: creating a lambda value copies the names its body
 * captured.
 * @returns The exit code or a runtime diagnostic.
 */
export function evaluateProgram(
  program: ProgramNode,
  folded: ReadonlyMap<IsTypeNode, boolean>,
  functions: ReadonlyMap<string, FunctionDeclNode>,
  argv: readonly string[],
  floatDivision: ReadonlySet<BinaryNode | CompoundAssignNode>,
  lambdaCaptures: ReadonlyMap<LambdaNode, readonly string[]>,
): Result<number, Diagnostic> {
  const root = createEnvironment();
  root.functions = new Map(functions);
  // The builtins live in a namespace the program cannot write to: variable
  // resolution ends at the root environment or a call frame and consults this
  // map, so a declaration shadows a builtin only within its own scope, and no
  // body ever reaches a caller's bindings.
  root.builtins = new Map([["args", makeCell([...argv])]]);
  root.floatDivision = floatDivision;
  root.lambdaCaptures = lambdaCaptures;
  const result = evalSequence(program, root, folded);
  return result.ok ? Ok(Number(result.value ?? 0)) : result;
}
