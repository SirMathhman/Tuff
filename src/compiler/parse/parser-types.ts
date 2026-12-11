import type {
  ArrayType,
  BaseType,
  FnType,
  GlobalRefType,
  LiteralType,
  MutRefType,
  NumberLiteral,
  PinnedStringType,
  RefPointee,
  SharedRefType,
  StructPattern,
  StructPatternField,
} from "../ast.ts";
import { TYPE_NAMES } from "../kinds.ts";
import type { ParseResult } from "../lexer.ts";
import { fail } from "../lexer.ts";
import { joinPath } from "../namespace.ts";
import type { ParserState } from "./parser-state.ts";

// The numeric-literal parser, injected from the expression family: the
// type family reads a literal type's number through the one scanner, so
// its suffix validates and strips as it does in expression position.
type NumericLiteralParser = () => ParseResult<NumberLiteral>;

/**
 * The type family's productions, reached by the expression and statement
 * families through the object the factory returns: the type dispatcher,
 * the type atom with its speculative type-argument list, the base type
 * name, and the struct pattern. The family never reaches back into the
 * families that reach it, keeping the file-level import graph a DAG.
 */
export interface TypeParser {
  parseType(): ParseResult<BaseType | FnType>;
  parseTypeAtom(): ParseResult<BaseType>;
  parseBaseType(): ParseResult<BaseType>;
  parseStructPattern(where: string): ParseResult<StructPattern>;
  scanTypeArgs(follow?: string): ParseResult<BaseType[]>;
}

/**
 * Creates the type family's productions over the parser state: the type
 * dispatcher, the type atom with its speculative type-argument list, the
 * base type name, the struct pattern, and the rest of the family's
 * productions. The family reads the position and the token plumbing
 * through the state and the numeric literal through the injected parser
 * — the expression family's productions reach the type productions
 * through the returned object, and the type family never reaches back.
 * @param state - the parser state: the position and the token plumbing
 * @param parseNumber - the numeric-literal parser, injected from the
 * expression family
 * @returns the type productions the other families reach
 */
export function createTypeParser(
  state: ParserState,
  parseNumber: NumericLiteralParser
): TypeParser {
  const { peek, next, atPunct, describe, expectPunct, expectIdent } = state;

  // The speculative type-argument list: '<' type (',' type)* '>' with
  // the caller's follow token immediately after — '(' for a generic
  // call's shape, '{' for a generic struct literal's — or no follow
  // token at all in type position, where '<' has no comparison to be.
  // The caller restores the position on failure and reads the operator as a
  // comparison; a failure's message never surfaces, because '<' is one
  // until the list's shape proves otherwise.
  function scanTypeArgs(follow?: string): ParseResult<BaseType[]> {
    next(); // "<"
    const typeArgs: BaseType[] = [];
    for (;;) {
      // The base grammar alone: a type argument is a type name — an
      // array or reference type parses here and the checker rejects it
      // as no instantiation, while a function type is no type argument
      // shape at all and the scan fails back to the comparison.
      const type = parseBaseType();
      if (!type.isOk) return type;
      typeArgs.push(type.value);
      if (!atPunct(",")) break;
      next();
    }
    const close = expectPunct(">");
    if (!close.isOk) return close;
    if (follow !== undefined && !atPunct(follow)) {
      return fail(`Type arguments must be followed by '${follow}'`);
    }
    return { isOk: true, value: typeArgs };
  }
  // A type — the right side of is, a let annotation, a parameter or
  // return annotation: a function type or a plain type. Function types
  // are writable wherever a type is written; inside a function type the
  // parameters and the return are plain types, so function types do not
  // nest.
  function parseType(): ParseResult<BaseType | FnType> {
    const token = peek();
    if (token.kind === "punct" && token.text === "(") {
      return parseFnType();
    }
    const first = parseTypeAtom();
    if (!first.isOk) return first;
    // A union: `|`-separated type forms, each a type atom — a base type
    // with its optional type-argument list. A value satisfies the union
    // by satisfying any member. `||` is the logical-or token, a distinct
    // punct the lexer matches first, so a union's `|` never collides.
    if (!atPunct("|")) return first;
    const members: BaseType[] = [first.value];
    while (atPunct("|")) {
      next(); // "|"
      const member = parseTypeAtom();
      if (!member.isOk) return member;
      members.push(member.value);
    }
    return { isOk: true, value: { kind: "unionType", members } };
  }

  // A type atom: a base type with its optional type-argument list. A
  // struct name in type position carries the list — `Option<I32>` in an
  // annotation, `Some<I32>` as an is-check target. The scan is
  // speculative and carries no follow token: type position holds no
  // comparison for '<' to be, so the list's own shape is the proof, and
  // a failed scan restores the position for the caller's grammar — the
  // comparison tier after an is target, the statement end after an
  // annotation.
  function parseTypeAtom(): ParseResult<BaseType> {
    const base = parseBaseType();
    if (!base.isOk) return base;
    if (
      typeof base.value !== "string" &&
      base.value.kind === "structType" &&
      atPunct("<")
    ) {
      const save = state.pos;
      const scanned = scanTypeArgs();
      if (scanned.isOk) {
        return {
          isOk: true,
          value: {
            kind: "structType",
            name: base.value.name,
            typeArgs: scanned.value,
          },
        };
      }
      state.pos = save;
    }
    return base;
  }

  // A struct pattern: the field list an is-pattern or a match case
  // binds — `Name { field : name, ... }`. The braces hold one entry per
  // bound field — a field name, ':', and the name the entry binds —
  // separated by commas, with the same optional trailing semicolon
  // struct literals have. Binding names only: a literal value or a
  // nested pattern is no entry, and the name a binding stands is the
  // grammar's proof. The position names the defect's family: an
  // is-pattern binds in a then branch, a match case in its body.
  function parseStructPattern(where: string): ParseResult<StructPattern> {
    next(); // "{"
    const fields: StructPatternField[] = [];
    if (!atPunct("}")) {
      for (;;) {
        const fieldName = expectIdent();
        if (!fieldName.isOk) return fieldName;
        const colon = expectPunct(":");
        if (!colon.isOk) return colon;
        const binding = expectIdent();
        if (!binding.isOk) return binding;
        // A brace after the bound name would open a nested pattern:
        // the entry binds one name, so the grammar rejects the shape
        // here rather than letting the closing-brace check report a
        // brace the entry never closed.
        if (atPunct("{")) {
          return fail(
            `The Tuff program's ${where} binds names, not patterns: the entry for '${fieldName.value.text}' is followed by a '{' that would open a nested pattern — an entry is a declared field's name, a colon, and the one name the entry binds, so the grammar reads the name and stops; bind the field to a name — 'P { x : foo }' — and decide the nested struct with a check of its own`
          );
        }
        fields.push({
          name: fieldName.value.text,
          binding: binding.value.text,
        });
        // A semicolon before the closing brace is optional — the same
        // freedom struct literals have — trailing alone: the entry
        // separator stays the comma, and a semicolon the brace does not
        // follow is put back for the closing-brace check to report.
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
      value: { kind: "structPattern", fields: fields },
    };
  }

  // A function type: (T, T, ...) => T with zero or more parameters. The
  // parameters and the return type are plain types.
  function parseFnType(): ParseResult<FnType> {
    next(); // "("
    const params: BaseType[] = [];
    if (!atPunct(")")) {
      for (;;) {
        const param = parseBaseType();
        if (!param.isOk) return param;
        params.push(param.value);
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct(")");
    if (!close.isOk) return close;
    const arrow = expectPunct("=>");
    if (!arrow.isOk) return arrow;
    const returnType = parseBaseType();
    if (!returnType.isOk) return returnType;
    return {
      isOk: true,
      value: {
        kind: "fnType",
        params: params,
        returnType: returnType.value,
      },
    };
  }

  function parseBaseType(): ParseResult<BaseType> {
    const token = peek();
    if (token.kind === "punct" && token.text === "[") {
      // The unsized form is a pointee's alone: a bare annotation site
      // requires the length.
      return parseArrayType(false);
    }
    if (token.kind === "punct" && token.text === "*") {
      return parseRefType();
    }
    // A literal token in type position is the literal type itself: the
    // type whose only value is that exact literal. The dispatch precedes
    // the type-name lookup, so a quoted "Str" is the string's literal
    // type, never the Str name.
    if (
      token.kind === "string" ||
      token.kind === "char" ||
      token.kind === "number"
    ) {
      return parseLiteralType();
    }
    const typeName = TYPE_NAMES.find((name) => name === token.text);
    if (typeName !== undefined) {
      next();
      // The postfix length notation belongs to Str alone: Str[3] is
      // the array type [Str; 3], the string counterpart of [I32; 3].
      if (typeName === "Str" && atPunct("[")) {
        return parseStrPostfix();
      }
      return { isOk: true, value: typeName };
    }
    // An identifier that is not a type name is a struct name: the checker
    // resolves it against the program's struct declarations. A qualified
    // name — ident :: ident — names a struct inside a namespace, and the
    // path's segments join through the namespace module into the one name
    // the tables key.
    if (token.kind === "ident") {
      // true and false are identifier tokens that expression position
      // reads as boolean literals, and the type position reads them the
      // same way: they are the boolean literal types, so a struct named
      // after one stands by its qualified name alone.
      if (token.text === "true" || token.text === "false") {
        next();
        return {
          isOk: true,
          value: {
            kind: "literalType",
            value: token.text === "true",
            tag: undefined,
            source: token.text,
          },
        };
      }
      next();
      const segments = [token.text];
      while (atPunct("::")) {
        next(); // "::"
        const segment = expectIdent();
        if (!segment.isOk) return segment;
        segments.push(segment.value.text);
      }
      return {
        isOk: true,
        value: { kind: "structType", name: joinPath(segments) },
      };
    }
    return fail(
      `Expected a type name but found ${describe(token)} at offset ${token.offset}`
    );
  }

  // The literal type: the literal token in type position stands as the
  // type whose only value is that exact literal. The string token's text
  // is the characters unescaped — the lexer decoded them — and the
  // source spelling re-escapes them; the number token goes through
  // parseNumber, so its suffix validates and strips as it does in
  // expression position, and the source keeps the written spelling; the
  // character token takes expression position's single-character rule,
  // and its value is the character's code point, the value a character
  // literal evaluates to.
  function parseLiteralType(): ParseResult<LiteralType> {
    const token = peek();
    if (token.kind === "string") {
      next();
      return {
        isOk: true,
        value: {
          kind: "literalType",
          value: token.text,
          tag: undefined,
          source: JSON.stringify(token.text),
        },
      };
    }
    if (token.kind === "char") {
      next();
      if (token.text.length !== 1) {
        return fail(
          `Expected a single character inside the character literal at offset ${token.offset}, but found '${token.text}'`
        );
      }
      return {
        isOk: true,
        value: {
          kind: "literalType",
          value: token.text.codePointAt(0) as number,
          tag: undefined,
          source: `'${token.text}'`,
        },
      };
    }
    const source = token.text;
    const parsed = parseNumber();
    if (!parsed.isOk) return parsed;
    return {
      isOk: true,
      value: {
        kind: "literalType",
        value: Number(parsed.value.text),
        tag: parsed.value.tag,
        source,
      },
    };
  }

  // An array type: [Element; Length], or — only where a reference
  // pointee is parsed — [Element] with no length at all. The element is
  // a type name; everywhere else the length is required, and a missing
  // ';' is the defect expectPunct reports.
  function parseArrayType(allowUnsized: boolean): ParseResult<ArrayType> {
    next(); // "["
    const elementToken = peek();
    const element = TYPE_NAMES.find((name) => name === elementToken.text);
    if (element === undefined) {
      return fail(
        `Expected a type name but found ${describe(elementToken)} at offset ${elementToken.offset}`
      );
    }
    next();
    // The unsized form belongs to reference pointees alone.
    if (allowUnsized && atPunct("]")) {
      next();
      return {
        isOk: true,
        value: {
          kind: "arrayType",
          element: element,
          length: undefined,
        },
      };
    }
    const semi = expectPunct(";");
    if (!semi.isOk) return semi;
    const length = parseArrayLength();
    if (!length.isOk) return length;
    const close = expectPunct("]");
    if (!close.isOk) return close;
    return {
      isOk: true,
      value: {
        kind: "arrayType",
        element: element,
        length: length.value,
      },
    };
  }

  // The array length token: a plain number. A suffixed or fractional
  // token is not a length (Number("2U8") would silently be NaN).
  function parseArrayLength(): ParseResult<number> {
    const lengthToken = peek();
    if (lengthToken.kind !== "number" || !/^\d+$/.test(lengthToken.text)) {
      return fail(
        `Expected an array length but found ${describe(lengthToken)} at offset ${lengthToken.offset}`
      );
    }
    next();
    return { isOk: true, value: Number(lengthToken.text) };
  }

  // The Str postfix notation: after the Str name is consumed, a
  // following [Length] turns it into the length-pinned string type —
  // Str[Length] is the type of a string of exactly Length characters,
  // the string counterpart of the bracket array [Str; Length]. The
  // notation belongs to Str alone; every other type name keeps the
  // single prefix spelling.
  function parseStrPostfix(): ParseResult<PinnedStringType> {
    const open = expectPunct("[");
    if (!open.isOk) return open;
    const length = parseArrayLength();
    if (!length.isOk) return length;
    const close = expectPunct("]");
    if (!close.isOk) return close;
    return {
      isOk: true,
      value: {
        kind: "pinnedStringType",
        length: length.value,
      },
    };
  }

  // A reference type: *mut Name, *global Name, or *Name. The pointee is a
  // type name, an array type — sized or, alone among type sites, unsized —
  // a length-pinned string, or another reference type, so **I32,
  // *mut *I32, *[I32; 3], *[I32], and *global Str[4] parse at any depth.
  function parseRefType(): ParseResult<
    MutRefType | SharedRefType | GlobalRefType
  > {
    next(); // "*"
    // The keywords after the * are optional: *mut Name is a mutable
    // reference type, *global Name a program-lifetime (global) reference,
    // and *Name a shared one.
    let kind: "mut" | "global" | "shared" = "shared";
    const modToken = peek();
    if (modToken.kind === "ident") {
      if (modToken.text === "mut") {
        next();
        kind = "mut";
      } else if (modToken.text === "global") {
        next();
        kind = "global";
      }
    }
    const pointeeToken = peek();
    let pointee: RefPointee;
    if (pointeeToken.kind === "punct" && pointeeToken.text === "*") {
      const nested = parseRefType();
      if (!nested.isOk) return nested;
      pointee = nested.value;
    } else if (pointeeToken.kind === "punct" && pointeeToken.text === "[") {
      // A pointee may omit the length: *[I32] points at an array the
      // type does not size.
      const array = parseArrayType(true);
      if (!array.isOk) return array;
      pointee = array.value;
    } else {
      const name = TYPE_NAMES.find(
        (candidate) => candidate === pointeeToken.text
      );
      if (name === undefined) {
        return fail(
          `Expected a type name but found ${describe(pointeeToken)} at offset ${pointeeToken.offset}`
        );
      }
      next();
      // The pointee may carry the Str postfix notation: *Str[3] points
      // at the length-3 string type Str[3].
      if (name === "Str" && atPunct("[")) {
        const postfix = parseStrPostfix();
        if (!postfix.isOk) return postfix;
        pointee = postfix.value;
      } else {
        pointee = name;
      }
    }
    if (kind === "global") {
      return {
        isOk: true,
        value: { kind: "globalRefType", pointee: pointee },
      };
    }
    return {
      isOk: true,
      value:
        kind === "mut"
          ? { kind: "mutRefType", pointee: pointee }
          : { kind: "sharedRefType", pointee: pointee },
    };
  }

  return {
    parseType,
    parseTypeAtom,
    parseBaseType,
    parseStructPattern,
    scanTypeArgs,
  };
}
