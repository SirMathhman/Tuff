import type { Statement, StructField } from "../ast.ts";
import type { ParseResult } from "../lexer.ts";
import type { ParserState } from "./parser-state.ts";
import type { TypeParser } from "./parser-types.ts";

/**
 * The type declaration productions, reached by the parser's statement
 * productions through the object the factory returns: the struct
 * declaration and the type alias declaration. Their bodies are pure type
 * syntax — a field list and a target type, read through the type family's
 * dispatcher — so the family sits apart from the statement productions
 * that reach expressions and the statement list, and never reaches back
 * into them, keeping the file-level import graph a DAG.
 */
export interface TypeDeclParser {
  parseStruct(): ParseResult<Statement>;
  parseTypeAlias(): ParseResult<Statement>;
}

/**
 * Creates the type declaration productions over the parser state and the
 * type family: the struct declaration and the type alias declaration,
 * each reading its type parameters' names through the token plumbing and
 * its types through the type dispatcher. The family reads the position
 * through the state and the types through the injected family.
 * @param state - the parser state: the position and the token plumbing
 * @param types - the type family's productions, whose dispatcher reads
 * the declaration's types
 * @returns the type declaration productions the parser reaches
 */
export function createTypeDeclParser(
  state: ParserState,
  types: TypeParser
): TypeDeclParser {
  const { next, atPunct, peek, expectPunct, expectIdent, expectStatementEnd } =
    state;

  // A struct declaration: struct Name { [mut] field : Type, ... }. The
  // keyword is an identifier token; fields are an optional mut, a name,
  // ':', and a type, separated by commas. A field declared mut is
  // assignable through a struct value held by a let mut variable. A type
  // parameter list may stand between the name and the field list, as a
  // function's stands between its name and its parameters. Struct names
  // are program-wide and hoisted, like function names, so the declaration
  // contributes no value and registers nothing at runtime.
  function parseStruct(): ParseResult<Statement> {
    next(); // "struct"
    const name = expectIdent();
    if (!name.isOk) return name;
    // A type parameter list between the name and the field list:
    // struct Box<T> { ... }. The names are types inside this declaration's
    // field annotations, and every literal instantiates them — from its
    // own type arguments or by inference from its field initializers.
    const typeParams: string[] = [];
    if (atPunct("<")) {
      next(); // "<"
      for (;;) {
        const typeParam = expectIdent();
        if (!typeParam.isOk) return typeParam;
        typeParams.push(typeParam.value.text);
        if (!atPunct(",")) break;
        next();
      }
      const closeTypeParams = expectPunct(">");
      if (!closeTypeParams.isOk) return closeTypeParams;
    }
    const open = expectPunct("{");
    if (!open.isOk) return open;
    const fields: StructField[] = [];
    if (!atPunct("}")) {
      for (;;) {
        // `mut` is an identifier token, so it is consumed here only when
        // it directly precedes the field name; a field named mut then
        // fails like any other keyword-shaped name.
        let mutable = false;
        const maybeMut = peek();
        if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
          next();
          mutable = true;
        }
        const fieldName = expectIdent();
        if (!fieldName.isOk) return fieldName;
        const colon = expectPunct(":");
        if (!colon.isOk) return colon;
        const fieldType = types.parseType();
        if (!fieldType.isOk) return fieldType;
        fields.push({
          name: fieldName.value.text,
          type: fieldType.value,
          mutable: mutable,
        });
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct("}");
    if (!close.isOk) return close;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "struct",
        name: name.value.text,
        namespacePath: [],
        typeParams: typeParams,
        fields: fields,
        out: false,
      },
    };
  }

  // A type alias declaration: type Name<T> = Type. The keyword is an
  // identifier token; the target takes the same type grammar annotations
  // use. A type parameter list stands between the name and the equals —
  // the names are types inside the target, and every use instantiates
  // them. Alias names are program-wide and hoisted, like struct names: a
  // resolution pass substitutes every use with the target type before
  // checking, so the declaration contributes no value and registers
  // nothing at runtime.
  function parseTypeAlias(): ParseResult<Statement> {
    next(); // "type"
    const name = expectIdent();
    if (!name.isOk) return name;
    // A type parameter list between the name and the equals: type
    // Option<T> = Some<T>. The names are types inside the target, and
    // every use supplies one type argument per name when the resolution
    // pass resolves the target.
    const typeParams: string[] = [];
    if (atPunct("<")) {
      next(); // "<"
      for (;;) {
        const typeParam = expectIdent();
        if (!typeParam.isOk) return typeParam;
        typeParams.push(typeParam.value.text);
        if (!atPunct(",")) break;
        next();
      }
      const closeTypeParams = expectPunct(">");
      if (!closeTypeParams.isOk) return closeTypeParams;
    }
    const equals = expectPunct("=");
    if (!equals.isOk) return equals;
    const target = types.parseType();
    if (!target.isOk) return target;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "typeAlias",
        name: name.value.text,
        namespacePath: [],
        typeParams: typeParams,
        target: target.value,
        out: false,
      },
    };
  }

  return { parseStruct, parseTypeAlias };
}