import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit } from "../depth.ts";
import type { AstNode } from "./ast.ts";
import { isBaseTypeName } from "../type-names.ts";
import type { OperatorToken } from "./tokens.ts";
import {
  consumeOperator,
  errorAtCurrent,
  isOperator,
  peek,
  peekOperator,
  spanFrom,
  tooDeepError,
  type ParserState,
} from "./state.ts";
import { parseTypeName, type ParsedTypeName } from "./typename.ts";

const COMPARISON_OPERATORS: OperatorToken[] = ["==", "!=", "<", "<=", ">", ">="];

/**
 * Parses an optional single comparison between two additive expressions.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
export function parseComparison(state: ParserState): Result<AstNode, Diagnostic> {
  const left = parseAdditive(state);
  if (!left.ok || !isOperator(state, ...COMPARISON_OPERATORS)) return left;
  const op = consumeOperator(state);
  const right = parseAdditive(state);
  if (!right.ok) return right;
  if (isOperator(state, ...COMPARISON_OPERATORS)) {
    return Err(
      errorAtCurrent(
        state,
        "Chained comparison",
        "comparisons do not chain",
        "parenthesize one side, e.g. '(a < b) == c'",
      ),
    );
  }
  return Ok(binaryNode(op, left.value, right.value));
}

/**
 * Parses an additive expression: term (("+" | "-") term)*
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseAdditive(state: ParserState): Result<AstNode, Diagnostic> {
  let left = parseTerm(state);
  while (left.ok && isOperator(state, "+", "-")) {
    const op = consumeOperator(state);
    const right = parseTerm(state);
    if (!right.ok) return right;
    left = Ok(binaryNode(op, left.value, right.value));
  }
  return left;
}

/**
 * Parses a term: unary (("*" | "/" | "%") unary)*
 * Note: "*" can also be a dereference operator in prefix position, but here we only
 * handle it as multiplication in infix position. Prefix dereference is handled in parseUnary.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseTerm(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  let left = parseUnary(state);
  if (!left.ok) {
    depthExit(state.budget);
    return left;
  }
  // Since parseUnary already handles prefix "*", any "*" seen here is infix multiplication.
  while (isOperator(state, "*", "/", "%")) {
    const op = consumeOperator(state);
    const right = parseUnary(state);
    if (!right.ok) {
      depthExit(state.budget);
      return right;
    }
    left = Ok(binaryNode(op, left.value, right.value));
  }
  depthExit(state.budget);
  return left;
}

/**
 * Builds a binary node spanning both operands.
 * @param operator - The binary operator.
 * @param left - The left operand.
 * @param right - The right operand.
 * @returns The binary node.
 */
function binaryNode(operator: OperatorToken, left: AstNode, right: AstNode): AstNode {
  const span = { start: left.span.start, end: right.span.end };
  return { kind: "binary", operator, left, right, span };
}

/**
 * Parses an 'is' test written as a slice shape '*[element]'. The element must be
 * a plain scalar name or, the one exception, an immutable string handle '*Str';
 * any other nested shape inside the slice's brackets has no static test form.
 * @param state - The parser state.
 * @param operand - The already-parsed operand the test applies to.
 * @param typeName - The parsed type name whose 'slice' field holds the element.
 * @param first - The token index where the 'is' expression began.
 * @returns The is-type node or a diagnostic error.
 */
function parseSliceIsTest(
  state: ParserState,
  operand: AstNode,
  typeName: ParsedTypeName,
  first: number,
): Result<AstNode, Diagnostic> {
  const element = typeName.slice!;
  // A slice element is a plain scalar name, or an immutable string handle
  // '*Str' — the one reference an element may be. Anything else nested
  // inside the slice's brackets has no static test form.
  const isHandleElement =
    element.pointers.length === 1 &&
    element.pointers[0]!.mutable === false &&
    element.name === "Str" &&
    element.array === undefined &&
    element.tuple === undefined &&
    element.fn === undefined;
  if (element.array !== undefined || element.tuple !== undefined || element.fn !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' slice tests accept a plain element name only",
        "'is' tests a slice shape against one scalar element name; a nested shape inside the slice's brackets has no static test form",
        "write 'is *[name]', like 'is *[I32]'",
      ),
    );
  }
  if (!isHandleElement && element.pointers.length > 0) {
    return Err(
      errorAtCurrent(
        state,
        "'is' slice tests accept a plain element name only",
        "'is' tests a slice shape against one scalar element name or the string handle '*Str'; a nested shape inside the slice's brackets has no static test form",
        "write 'is *[name]', like 'is *[I32]', or 'is *[*Str]' for a string-handle slice",
      ),
    );
  }
  if (isHandleElement) {
    return Ok({
      kind: "isType",
      operand,
      pointers: typeName.pointers,
      name: "Str",
      slice: true,
      handle: true,
      span: spanFrom(state, first),
    });
  }
  if (!isBaseTypeName(element.name)) {
    return Err(
      errorAtCurrent(
        state,
        `'${element.name}' is not a type 'is' can test`,
        "'is' tests base scalar names, pointer levels, array shapes, and slice shapes over a scalar element only",
        "test against 'Bool', 'Int', a width like 'U8', '*' / '*mut', an array shape '[name; length]', or a slice shape '*[name]'",
      ),
    );
  }
  return Ok({
    kind: "isType",
    operand,
    pointers: typeName.pointers,
    name: element.name,
    slice: true,
    span: spanFrom(state, first),
  });
}

/**
 * Parses a unary expression, then an optional postfix 'is' type test. The 'is'
 * binds tightest, so it applies to the whole unary operand, including '&', '*'
 * and '-' prefixes.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseUnary(state: ParserState): Result<AstNode, Diagnostic> {
  const first = state.pos;
  const operand = parseUnaryOperand(state);
  if (!operand.ok || peek(state)?.kind !== "is") return operand;
  state.pos++;
  state.testingType = true;
  const typeName = parseTypeName(state);
  state.testingType = false;
  if (!typeName.ok) return typeName;
  if (typeName.value.tuple !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' cannot test tuple types",
        "'is' tests base scalar names, pointer levels, and array shapes only — tuple values are tested by reading their elements",
        "test against 'Bool', 'Int', a width like 'U8', '*' / '*mut', or an array shape '[name; length]'",
      ),
    );
  }
  if (typeName.value.fn !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' cannot test function types",
        "'is' tests base scalar names, pointer levels, and array shapes only — a function value's type is fixed by the function it denotes",
        "test against 'Bool', 'Int', a width like 'U8', '*' / '*mut', or an array shape '[name; length]'",
      ),
    );
  }
  if (typeName.value.slice !== undefined) {
    return parseSliceIsTest(state, operand.value, typeName.value, first);
  }
  if (!isBaseTypeName(typeName.value.name)) {
    return Err(
      errorAtCurrent(
        state,
        `'${typeName.value.name}' is not a type 'is' can test`,
        "'is' tests base scalar names, pointer levels, and array shapes only — struct values have no static type to test against here",
        "test against 'Bool', 'Int', a width like 'U8', '*' / '*mut', or an array shape '[name; length]'",
      ),
    );
  }
  return Ok({
    kind: "isType",
    operand: operand.value,
    pointers: typeName.value.pointers,
    name: typeName.value.name,
    ...(typeName.value.array === undefined ? {} : { array: typeName.value.array }),
    span: spanFrom(state, first),
  });
}

/**
 * Parses a unary expression without its postfix 'is': "-" unary | "&" primary |
 * "*" unary | primary
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseUnaryOperand(state: ParserState): Result<AstNode, Diagnostic> {
  const first = state.pos;
  if (peekOperator(state) === "-") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    state.pos++;
    const operand = parseUnary(state);
    depthExit(state.budget);
    if (!operand.ok) return operand;
    return Ok({
      kind: "unary",
      operator: "-",
      operand: operand.value,
      span: spanFrom(state, first),
    });
  }

  const token = peek(state);

  // Check for dereference operator: * unary
  if (token?.kind === "operator" && token.operator === "*") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    state.pos++;
    const operand = parseUnary(state);
    depthExit(state.budget);
    if (!operand.ok) return operand;
    return Ok({ kind: "deref", operand: operand.value, span: spanFrom(state, first) });
  }

  // Check for reference operator: & identifier or & mut identifier
  if (token?.kind === "ampersand") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    state.pos++;
    // Check if followed by 'mut' keyword
    let mutable = false;
    const maybeMut = peek(state);
    if (maybeMut && maybeMut.kind === "mut") {
      mutable = true;
      state.pos++;
    }
    const nameToken = peek(state);
    if (!nameToken || nameToken.kind !== "identifier") {
      depthExit(state.budget);
      return Err(
        errorAtCurrent(
          state,
          "Expected identifier after '&'",
          "only variables can be referenced",
          "write '&name'",
        ),
      );
    }
    state.pos++;
    depthExit(state.budget);
    return Ok({ kind: "ref", mutable, name: nameToken.name, span: spanFrom(state, first) });
  }

  return state.dispatch.primary(state);
}
