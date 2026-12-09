import assert from "node:assert/strict";
import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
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
 * Parses a logical-or expression: logicalAnd (("||") logicalAnd)*. '||' is the
 * loosest operator, so it binds only after every comparison and arithmetic term.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
export function parseLogicalOr(state: ParserState): Result<AstNode, Diagnostic> {
  let left = parseLogicalAnd(state);
  while (left.ok && isOperator(state, "||")) {
    const op = consumeOperator(state);
    const right = parseLogicalAnd(state);
    if (!right.ok) return right;
    left = Ok(binaryNode(op, left.value, right.value));
  }
  return left;
}

/**
 * Parses a logical-and expression: comparison (("&&") comparison)*. '&&' binds
 * tighter than '||' but looser than every comparison, so 'a || b && c' groups
 * as 'a || (b && c)'.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseLogicalAnd(state: ParserState): Result<AstNode, Diagnostic> {
  let left = parseComparison(state);
  while (left.ok && isOperator(state, "&&")) {
    const op = consumeOperator(state);
    const right = parseComparison(state);
    if (!right.ok) return right;
    left = Ok(binaryNode(op, left.value, right.value));
  }
  return left;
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
  let left = parseUnary(state);
  if (!left.ok) {
    return left;
  }
  // Since parseUnary already handles prefix "*", any "*" seen here is infix multiplication.
  while (isOperator(state, "*", "/", "%")) {
    const op = consumeOperator(state);
    const right = parseUnary(state);
    if (!right.ok) {
      return right;
    }
    left = Ok(binaryNode(op, left.value, right.value));
  }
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
  // '!' and '|' never reach a binary node: '!' is prefix unary, and '|' joins
  // the members of an 'is' union, which are combined with '||' instead.
  assert(operator !== "!", "Internal fault: a binary node was built from the unary '!'");
  assert(operator !== "|", "Internal fault: a binary node was built from the union '|'");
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
  // A literal-type element '100U8' inside a slice shape has no static test
  // form; reject it rather than drop the value and test the bare width.
  if (element.literalType !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' slice tests accept a plain element name only",
        "'is' tests a slice shape against one scalar element name; a literal type inside the slice's brackets has no static test form",
        "write 'is *[name]', like 'is *[I32]', or test the element's value outside the slice",
      ),
    );
  }
  if (element.strLength !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' slice tests cannot test a string length",
        "'is' tests a slice's shape against one element name, and a '[N]' suffix names a fact about each element's string that no shape test proves",
        "write 'is *[*Str]', or compare each element's '.length' against the value",
      ),
    );
  }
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
 * and '-' prefixes. A '|' joins further type names into the same test, so
 * 'e is U8 | U16' tests the operand against each name and combines the tests
 * with logical or — the same result the explicit disjunction has.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseUnary(state: ParserState): Result<AstNode, Diagnostic> {
  const first = state.pos;
  const operand = parseUnaryOperand(state);
  if (!operand.ok || peek(state)?.kind !== "is") return operand;
  state.pos++;
  const typeName = parseIsTypeName(state);
  if (!typeName.ok) return typeName;
  const member = parseIsTestNode(state, operand.value, typeName.value, first);
  if (!member.ok) return member;
  let node = member.value;
  while (isOperator(state, "|")) {
    state.pos++;
    const next = parseIsTypeName(state);
    if (!next.ok) return next;
    const nextMember = parseIsTestNode(state, operand.value, next.value, first);
    if (!nextMember.ok) return nextMember;
    node = binaryNode("||", node, nextMember.value);
  }
  return Ok(node);
}

/**
 * Parses one type name of an 'is' test or union member. The testing flag
 * suppresses conditions, since a comparison after the name belongs to the
 * expression rather than to the type.
 * @param state - The parser state, positioned at the type name.
 * @returns The parsed type name, or a diagnostic error.
 */
function parseIsTypeName(state: ParserState): Result<ParsedTypeName, Diagnostic> {
  state.testingType = true;
  const typeName = parseTypeName(state);
  state.testingType = false;
  return typeName;
}

/**
 * Builds one 'is' test node for a single union member: the operand tested
 * against the parsed type name. Shapes 'is' cannot test, and a literal type
 * under pointer levels, are rejected here rather than silently downgraded.
 * @param state - The parser state.
 * @param operand - The operand the test applies to.
 * @param typeName - The parsed type name of one member.
 * @param first - The token index where the 'is' expression began.
 * @returns The is-type node, or a diagnostic error.
 */
function parseIsTestNode(
  state: ParserState,
  operand: AstNode,
  typeName: ParsedTypeName,
  first: number,
): Result<AstNode, Diagnostic> {
  if (typeName.tuple !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' cannot test tuple types",
        "'is' tests base scalar names, pointer levels, and array shapes only — tuple values are tested by reading their elements",
        "test against 'Bool', 'Int', a width like 'U8', '*' / '*mut', or an array shape '[name; length]'",
      ),
    );
  }
  if (typeName.fn !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' cannot test function types",
        "'is' tests base scalar names, pointer levels, and array shapes only — a function value's type is fixed by the function it denotes",
        "test against 'Bool', 'Int', a width like 'U8', '*' / '*mut', or an array shape '[name; length]'",
      ),
    );
  }
  if (typeName.slice !== undefined) {
    return parseSliceIsTest(state, operand, typeName, first);
  }
  if (!isBaseTypeName(typeName.name)) {
    return Err(
      errorAtCurrent(
        state,
        `'${typeName.name}' is not a type 'is' can test`,
        "'is' tests base scalar names, pointer levels, and array shapes only — struct values have no static type to test against here",
        "test against 'Bool', 'Int', a width like 'U8', '*' / '*mut', or an array shape '[name; length]'",
      ),
    );
  }
  const literalType = typeName.literalType;
  // A literal type demands one scalar value. A pointer level around it points
  // at storage whose pointee value has no static test form, so reject rather
  // than drop the value and test the bare width.
  if (literalType !== undefined && typeName.pointers.length > 0) {
    return Err(
      errorAtCurrent(
        state,
        "'is' cannot test a literal type through a pointer",
        "a literal type demands one scalar value, and a pointer level points at storage whose pointee value the checker has no static form to prove",
        "test the pointee's width with 'is *U8', or read through the pointer and test the value on the read",
      ),
    );
  }
  if (typeName.strLength !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "'is' cannot test a string length",
        "'is' tests a handle's shape — its pointer levels and base name — and a '[N]' suffix names a fact about the string that no shape test proves",
        "test 'is *Str', or compare '.length' against the value",
      ),
    );
  }
  return Ok({
    kind: "isType",
    operand,
    pointers: typeName.pointers,
    name: typeName.name,
    ...(typeName.array === undefined ? {} : { array: typeName.array }),
    ...(literalType === undefined ? {} : { literal: literalType }),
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
  const prefix = peekOperator(state);
  if (prefix === "-" || prefix === "!") {
    state.pos++;
    const operand = parseUnary(state);
    if (!operand.ok) return operand;
    return Ok({
      kind: "unary",
      operator: prefix,
      operand: operand.value,
      span: spanFrom(state, first),
    });
  }

  const token = peek(state);

  // Check for dereference operator: * unary
  if (token?.kind === "operator" && token.operator === "*") {
    state.pos++;
    const operand = parseUnary(state);
    if (!operand.ok) return operand;
    return Ok({ kind: "deref", operand: operand.value, span: spanFrom(state, first) });
  }

  // Check for reference operator: & identifier or & mut identifier
  if (token?.kind === "ampersand") {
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
    return Ok({ kind: "ref", mutable, name: nameToken.name, span: spanFrom(state, first) });
  }

  return state.dispatch.primary(state);
}
