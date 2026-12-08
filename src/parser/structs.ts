import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { AstNode, StructDeclNode, StructFieldNode, StructLiteralEntry } from "./ast.ts";
import { errorAtCurrent, peek, spanFrom, type ParserState } from "./state.ts";
import { parseTypeName } from "./typename.ts";
import { parseIndexTail } from "./arrays.ts";
import { parseTypeParams } from "./function.ts";

/**
 * Parses a struct declaration: 'struct' name ['<' type parameters '>'] '{'
 * ['mut'] field (',' ...)* '}'. Each field reads '[mut] name : typeName'; the
 * type may name any struct in the program, though the checker rejects nested
 * struct fields. Type parameters scope the field annotations: they name them,
 * and every instantiation writes one type argument per parameter.
 * @param state - The parser state, positioned at 'struct'.
 * @returns The parsed declaration or a diagnostic error.
 */
export function parseStructDecl(state: ParserState): Result<StructDeclNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume 'struct'
  const nameToken = peek(state);
  if (!nameToken || nameToken.kind !== "identifier") {
    return Err(
      errorAtCurrent(
        state,
        "Expected identifier after 'struct'",
        "a struct needs a name that is not a keyword",
        "write 'struct Name { ... }'",
      ),
    );
  }
  state.pos++;
  let typeParams: string[] | undefined;
  const afterName = peek(state);
  if (afterName?.kind === "operator" && afterName.operator === "<") {
    const parsed = parseTypeParams(state);
    if (!parsed.ok) return parsed;
    typeParams = parsed.value;
    state.typeParams.push(...typeParams);
  }
  if (peek(state)?.kind !== "leftBrace") {
    return Err(
      errorAtCurrent(
        state,
        "Expected '{' after the struct name",
        "every struct declares its fields inside braces",
        `write 'struct ${nameToken.name} { x : I32, ... }'`,
      ),
    );
  }
  state.pos++;
  const fields: StructFieldNode[] = [];
  if (peek(state)?.kind !== "rightBrace") {
    for (;;) {
      const field = parseStructField(state);
      if (!field.ok) {
        return field;
      }
      fields.push(field.value);
      if (peek(state)?.kind !== "comma") break;
      state.pos++;
    }
  }
  if (peek(state)?.kind !== "rightBrace") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or '}' in the struct definition",
        "fields are separated by commas and a '{' is still open",
        "separate fields with ',', then close with '}'",
      ),
    );
  }
  state.pos++;
  for (let i = 0; i < (typeParams?.length ?? 0); i++) state.typeParams.pop();
  return Ok({
    kind: "structDecl",
    name: nameToken.name,
    ...(typeParams === undefined ? {} : { typeParams }),
    fields,
    span: spanFrom(state, first),
  });
}

/**
 * Parses one struct field: optional 'mut', a name, ':' and a type name.
 * The opening '{' or ',' separator must already be consumed.
 * @param state - The parser state, positioned at the field's start.
 * @returns The parsed field or a diagnostic error.
 */
function parseStructField(state: ParserState): Result<StructFieldNode, Diagnostic> {
  const first = state.pos;
  let mutable = false;
  if (peek(state)?.kind === "mut") {
    mutable = true;
    state.pos++;
  }
  const nameToken = peek(state);
  if (!nameToken || nameToken.kind !== "identifier") {
    return Err(
      errorAtCurrent(
        state,
        "Expected a field name",
        "each field is written '[mut] name : Type'",
        "use an identifier as the field name",
      ),
    );
  }
  state.pos++;
  if (peek(state)?.kind !== "colon") {
    return Err(
      errorAtCurrent(
        state,
        `Expected ':' after field '${nameToken.name}'`,
        "every field declares its demanded type",
        `write '${nameToken.name} : Type'`,
      ),
    );
  }
  state.pos++;
  const annotation = parseTypeName(state, true);
  if (!annotation.ok) return annotation;
  return Ok({
    kind: "structField",
    name: nameToken.name,
    mutable,
    annotation: annotation.value,
    span: spanFrom(state, first),
  });
}

/**
 * Parses a struct literal: 'Name' ['<' type arguments '>'] '{' [name : value,
 * ...] '}'. The '{' must already be positioned at. Every declared field must
 * appear exactly once; that completeness check belongs to the checker, which
 * knows the fields.
 * @param state - The parser state, positioned at '{'.
 * @param name - The struct name written before the braces.
 * @param first - Index of the struct name token, for the node's span.
 * @param typeArgs - The type arguments written between the name and the
 * braces, when the literal instantiates a generic struct.
 * @returns The parsed literal or a diagnostic error.
 */
export function parseStructLiteral(
  state: ParserState,
  name: string,
  first: number,
  typeArgs?: string[],
): Result<AstNode, Diagnostic> {
  // Diagnostics quote the literal as written: 'Pair<I32> { ... }' when the
  // name carries type arguments.
  const shape = typeArgs === undefined ? name : `${name}<${typeArgs.join(", ")}>`;
  state.pos++; // consume '{'
  const entries: StructLiteralEntry[] = [];
  if (peek(state)?.kind !== "rightBrace") {
    for (;;) {
      const entryFirst = state.pos;
      const nameToken = peek(state);
      if (!nameToken || nameToken.kind !== "identifier") {
        return Err(
          errorAtCurrent(
            state,
            `Expected a field name inside '${shape} { ... }'`,
            "each entry is written 'name : value'",
            "use an identifier as the field name",
          ),
        );
      }
      state.pos++;
      if (peek(state)?.kind !== "colon") {
        return Err(
          errorAtCurrent(
            state,
            `Expected ':' after '${nameToken.name}' in '${shape} { ... }'`,
            "each entry writes its value after ':'",
            `write '${nameToken.name} : value'`,
          ),
        );
      }
      state.pos++;
      const value = state.dispatch.expression(state);
      if (!value.ok) {
        return value;
      }
      entries.push({
        kind: "structLiteralEntry",
        name: nameToken.name,
        value: value.value,
        span: spanFrom(state, entryFirst),
      });
      if (peek(state)?.kind !== "comma") break;
      state.pos++;
    }
  }
  if (peek(state)?.kind !== "rightBrace") {
    return Err(
      errorAtCurrent(
        state,
        `Expected ',' or '}' in '${shape} { ... }'`,
        "entries are separated by commas and a '{' is still open",
        "separate entries with ',', then close with '}'",
      ),
    );
  }
  state.pos++;
  return Ok({
    kind: "structLiteral",
    name,
    ...(typeArgs === undefined ? {} : { typeArgs }),
    entries,
    span: spanFrom(state, first),
  });
}

/**
 * Wraps an expression in index and field nodes for each '[' index ']' or
 * '.field' suffix written after it. The two suffixes interleave freely, so
 * 'xs[0].y', 'pt.x[1]', and 'a.b.c' all parse.
 * @param state - The parser state.
 * @param target - The expression being extended.
 * @returns The indexed / field-accessed expression or a diagnostic error.
 */
export function parseMemberTail(state: ParserState, target: AstNode): Result<AstNode, Diagnostic> {
  let node = target;
  for (;;) {
    const kind = peek(state)?.kind;
    if (kind === "leftBracket") {
      const indexed = parseIndexTail(state, node);
      if (!indexed.ok) return indexed;
      node = indexed.value;
      continue;
    }
    if (kind !== "dot") break;
    const first = state.pos;
    state.pos++; // consume '.'
    const nameToken = peek(state);
    // '.0' reads an element of a tuple value; '.field' reads a struct field.
    if (
      nameToken?.kind === "number" &&
      nameToken.suffix === undefined &&
      Number.isSafeInteger(nameToken.value) &&
      nameToken.value >= 0
    ) {
      const index = nameToken.value;
      state.pos++;
      node = { kind: "tupleAccess", target: node, index, span: spanFrom(state, first) };
      continue;
    }
    if (!nameToken || nameToken.kind !== "identifier") {
      return Err(
        errorAtCurrent(
          state,
          "Expected a field name or tuple index after '.'",
          "'.field' names the field to read on a struct value and '.index' names one element of a tuple value",
          "write '.x' or '.0' after the value expression",
        ),
      );
    }
    state.pos++;
    node = {
      kind: "fieldAccess",
      target: node,
      field: nameToken.name,
      span: spanFrom(state, first),
    };
  }
  return Ok(node);
}
