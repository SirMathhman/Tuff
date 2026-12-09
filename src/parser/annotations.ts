import { Err, Ok, type Result } from "../result.ts";
import { codedDiagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import { BASE_TYPE_NAMES, INTEGER_RANGES, isIntegerTypeName } from "../type-names.ts";
import type {
  AstNode,
  ComparisonOperator,
  LiteralType,
  Refinement,
  TypePointerLevel,
} from "./ast.ts";
import {
  currentSpan,
  errorAtCurrent,
  isOperator,
  peek,
  spanFrom,
  type ParserState,
} from "./state.ts";
import type { ParsedTypeName } from "./typename.ts";
/**
 * Parses a type name written after 'is' or a declaration's ':': a chain of
 * '*' / '*mut' pointer levels, then a base name from the shared table, or a
 * slice's '[element]' when a bracket follows the chain. When
 * allowStructNames is set, a bare name may also be a struct declared anywhere
 * in the program; pointer levels and array elements still require a base name.
 * @param state - The parser state.
 * @param allowStructNames - Whether a bare name may be a declared struct name.
 * @returns The pointer levels and type name, or a diagnostic error.
 */
export function parseTypeName(
  state: ParserState,
  allowStructNames = false,
): Result<ParsedTypeName, Diagnostic> {
  const first = parseSingleTypeName(state, allowStructNames);
  // '&' joins types that must match, so every condition written on any part holds.
  if (!first.ok || state.testingType) return first;
  let joined = first.value;
  while (peek(state)?.kind === "ampersand") {
    const amp = state.pos;
    state.pos++;
    const next = parseSingleTypeName(state, allowStructNames);
    if (!next.ok) return next;
    const merged = joinTypeNames(joined, next.value, spanFrom(state, amp));
    if (!merged.ok) return merged;
    joined = merged.value;
  }
  return Ok(joined);
}

/**
 * Joins two annotations written with '&'. Both must have the same shape once
 * their conditions are set aside, and the result carries every condition from
 * both, at every level.
 * @param first - The annotation before '&'.
 * @param second - The annotation after '&'.
 * @param span - Where the joined annotation is written.
 * @returns The joined annotation, or a diagnostic when the shapes differ.
 */
function joinTypeNames(
  first: ParsedTypeName,
  second: ParsedTypeName,
  span: SourceSpan,
): Result<ParsedTypeName, Diagnostic> {
  if (!sameShape(first, second)) return Err(joinMismatchError(span));
  return Ok(mergeTypeNames(first, second));
}

/**
 * Builds the diagnostic for '&' written between two types that differ.
 * @param span - Where the '&' joins the two types.
 * @returns The diagnostic.
 */
function joinMismatchError(span: SourceSpan): Diagnostic {
  return codedDiagnostic(
    "type.refinement",
    "'&' joins two different types",
    "conditions joined with '&' all describe one value, so both sides must name the same type",
    "write the same type on both sides, e.g. 'I32 > 0 & I32 < 4'",
    span,
  );
}

/**
 * Tests whether two annotations have the same type, ignoring their conditions.
 * @param a - One annotation.
 * @param b - The other.
 * @returns True when the base name, levels, and nested parts all match.
 */
function sameShape(a: ParsedTypeName, b: ParsedTypeName): boolean {
  return a.name === b.name && sameLevels(a, b) && sameNestedParts(a, b);
}

/**
 * Tests whether two annotations have the same pointer levels and array shape.
 * @param a - One annotation.
 * @param b - The other.
 * @returns True when every level's mutability, the length, and the handle flag match.
 */
function sameLevels(a: ParsedTypeName, b: ParsedTypeName): boolean {
  if (a.pointers.length !== b.pointers.length) return false;
  if (a.pointers.some((level, i) => level.mutable !== b.pointers[i]!.mutable)) return false;
  return a.array?.length === b.array?.length && a.array?.handle === b.array?.handle;
}

/**
 * Tests whether two annotations have the same slice element, tuple elements,
 * and function parameters and result, each compared as a whole annotation.
 * @param a - One annotation.
 * @param b - The other.
 * @returns True when the nested parts have the same shape.
 */
function sameNestedParts(a: ParsedTypeName, b: ParsedTypeName): boolean {
  if ((a.slice === undefined) !== (b.slice === undefined)) return false;
  if (a.slice && b.slice && !sameShape(a.slice, b.slice)) return false;
  if (a.tuple?.length !== b.tuple?.length) return false;
  if (a.tuple && b.tuple && !a.tuple.every((e, i) => sameShape(e, b.tuple![i]!))) return false;
  if (a.fn?.params.length !== b.fn?.params.length) return false;
  if (a.fn && b.fn) {
    const params = a.fn.params.every((p, i) => sameShape(p, b.fn!.params[i]!));
    if (!params || !sameShape(a.fn.ret, b.fn.ret)) return false;
  }
  return true;
}

/**
 * Merges two annotations of the same shape, keeping every condition at each level.
 * @param a - One annotation.
 * @param b - The other, of the same shape.
 * @returns The merged annotation.
 */
function mergeTypeNames(a: ParsedTypeName, b: ParsedTypeName): ParsedTypeName {
  const merged: ParsedTypeName = {
    ...a,
    refinements: [...(a.refinements ?? []), ...(b.refinements ?? [])],
  };
  if (a.slice && b.slice) merged.slice = mergeTypeNames(a.slice, b.slice);
  if (a.tuple && b.tuple) merged.tuple = a.tuple.map((e, i) => mergeTypeNames(e, b.tuple![i]!));
  if (a.fn && b.fn) {
    const params = a.fn.params.map((p, i) => mergeTypeNames(p, b.fn!.params[i]!));
    merged.fn = { params, ret: mergeTypeNames(a.fn.ret, b.fn.ret) };
  }
  return merged;
}

/**
 * Parses one type name without a trailing '&'.
 * @param state - The parser state.
 * @param allowStructNames - Whether a bare name may be a declared struct name.
 * @returns The type name, or a diagnostic error.
 */
function parseSingleTypeName(
  state: ParserState,
  allowStructNames = false,
): Result<ParsedTypeName, Diagnostic> {
  // An array annotation stands alone: it parses as one flat shape, never
  // wrapped in pointer levels and never nested inside another array.
  if (peek(state)?.kind === "leftBracket") return parseArrayName(state);
  // A parenthesized group is a function type when '=>' follows its closing
  // paren and a tuple otherwise; each element parses like this whole
  // annotation, so both nest and hold any element type.
  if (peek(state)?.kind === "leftParen") return parseParenName(state, allowStructNames);
  const pointers = parsePointerChain(state);
  if (peek(state)?.kind === "leftParen") {
    // Pointer levels followed by a group point at the group's scalar, as in
    // '*mut (I32 > 0 & I32 < 4)'.
    const group = parseParenName(state, allowStructNames);
    if (!group.ok) return group;
    return pointedGroup(state, pointers, group.value);
  }
  if (peek(state)?.kind === "leftBracket") {
    // Pointer levels followed by '[element]' name a slice: the innermost
    // level sets the slice's mutability and outer levels wrap it in refs.
    const slice = parseSliceElement(state, allowStructNames);
    if (!slice.ok) return slice;
    return Ok({ pointers, name: "", slice: slice.value });
  }
  return parseBaseName(state, allowStructNames, pointers);
}

/**
 * Applies the pointer levels written before a parenthesized group to the
 * group's scalar, so '*mut (I32 > 0)' points at a nonzero I32. Only a scalar
 * base name may sit under pointers this way; a tuple, function, slice, array,
 * or struct name is rejected.
 * @param state - The parser state, positioned after the group.
 * @param pointers - The pointer levels written before the group, outermost first.
 * @param group - The parsed group.
 * @returns The group's scalar under every pointer level, or a diagnostic.
 */
function pointedGroup(
  state: ParserState,
  pointers: TypePointerLevel[],
  group: ParsedTypeName,
): Result<ParsedTypeName, Diagnostic> {
  if (!isTypeName(group.name) || group.array !== undefined) {
    return Err(
      errorAtCurrent(
        state,
        "Expected a scalar type inside parentheses after a pointer",
        "a pointer can only point at a scalar base name, and a group under it cannot hold a tuple, function, slice, array, or struct",
        "write the scalar inside, e.g. '*mut (I32 > 0)'",
      ),
    );
  }
  return Ok({ ...group, pointers: [...pointers, ...group.pointers] });
}

/**
 * Parses the run of '*' / '*mut' levels written before a base name or bracket
 * shape, outermost first.
 * @param state - The parser state.
 * @returns The parsed pointer levels.
 */
function parsePointerChain(state: ParserState): TypePointerLevel[] {
  const pointers: TypePointerLevel[] = [];
  while (isOperator(state, "*")) {
    state.pos++;
    let mutable = false;
    if (peek(state)?.kind === "mut") {
      mutable = true;
      state.pos++;
    }
    const lifetime = skipLifetimeTag(state);
    pointers.push(lifetime === undefined ? { mutable } : { mutable, lifetime });
  }
  return pointers;
}

/**
 * Consumes the lifetime tag written right after a pointer's '*' or '*mut', as
 * in '*t I32'. The tag only changes how the name reads: it is not stored, so
 * every tagged pointer has the same type as its untagged form. Only a name
 * declared by an enclosing 'lifetimes' block is a tag; any other word is left
 * for the base-name parser.
 * @param state - The parser state, positioned just after the pointer's '*' and any 'mut'.
 * @returns The tag name consumed, or undefined when no tag is written.
 */
function skipLifetimeTag(state: ParserState): string | undefined {
  const token = peek(state);
  if (token?.kind !== "identifier" || !state.lifetimes.includes(token.name)) return undefined;
  state.pos++;
  return token.name;
}

/**
 * Builds the diagnostic for a pointer whose word is not a declared lifetime
 * and not a type, when a type follows it: the word was meant as a lifetime tag.
 * @param state - The parser state, positioned at the word.
 * @param name - The word, which is not a declared lifetime.
 * @returns The diagnostic.
 */
function undeclaredLifetimeError(state: ParserState, name: string): Diagnostic {
  return codedDiagnostic(
    "syntax.undeclaredLifetime",
    `Undeclared lifetime '${name}' in a pointer type`,
    "a lifetime tag must name a lifetime declared by an enclosing 'lifetimes' block",
    `declare it with 'lifetimes ${name} { ... }' around the declaration, or remove '${name}'`,
    currentSpan(state),
  );
}

/**
 * Tests whether the word at the current position is followed by something a
 * type can start with, so the word reads as a lifetime tag rather than a name.
 * @param state - The parser state, positioned at the word.
 * @returns True when the next token is a base type name, '[' or '('.
 */
function isTagFollowedByType(state: ParserState): boolean {
  const next = state.tokens[state.pos + 1];
  if (next?.kind === "leftBracket" || next?.kind === "leftParen") return true;
  return next?.kind === "identifier" && isTypeName(next.name);
}

/**
 * Parses a suffixed integer literal written in a type position as a literal
 * type: '100U8' is the width 'U8' whose every value equals 100. Only an integer
 * width carries a literal type; a float-form or unsuffixed number names no type
 * and leaves its token for the base-name parser. An 'is' test keeps the literal
 * explicit, so the value proof reads it directly; an annotation desugars it to
 * the refined width 'U8 == 100' that the condition machinery already proves.
 * @param state - The parser state, positioned at the token.
 * @param pointers - The pointer levels already parsed, outermost first.
 * @returns The literal type, or undefined when the token is not one.
 */
function parseLiteralTypeName(
  state: ParserState,
  pointers: TypePointerLevel[],
): Result<ParsedTypeName, Diagnostic> | undefined {
  const token = peek(state);
  if (
    token?.kind !== "number" ||
    token.isFloat === true ||
    token.suffix === undefined ||
    !isIntegerTypeName(token.suffix)
  ) {
    return undefined;
  }
  state.pos++;
  const span = { start: token.start, end: token.end };
  if (state.testingType) {
    return Ok({ pointers, name: token.suffix, literalType: { value: token.value, span } });
  }
  return Ok({
    pointers,
    name: token.suffix,
    refinements: [{ operator: "==", value: token.value, span }],
  });
}

/**
 * Parses the base name written after the pointer chain: a base type name, or
 * with allowStructNames a type parameter of the enclosing function — pointer
 * levels allowed, as in '*mut T' — or, with no pointer levels, a struct or
 * type alias declared anywhere in the program.
 * @param state - The parser state, positioned at the name.
 * @param allowStructNames - Whether a bare name may be a type parameter or a
 * declared struct or type alias name.
 * @param pointers - The pointer levels already parsed; a struct or alias name
 * requires none.
 * @returns The parsed name, or a diagnostic error.
 */
function parseBaseName(
  state: ParserState,
  allowStructNames: boolean,
  pointers: TypePointerLevel[],
): Result<ParsedTypeName, Diagnostic> {
  const literal = parseLiteralTypeName(state, pointers);
  if (literal !== undefined) return literal;
  const token = peek(state);
  const known =
    token?.kind === "identifier" &&
    (isTypeName(token.name) ||
      (allowStructNames &&
        (state.typeParams.includes(token.name) ||
          (pointers.length === 0 &&
            (state.structNames.has(token.name) || state.typeAliasNames.has(token.name))))));
  if (!token || token.kind !== "identifier" || !known) {
    if (token?.kind === "identifier" && pointers.length > 0 && isTagFollowedByType(state)) {
      return Err(undeclaredLifetimeError(state, token.name));
    }
    return Err(
      codedDiagnostic(
        "syntax.typeNameExpected",
        "Expected a type name after 'is' or ':'",
        "only 'Bool', suffixed integer widths like 'U8', float widths like 'F64', '*' / '*mut' pointer types, and struct names or type aliases declared in the program are known",
        "write 'Bool', 'U8', 'F64', '*I32', or '*mut I32'",
        currentSpan(state),
      ),
    );
  }
  if (token.name === "Int" && !state.testingType) return Err(abstractIntError(state));
  state.pos++;
  const typeArgs = scanAnnotationTypeArgs(state);
  return parseCondition(
    state,
    typeArgs === undefined
      ? { pointers, name: token.name }
      : { pointers, name: token.name, typeArgs },
  );
}

/**
 * Scans the type-argument list of a generic alias use: '<' name (',' name)* '>',
 * written right after the annotation's name. Nothing is consumed unless the
 * whole shape matches, so a '<' that opens a condition — whose bound is always
 * a constant, never a bare name — falls through untouched. A type written
 * after 'is' takes none: 'is' tests base names only, so the comparison there
 * or a stray bracket closes the shape and the leftover rejects it.
 * @param state - The parser state, positioned just after the annotation's name.
 * @returns The type-argument names, or undefined when no instantiation starts here.
 */
function scanAnnotationTypeArgs(state: ParserState): string[] | undefined {
  if (state.testingType) return undefined;
  const open = peek(state);
  if (!open || open.kind !== "operator" || open.operator !== "<") return undefined;
  const names: string[] = [];
  let p = state.pos + 1;
  for (;;) {
    const token = state.tokens[p];
    if (!token || token.kind !== "identifier") return undefined;
    names.push(token.name);
    p++;
    if (state.tokens[p]?.kind === "comma") {
      p++;
      continue;
    }
    break;
  }
  const close = state.tokens[p];
  if (!close || close.kind !== "operator" || close.operator !== ">") return undefined;
  state.pos = p + 1; // sit just past '>', where the annotation continues
  return names;
}

/**
 * Parses a slice element written just inside a slice annotation's '[': a full
 * annotation parsed like the whole type, so slice elements nest and hold any
 * type. A ']' must close the bracket directly; a '; length' inside a slice's
 * bracket writes an array shape, which no pointer level may precede.
 * @param state - The parser state, positioned at '['.
 * @param allowStructNames - Whether the element name may be a declared struct name.
 * @returns The parsed element annotation, or a diagnostic error.
 */
function parseSliceElement(
  state: ParserState,
  allowStructNames: boolean,
): Result<ParsedTypeName, Diagnostic> {
  state.pos++; // consume '['
  const element = parseTypeName(state, allowStructNames);
  if (!element.ok) return element;
  if (peek(state)?.kind !== "rightBracket") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ']' to close the slice type",
        "a slice annotation writes '[element]' with no length; a ';' inside a slice's bracket would write an array shape, and an array annotation stands alone",
        "write a slice without a length, like '*[I32]', or an array on its own, like '[I32; 3]'",
      ),
    );
  }
  state.pos++;
  return element;
}

/**
 * Parses an array type name: '[' element ';' length ']', where the element is
 * a scalar base name or an immutable string handle '*Str', and the length
 * counts the elements. The shape is flat — one element and a positive literal
 * length — so it parses in one pass with no recursion.
 * @param state - The parser state, positioned at '['.
 * @returns The array annotation, or a diagnostic error.
 */
function parseArrayName(state: ParserState): Result<ParsedTypeName, Diagnostic> {
  state.pos++; // consume '['
  const element = parseArrayElement(state);
  if (!element.ok) return element;
  const name = element.value.name;
  const handle = element.value.handle;
  const conditionedElement = parseElementConditions(state, element.value);
  if (!conditionedElement.ok) return conditionedElement;
  // A literal element carries its '== value' condition ahead of any condition
  // written on the element name.
  const literal = element.value.literal;
  const conditions = conditionedElement.value.refinements ?? [];
  const refinements: Refinement[] =
    literal !== undefined
      ? [{ operator: "==", value: literal.value, span: literal.span }, ...conditions]
      : conditions;
  const separator = peek(state);
  if (!separator || separator.kind !== "semicolon") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ';' between an array's element type and its length",
        "an array annotation reads '[element; length]'",
        "write '; ' followed by the element count",
      ),
    );
  }
  state.pos++;
  const lengthToken = peek(state);
  if (
    !lengthToken ||
    lengthToken.kind !== "number" ||
    lengthToken.suffix !== undefined ||
    lengthToken.isFloat === true ||
    !Number.isSafeInteger(lengthToken.value) ||
    lengthToken.value < 1
  ) {
    return Err(
      errorAtCurrent(
        state,
        "Expected a positive integer as the array length",
        "a length counts whole elements, so it must be written directly, without a suffix or a fractional part, as a number of at least 1",
        "write the count itself, e.g. '[I32; 3]'",
      ),
    );
  }
  state.pos++;
  if (peek(state)?.kind !== "rightBracket") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ']' to close the array type",
        "a '[' is still open",
        "add ']'",
      ),
    );
  }
  state.pos++;
  return Ok({
    pointers: [],
    name,
    refinements: refinements.length > 0 ? refinements : undefined,
    array: { length: lengthToken.value, ...(handle ? { handle: true } : {}) },
  });
}

/**
 * Parses the conditions on an array's element, which may be joined with '&' as
 * in '[I32 > 0 & I32 < 4; 2]'. Each joined element must name the same type as
 * the first, and a string handle element takes no conditions.
 * @param state - The parser state, positioned just after the first element.
 * @param first - The first element, already parsed.
 * @returns The element annotation carrying every condition, or a diagnostic.
 */
function parseElementConditions(
  state: ParserState,
  first: ArrayElement,
): Result<ParsedTypeName, Diagnostic> {
  const refinements: Refinement[] = [];
  let element = first;
  for (;;) {
    if (!element.handle) {
      const conditioned = parseCondition(state, { pointers: [], name: element.name });
      if (!conditioned.ok) return conditioned;
      refinements.push(...(conditioned.value.refinements ?? []));
    }
    if (peek(state)?.kind !== "ampersand") break;
    const amp = state.pos;
    state.pos++;
    const next = parseArrayElement(state);
    if (!next.ok) return next;
    if (next.value.name !== first.name || next.value.handle !== first.handle) {
      return Err(joinMismatchError(spanFrom(state, amp)));
    }
    element = next.value;
  }
  return Ok({
    pointers: [],
    name: first.name,
    refinements: refinements.length > 0 ? refinements : undefined,
  });
}

/** An array annotation's parsed element. */
interface ArrayElement {
  /** The element's base type name. */
  name: string;
  /** Whether the element is an immutable string handle '*Str'. */
  handle: boolean;
  /** The literal type '100U8' written as the element; undefined for a plain name. */
  literal?: LiteralType | undefined;
}

/**
 * Parses the element written just inside an array annotation's '[': a scalar
 * base name, or an immutable string handle '*Str'. A mutable handle has no
 * value an array can hold, so '*mut Str' is rejected here.
 * @param state - The parser state, positioned just after '['.
 * @returns The element's type name and whether it is a handle, or an error.
 */
function parseArrayElement(state: ParserState): Result<ArrayElement, Diagnostic> {
  const element = peek(state);
  // A suffixed integer literal element writes a literal type, which an
  // annotation carries as the element's condition; an 'is' array test has no
  // static form for the value, so it is rejected rather than silently dropped.
  if (
    element?.kind === "number" &&
    element.isFloat !== true &&
    element.suffix !== undefined &&
    isIntegerTypeName(element.suffix)
  ) {
    if (state.testingType) {
      return Err(
        errorAtCurrent(
          state,
          "'is' array tests accept a plain element name only",
          "'is' tests an array shape against one scalar element name and its length; a literal type inside the brackets has no static test form",
          "write 'is [name; length]', like 'is [I32; 2]', or test the element's value outside the array",
        ),
      );
    }
    state.pos++;
    return Ok({
      name: element.suffix,
      handle: false,
      literal: { value: element.value, span: { start: element.start, end: element.end } },
    });
  }
  if (element && element.kind === "operator" && element.operator === "*") {
    state.pos++;
    let mutable = false;
    if (peek(state)?.kind === "mut") {
      mutable = true;
      state.pos++;
    }
    skipLifetimeTag(state);
    const elementName = peek(state);
    if (!elementName || elementName.kind !== "identifier" || elementName.name !== "Str") {
      return Err(
        errorAtCurrent(
          state,
          `Expected 'Str' after '${mutable ? "*mut" : "*"}' in an array element`,
          "the only reference an array element may hold is an immutable string handle",
          "write '*Str' as the element, or a scalar element type like 'I32'",
        ),
      );
    }
    if (mutable) {
      return Err(
        errorAtCurrent(
          state,
          "Array elements cannot be mutable references",
          "a '*mut Str' element could never hold a value, because a string literal denotes an immutable handle",
          "write '*Str' instead of '*mut Str'",
        ),
      );
    }
    state.pos++;
    return Ok({ name: elementName.name, handle: true });
  }
  if (
    !element ||
    element.kind !== "identifier" ||
    (!isTypeName(element.name) && !state.typeParams.includes(element.name))
  ) {
    return Err(
      codedDiagnostic(
        "syntax.typeNameExpected",
        "Expected an element type inside '['",
        "array elements must be scalar type names, a type parameter of the enclosing function, or an immutable string handle '*Str'; arrays cannot nest inside one another",
        "write a scalar element type, e.g. '[I32; 3]', or a handle element, e.g. '[*Str; 3]'",
        currentSpan(state),
      ),
    );
  }
  if (element.name === "Int" && !state.testingType) return Err(abstractIntError(state));
  state.pos++;
  return Ok({ name: element.name, handle: false });
}

/**
 * Parses a parenthesized type group: an element list closed by ')', which is a
 * function type when '=>' follows — its elements are the parameters and the
 * type after '=>' the result — a tuple when it holds two or more elements, and
 * otherwise the single element it groups, as in '(I32 > 0 & I32 < 4)'. An empty group '()' can
 * only open a zero-parameter function type. Each element parses like a whole
 * annotation, so groups nest freely. A trailing comma is rejected, since a
 * tuple counts its elements.
 * @param state - The parser state, positioned at '('.
 * @param allowStructNames - Whether an element name may be a declared struct name.
 * @returns The function or tuple annotation, or a diagnostic error.
 */
function parseParenName(
  state: ParserState,
  allowStructNames: boolean,
): Result<ParsedTypeName, Diagnostic> {
  state.pos++; // consume '('
  // An empty group can only be the parameter list of a zero-parameter type.
  if (peek(state)?.kind === "rightParen") {
    state.pos++;
    if (peek(state)?.kind !== "arrow") {
      return Err(
        errorAtCurrent(
          state,
          "Expected '=>' after '()'",
          "an empty type group holds no elements, and only a function type can write none",
          "write '() => ReturnType', or list at least two element types inside the parentheses",
        ),
      );
    }
    state.pos++;
    const ret = parseTypeName(state, allowStructNames);
    if (!ret.ok) return ret;
    return Ok({ pointers: [], name: "", fn: { params: [], ret: ret.value } });
  }
  const elements: ParsedTypeName[] = [];
  for (;;) {
    const element = parseTypeName(state, allowStructNames);
    if (!element.ok) {
      return element;
    }
    elements.push(element.value);
    if (peek(state)?.kind !== "comma") break;
    state.pos++;
  }
  if (peek(state)?.kind !== "rightParen") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or ')' in the type group",
        "elements are separated by commas and a '(' is still open",
        "separate elements with ',', then close with ')'",
      ),
    );
  }
  state.pos++;
  // '=>' after the closing paren makes the group a function type; the elements
  // are its parameters and the parsed type after '=>' its result.
  if (peek(state)?.kind === "arrow") {
    state.pos++;
    const ret = parseTypeName(state, allowStructNames);
    if (!ret.ok) return ret;
    return Ok({ pointers: [], name: "", fn: { params: elements, ret: ret.value } });
  }
  // One element written alone is only a group, so the group is that element's type.
  if (elements.length === 1) return Ok(elements[0]!);
  return Ok({ pointers: [], name: "", tuple: elements });
}

/**
 * Builds the diagnostic for 'Int' written as the type of a value.
 * @param state - The parser state, positioned at the name.
 * @returns The diagnostic.
 */
function abstractIntError(state: ParserState): Diagnostic {
  return errorAtCurrent(
    state,
    "'Int' is not a type a value can have",
    "'Int' is only the supertype of the integer widths, for 'is' tests",
    "write a width, such as 'I32'",
  );
}

/**
 * Checks whether a word is one of the known base type names.
 * @param name - The identifier text.
 * @returns True when the word names a base type.
 */
export function isTypeName(name: string): boolean {
  return BASE_TYPE_NAMES.some((known) => known === name);
}

/**
 * Parses 'max<T>()' or 'min<T>()' once the name is consumed, as the literal
 * limit of the width. Anything not spelled exactly so is left unconsumed.
 * @param state - The parser state.
 * @param name - The consumed identifier's name.
 * @param first - The index of the identifier token, for spans.
 * @returns The limit literal, or undefined.
 */
export function parseWidthLimit(
  state: ParserState,
  name: string,
  first: number,
): AstNode | undefined {
  if (name !== "max" && name !== "min") return undefined;
  const [open, width, close, left, right] = state.tokens.slice(state.pos, state.pos + 5);
  if (open?.kind !== "operator" || open.operator !== "<") return undefined;
  if (width?.kind !== "identifier" || !isIntegerTypeName(width.name)) return undefined;
  if (close?.kind !== "operator" || close.operator !== ">") return undefined;
  if (left?.kind !== "leftParen" || right?.kind !== "rightParen") return undefined;
  state.pos += 5;
  const [min, max] = INTEGER_RANGES[width.name];
  const value = name === "max" ? max : min;
  return { kind: "literal", value, suffix: width.name, span: spanFrom(state, first) };
}

/** The comparisons a condition after a type may write. */
const COMPARISONS: readonly string[] = ["==", "!=", "<", "<=", ">", ">="];

/**
 * Tests whether an operator compares.
 * @param operator - The operator's text.
 * @returns True for a comparison operator.
 */
function isComparison(operator: string): operator is ComparisonOperator {
  return COMPARISONS.includes(operator);
}

/**
 * Parses the constant a condition compares against: an integer, optionally
 * negated, or 'max<T>()' / 'min<T>()'.
 * @param state - The parser state.
 * @returns The value, or a diagnostic.
 */
function parseBound(state: ParserState): Result<number, Diagnostic> {
  const negated = isOperator(state, "-");
  if (negated) state.pos++;
  const token = peek(state);
  let value: number | undefined;
  if (token?.kind === "number") {
    state.pos++;
    value = token.value;
  } else if (token?.kind === "identifier") {
    state.pos++;
    const limit = parseWidthLimit(state, token.name, state.pos - 1);
    if (limit?.kind === "literal") value = limit.value;
    else state.pos--;
  }
  if (value !== undefined) return Ok(negated ? -value : value);
  return Err(
    errorAtCurrent(
      state,
      "Expected a constant after the comparison in a type",
      "a condition on a type compares against a value known while compiling",
      "write an integer, or 'max<I32>()' / 'min<I32>()'",
    ),
  );
}

/**
 * Parses the optional condition after a base type name, which binds to that
 * name: '*I32 != 0' points at a nonzero I32. A type written after 'is' takes
 * none, because the comparison there belongs to the expression.
 * @param state - The parser state, positioned just after the name.
 * @param type - The annotation parsed so far.
 * @returns The annotation carrying its condition, or a diagnostic.
 */
function parseCondition(
  state: ParserState,
  type: ParsedTypeName,
): Result<ParsedTypeName, Diagnostic> {
  const token = peek(state);
  if (state.testingType || token?.kind !== "operator" || !isComparison(token.operator)) {
    return Ok(type);
  }
  const first = state.pos;
  state.pos++;
  const value = parseBound(state);
  if (!value.ok) return value;
  const refinement = { operator: token.operator, value: value.value, span: spanFrom(state, first) };
  return Ok({ ...type, refinements: [refinement] });
}
