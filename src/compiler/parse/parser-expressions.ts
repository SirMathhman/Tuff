import type {
  BaseType,
  CaseClause,
  Expression,
  MatchPattern,
  Statement,
  StructLiteralField,
  StructPattern,
  StructPatternField,
} from "../ast.ts";
import type { ParseResult } from "../lexer.ts";
import { fail } from "../lexer.ts";
import { joinPath } from "../namespace.ts";
import type { ParserState } from "./parser-state.ts";
import { parseNumber } from "./parser-state.ts";
import type { TypeParser } from "./parser-types.ts";

// Precedence tiers, loosest first.
const TIERS: string[][] = [
  ["||"],
  ["&&"],
  ["==", "!="],
  ["<", ">", "<=", ">=", "is"],
  ["+", "-"],
  ["*", "/", "%"],
];

// The compound-assignment operators. Each desugars to plain assignment
// with the base operator applied to the target and the assigned value:
// x op= v is the same AST as x = x op v.
const COMPOUND_OPS = ["+=", "-=", "*=", "/=", "%="];

// The block-statement parser, injected from the parser's statement
// productions: a block expression's `{ ... }` reaches the statement
// family through it — the injection that breaks the expression ↔
// statement cycle without an import.
type StatementBlockParser = (allowOut: boolean) => ParseResult<Statement[]>;

/**
 * The expression family's productions, reached by the parser's statement
 * productions through the object the factory returns: the expression
 * dispatcher is the one they reach.
 */
export interface ExpressionParser {
  parseExpression(): ParseResult<Expression>;
}

/**
 * Creates the expression family's productions over the parser state: the
 * dispatcher and the tier walk beneath it. The family reads the position
 * and the token plumbing through the state, the type productions through
 * the injected object, and a block expression's statement list through
 * the injected parser — the statement family never reaches back into
 * this module, keeping the file-level import graph a DAG.
 * @param state - the parser state: the position and the token plumbing
 * @param types - the type family's productions
 * @param parseBlockStatements - the block-statement parser, injected from
 * the parser's statement productions
 * @returns the expression productions the statement side reaches
 */
export function createExpressionParser(
  state: ParserState,
  types: TypeParser,
  parseBlockStatements: StatementBlockParser
): ExpressionParser {
  const { peek, next, atPunct, describe, expectPunct, expectIdent } = state;

  function parseExpression(): ParseResult<Expression> {
    const left = parseBinary(0);
    if (!left.isOk) return left;
    const token = peek();
    if (
      token.kind === "punct" &&
      (token.text === "=" || COMPOUND_OPS.includes(token.text))
    ) {
      next();
      const value = parseExpression();
      if (!value.isOk) return value;
      if (token.text === "=") {
        return {
          isOk: true,
          value: { kind: "assign", target: left.value, value: value.value },
        };
      }
      // A compound assignment desugars to plain assignment with the base
      // operator applied: x += 2 is the same AST as x = x + 2. The target
      // node is shared between the two positions; the AST is immutable,
      // and the checker only mutates its own bindings.
      return {
        isOk: true,
        value: {
          kind: "assign",
          target: left.value,
          value: {
            kind: "binary",
            op: token.text.slice(0, -1),
            left: left.value,
            right: value.value,
          },
        },
      };
    }
    return left;
  }

  function parseBinary(tier: number): ParseResult<Expression> {
    const operators = TIERS[tier];
    if (operators === undefined) return parseUnary();
    let left = parseBinary(tier + 1);
    if (!left.isOk) return left;
    for (;;) {
      const token = peek();
      // "is" is an identifier token that acts as an operator only in the
      // tier whose operator list contains it (the comparison tier).
      const text =
        token.kind === "punct"
          ? token.text
          : token.kind === "ident" && token.text === "is"
            ? "is"
            : "";
      if (!operators.includes(text)) return left;
      next();
      if (text === "is") {
        // is takes a type on its right — a type name or an array type —
        // not an expression. A union is no target: is decides by a
        // single type form, so the parse rejects one here rather than
        // letting the checker or emitter meet a form it does not decide.
        const typeExpr = types.parseType();
        if (!typeExpr.isOk) return typeExpr;
        if (
          typeof typeExpr.value !== "string" &&
          typeExpr.value.kind === "unionType"
        ) {
          return fail(
            "The is-check's type is a single type form, not a union — is decides by one type, so 'x is A | B' leaves the verdict undefined; check one member at a time, or name the struct a union alias stands for"
          );
        }
        // A struct pattern may stand after the target: `temp is
        // Some<I32> { value : foo }` binds foo to the field. The grammar
        // admits a pattern wherever an is-check is written — the checker
        // rejects one everywhere but an if condition's entire is-check —
        // so the brace's grammar needs no position sense here.
        let pattern: StructPattern | undefined;
        if (atPunct("{")) {
          const parsedPattern = types.parseStructPattern("is-pattern");
          if (!parsedPattern.isOk) return parsedPattern;
          pattern = parsedPattern.value;
        }
        left = {
          isOk: true,
          value: {
            kind: "is",
            operand: left.value,
            type: typeExpr.value,
            exposure: false,
            pattern: pattern,
          },
        };
        continue;
      }
      const right = parseBinary(tier + 1);
      if (!right.isOk) return right;
      left = {
        isOk: true,
        value: {
          kind: "binary",
          op: text,
          left: left.value,
          right: right.value,
        },
      };
    }
  }

  function parseUnary(): ParseResult<Expression> {
    if (atPunct("&")) {
      next();
      let mutable = false;
      const maybeMut = peek();
      if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
        next();
        mutable = true;
      }
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return {
        isOk: true,
        value: { kind: "borrow", operand: operand.value, mutable: mutable },
      };
    }
    if (atPunct("*")) {
      next();
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return { isOk: true, value: { kind: "deref", operand: operand.value } };
    }
    if (atPunct("-") || atPunct("+") || atPunct("!")) {
      const op = next().text;
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return {
        isOk: true,
        value: { kind: "unary", op: op, operand: operand.value },
      };
    }
    return parsePostfix();
  }

  function parsePostfix(): ParseResult<Expression> {
    let expression = parsePrimary();
    if (!expression.isOk) return expression;
    // The type arguments a committed '<' branch parsed for the call
    // that must follow: the scan only commits when '>' is followed by
    // '(', so the next loop iteration is that call.
    let pendingTypeArgs: BaseType[] | undefined;
    for (;;) {
      if (atPunct(".")) {
        next();
        const property = expectIdent();
        if (!property.isOk) return property;
        // global.this is the explicit global scope reference: a member
        // whose object is the name global and whose property is this
        // desugars to the global view identifier — a name-"this"
        // identifier flagged global. Every check that special-cases the
        // view sees the view it names, and the flag keeps the
        // transparent prefix below from desugaring later members away:
        // global.this.x reads the view's x live, never a closure's.
        // global is contextual like out — an ordinary identifier
        // everywhere the form does not apply.
        if (
          expression.value.kind === "identifier" &&
          expression.value.name === "global" &&
          property.value.text === "this"
        ) {
          expression = {
            isOk: true,
            value: { kind: "identifier", name: "this", global: true },
          };
        } else if (
          expression.value.kind === "identifier" &&
          expression.value.name === "this" &&
          expression.value.global !== true
        ) {
          // this is a transparent scope prefix: this.x is exactly x, so
          // a member whose object is the name this desugars to the plain
          // identifier. Every rule downstream — name resolution,
          // mutability, compound assignment, borrow, deref, tags, the
          // string and struct member rules — then sees the identifier
          // the prefix would have wrapped, and bare this stays the
          // undefined name it always was.
          expression = {
            isOk: true,
            value: { kind: "identifier", name: property.value.text },
          };
        } else if (
          expression.value.kind === "identifier" &&
          expression.value.name !== "this" &&
          property.value.text === "this"
        ) {
          // X.this is the named function's view: the checker resolves
          // the name to the declaration it names. An identifier named
          // this never reaches here — the branches above own that name —
          // so the form only ever carries a candidate declaration name.
          expression = {
            isOk: true,
            value: {
              kind: "namedView",
              name: expression.value.name,
              viewOf: undefined,
            },
          };
        } else {
          expression = {
            isOk: true,
            value: {
              kind: "member",
              object: expression.value,
              property: property.value.text,
            },
          };
        }
      } else if (atPunct("<")) {
        // '<' starts a type-argument list only when the list closes
        // with '>' immediately followed by '(' — the generic call's
        // shape. Any other reading leaves '<' the comparison operator:
        // the position is restored and the expression ends here, so
        // the binary tier parses the operator.
        const save = state.pos;
        const scanned = types.scanTypeArgs("(");
        if (!scanned.isOk) {
          state.pos = save;
          return expression;
        }
        pendingTypeArgs = scanned.value;
      } else if (atPunct("(")) {
        next();
        const args: Expression[] = [];
        if (!atPunct(")")) {
          for (;;) {
            const arg = parseExpression();
            if (!arg.isOk) return arg;
            args.push(arg.value);
            if (!atPunct(",")) break;
            next();
          }
        }
        const close = expectPunct(")");
        if (!close.isOk) return close;
        expression = {
          isOk: true,
          value: {
            kind: "call",
            callee: expression.value,
            typeArgs: pendingTypeArgs,
            args: args,
          },
        };
        pendingTypeArgs = undefined;
      } else if (atPunct("[")) {
        next();
        const index = parseExpression();
        if (!index.isOk) return index;
        const close = expectPunct("]");
        if (!close.isOk) return close;
        expression = {
          isOk: true,
          value: {
            kind: "index",
            object: expression.value,
            index: index.value,
          },
        };
      } else {
        return expression;
      }
    }
  }

  function parsePrimary(): ParseResult<Expression> {
    const token = peek();
    if (token.kind === "number") {
      return parseNumber(state);
    }
    if (token.kind === "char") {
      next();
      if (token.text.length !== 1) {
        return fail(
          `Expected a single character inside the character literal at offset ${token.offset}, but found '${token.text}'`
        );
      }
      return { isOk: true, value: { kind: "character", char: token.text } };
    }
    if (token.kind === "string") {
      next();
      return { isOk: true, value: { kind: "string", text: token.text } };
    }
    if (token.kind === "ident") {
      if (token.text === "if") {
        return parseIf();
      }
      if (token.text === "match") {
        return parseMatch();
      }
      next();
      if (token.text === "true" || token.text === "false") {
        return { isOk: true, value: { kind: "boolean", text: token.text } };
      }
      // A qualified name — ident :: ident — names a struct inside a
      // namespace: the path's segments join through the namespace module
      // into the one name the tables key, and the braces that follow make
      // it a struct literal, the angle list a generic struct literal's. A
      // path no brace or angle list follows stands as an identifier — a
      // namespaced fn's path — and the postfix tier still parses the
      // call's '(' or the comparison '<' that follows it.
      if (atPunct("::")) {
        const segments = [token.text];
        while (atPunct("::")) {
          next(); // "::"
          const segment = expectIdent();
          if (!segment.isOk) return segment;
          segments.push(segment.value.text);
        }
        const path = joinPath(segments);
        if (atPunct("{")) {
          return parseStructLiteral(path);
        }
        if (atPunct("<")) {
          const save = state.pos;
          const scanned = types.scanTypeArgs("{");
          if (scanned.isOk) {
            return parseStructLiteral(path, scanned.value);
          }
          state.pos = save;
        }
        return { isOk: true, value: { kind: "identifier", name: path } };
      }
      // An identifier followed by '{' is a struct literal: the name names
      // a struct declaration, and the braces hold its field initializers.
      // The checker resolves the name against the program's structs.
      if (atPunct("{")) {
        return parseStructLiteral(token.text);
      }
      // An identifier followed by '<' starts a type-argument list only
      // when the list closes with '>' immediately followed by '{' — the
      // generic struct literal's shape. Any other reading leaves '<' the
      // comparison operator: the position is restored and the identifier
      // stands, so the postfix tier still sees the comparison's operands.
      if (atPunct("<")) {
        const save = state.pos;
        const scanned = types.scanTypeArgs("{");
        if (scanned.isOk) {
          return parseStructLiteral(token.text, scanned.value);
        }
        state.pos = save;
      }
      return { isOk: true, value: { kind: "identifier", name: token.text } };
    }
    if (atPunct("(")) {
      next();
      const expression = parseExpression();
      if (!expression.isOk) return expression;
      const close = expectPunct(")");
      if (!close.isOk) return close;
      return expression;
    }
    if (atPunct("{")) {
      next();
      const statements = parseBlockStatements(false);
      if (!statements.isOk) return statements;
      return {
        isOk: true,
        value: { kind: "blockExpr", statements: statements.value },
      };
    }
    if (atPunct("[")) {
      next();
      const elements: Expression[] = [];
      if (!atPunct("]")) {
        for (;;) {
          const element = parseExpression();
          if (!element.isOk) return element;
          elements.push(element.value);
          if (!atPunct(",")) break;
          next();
        }
      }
      const close = expectPunct("]");
      if (!close.isOk) return close;
      return { isOk: true, value: { kind: "array", elements: elements } };
    }
    return fail(
      `Expected an expression but found ${describe(token)} at offset ${token.offset}`
    );
  }

  // A struct literal: Name { field : value, ... }, optionally with a
  // type-argument list between the name and the braces — Name<T> { ... }.
  // The braces hold one initializer per field — a field name, ':', and
  // its value — separated by commas; the checker verifies the name, the
  // type arguments, and the field list against the struct declaration.
  function parseStructLiteral(
    name: string,
    typeArgs?: BaseType[]
  ): ParseResult<Expression> {
    next(); // "{"
    const fields: StructLiteralField[] = [];
    if (!atPunct("}")) {
      for (;;) {
        const fieldName = expectIdent();
        if (!fieldName.isOk) return fieldName;
        const colon = expectPunct(":");
        if (!colon.isOk) return colon;
        const value = parseExpression();
        if (!value.isOk) return value;
        fields.push({ name: fieldName.value.text, value: value.value });
        // A semicolon before the closing brace is optional — the freedom
        // statements already have — trailing alone: the field separator
        // stays the comma, and a semicolon the brace does not follow is
        // put back for the closing-brace check to report.
        if (atPunct(";")) {
          const save = state.pos;
          next();
          if (!atPunct("}")) state.pos = save;
        }
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct("}");
    if (!close.isOk) return close;
    return {
      isOk: true,
      value: {
        kind: "structLiteral",
        name: name,
        typeArgs: typeArgs,
        fields: fields,
      },
    };
  }

  // An if expression: if (condition) then else alternative. The keyword
  // is an identifier token; the condition is parenthesized, and else is
  // required because Tuff has no unit value.
  function parseIf(): ParseResult<Expression> {
    next(); // "if"
    const open = expectPunct("(");
    if (!open.isOk) return open;
    const condition = parseExpression();
    if (!condition.isOk) return condition;
    const close = expectPunct(")");
    if (!close.isOk) return close;
    const then = parseExpression();
    if (!then.isOk) return then;
    const elseToken = peek();
    if (!(elseToken.kind === "ident" && elseToken.text === "else")) {
      return fail(
        `Expected 'else' but found ${describe(elseToken)} at offset ${elseToken.offset}`
      );
    }
    next();
    const alternative = parseExpression();
    if (!alternative.isOk) return alternative;
    return {
      isOk: true,
      value: {
        kind: "if",
        condition: condition.value,
        then: then.value,
        alternative: alternative.value,
      },
    };
  }

  // A match expression: match (scrutinee) { case pattern => body; ... }.
  // The keyword is an identifier token; at least one case is required,
  // and every case body is terminated with ';'.
  function parseMatch(): ParseResult<Expression> {
    next(); // "match"
    const open = expectPunct("(");
    if (!open.isOk) return open;
    const scrutinee = parseExpression();
    if (!scrutinee.isOk) return scrutinee;
    const closeParen = expectPunct(")");
    if (!closeParen.isOk) return closeParen;
    const openBrace = expectPunct("{");
    if (!openBrace.isOk) return openBrace;
    const cases: CaseClause[] = [];
    const first = parseCase();
    if (!first.isOk) return first;
    cases.push(first.value);
    while (!atPunct("}")) {
      const clause = parseCase();
      if (!clause.isOk) return clause;
      cases.push(clause.value);
    }
    const closeBrace = expectPunct("}");
    if (!closeBrace.isOk) return closeBrace;
    return {
      isOk: true,
      value: { kind: "match", scrutinee: scrutinee.value, cases: cases },
    };
  }

  function parseCase(): ParseResult<CaseClause> {
    const token = peek();
    if (!(token.kind === "ident" && token.text === "case")) {
      return fail(
        `Expected 'case' but found ${describe(token)} at offset ${token.offset}`
      );
    }
    next(); // "case"
    const pattern = parsePattern();
    if (!pattern.isOk) return pattern;
    const arrow = expectPunct("=>");
    if (!arrow.isOk) return arrow;
    const body = parseExpression();
    if (!body.isOk) return body;
    const end = expectPunct(";");
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: { kind: "case", pattern: pattern.value, body: body.value },
    };
  }

  function parsePattern(): ParseResult<MatchPattern> {
    const token = peek();
    if (token.kind === "ident" && token.text === "_") {
      next();
      return { isOk: true, value: { kind: "wildcard" } };
    }
    if (token.kind === "number") {
      return parseNumber(state);
    }
    if (token.kind === "char") {
      next();
      if (token.text.length !== 1) {
        return fail(
          `Expected a single character inside the character literal at offset ${token.offset}, but found '${token.text}'`
        );
      }
      return { isOk: true, value: { kind: "character", char: token.text } };
    }
    if (token.kind === "string") {
      next();
      return { isOk: true, value: { kind: "string", text: token.text } };
    }
    if (
      token.kind === "ident" &&
      (token.text === "true" || token.text === "false")
    ) {
      next();
      return { isOk: true, value: { kind: "boolean", text: token.text } };
    }
    if (token.kind === "ident") {
      // The remaining identifiers stand a struct case: the struct name
      // — a qualified path and an optional type-argument list exactly
      // as an is-check's target carries them — and the optional field
      // bindings the case stands. A type name is no struct: a case's
      // brand decides by a declared struct, and Int or Str names none.
      const atom = types.parseTypeAtom();
      if (!atom.isOk) return atom;
      const target = atom.value;
      if (typeof target === "string" || target.kind !== "structType") {
        const named =
          typeof target === "string" ? `'${target}'` : describe(token);
        return fail(
          `The Tuff program's match case pattern names ${named}, which is no struct — a case's struct pattern decides by a declared struct's brand, so a type name stands no case; give the case a literal pattern, a _ case, or a struct the program declares`
        );
      }
      let fields: StructPatternField[] = [];
      if (atPunct("{")) {
        const parsedPattern = types.parseStructPattern("match case");
        if (!parsedPattern.isOk) return parsedPattern;
        fields = parsedPattern.value.fields;
      }
      return {
        isOk: true,
        value: { kind: "structCase", type: target, fields: fields },
      };
    }
    return fail(
      `Expected a literal pattern, '_', or a struct name but found ${describe(token)} at offset ${token.offset}`
    );
  }

  return { parseExpression };
}
