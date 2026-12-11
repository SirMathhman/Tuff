import type {
  ArrayType,
  BaseType,
  Expression,
  FnType,
  RefPointee,
  Tag,
} from "../ast.ts";
import type { CheckResult, ElementKind } from "../kinds.ts";
import {
  INTEGER_RANGES,
  arrayKindOf,
  elementKind,
  fail,
  foldableValue,
  kindOfName,
  tagOf,
} from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import { lookup } from "../scopes.ts";

/**
 * Render an annotation in a defect: U8, [U8; 2], *mut U8, **I32,
 * (I32, U8) => Bool, Point, Box<I32>, "foo", 3U8, 'c', true. The
 * is-check's type-argument gate reads it across files.
 * @param annotation - the annotation to render
 * @returns the text the defect quotes
 */
export function annotationText(annotation: BaseType | FnType): string {
  if (typeof annotation === "string") return annotation;
  if (annotation.kind === "arrayType") {
    // An unsized pointee's array carries no length: it renders [I32].
    return annotation.length !== undefined
      ? `[${annotation.element}; ${annotation.length}]`
      : `[${annotation.element}]`;
  }
  if (annotation.kind === "fnType") {
    const params = annotation.params.map(annotationText).join(", ");
    return `(${params}) => ${annotationText(annotation.returnType)}`;
  }
  if (annotation.kind === "structType") {
    return annotation.typeArgs !== undefined
      ? `${annotation.name}<${annotation.typeArgs.map(annotationText).join(", ")}>`
      : annotation.name;
  }
  // A literal type renders its source spelling — quotes, escapes, and
  // suffix included — so the defect names what the program wrote.
  if (annotation.kind === "literalType") return annotation.source;
  if (annotation.kind === "pinnedStringType") {
    return `Str[${annotation.length}]`;
  }
  if (annotation.kind === "globalRefType") {
    return `*global ${annotationText(annotation.pointee)}`;
  }
  if (annotation.kind === "unionType") {
    return annotation.members.map(annotationText).join(" | ");
  }
  const inner = annotationText(annotation.pointee);
  return annotation.kind === "mutRefType" ? `*mut ${inner}` : `*${inner}`;
}

/**
 * The initializer's literal reading: the value it pins and its rendering
 * for a defect — a string's characters, a number's value, a boolean, or
 * a character literal's code point.
 */
export interface LiteralReading {
  value: string | number | boolean;
  text: string;
}

/**
 * The initializer's literal reading, undefined for any non-literal
 * expression, whose value the checker cannot see through.
 * @param init - the initializer expression
 * @returns the reading, or undefined
 */
export function literalReading(
  init: Expression
): LiteralReading | undefined {
  switch (init.kind) {
    case "string":
      return {
        value: init.text,
        text: `the string ${JSON.stringify(init.text)}`,
      };
    case "boolean":
      return { value: init.text === "true", text: `the boolean ${init.text}` };
    case "number":
      return { value: Number(init.text), text: `the number ${init.text}` };
    case "character":
      return {
        value: init.char.codePointAt(0) as number,
        text: `the character '${init.char}'`,
      };
    default:
      return undefined;
  }
}

// The tag a reference value's pointee carries: a borrow expression points
// at its operand, whose tag is the operand's; a variable bound to a borrow
// points at the variable it borrows, which the reference record names.
// Otherwise the pointee is opaque.
function pointeeTagOf(
  expr: Expression,
  type: ValueType,
  scopes: Map<string, Binding>[]
): Tag | undefined {
  if (expr.kind === "borrow") {
    return tagOf(expr.operand, (name) => lookup(name, scopes)?.tag);
  }
  const borrowed = type?.borrowedFrom;
  const binding =
    borrowed !== undefined ? lookup(borrowed, scopes) : undefined;
  return binding?.tag;
}

/**
 * Check the annotation's pointee chain against what the initializer
 * reveals. A type-name pointee is checked against the pointee's tag; an
 * array pointee against the pointee site's array kind; a pinned-string
 * pointee against the pointee site's string kind and, when the site is a
 * borrow of a string literal, its length; a nested reference pointee
 * resolves the pointee site and recurses; a global pointee erases, and
 * the chain continues at its pointee.
 * @param head - the defect head the message starts with
 * @param pointee - the annotation's pointee
 * @param expr - the initializer expression
 * @param type - the initializer's value type
 * @param scopes - the scope stack
 * @returns undefined, or a check error
 */
export function checkPointeeChain(
  head: string,
  pointee: RefPointee,
  expr: Expression,
  type: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(pointee);
  if (typeof pointee === "string") {
    if (pointee === "Bool") {
      // A Bool pointee follows the kind machinery: a pointee the checker
      // cannot type suits it.
      const kind =
        expr.kind === "borrow" ? elementKind(expr.operand) : undefined;
      if (kind === undefined || kind === "boolean") {
        return { isOk: true, value: undefined };
      }
      return fail(
        `${head} but its pointee is a value of type ${kind}`,
        `${text} requires a boolean pointee; the pointee is a value of type ${kind}`,
        "Point at a boolean value, or annotate with the pointee's actual type"
      );
    }
    if (pointee === "Str") {
      // A Str pointee follows the kind machinery, like a Bool pointee:
      // a pointee the checker cannot type suits it.
      const kind =
        expr.kind === "borrow" ? elementKind(expr.operand) : undefined;
      if (kind === undefined || kind === "string") {
        return { isOk: true, value: undefined };
      }
      return fail(
        `${head} but its pointee is a value of type ${kind}`,
        `${text} requires a string pointee; the pointee is a value of type ${kind}`,
        "Point at a string value, or annotate with the pointee's actual type"
      );
    }
    if (pointee === "Void") {
      // Like checkNameAnnotation's tripwire: the parser admits Void
      // only in a fn declaration's return annotation, and a reference
      // pointee never parses as one — the branch guards the separation.
      return fail(
        `The Tuff program points at Void, which names no value`,
        `Void names the no-value promise of a fn declaration's return annotation — the one position the parser admits it in — and a reference pointee is a value's type, where Void is an ordinary identifier, never a type`,
        `Keep Void on a fn declaration's return annotation, or point at a type the value's pointee admits`
      );
    }
    const tag = pointeeTagOf(expr, type, scopes);
    if (tag === undefined) {
      return fail(
        `${head} but its pointee is not an integer`,
        `${text} names an integer pointee type; the checker cannot tag the pointee as an integer`,
        "Point at an integer value, or annotate with a pointee type the value fits"
      );
    }
    if (pointee === "Int") {
      // Int is the supertype of every integer tag, and it has no range.
      return { isOk: true, value: undefined };
    }
    if (tag === pointee) {
      return { isOk: true, value: undefined };
    }
    if (tag === "Int") {
      // A generic pointee adapts when its statically known value fits the
      // range; only a snapshot of literal arithmetic can carry it.
      const value =
        expr.kind === "borrow" ? foldableValue(expr.operand) : undefined;
      if (value === undefined) return { isOk: true, value: undefined };
      const [min, max] = INTEGER_RANGES[pointee];
      if (Number.isInteger(value) && value >= min && value <= max) {
        return { isOk: true, value: undefined };
      }
      return fail(
        `${head} but its pointee is a value outside the ${text} range`,
        `A ${text} pointee is an integer from ${min} to ${max}; the pointee adapts to the annotation, but its statically known value is ${value}`,
        "Point at a value inside the range, or annotate with a wider pointee type"
      );
    }
    const an = tag.startsWith("I");
    return fail(
      `${head} but its pointee is ${an ? "an" : "a"} ${tag} value`,
      `${text} requires a ${pointee} pointee; the pointee carries the ${tag} tag`,
      `Point at a ${pointee} value, or annotate with the pointee's actual type`
    );
  }
  if (pointee.kind === "arrayType") {
    return checkArrayPointee(head, pointee, expr, type, scopes);
  }
  if (pointee.kind === "pinnedStringType") {
    // A pinned-string pointee follows the Str pointee rule — the site
    // must be a string, and a site the checker cannot type suits it —
    // and when the site is a borrow of a string literal, whose length is
    // statically visible, the literal must carry the pin's length.
    const kind =
      expr.kind === "borrow" ? elementKind(expr.operand) : undefined;
    if (kind !== undefined && kind !== "string") {
      return fail(
        `${head} but its pointee is a value of type ${kind}`,
        `${text} requires a string pointee; the pointee is a value of type ${kind}`,
        "Point at a string value, or annotate with the pointee's actual type"
      );
    }
    if (expr.kind === "borrow") {
      const reading = literalReading(expr.operand);
      if (reading !== undefined && typeof reading.value === "string") {
        const length = reading.value.length;
        if (length !== pointee.length) {
          return fail(
            `${head} but its pointee is ${reading.text}, a string of ${length} character${length === 1 ? "" : "s"}`,
            `${text} requires a pointee string of exactly ${pointee.length} character${pointee.length === 1 ? "" : "s"}; the pointee is a string of ${length}`,
            `Point at a string of ${pointee.length} characters, or annotate with the pointee's actual type`
          );
        }
      }
    }
    return { isOk: true, value: undefined };
  }
  if (pointee.kind === "globalRefType") {
    // A global pointee erases like a global annotation: the chain
    // continues at its pointee, without consuming a reference layer —
    // *global T describes the value T, not a box holding it.
    return checkPointeeChain(head, pointee.pointee, expr, type, scopes);
  }
  // A nested reference pointee: the pointee must itself be a reference of
  // matching mutability, and its pointee continues the chain. The pointee
  // site is statically visible only when the initializer borrows a
  // variable or is a variable bound to a borrow.
  const site = pointeeSiteOf(expr, type, scopes);
  if (site === undefined) {
    return fail(
      `${head} but the checker cannot see its pointee chain`,
      `${text} expects a nested reference pointee; the initializer reveals no pointee to check`,
      "Initialize with a borrow of a variable, or a variable bound to a borrow"
    );
  }
  if (site.type === undefined) {
    return fail(
      `${head} but its pointee is not a reference`,
      `${text} expects a reference pointee; the pointee is a plain value`,
      "Point at a reference value, or annotate with a plain pointee type"
    );
  }
  const pointeeWantsMut = pointee.kind === "mutRefType";
  if (pointeeWantsMut !== site.type.mutable) {
    const has = site.type.mutable ? "mutable" : "shared";
    const wants = pointeeWantsMut ? "mutable" : "shared";
    return fail(
      `${head} but its pointee is a ${has} reference`,
      `${text} expects a ${wants} reference pointee; the pointee is ${has}`,
      "Point at a reference of matching mutability, or annotate with the pointee's actual type"
    );
  }
  return checkPointeeChain(head, pointee.pointee, site.expr, site.type, scopes);
}

// Check an array pointee against the annotation's array type: the
// pointee site must be a known array whose element kind matches the
// annotation's element type, and whose length matches the annotation's
// when the type carries one and the site is an array literal, whose
// length is statically visible there — an unsized pointee carries no
// length to match, and a variable site reveals only the binding's array
// kind, not its length, mirroring the array annotation's rule for a
// variable initializer. A pointee the checker cannot see is a defect it
// cannot verify the annotation against, mirroring the nested reference
// pointee's rule.
function checkArrayPointee(
  head: string,
  pointee: ArrayType,
  expr: Expression,
  type: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(pointee);
  const site = pointeeSiteOf(expr, type, scopes);
  if (site === undefined) {
    return fail(
      `${head} but the checker cannot see its pointee`,
      `${text} expects an array pointee; the initializer reveals no pointee to check`,
      "Initialize with a borrow of a variable, or a variable bound to a borrow"
    );
  }
  const kind = arrayKindAtSite(site.expr, scopes);
  if (kind === undefined) {
    return fail(
      `${head} but its pointee is not an array`,
      `${text} expects an array pointee; the pointee is not a known array`,
      "Point at an array value, or annotate with a pointee type the value fits"
    );
  }
  const wanted = kindOfName(pointee.element);
  if (kind !== wanted) {
    return fail(
      `${head} but its pointee is a ${kind} array`,
      `${text} requires ${wanted} elements; the pointee is an array of ${kind} elements`,
      `Point at an array of ${wanted} values, or annotate with the pointee's actual type`
    );
  }
  // An unsized pointee carries no length to match; a sized one matches
  // a literal site's visible length, and only a literal site's.
  if (
    pointee.length !== undefined &&
    site.expr.kind === "array" &&
    site.expr.elements.length !== pointee.length
  ) {
    const given = site.expr.elements.length;
    return fail(
      `${head} but its pointee holds ${given} element${given === 1 ? "" : "s"}`,
      `${text} has exactly ${pointee.length} element${pointee.length === 1 ? "" : "s"}; the pointee is an array of ${given}`,
      `Point at an array of ${pointee.length} elements, or annotate with the pointee array's actual length`
    );
  }
  return { isOk: true, value: undefined };
}

// The pointee site of a reference value: the expression whose value the
// pointee is, and the reference info that expression carries.
interface PointeeSite {
  expr: Expression;
  type: ValueType;
}

// The pointee site of a reference value: a borrow points at its operand;
// a variable bound to a borrow points at the variable it borrows.
// Otherwise nothing is revealed.
function pointeeSiteOf(
  expr: Expression,
  type: ValueType,
  scopes: Map<string, Binding>[]
): PointeeSite | undefined {
  if (expr.kind === "borrow") {
    if (expr.operand.kind === "identifier") {
      const binding = lookup(expr.operand.name, scopes);
      return { expr: expr.operand, type: binding?.type };
    }
    // A snapshot of a non-variable borrows no variable; its pointee is
    // the operand value itself.
    return { expr: expr.operand, type: undefined };
  }
  const borrowed = type?.borrowedFrom;
  if (borrowed !== undefined) {
    return {
      expr: { kind: "identifier", name: borrowed },
      type: lookup(borrowed, scopes)?.type,
    };
  }
  return undefined;
}

// The array kind the pointee site's value has, when statically visible:
// a variable reveals its binding's array kind, an array literal reveals
// its elements' kind, and anything else — a call, a host binding, a
// member read — reveals none.
function arrayKindAtSite(
  expr: Expression,
  scopes: Map<string, Binding>[]
): ElementKind | undefined {
  if (expr.kind === "identifier") {
    return lookup(expr.name, scopes)?.arrayKind;
  }
  return arrayKindOf(expr);
}
