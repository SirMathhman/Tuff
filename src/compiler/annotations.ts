import type { CheckResult, ElementKind } from "./kinds.ts";
import type {
  ArrayType,
  BaseType,
  Expression,
  FnType,
  LiteralType,
  MutRefType,
  PinnedStringType,
  RefPointee,
  SharedRefType,
  Tag,
  TypeName,
} from "./ast.ts";
import type { Binding, ValueType } from "./scopes.ts";
import {
  arrayKindOf,
  elementKind,
  fail,
  foldableValue,
  INTEGER_RANGES,
  kindOfName,
  tagOf,
} from "./kinds.ts";
import { callableLookup, lookup } from "./scopes.ts";
import { structOf } from "./tables/structs.ts";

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
 * The element kind an annotation's array form decides, or undefined when
 * the annotation is not an array type. The checker's binding derivation
 * asks this when a let or assignment binding takes its array kind from
 * the annotation rather than the value.
 * @param annotation - the annotation to inspect, if any
 * @returns the element kind its array form decides, or undefined
 */
export function arrayElementKind(
  annotation: BaseType | FnType | undefined
): ElementKind | undefined {
  return annotation !== undefined &&
    typeof annotation !== "string" &&
    annotation.kind === "arrayType"
    ? kindOfName(annotation.element)
    : undefined;
}

/**
 * Whether an initializer satisfies a let binding's annotation. A type
 * name is checked against the value, an array type against the
 * initializer's array kind, element count, and element tags, a reference
 * type against the initializer's reference-ness, mutability, and pointee
 * chain, a function type against a function value's signature, a literal
 * type against the literal itself, a pinned string against a string of
 * exactly its length, and a global reference transparently through its
 * pointee.
 * @param name - the binding's name, for the defect
 * @param annotation - the type annotation to satisfy
 * @param init - the initializer expression
 * @param initType - the initializer's value type, for reference annotations
 * @param scopes - the scope stack, for resolving names in the initializer
 * @returns a failure on the first mismatch, otherwise success
 */
export function checkAnnotation(
  name: string,
  annotation: BaseType | FnType,
  init: Expression,
  initType: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const head = `The Tuff program declares '${name}' as ${annotationText(annotation)}`;
  return checkAnnotationWithHead(head, annotation, init, initType, scopes);
}

/**
 * Check a value against an annotation with a custom opening phrase, for
 * contexts where "declares 'name' as" would misdescribe the value's
 * role — a call argument initializes no declaration.
 * @param head - the opening phrase naming what the program does
 * @param annotation - the type annotation to satisfy
 * @param init - the value expression
 * @param initType - the value's value type, for reference annotations
 * @param scopes - the scope stack, for resolving names in the value
 * @returns a failure on the first mismatch, otherwise success
 */
export function checkAnnotationWithHead(
  head: string,
  annotation: BaseType | FnType,
  init: Expression,
  initType: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  if (typeof annotation === "string") {
    return checkNameAnnotation(head, annotation, init, false, scopes);
  }
  if (annotation.kind === "arrayType") {
    return checkArrayAnnotation(head, annotation, init, scopes);
  }
  if (annotation.kind === "fnType") {
    return checkFnAnnotation(head, annotation, init, scopes);
  }
  if (annotation.kind === "structType") {
    return checkStructAnnotation(head, annotation.name, init, scopes);
  }
  if (annotation.kind === "literalType") {
    return checkLiteralAnnotation(head, annotation, init);
  }
  if (annotation.kind === "pinnedStringType") {
    return checkPinnedStringAnnotation(head, annotation, init, scopes);
  }
  if (annotation.kind === "globalRefType") {
    // The global qualifier is transparent to the check: a value suits
    // *global T exactly when it suits T. Boxing comes from the & and &mut
    // expressions, never from the annotation, so no un-boxing happens here.
    return checkAnnotationWithHead(
      head,
      annotation.pointee,
      init,
      initType,
      scopes
    );
  }
  if (annotation.kind === "unionType") {
    // A union is satisfied by any one of its members: each is tried, and
    // the first the value satisfies decides. The member checks are pure,
    // so trying them in order leaves no state behind; when none does, the
    // defect names the union and its members.
    for (const member of annotation.members) {
      const checked = checkAnnotationWithHead(
        head,
        member,
        init,
        initType,
        scopes
      );
      if (checked.isOk) return checked;
    }
    return fail(
      `${head} but the value satisfies none of the union's members`,
      `The union '${annotationText(annotation)}' is satisfied by a value matching any one member — ${annotation.members.map(annotationText).join(", ")} — and this value matches none`,
      `Initialize with a value satisfying one member, or annotate with the value's actual type`
    );
  }
  return checkRefAnnotation(head, annotation, init, initType, scopes);
}

/**
 * The annotation an assignment must satisfy. A variable's own annotation
 * applies to a direct assignment; assignment through a reference (*y = v)
 * reaches the borrowed variable, whose annotation applies when the
 * reference records what it borrows.
 * @param target - the assignment's target expression
 * @param derefOperand - the target operand's value type, for a deref target
 * @param valueType - the assigned value's value type
 * @param value - the assigned value expression
 * @param scopes - the scope stack, for resolving names
 * @returns a failure when the value breaks the annotation, otherwise success
 */
export function checkAssignmentAnnotation(
  target: Expression,
  derefOperand: ValueType | undefined,
  valueType: ValueType,
  value: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  if (target.kind === "identifier") {
    const binding = lookup(target.name, scopes);
    if (binding?.annotation !== undefined) {
      return checkAnnotation(
        target.name,
        binding.annotation,
        value,
        valueType,
        scopes
      );
    }
    return { isOk: true, value: undefined };
  }
  if (target.kind === "deref") {
    const borrowed = derefOperand?.borrowedFrom;
    if (borrowed !== undefined) {
      const aliased = lookup(borrowed, scopes);
      if (aliased?.annotation !== undefined) {
        return checkAnnotation(
          borrowed,
          aliased.annotation,
          value,
          valueType,
          scopes
        );
      }
    }
  }
  return { isOk: true, value: undefined };
}

// Check a value (or one array element) against a type name. Int is the
// supertype of every integer tag and carries no range of its own; a
// specific name accepts its own tag, or a generic Int whose statically
// known value fits the range; Bool accepts a boolean. A declaration is a
// promise the checker verifies, so an initializer it cannot tag satisfies
// no integer name — mirroring how an untagged operand satisfies no
// suffixed type in an is check. Bool's and Str's rules stay with the kind
// machinery: a value the checker cannot type suits a Bool or Str
// annotation.
function checkNameAnnotation(
  head: string,
  annotation: TypeName,
  init: Expression,
  element: boolean,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(annotation);
  // The defect's opening, phrased for a whole value or one element.
  const bad = (detail: string): string =>
    element
      ? `${head} but one of its elements is ${detail}`
      : `${head} but initializes it with ${detail}`;
  if (annotation === "Bool") {
    const kind = elementKind(init, callableLookup(scopes));
    if (kind === undefined || kind === "boolean") {
      return { isOk: true, value: undefined };
    }
    return fail(
      bad(`a value of type ${kind}`),
      "A Bool declaration requires boolean values; the checker can see this one is not a boolean",
      "Use boolean values, or annotate with the value's actual type"
    );
  }
  if (annotation === "Str") {
    const kind = elementKind(init, callableLookup(scopes));
    if (kind === undefined || kind === "string") {
      return { isOk: true, value: undefined };
    }
    return fail(
      bad(`a value of type ${kind}`),
      "A Str declaration requires string values; the checker can see this one is not a string",
      "Use string values, or annotate with the value's actual type"
    );
  }
  if (annotation === "Void") {
    // The parser produces Void only for a fn declaration's return
    // annotation, and the checker answers that annotation before any
    // name check runs — the branch is an invariant tripwire against a
    // leaky separation, not a defect any program can write.
    return fail(
      `The Tuff program annotates with Void outside a function's return type`,
      `Void names the no-value promise of a fn declaration's return annotation — the one position the parser admits it in — and this annotation stands where Void is an ordinary identifier, never a type`,
      `Keep Void on a fn declaration's return annotation, or annotate with a type this position admits`
    );
  }
  const tag = tagOf(init, (n) => lookup(n, scopes)?.tag, callableLookup(scopes));
  if (tag === undefined) {
    return fail(
      bad("a value that is not an integer"),
      "An integer declaration requires an integer initializer; the checker cannot tag this value as an integer",
      "Initialize with an integer value, or annotate with a type the value fits"
    );
  }
  if (annotation === "Int") {
    // Int is the supertype of every integer tag, and it has no range.
    return { isOk: true, value: undefined };
  }
  if (tag === annotation) {
    return { isOk: true, value: undefined };
  }
  if (tag === "Int") {
    // A generic initializer adapts to the annotation when its statically
    // known value fits the range. Only literal arithmetic can carry the
    // generic tag, and its value is always statically known.
    const value = foldableValue(init);
    if (value === undefined) return { isOk: true, value: undefined };
    const [min, max] = INTEGER_RANGES[annotation];
    if (Number.isInteger(value) && value >= min && value <= max) {
      return { isOk: true, value: undefined };
    }
    return fail(
      bad(`a value outside the ${text} range`),
      `A ${text} value is an integer from ${min} to ${max}; this value adapts to the annotation, but its statically known value is ${value}`,
      "Initialize with a value inside the range, or annotate with a wider type"
    );
  }
  const an = tag.startsWith("I");
  return fail(
    bad(`${an ? "an" : "a"} ${tag} value`),
    `A ${text} declaration requires a ${text} value; this one carries the ${tag} tag`,
    `Initialize with a ${text} value, or annotate with ${tag}`
  );
}

// Check an initializer against an array annotation. An array-literal
// initializer is checked element by element, and its element count must
// match the annotation's length. A variable initializer reveals only its
// binding's array kind, not its length or element tags, so the kind must
// match. Anything else is not a known array.
function checkArrayAnnotation(
  head: string,
  annotation: ArrayType,
  init: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(annotation);
  if (init.kind === "array") {
    if (init.elements.length !== annotation.length) {
      return fail(
        `${head} but initializes it with ${init.elements.length} element${init.elements.length === 1 ? "" : "s"}`,
        `${text} has exactly ${annotation.length} element${annotation.length === 1 ? "" : "s"}; this initializer has ${init.elements.length}`,
        `Initialize with an array of ${annotation.length} elements, or annotate with the array's actual length`
      );
    }
    for (const element of init.elements) {
      const checked = checkNameAnnotation(
        head,
        annotation.element,
        element,
        true,
        scopes
      );
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  if (init.kind === "identifier") {
    const binding = lookup(init.name, scopes);
    if (binding?.arrayKind !== undefined) {
      const kind = kindOfName(annotation.element);
      if (binding.arrayKind === kind) {
        return { isOk: true, value: undefined };
      }
      return fail(
        `${head} but initializes it with a ${binding.arrayKind} array`,
        `${text} requires ${kind} elements; the array this variable holds has ${binding.arrayKind} elements`,
        `Initialize with an array of ${kind} elements, or annotate with the array's actual type`
      );
    }
  }
  return fail(
    `${head} but initializes it with a value that is not an array`,
    `${text} is an array type; the initializer is not a known array`,
    "Initialize with an array literal, or a variable holding one"
  );
}

// Check an initializer against a reference annotation: the initializer
// must be a reference of matching mutability, and the pointee chain the
// initializer reveals must satisfy the annotation's pointee chain.
function checkRefAnnotation(
  head: string,
  annotation: MutRefType | SharedRefType,
  init: Expression,
  initType: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(annotation);
  if (initType === undefined) {
    return fail(
      `${head} but initializes it with a value that is not a reference`,
      `${text} is a reference type; the initializer is a plain value`,
      "Initialize with a reference (& or &mut), or annotate with a value type"
    );
  }
  const wantsMut = annotation.kind === "mutRefType";
  if (wantsMut !== initType.mutable) {
    const has = initType.mutable ? "mutable" : "shared";
    const wants = wantsMut ? "mutable" : "shared";
    return fail(
      `${head} but initializes it with a ${has} reference`,
      `${text} is a ${wants} reference type; the initializer is ${has}`,
      `Initialize with a ${wants} reference, or annotate with the reference's actual type`
    );
  }
  return checkPointeeChain(head, annotation.pointee, init, initType, scopes);
}

// Check a function value against a function-type annotation: the
// initializer must be a name bound to a function, and its signature must
// match the type — parameter count, each parameter type, and the return
// type. A declaration whose return type is not yet known (its body is
// uninferrable) matches any return; the checker rejects only defects it
// can see.
function checkFnAnnotation(
  head: string,
  annotation: FnType,
  init: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  if (init.kind !== "identifier") {
    return fail(
      `${head} but initializes it with a value that is not a function`,
      "A function-type declaration requires a function value; only a name bound to a function declaration is one",
      "Initialize with a function name, or annotate with the value's actual type"
    );
  }
  const decl = lookup(init.name, scopes)?.functionDecl;
  if (decl === undefined) {
    return fail(
      `${head} but initializes it with '${init.name}', which is not a function`,
      "A function-type declaration requires a function value; only a name bound to a function declaration is one",
      "Initialize with a function name, or annotate with the value's actual type"
    );
  }
  if (decl.params.length !== annotation.params.length) {
    const declared = decl.params.length;
    const wanted = annotation.params.length;
    return fail(
      `${head} but the function '${decl.name}' declares ${declared} parameter${declared === 1 ? "" : "s"}`,
      `A function-type declaration requires a function whose parameter count matches the type; '${decl.name}' takes ${declared} and the type lists ${wanted}`,
      "Initialize with a function of the type's shape, or annotate with the function's actual signature"
    );
  }
  for (let i = 0; i < annotation.params.length; i++) {
    const declared = decl.params[i]?.type;
    const wanted = annotation.params[i];
    if (declared === undefined || wanted === undefined) continue;
    if (!typeMatches(declared, wanted)) {
      return fail(
        `${head} but the function '${decl.name}' does not match: its parameter ${i + 1} is ${annotationText(declared)}, where the type declares ${annotationText(wanted)}`,
        "A function-type declaration requires each parameter type to match the function's; Int in the type accepts any integer name, and specific names must match exactly",
        "Initialize with a function whose parameters match the type, or annotate with the function's actual signature"
      );
    }
  }
  if (
    decl.returnType !== undefined &&
    !typeMatches(decl.returnType, annotation.returnType)
  ) {
    return fail(
      `${head} but the function '${decl.name}' returns ${annotationText(decl.returnType)}`,
      "A function-type declaration requires the return type to match the function's; Int in the type accepts any integer name, and specific names must match exactly",
      "Initialize with a function whose return matches the type, or annotate with the function's actual signature"
    );
  }
  return { isOk: true, value: undefined };
}

// Check a value against a struct annotation. Any expression whose value
// resolves to the annotated struct is accepted — a literal of it, a
// variable, a call, a dereference, a branch, or an index — with
// struct-ness resolved through the expression rather than through fixed
// syntactic forms. A literal of a different struct keeps its dedicated
// mismatch message. Anything that does not resolve to the annotated
// struct is not it.
function checkStructAnnotation(
  head: string,
  name: string,
  init: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  if (init.kind === "structLiteral" && init.name !== name) {
    return fail(
      `${head} but initializes it with a ${init.name} value`,
      `A ${name} declaration accepts only ${name} values; this initializer is a ${init.name}`,
      `Initialize with a ${name} value, or annotate with ${init.name}`
    );
  }
  if (structOf(init, scopes) === name) {
    return { isOk: true, value: undefined };
  }
  return fail(
    `${head} but initializes it with a value that is not a ${name}`,
    `A ${name} declaration accepts only ${name} values; this initializer is not one`,
    `Initialize with a ${name} value, or annotate with the value's actual type`
  );
}

// Check a value against a literal type: the annotation pins one value,
// and only the literal itself satisfies it. The checker cannot see a
// value through a variable, a call, or an expression, so those positions
// fail like an integer name rejects an untagged initializer; a literal
// of another value — of the pinned family or another — names its own
// defect. The families stay apart: a string pin admits strings alone,
// and the numeric family — a number pin or a character pin, whose value
// is its code point — admits number and character literals alike.
function checkLiteralAnnotation(
  head: string,
  annotation: LiteralType,
  init: Expression
): CheckResult<undefined> {
  const text = annotationText(annotation);
  const reading = literalReading(init);
  if (reading !== undefined && reading.value === annotation.value) {
    return { isOk: true, value: undefined };
  }
  const detail =
    reading !== undefined
      ? reading.text
      : `a value that is not ${text}`;
  const reason =
    reading !== undefined
      ? "this initializer is a different value"
      : "the checker cannot see a value through a variable, a call, or an expression";
  return fail(
    `${head} but initializes it with ${detail}`,
    `A literal type is the type of its one literal; ${text} admits ${text} alone, and ${reason}`,
    `Initialize with ${text}, or annotate with the value's actual type`
  );
}

// The initializer's literal reading: the value it pins and its rendering
// for a defect — a string's characters, a number's value, a boolean, or
// a character literal's code point. Undefined for any non-literal
// expression, whose value the checker cannot see through.
interface LiteralReading {
  value: string | number | boolean;
  text: string;
}

function literalReading(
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

// Check a value against a pinned string annotation: Str[Length] is the
// type of a string of exactly Length characters, and a string literal is
// the annotation's natural value — it carries the type of its own
// character count, so a literal of another length names the defect. The
// checker cannot see a length through a variable or a call, so a
// non-literal string passes as a Str annotation passes it, its length
// unchecked; a value the checker cannot type passes too, following Str's
// rule.
function checkPinnedStringAnnotation(
  head: string,
  annotation: PinnedStringType,
  init: Expression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const text = annotationText(annotation);
  const kind = elementKind(init, callableLookup(scopes));
  if (kind !== undefined && kind !== "string") {
    return fail(
      `${head} but initializes it with a value of type ${kind}`,
      `${text} is the type of a string of exactly ${annotation.length} character${annotation.length === 1 ? "" : "s"}; the checker can see this initializer is not a string`,
      "Initialize with a string value, or annotate with the value's actual type"
    );
  }
  const reading = literalReading(init);
  if (reading !== undefined && typeof reading.value === "string") {
    const length = reading.value.length;
    if (length !== annotation.length) {
      return fail(
        `${head} but initializes it with ${reading.text}, a string of ${length} character${length === 1 ? "" : "s"}`,
        `${text} is the type of a string of exactly ${annotation.length} character${annotation.length === 1 ? "" : "s"}; this initializer is a string of ${length}`,
        `Initialize with a string of ${annotation.length} characters, or annotate with the string's actual type`
      );
    }
  }
  return { isOk: true, value: undefined };
}

/**
 * Whether a declared type matches an annotation's, Int-aware: an Int in
 * the annotation accepts any integer name in a parameter or return
 * position, mirroring the let-annotation supertype rule — Bool and Str
 * are not integer names, so neither ever matches Int; specific names
 * match exactly; arrays match element-wise at equal length; references
 * match mutability and pointee; struct types match by name — a written
 * type-argument list is no part of the match; literal types match on
 * the pinned value, the Int tag slot accepting any numeric tag as the
 * supertype rule does; pinned strings match at equal length; global
 * references match their pointee's global reference. The comparison is
 * flat: an Int in the declaration does not adapt to a specific
 * annotation, a function type in the declaration matches no plain type,
 * and the global qualifier is structural here, as mutability is — it
 * erases in value checking, not in signature matching. The is-check's
 * type-argument gate reads it across files.
 * @param declared - the type the declaration or target carries
 * @param annotated - the annotation the declared type must match
 * @returns whether the two match
 */
export function typeMatches(
  declared: BaseType | FnType,
  annotated: BaseType
): boolean {
  if (typeof annotated === "string") {
    if (typeof declared !== "string") return false;
    if (declared === annotated) return true;
    return annotated === "Int" && declared !== "Bool" && declared !== "Str";
  }
  if (typeof declared === "string") return false;
  // A union decides by any member: it matches when one of its members
  // matches the other side, on either side of the comparison.
  if (annotated.kind === "unionType") {
    return annotated.members.some((member) => typeMatches(declared, member));
  }
  if (declared.kind === "unionType") {
    return declared.members.some((member) => typeMatches(member, annotated));
  }
  if (annotated.kind === "arrayType") {
    return (
      declared.kind === "arrayType" &&
      declared.length === annotated.length &&
      typeMatches(declared.element, annotated.element)
    );
  }
  if (annotated.kind === "mutRefType") {
    return (
      declared.kind === "mutRefType" &&
      typeMatches(declared.pointee, annotated.pointee)
    );
  }
  if (annotated.kind === "structType") {
    return declared.kind === "structType" && declared.name === annotated.name;
  }
  if (annotated.kind === "literalType") {
    if (declared.kind !== "literalType") return false;
    if (declared.value !== annotated.value) return false;
    return annotated.tag === "Int" || declared.tag === annotated.tag;
  }
  if (annotated.kind === "pinnedStringType") {
    return (
      declared.kind === "pinnedStringType" &&
      declared.length === annotated.length
    );
  }
  if (annotated.kind === "globalRefType") {
    return (
      declared.kind === "globalRefType" &&
      typeMatches(declared.pointee, annotated.pointee)
    );
  }
  return (
    declared.kind === "sharedRefType" &&
    typeMatches(declared.pointee, annotated.pointee)
  );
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

// Check the annotation's pointee chain against what the initializer
// reveals. A type-name pointee is checked against the pointee's tag; an
// array pointee against the pointee site's array kind; a pinned-string
// pointee against the pointee site's string kind and, when the site is a
// borrow of a string literal, its length; a nested reference pointee
// resolves the pointee site and recurses; a global pointee erases, and
// the chain continues at its pointee.
function checkPointeeChain(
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