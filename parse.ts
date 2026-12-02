import { andThen, err, map, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";
import { describeToken, isIdentifier } from "./tokenize.ts";
import {
  findBinding,
  isArrayValue,
  isReference,
  newScope,
  type ArrayValue,
  type Element,
  type Reference,
  type Scope,
  type Value,
} from "./scope.ts";

// Grammar (tokens are those of tokenize.ts: integers, identifiers, keywords and symbols):
//   expr        := conjunction ('||' conjunction)*
//   conjunction := comparison ('&&' comparison)*
//   comparison  := sum (('<' | '<=' | '>' | '>=' | '==' | '!=') sum)?
//   sum         := term (('+' | '-') term)*
//   term        := factor (('*' | '/' | '%') factor)*
//   factor := '-' factor | '!' factor | '*' IDENT | '(' expr ')' | block | IDENT | INTEGER | INTEGER 'U8' | 'true' | 'false'
//           | 'if' '(' expr ')' expr 'else' expr | 'loop' loopBody | 'match' matchBody
//   matchBody := '(' expr ')' '{' ('case' pattern '=>' expr ';')* '}'
//   pattern   := INTEGER | 'true' | 'false' | '_'   ('_' matches any value)
//   block  := '{' statements '}'
//   loopBody   := '{' (binding | assignment | break | blockStatement | ifStatement)* expr? '}'
//   statements := (binding | assignment | break | blockStatement | ifStatement | whileStatement)* expr
//   whileStatement := 'while' '(' expr ')' statement   (a statement, with no value)
//   blockStatement := '{' statements '}' ';'?   (only when the body ends in ';' or a nested block statement)
//   ifStatement    := 'if' '(' expr ')' statement ('else' statement)?   (only when the then-branch is a statement)
//   break      := 'break' expr ';'
//   binding    := 'let' 'mut'? IDENT '=' (reference | arrayLiteral | expr) ';'
//   reference  := '&' 'mut'? IDENT
//   assignment := '*'? IDENT ('[' expr ']')* '=' (arrayLiteral | expr) ';'   ('*' takes no indexes)
//   arrayLiteral := '[' (element (',' element)*)? ']'   element := arrayLiteral | expr
//   index read  := IDENT ('[' expr ']')+   (the result must be an integer or boolean)
//   program := statements
// A block opens a new scope; its bindings are visible only inside it.
// Only a 'let mut' binding may be assigned to after its declaration.
// A reference is live: '*y' reads the current value of the variable it points at.
// Only a '&mut' reference may be written through, and its target must be a 'let mut' binding.
// A boolean takes no arithmetic. As the final result, 'true' is 1 and 'false' is 0.
// A variable keeps its kind: an integer, a boolean or a reference.
// '!', '&&' and '||' take booleans only. '&&' and '||' short-circuit: the right side is still
// parsed and type-checked, but its assignments are not performed when the left side decides the result.

// Factor nesting beyond this is reported as an error instead of exhausting the call stack.
const MAX_DEPTH = 256;

// The value of an expression: an integer or a boolean. References are never expression values.
type Operand = number | boolean;

// A loop or while statement that is running or being checked. Each pass through a loop body fills
// breakValues, and a 'break' that actually runs sets exited, which ends the loop once the pass finishes.
// A loop yields the value of its break (exit); a while has no value.
type LoopFrame = {
  readonly kind: "loop" | "while";
  breakValues: Operand[];
  exited: boolean;
  exit: Operand | undefined;
  readonly outer: LoopFrame | undefined;
};

// Every pass through a loop body, in any loop and at any nesting depth, uses one step of this shared budget.
// Once it is spent, the next pass is reported as an error, so nested loops cannot multiply the work.
const MAX_LOOP_STEPS = 100000;

// Explicit parser state, passed to every grammar rule instead of being captured by closures.
// The entry points that close the recursion are held here, so a rule reaches them through the state.
type Parser = {
  readonly tokens: readonly string[];
  readonly brackets: BracketPairs;
  position: number;
  depth: number;
  scope: Scope;
  // True while parsing a short-circuited operand: its assignments are checked but not performed.
  skipping: boolean;
  // The innermost loop being parsed, or undefined outside every loop.
  loop: LoopFrame | undefined;
  // Loop passes performed so far, counted against MAX_LOOP_STEPS.
  steps: number;
  readonly rules: {
    readonly expr: (p: Parser) => Result<Operand, ProjectError>;
    readonly block: (p: Parser) => Result<Operand, ProjectError>;
    readonly statements: (p: Parser) => Result<Operand, ProjectError>;
    readonly loopExpression: (p: Parser) => Result<Operand, ProjectError>;
    readonly statementList: (p: Parser) => Result<void, ProjectError>;
  };
};

// Parses a token list as a program: bindings and assignments, then one final expression.
export function parseTokens(tokens: readonly string[]): Result<number, ProjectError> {
  const rules = { expr, block, statements, loopExpression, statementList };
  const parser: Parser = { tokens, brackets: pairBrackets(tokens), position: 0, depth: 0, scope: newScope(undefined), skipping: false, loop: undefined, steps: 0, rules };
  const result = statements(parser);
  if (!result.ok) return result;
  const trailing = peek(parser);
  if (trailing !== undefined) {
    return err({
      what: `unexpected token ${JSON.stringify(trailing)} after the end of the expression`,
      where: "parse.ts: parseTokens",
      why: "The source must be one complete expression, so a token after it has no meaning.",
      how: "Remove the extra token or join it to the expression with an operator.",
    });
  }
  return ok(Number(result.value));
}

const peek = (p: Parser): string | undefined => p.tokens[p.position];
const advance = (p: Parser): string | undefined => p.tokens[p.position++];

// An integer literal: digits, optionally followed by the 'U8' suffix, which limits the value to 0..255.
function integerLiteral(token: string): Result<number, ProjectError> {
  if (!token.endsWith("U8")) return checkedInteger(Number(token));
  const value = Number(token.slice(0, -2));
  if (value <= 255) return ok(value);
  return err({
    what: `integer ${value} does not fit in U8`,
    where: "parse.ts: integerLiteral",
    why: "A U8 literal must be between 0 and 255, so a larger value cannot be stored in one byte.",
    how: "Use a value from 0 to 255 before the U8 suffix, or drop the suffix.",
  });
}

// Integers outside the safe range would lose precision or become Infinity, so they are errors.
function checkedInteger(value: number): Result<number, ProjectError> {
  // Adding 0 turns a negative zero, such as the result of -0 or 0 * -1, into zero.
  if (Number.isSafeInteger(value)) return ok(value + 0);
  return err({
    what: `integer ${value} is outside the exact integer range`,
    where: "parse.ts: checkedInteger",
    why: `Integers beyond ${Number.MAX_SAFE_INTEGER} cannot be represented exactly, so this result would be silently wrong.`,
    how: "Use smaller integers or fewer multiplications so every intermediate result stays in range.",
  });
}

// Arithmetic takes integers only; a boolean operand is an error naming the operator.
function requireInteger(value: Operand, operator: string): Result<number, ProjectError> {
  if (typeof value === "number") return ok(value);
  return err({
    what: `cannot apply '${operator}' to the boolean ${value}`,
    where: "parse.ts: requireInteger",
    why: "Booleans take no arithmetic, so '+', '-', '*' and unary '-' need integer operands.",
    how: "Use integers in the arithmetic, or read the boolean directly without an operator.",
  });
}

function integerOperands(
  left: Operand,
  right: Operand,
  operator: string,
): Result<[number, number], ProjectError> {
  const a = requireInteger(left, operator);
  if (!a.ok) return a;
  const b = requireInteger(right, operator);
  if (!b.ok) return b;
  return ok([a.value, b.value]);
}

// Booleans only: '!', '&&' and '||' have no meaning for an integer.
function requireBoolean(value: Operand, operator: string): Result<boolean, ProjectError> {
  if (typeof value === "boolean") return ok(value);
  return err({
    what: `cannot apply '${operator}' to the integer ${value}`,
    where: "parse.ts: requireBoolean",
    why: `The operator '${operator}' takes booleans only, and an integer has no truth value for it.`,
    how: "Use a boolean operand, such as true, false or a boolean variable.",
  });
}

// Runs a rule with the skipping flag set when the operand is short-circuited; the flag is restored afterwards.
function withSkipping<T>(p: Parser, skip: boolean, rule: (p: Parser) => Result<T, ProjectError>): Result<T, ProjectError> {
  const previous = p.skipping;
  p.skipping = previous || skip;
  const result = rule(p);
  p.skipping = previous;
  return result;
}

function expr(p: Parser): Result<Operand, ProjectError> {
  let left = conjunction(p);
  while (left.ok && peek(p) === "||") {
    advance(p);
    const leftBool = requireBoolean(left.value, "||");
    if (!leftBool.ok) return leftBool;
    const right = withSkipping(p, leftBool.value, conjunction);
    if (!right.ok) return right;
    const rightBool = requireBoolean(right.value, "||");
    if (!rightBool.ok) return rightBool;
    left = ok(leftBool.value || rightBool.value);
  }
  return left;
}

const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// Equality takes two integers or two booleans of the same kind; ordering takes integers only.
// Comparisons do not chain: 'a < b < c' is a syntax error, because the second '<' is not expected.
function comparison(p: Parser): Result<Operand, ProjectError> {
  const left = sum(p);
  const operator = peek(p);
  if (!left.ok || operator === undefined || !COMPARISON_OPERATORS.has(operator)) return left;
  advance(p);
  const right = sum(p);
  if (!right.ok) return right;
  return compare(left.value, right.value, operator);
}

function compare(a: Operand, b: Operand, operator: string): Result<boolean, ProjectError> {
  if (operator === "==" || operator === "!=") {
    if (typeof a !== typeof b) {
      return err({
        what: `cannot compare ${kindName(a)} with ${kindName(b)} using '${operator}'`,
        where: "parse.ts: compare",
        why: "Equality compares two values of the same kind, and an integer is never equal to a boolean.",
        how: "Compare two integers or two booleans.",
      });
    }
    return ok(operator === "==" ? a === b : a !== b);
  }
  const operands = integerOperands(a, b, operator);
  if (!operands.ok) return operands;
  const [x, y] = operands.value;
  if (operator === "<") return ok(x < y);
  if (operator === "<=") return ok(x <= y);
  if (operator === ">") return ok(x > y);
  return ok(x >= y);
}

function conjunction(p: Parser): Result<Operand, ProjectError> {
  let left = comparison(p);
  while (left.ok && peek(p) === "&&") {
    advance(p);
    const leftBool = requireBoolean(left.value, "&&");
    if (!leftBool.ok) return leftBool;
    const right = withSkipping(p, !leftBool.value, comparison);
    if (!right.ok) return right;
    const rightBool = requireBoolean(right.value, "&&");
    if (!rightBool.ok) return rightBool;
    left = ok(leftBool.value && rightBool.value);
  }
  return left;
}

function sum(p: Parser): Result<Operand, ProjectError> {
  let left = term(p);
  while (left.ok && (peek(p) === "+" || peek(p) === "-")) {
    const operator = advance(p) ?? "";
    const right = term(p);
    if (!right.ok) return right;
    const operands = integerOperands(left.value, right.value, operator);
    if (!operands.ok) return operands;
    const [a, b] = operands.value;
    left = checkedInteger(operator === "+" ? a + b : a - b);
  }
  return left;
}

function term(p: Parser): Result<Operand, ProjectError> {
  let left = factor(p);
  while (left.ok && (peek(p) === "*" || peek(p) === "/" || peek(p) === "%")) {
    const operator = advance(p) ?? "";
    const right = factor(p);
    if (!right.ok) return right;
    const operands = integerOperands(left.value, right.value, operator);
    if (!operands.ok) return operands;
    const [a, b] = operands.value;
    left = multiplicative(a, b, operator);
  }
  return left;
}

// '*', '/' and '%'. Division truncates toward zero and '%' takes the sign of the dividend.
function multiplicative(a: number, b: number, operator: string): Result<number, ProjectError> {
  if (operator === "*") return checkedInteger(a * b);
  if (b === 0) {
    return err({
      what: `division by zero in '${operator}' with ${a} ${operator} 0`,
      where: "parse.ts: multiplicative",
      why: "A quotient or remainder by zero has no value, so the result would be undefined.",
      how: "Make the right-hand operand non-zero.",
    });
  }
  // The remainder of safe integers is exact, so (a - remainder) / b is an exact quotient.
  const remainder = a % b;
  if (operator === "%") return checkedInteger(remainder);
  return checkedInteger((a - remainder) / b);
}

// Every nested factor (brackets, blocks, negations) counts toward MAX_DEPTH.
function factor(p: Parser): Result<Operand, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      what: `expression nests deeper than ${MAX_DEPTH} levels`,
      where: "parse.ts: factor",
      why: "Each '(', '{' or '-' nests one level deeper, and past this limit parsing would exhaust the call stack.",
      how: "Reduce the nesting of brackets, blocks and negations.",
    });
  }
  p.depth++;
  const result = factorBody(p);
  p.depth--;
  return result;
}

function factorBody(p: Parser): Result<Operand, ProjectError> {
  const token = advance(p);
  if (token === undefined) {
    return err({
      what: "unexpected end of source",
      where: "parse.ts: factor",
      why: "The expression is incomplete: a value was expected after the last operator or opening bracket.",
      how: "Add an integer, a variable, '(' or '{' where the expression stops, or remove the trailing operator.",
    });
  }
  if (token === "-") {
    return andThen(factor(p), (value) => andThen(requireInteger(value, "-"), (n) => checkedInteger(-n)));
  }
  if (token === "!") {
    return andThen(factor(p), (value) => map(requireBoolean(value, "!"), (b) => !b));
  }
  if (token === "*") {
    const name = advance(p);
    if (name === undefined || !isIdentifier(name)) {
      return err({
        what: `expected a reference variable after '*', found ${describeToken(name)}`,
        where: "parse.ts: factor",
        why: "'*' reads the value a reference points at, so it must be followed by the name of a reference variable.",
        how: "Write '*' directly before a reference variable, e.g. *y.",
      });
    }
    return dereference(p, name);
  }
  if (token === "(") {
    const inner = p.rules.expr(p);
    if (!inner.ok) return inner;
    const closing = advance(p);
    if (closing !== ")") {
      return err({
        what: `missing ')' to close '(', found ${describeToken(closing)}`,
        where: "parse.ts: factor",
        why: "Every '(' must be matched by a ')' so the grouping of the expression is unambiguous.",
        how: "Add ')' after the expression inside the parentheses.",
      });
    }
    return inner;
  }
  if (token === "{") {
    return p.rules.block(p);
  }
  if (token === "true" || token === "false") {
    return ok(token === "true");
  }
  if (token === "if") {
    return ifExpression(p);
  }
  if (token === "loop") {
    return p.rules.loopExpression(p);
  }
  if (token === "match") {
    return matchExpression(p);
  }
  if (/^\d+(U8)?$/.test(token)) {
    return integerLiteral(token);
  }
  if (isIdentifier(token)) {
    return peek(p) === "[" ? indexRead(p, token) : lookup(p, token);
  }
  if (token === "[") {
    return err({
      what: "an array literal cannot be used as a value here",
      where: "parse.ts: factorBody",
      why: "An array is created only as the value of a 'let' binding or an assignment, and its elements are read with an index.",
      how: "Bind the array with let, e.g. let a = [1, 2];, and read an element with a[0].",
    });
  }
  return err({
    what: `unexpected token ${JSON.stringify(token)}`,
    where: "parse.ts: factor",
    why: "A value (an integer, a boolean, a variable, '-', '(' or '{') must appear here, and this token cannot start a value.",
    how: "Replace the token with an integer, 'true', 'false', a declared variable, or a grouped expression.",
  });
}

// Parses '(condition) then-expr else else-expr' after the 'if' keyword. The condition must be a boolean.
// Only the taken branch is performed; the other is parsed and type-checked, as with '&&' and '||'.
function ifExpression(p: Parser): Result<Operand, ProjectError> {
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'if', found ${describeToken(opening)}`,
      where: "parse.ts: ifExpression",
      why: "The condition of an if expression is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'if (' followed by a boolean condition and ')'.",
    });
  }
  const condition = p.rules.expr(p);
  if (!condition.ok) return condition;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the condition of 'if', found ${describeToken(closing)}`,
      where: "parse.ts: ifExpression",
      why: "The condition is written in parentheses, so it must be closed before the branch begins.",
      how: "Add ')' after the condition.",
    });
  }
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      what: `the condition of 'if' is the integer ${taken}, not a boolean`,
      where: "parse.ts: ifExpression",
      why: "An if chooses a branch by a boolean condition, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const thenBranch = withSkipping(p, !taken, p.rules.expr);
  if (!thenBranch.ok) return thenBranch;
  const elseKeyword = advance(p);
  if (elseKeyword !== "else") {
    return err({
      what: `expected 'else' after the branch of 'if', found ${describeToken(elseKeyword)}`,
      where: "parse.ts: ifExpression",
      why: "An if expression must produce a value whichever way the condition goes, so it needs an else branch.",
      how: "Add 'else' followed by the expression for the false case.",
    });
  }
  const elseBranch = withSkipping(p, taken, p.rules.expr);
  if (!elseBranch.ok) return elseBranch;
  if (typeof thenBranch.value !== typeof elseBranch.value) {
    return err({
      what: `the branches of 'if' produce different kinds: ${kindName(thenBranch.value)} and ${kindName(elseBranch.value)}`,
      where: "parse.ts: ifExpression",
      why: "Both branches must produce the same kind, so the value of the if has one known kind.",
      how: "Make both branches integers or both booleans.",
    });
  }
  return ok(taken ? thenBranch.value : elseBranch.value);
}

// A case pattern: an integer or boolean value, or '_' which matches any value.
type Pattern = Operand | "_";

function pattern(p: Parser): Result<Pattern, ProjectError> {
  const token = advance(p);
  if (token === "_") return ok("_");
  if (token === "true" || token === "false") return ok(token === "true");
  if (token !== undefined && /^\d+$/.test(token)) return checkedInteger(Number(token));
  return err({
    what: `expected a pattern after 'case', found ${describeToken(token)}`,
    where: "parse.ts: pattern",
    why: "A case compares the scrutinee with a value, so its pattern must be an integer, 'true', 'false', or '_' to match any value.",
    how: "Write an integer, true, false or _ after 'case'.",
  });
}

// Parses '(scrutinee) { case pattern => expr; ... }' after the 'match' keyword. The first case whose pattern
// equals the scrutinee is taken. Later cases are parsed and type-checked but not performed, as with 'if'.
// Every case value must have one kind, and the cases must cover every value of the scrutinee.
function matchExpression(p: Parser): Result<Operand, ProjectError> {
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'match', found ${describeToken(opening)}`,
      where: "parse.ts: matchExpression",
      why: "The value matched on is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'match (' followed by the value and ')'.",
    });
  }
  const scrutinee = p.rules.expr(p);
  if (!scrutinee.ok) return scrutinee;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the value of 'match', found ${describeToken(closing)}`,
      where: "parse.ts: matchExpression",
      why: "The value is written in parentheses, so it must be closed before the cases begin.",
      how: "Add ')' after the value.",
    });
  }
  const openingBrace = advance(p);
  if (openingBrace !== "{") {
    return err({
      what: `expected '{' after the value of 'match', found ${describeToken(openingBrace)}`,
      where: "parse.ts: matchExpression",
      why: "The cases of a match are a braced block, so where they begin and end is unambiguous.",
      how: "Write '{' followed by the cases and '}'.",
    });
  }
  const subject = scrutinee.value;
  const covered = new Set<Operand>();
  let wildcard = false;
  let chosen: Operand | undefined;
  let kindOfCases: Operand | undefined;
  while (peek(p) !== "}") {
    const caseKeyword = advance(p);
    if (caseKeyword !== "case") {
      return err({
        what: `expected 'case' or '}' in 'match', found ${describeToken(caseKeyword)}`,
        where: "parse.ts: matchExpression",
        why: "Each case of a match starts with the keyword 'case', and the cases end at '}'.",
        how: "Write 'case pattern => value;' for each case, then close the match with '}'.",
      });
    }
    const label = pattern(p);
    if (!label.ok) return label;
    const arrow = advance(p);
    if (arrow !== "=>") {
      return err({
        what: `expected '=>' after the pattern of 'case', found ${describeToken(arrow)}`,
        where: "parse.ts: matchExpression",
        why: "The pattern is separated from its value by '=>', so the value is unambiguous.",
        how: "Write '=>' between the pattern and the value.",
      });
    }
    const matches = label.value === "_" || label.value === subject;
    if (label.value !== "_" && typeof label.value !== typeof subject) {
      return err({
        what: `cannot match ${kindName(subject)} ${subject} against ${kindName(label.value)} ${label.value} in 'case'`,
        where: "parse.ts: matchExpression",
        why: "A case pattern must have the same kind as the value of the match, and an integer never equals a boolean.",
        how: "Use patterns of the same kind as the matched value.",
      });
    }
    const taken = matches && chosen === undefined;
    const body = withSkipping(p, !taken, p.rules.expr);
    if (!body.ok) return body;
    if (kindOfCases !== undefined && typeof body.value !== typeof kindOfCases) {
      return err({
        what: `the cases of 'match' produce different kinds: ${kindName(kindOfCases)} and ${kindName(body.value)}`,
        where: "parse.ts: matchExpression",
        why: "Every case must produce the same kind, so the value of the match has one known kind.",
        how: "Make all cases integers or all booleans.",
      });
    }
    kindOfCases ??= body.value;
    if (taken) chosen = body.value;
    if (label.value === "_") wildcard = true;
    else covered.add(label.value);
    const semicolon = advance(p);
    if (semicolon !== ";") {
      return err({
        what: `missing ';' after the value of 'case', found ${describeToken(semicolon)}`,
        where: "parse.ts: matchExpression",
        why: "Each case ends with ';' so the value of one case is separated from the next case.",
        how: "Add ';' after the value of the case.",
      });
    }
  }
  advance(p);
  const exhaustive = wildcard || (typeof subject === "boolean" && covered.has(true) && covered.has(false));
  if (!exhaustive || chosen === undefined) {
    return err({
      what: "the cases of 'match' do not cover every value of the matched value",
      where: "parse.ts: matchExpression",
      why: "A match must have a case for every value, and an integer is covered only by '_', while a boolean is covered by 'true' and 'false' or by '_'.",
      how: "Add a 'case _ => value;' or, for a boolean, add the missing 'case true' or 'case false'.",
    });
  }
  return ok(chosen);
}

// Writes are not performed while skipping, or after a 'break' in the current or an enclosing loop has run.
function suppressed(p: Parser): boolean {
  return p.skipping || chainExited(p.loop);
}

function chainExited(frame: LoopFrame | undefined): boolean {
  for (let current = frame; current !== undefined; current = current.outer) {
    if (current.exited) return true;
  }
  return false;
}

// Parses 'loop { body }'. The body is parsed again for each pass, so it runs once per iteration.
// A loop that is skipped, or that is nested in a broken loop, is parsed once and never iterates.
function loopExpression(p: Parser): Result<Operand, ProjectError> {
  const opening = advance(p);
  if (opening !== "{") {
    return err({
      what: `expected '{' after 'loop', found ${describeToken(opening)}`,
      where: "parse.ts: loopExpression",
      why: "The body of a loop is a braced block, so where it begins and ends is unambiguous.",
      how: "Write 'loop {' followed by the body and '}'.",
    });
  }
  const bodyStart = p.position;
  const frame: LoopFrame = { kind: "loop", breakValues: [], exited: false, exit: undefined, outer: p.loop };
  p.loop = frame;
  let result = loopPass(p, frame);
  if (result.ok && frame.breakValues.length === 0) {
    result = err({
      what: "loop has no break, so it never produces a value",
      where: "parse.ts: loopExpression",
      why: "A loop yields the value of its break, and a loop without one could only run until the iteration limit.",
      how: "Add 'break <value>;' to the body of the loop.",
    });
  }
  while (result.ok && !p.skipping && !chainExited(frame)) {
    p.position = bodyStart;
    result = loopPass(p, frame);
  }
  p.loop = frame.outer;
  if (!result.ok) return result;
  const [first] = frame.breakValues;
  if (first === undefined) return err({ what: "loop has no break", where: "parse.ts: loopExpression", why: "A loop yields the value of its break.", how: "Add 'break <value>;' to the body of the loop." });
  if (frame.breakValues.some((value) => typeof value !== typeof first)) {
    return err({
      what: "the breaks of 'loop' produce different kinds",
      where: "parse.ts: loopExpression",
      why: "A loop has one value, so every break must produce the same kind.",
      how: "Make every break produce an integer, or every break produce a boolean.",
    });
  }
  return ok(frame.exit ?? first);
}

// Counts one loop pass against the shared budget, which every loop and while statement draws on.
function spendStep(p: Parser): Result<void, ProjectError> {
  if (p.steps >= MAX_LOOP_STEPS) {
    return err({
      what: `loop steps exceed the budget of ${MAX_LOOP_STEPS} passes for the whole program`,
      where: "parse.ts: spendStep",
      why: "A loop that never reaches a break would run forever, so the interpreter stops all loops together after a fixed number of passes.",
      how: "Make the loops reach a break sooner, or reduce how many times they run.",
    });
  }
  p.steps++;
  return ok(undefined);
}

// One pass through the loop body, starting from the position the caller has set.
function loopPass(p: Parser, frame: LoopFrame): Result<void, ProjectError> {
  const step = spendStep(p);
  if (!step.ok) return step;
  frame.breakValues.length = 0;
  const outer = p.scope;
  p.scope = newScope(outer);
  const result = loopBodyStatements(p);
  p.scope = outer;
  return result;
}

// Statements and an optional final expression, whose value a loop discards, then the closing '}'.
function loopBodyStatements(p: Parser): Result<void, ProjectError> {
  const list = p.rules.statementList(p);
  if (!list.ok) return list;
  if (peek(p) !== "}") {
    const trailing = p.rules.expr(p);
    if (!trailing.ok) return trailing;
  }
  const closing = advance(p);
  if (closing !== "}") {
    return err({
      what: `missing '}' to close the body of 'loop', found ${describeToken(closing)}`,
      where: "parse.ts: loopBodyStatements",
      why: "Every '{' must be matched by a '}' so the body of the loop is unambiguous.",
      how: "Add '}' after the body.",
    });
  }
  return ok(undefined);
}

// Parses 'break expr;'. The value is recorded for the loop's type, and the loop ends after this pass
// when the break actually runs, which makes the rest of the body skipped.
function breakStatement(p: Parser): Result<void, ProjectError> {
  advance(p);
  const frame = p.loop;
  if (frame === undefined) {
    return err({
      what: "'break' outside of a loop",
      where: "parse.ts: breakStatement",
      why: "'break' ends the innermost loop, so it has no meaning where no loop is running.",
      how: "Move the 'break' into the body of a 'loop' or 'while', or remove it.",
    });
  }
  if (frame.kind === "while") {
    if (peek(p) !== ";") {
      return err({
        what: "'break' has a value inside 'while'",
        where: "parse.ts: breakStatement",
        why: "A while loop has no value, so a break inside it can only end the loop without one.",
        how: "Write 'break;' to end the while, or move the value into a 'loop'.",
      });
    }
    const ended = endStatement(p, "break");
    if (!ended.ok) return ended;
    if (!suppressed(p)) frame.exited = true;
    return ok(undefined);
  }
  if (peek(p) === ";") {
    return err({
      what: "'break' has no value",
      where: "parse.ts: breakStatement",
      why: "The value of a loop is the value of its break, so a break must carry one.",
      how: "Write 'break <value>;' with the value the loop should produce.",
    });
  }
  const value = p.rules.expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, "break");
  if (!ended.ok) return ended;
  frame.breakValues.push(value.value);
  if (!suppressed(p)) {
    frame.exited = true;
    frame.exit = value.value;
  }
  return ok(undefined);
}

// Runs a block in a fresh scope; the caller has already consumed '{'.
function block(p: Parser): Result<Operand, ProjectError> {
  const outer = p.scope;
  p.scope = newScope(outer);
  const result = blockBody(p);
  p.scope = outer;
  return result;
}

// Bindings and assignments followed by a final expression; shared by the program and blocks.
function statements(p: Parser): Result<Operand, ProjectError> {
  const list = statementList(p);
  if (!list.ok) return list;
  return p.rules.expr(p);
}

// Zero or more statements.
function statementList(p: Parser): Result<void, ProjectError> {
  while (startsStatement(p)) {
    const result = statement(p);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

// One statement: a binding, an assignment, a break, a block statement or an if statement.
function statement(p: Parser): Result<void, ProjectError> {
  const next = peek(p);
  if (next === "let") return binding(p);
  if (next === "break") return breakStatement(p);
  if (next === "{") return blockStatement(p);
  if (next === "if") return ifStatement(p);
  if (next === "while") return whileStatement(p);
  return assignment(p);
}

// Parses 'if (condition) statement [else statement]'. The condition must be a boolean. Only the taken
// branch is performed; the other is checked. A statement has no value, so 'else' is optional here.
function ifStatement(p: Parser): Result<void, ProjectError> {
  advance(p);
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'if', found ${describeToken(opening)}`,
      where: "parse.ts: ifStatement",
      why: "The condition of an if is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'if (' followed by a boolean condition and ')'.",
    });
  }
  const condition = p.rules.expr(p);
  if (!condition.ok) return condition;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the condition of 'if', found ${describeToken(closing)}`,
      where: "parse.ts: ifStatement",
      why: "The condition is written in parentheses, so it must be closed before the branch begins.",
      how: "Add ')' after the condition.",
    });
  }
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      what: `the condition of 'if' is the integer ${taken}, not a boolean`,
      where: "parse.ts: ifStatement",
      why: "An if chooses a branch by a boolean condition, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const thenBranch = withSkipping(p, !taken, (q) => branchStatement(q, "if"));
  if (!thenBranch.ok) return thenBranch;
  if (peek(p) !== "else") return ok(undefined);
  advance(p);
  return withSkipping(p, taken, (q) => branchStatement(q, "if"));
}

// Parses 'while (condition) statement'. The condition is checked before every pass, and the body is one
// statement, performed only while the condition holds. The loop ends when the condition is false or a
// 'break;' runs. A while has no value.
function whileStatement(p: Parser): Result<void, ProjectError> {
  advance(p);
  const start = p.position;
  const frame: LoopFrame = { kind: "while", breakValues: [], exited: false, exit: undefined, outer: p.loop };
  p.loop = frame;
  let result = whilePass(p);
  while (result.ok && result.value && !p.skipping && !chainExited(frame)) {
    p.position = start;
    result = whilePass(p);
  }
  p.loop = frame.outer;
  return result.ok ? ok(undefined) : result;
}

// One pass of a while: its condition, then its body if the condition holds. Returns the condition.
function whilePass(p: Parser): Result<boolean, ProjectError> {
  const step = spendStep(p);
  if (!step.ok) return step;
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'while', found ${describeToken(opening)}`,
      where: "parse.ts: whilePass",
      why: "The condition of a while is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'while (' followed by a boolean condition and ')'.",
    });
  }
  const condition = p.rules.expr(p);
  if (!condition.ok) return condition;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the condition of 'while', found ${describeToken(closing)}`,
      where: "parse.ts: whilePass",
      why: "The condition is written in parentheses, so it must be closed before the body begins.",
      how: "Add ')' after the condition.",
    });
  }
  const taken = condition.value;
  if (typeof taken !== "boolean") {
    return err({
      what: `the condition of 'while' is the integer ${taken}, not a boolean`,
      where: "parse.ts: whilePass",
      why: "A while repeats while its condition is true, and an integer has no truth value here.",
      how: "Use a boolean condition, such as a comparison or a boolean variable.",
    });
  }
  const body = withSkipping(p, !taken, (q) => branchStatement(q, "while"));
  if (!body.ok) return body;
  return ok(taken);
}

// One statement as the body of an if or while, in its own scope.
function branchStatement(p: Parser, owner: string): Result<void, ProjectError> {
  if (!startsStatement(p)) {
    return err({
      what: `expected a statement in the body of '${owner}', found ${describeToken(peek(p))}`,
      where: "parse.ts: branchStatement",
      why: `The body of '${owner}' is one statement: a binding, an assignment, a break, a block or another if or while.`,
      how: "Write one statement as the body, or wrap several in braces.",
    });
  }
  const outer = p.scope;
  p.scope = newScope(outer);
  const result = statement(p);
  p.scope = outer;
  return result;
}

// An 'if' at statement start is an if statement when its then-branch begins a statement. Otherwise it
// is an if expression, as in 'if (true) 1 else 2'.
function isIfStatementAt(p: Parser, index: number, nesting: number): boolean {
  const opening = index + 1;
  if (p.tokens[opening] !== "(") return false;
  const closing = p.brackets.parenClose.get(opening);
  if (closing === undefined) return false;
  return startsStatementAt(p, closing + 1, nesting + 1);
}

// True when the body of the block opened at 'open' ends in ';', or ends in a nested block statement.
// The nested case is followed iteratively, and stops after MAX_DEPTH levels.
function endsInStatement(p: Parser, open: number): boolean {
  let start = open;
  for (let level = 0; level < MAX_DEPTH; level++) {
    const close = p.brackets.braceClose.get(start);
    if (close === undefined) return false;
    const last = p.tokens[close - 1];
    if (last === ";") return true;
    if (last !== "}") return false;
    const inner = p.brackets.braceOpen.get(close - 1);
    if (inner === undefined) return false;
    start = inner;
  }
  return false;
}

// Where each bracket opens and closes, computed once per parse so lookahead never rescans the source.
// A bracket with no partner is absent from the maps.
type BracketPairs = {
  readonly braceClose: ReadonlyMap<number, number>;
  readonly braceOpen: ReadonlyMap<number, number>;
  readonly parenClose: ReadonlyMap<number, number>;
  readonly squareClose: ReadonlyMap<number, number>;
};

function pairBrackets(tokens: readonly string[]): BracketPairs {
  const braceClose = new Map<number, number>();
  const braceOpen = new Map<number, number>();
  const parenClose = new Map<number, number>();
  const squareClose = new Map<number, number>();
  const braces: number[] = [];
  const parens: number[] = [];
  const squares: number[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "{") braces.push(index);
    if (token === "}") {
      const open = braces.pop();
      if (open !== undefined) {
        braceClose.set(open, index);
        braceOpen.set(index, open);
      }
    }
    if (token === "(") parens.push(index);
    if (token === ")") {
      const open = parens.pop();
      if (open !== undefined) parenClose.set(open, index);
    }
    if (token === "[") squares.push(index);
    if (token === "]") {
      const open = squares.pop();
      if (open !== undefined) squareClose.set(open, index);
    }
  }
  return { braceClose, braceOpen, parenClose, squareClose };
}

// Parses '{ statements }' in a fresh scope, with an optional ';' after it. The block has no value.
// Nested block statements count toward MAX_DEPTH, as factors do.
function blockStatement(p: Parser): Result<void, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      what: `expression nests deeper than ${MAX_DEPTH} levels`,
      where: "parse.ts: blockStatement",
      why: "Each nested block adds one level, and past this limit parsing would exhaust the call stack.",
      how: "Reduce the nesting of blocks, brackets and negations.",
    });
  }
  advance(p);
  p.depth++;
  const outer = p.scope;
  p.scope = newScope(outer);
  const list = statementList(p);
  p.scope = outer;
  p.depth--;
  if (!list.ok) return list;
  if (peek(p) !== "}") {
    return err({
      what: `expected a statement or '}' in the block, found ${describeToken(peek(p))}`,
      where: "parse.ts: blockStatement",
      why: "Inside a block statement every item is a binding, an assignment, a break or a nested block, so a bare value cannot stand there.",
      how: "Remove the value, or join it to a statement that ends with ';'.",
    });
  }
  advance(p);
  if (peek(p) === ";") advance(p);
  return ok(undefined);
}

// True when the next tokens begin a statement.
function startsStatement(p: Parser): boolean {
  return startsStatementAt(p, p.position, 0);
}

// True when a statement begins at 'index': 'let', 'break' or 'while', a block whose body ends in a statement,
// an if whose then-branch is a statement, or an assignment target: an identifier (optionally after '*'),
// followed by any indexes and then '='. An expression never contains '=', so this lookahead is unambiguous.
// 'nesting' bounds the if lookahead.
function startsStatementAt(p: Parser, index: number, nesting: number): boolean {
  const token = p.tokens[index];
  if (token === "let" || token === "break" || token === "while") return true;
  if (token === "{") return endsInStatement(p, index);
  if (token === "if") return nesting < MAX_DEPTH && isIfStatementAt(p, index, nesting);
  if (token === "*") {
    const name = p.tokens[index + 1];
    return name !== undefined && isIdentifier(name) && p.tokens[index + 2] === "=";
  }
  if (token === undefined || !isIdentifier(token)) return false;
  let next = index + 1;
  while (p.tokens[next] === "[") {
    const close = p.brackets.squareClose.get(next);
    if (close === undefined) return false;
    next = close + 1;
  }
  return p.tokens[next] === "=";
}

// Parses 'let [mut] NAME = (reference | expr);' and adds the binding to the current block.
function binding(p: Parser): Result<void, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      what: `expected a variable name after 'let', found ${describeToken(name)}`,
      where: "parse.ts: binding",
      why: "A 'let' binding must introduce a name that is an identifier and is not a keyword.",
      how: "Write 'let' followed by a name such as x, e.g. let x = 2;.",
    });
  }
  const equals = advance(p);
  if (equals !== "=") {
    return err({
      what: `expected '=' after 'let ${name}', found ${describeToken(equals)}`,
      where: "parse.ts: binding",
      why: "A binding assigns its value with '=' placed directly after the name.",
      how: `Write 'let ${name} = <expression>;'.`,
    });
  }
  const value: Result<Value, ProjectError> =
    peek(p) === "&" ? reference(p) : peek(p) === "[" ? arrayLiteral(p) : p.rules.expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, name);
  if (!ended.ok) return ended;
  if (p.scope.bindings.has(name)) {
    return err({
      what: `variable ${JSON.stringify(name)} is already declared in this block`,
      where: "parse.ts: binding",
      why: "Each name may be bound only once per block, so a second binding of the same name is ambiguous.",
      how: "Rename one of the bindings or remove the duplicate; an inner block may shadow the name instead.",
    });
  }
  p.scope.bindings.set(name, { value: value.value, mutable });
  return ok(undefined);
}

// Parses '&NAME' or '&mut NAME', which must be the whole value of a let binding.
function reference(p: Parser): Result<Reference, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      what: `expected a variable name after '&', found ${describeToken(name)}`,
      where: "parse.ts: reference",
      why: "A reference points at a named variable, so '&' must be followed by that variable's name.",
      how: "Write '&' directly before a variable, e.g. let y = &x;.",
    });
  }
  const found = findBinding(p.scope, name);
  if (found === undefined) {
    return unknownVariable(name, "parse.ts: reference");
  }
  if (isReference(found.binding.value)) {
    return err({
      what: `cannot take a reference to ${JSON.stringify(name)}, which is itself a reference`,
      where: "parse.ts: reference",
      why: "References point directly at integer variables, so a reference to a reference is not supported.",
      how: "Take the reference to the integer variable itself, then read it with '*' where needed.",
    });
  }
  if (isArrayValue(found.binding.value)) {
    return err({
      what: `cannot take a reference to ${JSON.stringify(name)}, which is an array`,
      where: "parse.ts: reference",
      why: "References point at integer variables, and an array is not an integer.",
      how: `Read an element with an index, e.g. ${name}[0].`,
    });
  }
  if (typeof found.binding.value === "boolean") {
    return err({
      what: `cannot take a reference to ${JSON.stringify(name)}, which is a boolean`,
      where: "parse.ts: reference",
      why: "References point at integer variables, so a reference to a boolean is not supported.",
      how: `Read the boolean directly by its name, e.g. ${name}.`,
    });
  }
  if (mutable && !found.binding.mutable) {
    return err({
      what: `cannot take a mutable reference to immutable variable ${JSON.stringify(name)}`,
      where: "parse.ts: reference",
      why: "A '&mut' reference allows writes to the variable, so the variable must have been declared with 'let mut'.",
      how: `Declare it with 'let mut ${name} = ...;' before taking '&mut ${name}', or use '&${name}' to read it only.`,
    });
  }
  return ok({ scope: found.scope, name, mutable });
}

// Parses 'NAME indexes? = value;' or '*NAME = expr;'. The value is an expression, or an array literal.
function assignment(p: Parser): Result<void, ProjectError> {
  const throughReference = peek(p) === "*";
  if (throughReference) advance(p);
  const name = advance(p) ?? "";
  const indexes: Operand[] = [];
  while (!throughReference && peek(p) === "[") {
    const index = indexOperand(p, name);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  advance(p);
  const value: Result<Element, ProjectError> = peek(p) === "[" ? arrayLiteral(p) : p.rules.expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, name);
  if (!ended.ok) return ended;
  return throughReference
    ? assignThrough(p, name, value.value)
    : assignVariable(p, name, indexes, value.value);
}

// Parses '[expr]' after the name of an assignment target, returning the index.
function indexOperand(p: Parser, name: string): Result<Operand, ProjectError> {
  advance(p);
  const index = p.rules.expr(p);
  if (!index.ok) return index;
  const closing = advance(p);
  if (closing !== "]") {
    return err({
      what: `missing ']' to close the index of ${JSON.stringify(name)}, found ${describeToken(closing)}`,
      where: "parse.ts: indexOperand",
      why: "Every '[' must be matched by a ']' so the index is unambiguous.",
      how: "Add ']' after the index expression.",
    });
  }
  return index;
}

// Writes through the reference NAME, which must be a '&mut' reference to an integer variable.
function assignThrough(p: Parser, name: string, value: Element): Result<void, ProjectError> {
  const found = findBinding(p.scope, name);
  if (found === undefined) return unknownVariable(name, "parse.ts: assignThrough");
  const pointer = found.binding.value;
  if (!isReference(pointer)) {
    return err({
      what: `cannot assign through '*' to ${JSON.stringify(name)}, which is not a reference`,
      where: "parse.ts: assignThrough",
      why: "'*' writes through a reference, and this variable holds an integer or a boolean.",
      how: `Assign to ${name} directly if it is declared with 'let mut', or declare it as 'let ${name} = &mut <variable>;'.`,
    });
  }
  if (!pointer.mutable) {
    return err({
      what: `cannot assign through immutable reference ${JSON.stringify(name)}`,
      where: "parse.ts: assignThrough",
      why: "A reference made with '&' allows reading only, so writing through it would change a value the reference was not granted.",
      how: `Declare the reference as 'let ${name} = &mut <variable>;' if it must write.`,
    });
  }
  if (typeof value !== "number") {
    return err({
      what: `cannot assign ${kindName(value)} through reference ${JSON.stringify(name)}`,
      where: "parse.ts: assignThrough",
      why: "A reference points at an integer variable, so only an integer can be stored through it.",
      how: "Assign an integer through the reference, or assign the value to a variable of its own kind directly.",
    });
  }
  if (!suppressed(p)) pointer.scope.bindings.set(pointer.name, { value, mutable: true });
  return ok(undefined);
}

// Stores the value in the nearest binding of NAME, which must be declared 'let mut' and keep its kind.
// With indexes, it stores into one element of the array instead.
function assignVariable(p: Parser, name: string, indexes: readonly Operand[], value: Element): Result<void, ProjectError> {
  const found = findBinding(p.scope, name);
  if (found === undefined) {
    return err({
      what: `unknown variable ${JSON.stringify(name)}`,
      where: "parse.ts: assignment",
      why: "Only a variable that has been declared with 'let mut' can be assigned, and no such binding exists.",
      how: `Declare it first with 'let mut ${name} = <expression>;' in this block or an enclosing one.`,
    });
  }
  if (!found.binding.mutable) {
    return err({
      what: `cannot assign to immutable variable ${JSON.stringify(name)}`,
      where: "parse.ts: assignment",
      why: "A variable declared with 'let' keeps its first value, so assigning to it would change a value that was fixed.",
      how: `Declare it with 'let mut ${name} = ...;' instead if it must change.`,
    });
  }
  const updated = indexes.length === 0
    ? replaceWhole(name, found.binding.value, value)
    : replaceElement(name, found.binding.value, indexes, value);
  if (!updated.ok) return updated;
  if (!suppressed(p)) found.scope.bindings.set(name, { value: updated.value, mutable: true });
  return ok(undefined);
}

// Assigns a whole variable. An array may be replaced only by an array of the same shape.
function replaceWhole(name: string, current: Value, value: Element): Result<Value, ProjectError> {
  if (isReference(current)) {
    return err({
      what: `cannot assign ${kindName(value)} to reference ${JSON.stringify(name)}`,
      where: "parse.ts: assignVariable",
      why: "A reference variable holds a reference, and replacing it would change its kind; only the value it points at may change.",
      how: `Write through it with '*${name} = <expression>;' instead.`,
    });
  }
  if (isArrayValue(current)) {
    if (!isArrayValue(value) || !sameShape(current, value)) {
      return err({
        what: isArrayValue(value)
          ? `cannot assign an array to array ${JSON.stringify(name)} of another shape`
          : `cannot assign ${kindName(value)} to array ${JSON.stringify(name)}`,
        where: "parse.ts: assignVariable",
        why: "An array keeps its size and element kinds, so it can be replaced only by an array with the same shape.",
        how: `Assign an array literal with the same number of elements, or write single elements with ${name}[i] = value;.`,
      });
    }
    return ok(value);
  }
  if (isArrayValue(value) || typeof current !== typeof value) {
    return err({
      what: `cannot assign ${kindName(value)} to ${kindName(current)} variable ${JSON.stringify(name)}`,
      where: "parse.ts: assignVariable",
      why: "A variable keeps the kind it was declared with, so an integer, a boolean and an array cannot replace one another.",
      how: `Assign a value of the same kind as ${name}, or declare a new variable for the other kind.`,
    });
  }
  return ok(value);
}

// Assigns one element of the array held by NAME, found by following the indexes.
function replaceElement(name: string, current: Value, indexes: readonly Operand[], value: Element): Result<Value, ProjectError> {
  if (!isArrayValue(current)) {
    return err({
      what: `cannot index ${JSON.stringify(name)}, which is ${kindName(current)}`,
      where: "parse.ts: assignVariable",
      why: "Only an array can be indexed, and this variable holds an integer, a boolean or a reference.",
      how: `Index an array variable, or assign the whole value to ${name} directly.`,
    });
  }
  const path: number[] = [];
  for (const index of indexes) {
    const position = requireIndex(index, name);
    if (!position.ok) return position;
    path.push(position.value);
  }
  return updatePath(current, path, value, name);
}

// Returns the array with the element at 'path' replaced by 'value'. The element must keep its kind and shape.
function updatePath(array: ArrayValue, path: readonly number[], value: Element, name: string): Result<ArrayValue, ProjectError> {
  const [first, ...rest] = path;
  if (first === undefined) return ok(array);
  const element = array[first];
  if (first < 0 || element === undefined) return outOfBounds(first, array.length, name, "parse.ts: updatePath");
  let replacement: Element;
  if (rest.length === 0) {
    if (isArrayValue(element) !== isArrayValue(value) || (typeof element !== "object" && typeof element !== typeof value)) {
      return err({
        what: `cannot store ${kindName(value)} in an element of ${JSON.stringify(name)}, which holds ${kindName(element)}`,
        where: "parse.ts: updatePath",
        why: "Every element of an array keeps its kind, so a value of another kind cannot replace it.",
        how: "Store a value of the same kind as the element already there.",
      });
    }
    if (isArrayValue(element) && isArrayValue(value) && !sameShape(element, value)) {
      return err({
        what: `cannot store an array of another shape in an element of ${JSON.stringify(name)}`,
        where: "parse.ts: updatePath",
        why: "A nested array keeps its size, so its replacement must have the same shape.",
        how: "Store an array literal with the same number of elements.",
      });
    }
    replacement = value;
  } else {
    if (!isArrayValue(element)) {
      return err({
        what: `cannot index into an element of ${JSON.stringify(name)}, which holds ${kindName(element)}`,
        where: "parse.ts: updatePath",
        why: "Only a nested array can be indexed again, and this element is an integer or a boolean.",
        how: "Use fewer indexes, so the last one reaches the element.",
      });
    }
    const inner = updatePath(element, rest, value, name);
    if (!inner.ok) return inner;
    replacement = inner.value;
  }
  return ok([...array.slice(0, first), replacement, ...array.slice(first + 1)]);
}

// Two elements have the same shape when they are both integers, both booleans, or arrays of equal length
// whose elements also have the same shape.
function sameShape(a: Element, b: Element): boolean {
  if (!isArrayValue(a) || !isArrayValue(b)) return !isArrayValue(a) && !isArrayValue(b) && typeof a === typeof b;
  if (a.length !== b.length) return false;
  return a.every((element, i) => {
    const other = b[i];
    return other !== undefined && sameShape(element, other);
  });
}

// An index must be an integer that lies inside the array.
function requireIndex(index: Operand, name: string): Result<number, ProjectError> {
  if (typeof index !== "number") {
    return err({
      what: `index of ${JSON.stringify(name)} is the boolean ${index}, not an integer`,
      where: "parse.ts: requireIndex",
      why: "An array is indexed by integers, and a boolean cannot select an element.",
      how: "Use an integer index, such as a[0].",
    });
  }
  return ok(index);
}

function outOfBounds(index: number, length: number, name: string, where: string): Result<never, ProjectError> {
  return err({
    what: `index ${index} is out of bounds for array ${JSON.stringify(name)} of length ${length}`,
    where,
    why: "An array has a fixed size, and an index must select one of its elements, from 0 up to its length minus one.",
    how: `Use an index from 0 to ${length - 1}.`,
  });
}

// Parses '[element, ...]'. An element is an expression or a nested array literal, and all elements share one kind.
// Nested arrays count toward MAX_DEPTH, as factors do.
function arrayLiteral(p: Parser): Result<ArrayValue, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      what: `expression nests deeper than ${MAX_DEPTH} levels`,
      where: "parse.ts: arrayLiteral",
      why: "Each nested array adds one level, and past this limit parsing would exhaust the call stack.",
      how: "Reduce the nesting of arrays, brackets and blocks.",
    });
  }
  advance(p);
  p.depth++;
  const elements = arrayElements(p);
  p.depth--;
  return elements;
}

function arrayElements(p: Parser): Result<ArrayValue, ProjectError> {
  const elements: Element[] = [];
  if (peek(p) === "]") {
    advance(p);
    return ok(elements);
  }
  while (true) {
    const element: Result<Element, ProjectError> = peek(p) === "[" ? arrayLiteral(p) : p.rules.expr(p);
    if (!element.ok) return element;
    const first = elements[0];
    if (first !== undefined && kindOf(first) !== kindOf(element.value)) {
      return err({
        what: `array elements have different kinds: ${kindName(first)} and ${kindName(element.value)}`,
        where: "parse.ts: arrayElements",
        why: "An array holds one kind of element, so an integer, a boolean and a nested array cannot share it.",
        how: "Make every element the same kind.",
      });
    }
    elements.push(element.value);
    const separator = advance(p);
    if (separator === "]") return ok(elements);
    if (separator !== ",") {
      return err({
        what: `expected ',' or ']' in an array, found ${describeToken(separator)}`,
        where: "parse.ts: arrayElements",
        why: "Elements of an array are separated by ',' and the array ends with ']', so the list is unambiguous.",
        how: "Add ',' between elements or ']' after the last one.",
      });
    }
  }
}

const kindOf = (element: Element): string => (isArrayValue(element) ? "array" : typeof element);

// Reads an element, following one index after another, e.g. m[1][0].
function indexRead(p: Parser, name: string): Result<Operand, ProjectError> {
  const found = findBinding(p.scope, name);
  if (found === undefined) return unknownVariable(name, "parse.ts: indexRead");
  let current: Value = found.binding.value;
  while (peek(p) === "[") {
    const index = indexOperand(p, name);
    if (!index.ok) return index;
    if (!isArrayValue(current)) {
      return err({
        what: `cannot index ${JSON.stringify(name)}, which is ${kindName(current)}`,
        where: "parse.ts: indexRead",
        why: "Only an array can be indexed, and this value is an integer, a boolean or a reference.",
        how: `Index an array variable, or use ${name} directly.`,
      });
    }
    const position = requireIndex(index.value, name);
    if (!position.ok) return position;
    if (position.value < 0 || position.value >= current.length) {
      return outOfBounds(position.value, current.length, name, "parse.ts: indexRead");
    }
    const element = current[position.value];
    if (element === undefined) return outOfBounds(position.value, current.length, name, "parse.ts: indexRead");
    current = element;
  }
  if (typeof current === "object") {
    return err({
      what: `${JSON.stringify(name)} indexes an array, not a value`,
      where: "parse.ts: indexRead",
      why: "An array can be read only one element at a time, so the index must reach an integer or a boolean.",
      how: `Add another index to reach an element, e.g. ${name}[0][0].`,
    });
  }
  return ok(current);
}

// The kind of an element or value, as it appears in messages.
const kindName = (value: Value | Element): string => {
  if (isArrayValue(value)) return "an array";
  if (isReference(value)) return "a reference";
  return typeof value === "number" ? "an integer" : "a boolean";
};

// Consumes the ';' that ends a binding or assignment of the given name.
function endStatement(p: Parser, name: string): Result<void, ProjectError> {
  const semicolon = advance(p);
  if (semicolon !== ";") {
    return err({
      what: `expected ';' after the value of '${name}', found ${describeToken(semicolon)}`,
      where: "parse.ts: endStatement",
      why: "Each binding must end with ';' so the next statement or the final expression is unambiguous.",
      how: "Add ';' after the value expression.",
    });
  }
  return ok(undefined);
}

function blockBody(p: Parser): Result<Operand, ProjectError> {
  const result = p.rules.statements(p);
  if (!result.ok) return result;
  const closing = advance(p);
  if (closing !== "}") {
    return err({
      what: `missing '}' to close '{', found ${describeToken(closing)}`,
      where: "parse.ts: blockBody",
      why: "Every '{' must be matched by a '}' so the block's scope and final expression are unambiguous.",
      how: "Add '}' after the block's final expression.",
    });
  }
  return result;
}

// Reads the integer that the reference variable NAME points at, at the time of reading.
function dereference(p: Parser, name: string): Result<number, ProjectError> {
  const found = findBinding(p.scope, name);
  if (found === undefined) {
    return unknownVariable(name, "parse.ts: dereference");
  }
  const pointer = found.binding.value;
  if (!isReference(pointer)) {
    return err({
      what: `cannot dereference ${JSON.stringify(name)}, which is not a reference`,
      where: "parse.ts: dereference",
      why: "'*' only reads through a reference, and this variable holds an integer or a boolean.",
      how: `Use ${name} directly, or declare it as 'let ${name} = &<variable>;'.`,
    });
  }
  const referenced = pointer.scope.bindings.get(pointer.name)?.value;
  if (typeof referenced !== "number") {
    return err({
      what: `cannot dereference ${JSON.stringify(name)} into a reference`,
      where: "parse.ts: dereference",
      why: "The value a reference points at must be an integer to be used as one.",
      how: "Point the reference at an integer variable.",
    });
  }
  return ok(referenced);
}

function lookup(p: Parser, name: string): Result<Operand, ProjectError> {
  const found = findBinding(p.scope, name);
  if (found === undefined) return unknownVariable(name, "parse.ts: lookup");
  const value = found.binding.value;
  if (isReference(value)) {
    return err({
      what: `reference ${JSON.stringify(name)} used as a value`,
      where: "parse.ts: lookup",
      why: "A reference is not an integer or a boolean, so it cannot be used in arithmetic or as the result.",
      how: `Read the variable it points at with '*${name}'.`,
    });
  }
  if (isArrayValue(value)) {
    return err({
      what: `array ${JSON.stringify(name)} used as a value`,
      where: "parse.ts: lookup",
      why: "An array is not an integer or a boolean, so it cannot be used in arithmetic or as the result.",
      how: `Read an element with an index, e.g. ${name}[0].`,
    });
  }
  return ok(value);
}

function unknownVariable(name: string, where: string): Result<never, ProjectError> {
  return err({
    what: `unknown variable ${JSON.stringify(name)}`,
    where,
    why: "A variable can be used only after it is declared in the current block or an enclosing one, and no such binding exists.",
    how: `Declare it first with 'let ${name} = <expression>;' in this block or an enclosing one.`,
  });
}
