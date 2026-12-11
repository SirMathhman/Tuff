import type {
  Expression,
  IfExpression,
  IsExpression,
  MutRefType,
  RefPointee,
  SharedRefType,
  StructPattern,
  Tag,
  TypeName,
} from "../ast.ts";
import {
  annotationPinnedTag,
  collapseTag,
  INTEGER_RANGES,
  isRefAnnotation,
  tagOf,
} from "../kinds.ts";
import { literalValueText } from "./emitted-types.ts";
import type { FnDecls, TagEnv } from "./emission-env.ts";
import { fnLookup, tagLookup } from "./emission-env.ts";
import { TIERS, wrapIfLooser } from "./precedence.ts";

// A range check for one suffixed integer type. The check reads the
// operand three times, so the IIFE binds it once; $value cannot collide
// with a Tuff name, nor with the $is or $element a surrounding array or
// reference check binds when this check runs inside one.
function intCheck(operand: string, min: number, max: number): string {
  return `(function () { const $value = ${operand}; return Number.isInteger($value) && $value >= ${min} && $value <= ${max} }())`;
}

// Whether a tag satisfies a type name: any integer tag is an Int; Bool is
// a shape check, never a tag; a specific name matches the tag collapsed
// to its concrete type.
function tagSatisfies(tag: Tag, name: TypeName): boolean {
  if (name === "Bool") return false;
  if (name === "Int") return true;
  return collapseTag(tag) === name;
}

// The runtime shape check for one type name, applied to its operand. A
// suffixed integer type range-checks its operand against INTEGER_RANGES,
// the same table the parser validates literal suffixes against.
const TYPE_CHECKS: Record<TypeName, (operand: string) => string> = {
  Int: (operand) => `Number.isInteger(${operand})`,
  Bool: (operand) => `typeof ${operand} === "boolean"`,
  U8: (operand) => intCheck(operand, ...INTEGER_RANGES.U8),
  U16: (operand) => intCheck(operand, ...INTEGER_RANGES.U16),
  U32: (operand) => intCheck(operand, ...INTEGER_RANGES.U32),
  I8: (operand) => intCheck(operand, ...INTEGER_RANGES.I8),
  I16: (operand) => intCheck(operand, ...INTEGER_RANGES.I16),
  I32: (operand) => intCheck(operand, ...INTEGER_RANGES.I32),
  Str: (operand) => `typeof ${operand} === "string"`,
  // Void never reaches a shape check — the parser produces it only for
  // a fn declaration's return annotation — and nothing satisfies a
  // no-value promise; the entry keeps the record total.
  Void: () => "false",
};

// The check for one reference level's pointee, at the property path that
// reaches it: a type name uses the type table, or a tag known at compile
// time decides it; a pinned string checks the string kind and the exact
// character count; a nested reference type recurses with the deeper path;
// a global pointee erases, and the check continues at its pointee on the
// same path. Paths below the outermost binding are pure property chains
// of a box, so nested levels inline their box check without a binding of
// their own. minTier is the slot the check lands in: a typeof comparison
// wraps at equality, an && chain at logical-and, a constant never, and a
// nested check into a parent && chain lands one tier tighter than the
// chain.
function pointeeCheckAt(
  pointee: RefPointee,
  path: string,
  pointeeTag: Tag | undefined,
  minTier: number
): string {
  if (typeof pointee === "string") {
    if (pointeeTag !== undefined) {
      return tagSatisfies(pointeeTag, pointee) ? "true" : "false";
    }
    return wrapIfLooser(TYPE_CHECKS[pointee](path), TIERS.equality, minTier);
  }
  if (pointee.kind === "arrayType") {
    // An array pointee: the path must hold an array whose every element
    // satisfies the element type, and — when the type carries a length,
    // which an unsized pointee omits — of that length. The path is a
    // pure property chain, so the reads inline without a binding;
    // $element cannot collide with a Tuff name.
    const lengthClause =
      pointee.length !== undefined
        ? ` && ${path}.length === ${pointee.length}`
        : "";
    return wrapIfLooser(
      `Array.isArray(${path})${lengthClause} && ${path}.every(($element) => ${TYPE_CHECKS[pointee.element]("$element")})`,
      TIERS.and,
      minTier
    );
  }
  if (pointee.kind === "pinnedStringType") {
    // A pinned-string pointee checks the string kind and the exact
    // character count at the path.
    return wrapIfLooser(
      `typeof ${path} === "string" && ${path}.length === ${pointee.length}`,
      TIERS.and,
      minTier
    );
  }
  if (pointee.kind === "globalRefType") {
    // A global pointee erases: the check continues at its pointee on the
    // same path, without reading through another box layer.
    return pointeeCheckAt(pointee.pointee, path, pointeeTag, minTier);
  }
  const comparison = pointee.kind === "mutRefType" ? "===" : "!==";
  return wrapIfLooser(
    `typeof ${path} === "object" && ${path} !== null && typeof Object.getOwnPropertyDescriptor(${path}, "value")?.get ${comparison} "function" && ${pointeeCheckAt(
      pointee.pointee,
      `${path}.value`,
      undefined,
      TIERS.and + 1
    )}`,
    TIERS.and,
    minTier
  );
}

// A reference-type check: the outermost box must be a non-null object
// with an accessor on "value" for a mutable box or a data property for a
// shared snapshot box, and its pointee must satisfy the inner type. The
// operand can carry side effects, so the outermost level binds it once in
// an IIFE; nested levels read pure property paths of that binding. The
// borrow emission, the index auto-deref, and these checks all rely on
// the box shapes the emitter produces; they must stay in step.
function refTypeCheck(
  operand: string,
  type: MutRefType | SharedRefType,
  pointeeTag: Tag | undefined
): string {
  const comparison = type.kind === "mutRefType" ? "===" : "!==";
  const inner = pointeeCheckAt(
    type.pointee,
    "$is.value",
    pointeeTag,
    TIERS.and + 1
  );
  return `(function () { const $is = ${operand}; if (typeof $is !== "object" || $is === null) return false; const $desc = Object.getOwnPropertyDescriptor($is, "value"); return $desc !== undefined && typeof $desc.get ${comparison} "function" && ${inner} }())`;
}

// Whether an expression is a pure value read: a literal, a name, or an
// operation over pure values. A tag-decided is check may drop its
// operand in favor of the constant, and only a pure read is safe to
// drop — a call or an assignment runs code whose effects the drop would
// lose, so an impure operand keeps its evaluation in comma form.
function isPureValue(expression: Expression): boolean {
  switch (expression.kind) {
    case "number":
    case "character":
    case "boolean":
    case "string":
    case "identifier":
      return true;
    case "unary":
      return isPureValue(expression.operand);
    case "binary":
      return isPureValue(expression.left) && isPureValue(expression.right);
    default:
      return false;
  }
}

/**
 * The expression emitter the is-check and pattern-is emissions recurse
 * through: emit one expression at a precedence tier, over the tag
 * environment and the function map. The dispatcher injects it as a
 * parameter — the factory's closure — so these checks never import the
 * emitter that reaches them, keeping the emit family's graph acyclic.
 */
export type ExpressionEmitter = (
  expression: Expression,
  env: TagEnv,
  fns: FnDecls,
  minTier: number
) => string;

/**
 * The runtime check emissions the expression dispatcher reaches: the
 * is-check for one is expression, and the pattern is-check's desugaring
 * for an if whose condition is a struct is-pattern.
 */
export interface CheckEmission {
  emitIsCheck(
    expression: IsExpression,
    env: TagEnv,
    fns: FnDecls,
    minTier: number
  ): string;
  emitPatternIsIf(
    expression: IfExpression,
    cond: IsExpression,
    pattern: StructPattern,
    env: TagEnv,
    fns: FnDecls
  ): string;
}

/**
 * Creates the runtime check emissions over the injected expression
 * emitter: the is-check and the pattern is-check's desugaring, each
 * emitting its operand through the dispatcher. They reach the type
 * checks, the precedence tiers, and the environment lookups at module
 * scope; the dispatcher is the one dependency the emitter injects, the
 * injection discipline that keeps the emit family acyclic.
 * @param emit - the expression emitter, the dispatcher these recurse through
 * @returns the is-check and pattern-is emissions
 */
export function createCheckEmission(emit: ExpressionEmitter): CheckEmission {
  // Emits the runtime shape check for an is expression: each type form
  // decides its check, and the finished text wraps at the tier its form
  // sits at. The operand is emitted at the tier the form's slot takes: a
  // typeof operand at unary, where a loose operand keeps its own parens
  // because typeof binds tighter than every binary operator, and an
  // initializer, argument, or sequence slot at assignment. A tag known at
  // compile time decides the check: the operand is then a pure literal,
  // identifier, or literal arithmetic, safe to drop in favor of the
  // constant. An operand carrying a call or an assignment keeps its
  // evaluation — the comma form decides the constant without dropping the
  // code that runs, the sequence wrapping only where the slot requires
  // it. An untagged operand satisfies no suffixed type. is Bool and is
  // Str are always shape checks: neither booleans nor strings carry a
  // tag.
  function emitIsCheck(
    expression: IsExpression,
    env: TagEnv,
    fns: FnDecls,
    minTier: number
  ): string {
    const typeofOperand = () =>
      emit(expression.operand, env, fns, TIERS.unary);
    const slotOperand = () =>
      emit(expression.operand, env, fns, TIERS.assignment);
    const type = expression.type;
    if (typeof type === "string") {
      // Bool and Str are shape checks: neither booleans nor strings
      // carry a tag, so the tag machinery never decides either.
      if (type === "Bool" || type === "Str") {
        return wrapIfLooser(
          TYPE_CHECKS[type](typeofOperand()),
          TIERS.equality,
          minTier
        );
      }
      const tag = tagOf(expression.operand, tagLookup(env), fnLookup(fns));
      if (type === "Int") {
        if (tag === undefined) {
          return wrapIfLooser(
            TYPE_CHECKS.Int(slotOperand()),
            TIERS.postfix,
            minTier
          );
        }
        return isPureValue(expression.operand)
          ? "true"
          : wrapIfLooser(`${slotOperand()}, true`, TIERS.sequence, minTier);
      }
      if (tag === undefined) {
        return wrapIfLooser(
          `${slotOperand()}, false`,
          TIERS.sequence,
          minTier
        );
      }
      const verdict = collapseTag(tag) === type;
      return isPureValue(expression.operand)
        ? verdict
          ? "true"
          : "false"
        : wrapIfLooser(
            `${slotOperand()}, ${verdict}`,
            TIERS.sequence,
            minTier
          );
    }
    if (type.kind === "arrayType") {
      // When the operand is an array literal, its elements' tags can
      // decide the check at compile time: one element statically
      // outside the element type fails the whole array. The comma form
      // keeps the operand's evaluation for side effects.
      if (expression.operand.kind === "array") {
        for (const element of expression.operand.elements) {
          const elementTag = tagOf(element, tagLookup(env), fnLookup(fns));
          if (
            elementTag !== undefined &&
            !tagSatisfies(elementTag, type.element)
          ) {
            return wrapIfLooser(
              `${slotOperand()}, false`,
              TIERS.sequence,
              minTier
            );
          }
        }
      }
      // An array type reads the operand three times, so the IIFE binds
      // it once; $is and $element cannot collide with Tuff names. The
      // length is always present here: an is operand's type is parsed at
      // a strict site, and the unsized form belongs to pointees alone.
      // The IIFE wraps itself.
      return `(function () { const $is = ${slotOperand()}; return Array.isArray($is) && $is.length === ${type.length} && $is.every(($element) => ${TYPE_CHECKS[type.element]("$element")}) }())`;
    }
    if (type.kind === "fnType") {
      // A function type is a runtime shape check: a function value is
      // a JavaScript function, and no other Tuff value is one.
      return wrapIfLooser(
        `typeof ${typeofOperand()} === "function"`,
        TIERS.equality,
        minTier
      );
    }
    if (type.kind === "structType") {
      // The member-exposure form (the checker's stamp): the target is a
      // let or fn name the struct table does not name. The check asks
      // whether the operand exposes the name as a member — an own
      // property. The scope view exposes every top-level let and fn, an
      // out record exposes its bindings, a struct exposes its fields;
      // nothing else does. The operand can carry side effects, so it is
      // bound once; $is cannot collide with a Tuff name. The IIFE wraps
      // itself.
      if (expression.exposure) {
        return `(function () { const $is = ${slotOperand()}; return typeof $is === "object" && $is !== null && Object.prototype.hasOwnProperty.call($is, "${type.name}") }())`;
      }
      // A struct value carries a hidden name brand, so the check is
      // exact: a non-null, non-array object branded as this struct. A
      // reference box or any other object carries no such brand. The
      // operand can carry side effects, so it is bound once; $is and
      // $struct cannot collide with a Tuff name.
      return `(function () { const $is = ${slotOperand()}; return typeof $is === "object" && $is !== null && !Array.isArray($is) && $is.$struct === "${type.name}" }())`;
    }
    if (type.kind === "literalType") {
      // The literal type is a value-equality check: the operand equals
      // the pinned literal — the string's characters, the number's value
      // (a character pin's is its code point), or the boolean. Equality
      // reads the operand once, so no IIFE binds it; the operand emits at
      // the equality tier, where looser operators take the parens they
      // need.
      const operand = emit(expression.operand, env, fns, TIERS.equality);
      return wrapIfLooser(
        `${operand} === ${literalValueText(type.value)}`,
        TIERS.equality,
        minTier
      );
    }
    if (type.kind === "pinnedStringType") {
      // A pinned string checks the operand's string kind and its exact
      // character count. The check reads the operand twice, so the IIFE
      // binds it once; $is cannot collide with a Tuff name. The IIFE wraps
      // itself.
      return `(function () { const $is = ${slotOperand()}; return typeof $is === "string" && $is.length === ${type.length} }())`;
    }
    if (type.kind === "globalRefType") {
      // The global qualifier erases in the is check, as everywhere else:
      // the operand is checked exactly as its pointee decides.
      return emitIsCheck(
        {
          kind: "is",
          operand: expression.operand,
          type: type.pointee,
          exposure: expression.exposure,
        },
        env,
        fns,
        minTier
      );
    }
    if (type.kind === "unionType") {
      // The parser rejects a union is-target — is decides by a single type
      // form — so a union never reaches emission, and the global reference's
      // recursion cannot produce one: a pointee is parsed as a base type.
      // The branch closes the emitter's exhaustiveness over BaseType; the
      // verdict it returns is never emitted.
      return "false";
    }
    // A string is its own *Str: the literal is a pointer to its static
    // data, so the shared-reference-to-Str check asks whether the operand
    // is a string — no box is involved, and a reference box (a Tuff
    // reference, not a static-data pointer) fails it.
    if (type.kind === "sharedRefType" && type.pointee === "Str") {
      return wrapIfLooser(
        TYPE_CHECKS.Str(typeofOperand()),
        TIERS.equality,
        minTier
      );
    }
    // A reference type: mutable boxes carry an accessor on value,
    // shared snapshot boxes a data property; the pointee is read
    // through .value either way. When the operand is a variable bound
    // to a borrow, the borrowed variable's current tag decides the
    // pointee at compile time; assignment through the reference (*y = v)
    // cannot update that tag, a disclosed limitation. The IIFE wraps
    // itself.
    let pointeeTag: Tag | undefined;
    if (expression.operand.kind === "identifier") {
      const binding = env.get(expression.operand.name);
      const borrowed = binding?.borrowedFrom;
      if (borrowed !== undefined) {
        pointeeTag = env.get(borrowed)?.tag;
      }
    }
    return refTypeCheck(slotOperand(), type, pointeeTag);
  }

  // The pattern is-check's desugaring: the operand is evaluated once and
  // bound to $is — a name no Tuff identifier can collide with — and the
  // brand decides as the struct is-check's does, exact to the struct's
  // name. The success path declares each binding from the operand's
  // field, then the then branch stands in a return, bare to the sequence
  // tier; the failure path returns the alternative in the same shape.
  // Each binding's environment entry mirrors a reference-annotated
  // parameter's: the stamped field type pins the tag and boxes a
  // reference-typed field. The IIFE wraps itself — the rule spares IIFE
  // parens in every position.
  function emitPatternIsIf(
    expression: IfExpression,
    cond: IsExpression,
    pattern: StructPattern,
    env: TagEnv,
    fns: FnDecls
  ): string {
    const target = cond.type;
    if (typeof target === "string" || target.kind !== "structType") {
      // The checker admits a pattern only on a struct target the program
      // declares; this branch is unreachable.
      return "false";
    }
    const operand = emit(cond.operand, env, fns, TIERS.assignment);
    const inner: TagEnv = new Map(env);
    const success: string[] = [];
    for (const field of pattern.fields) {
      const pinned = annotationPinnedTag(field.fieldType);
      inner.set(field.binding, {
        tag: pinned,
        borrowedFrom: undefined,
        pinnedTag: pinned,
        // A reference-typed field binds the name to a box, so an index
        // through the name auto-derefs it.
        isRef: isRefAnnotation(field.fieldType),
      });
      success.push(`const ${field.binding} = $is.${field.name};`);
    }
    success.push(`return ${emit(expression.then, inner, fns, TIERS.sequence)};`);
    const alternative = emit(
      expression.alternative,
      env,
      fns,
      TIERS.sequence
    );
    return `(function () { const $is = ${operand}; if (typeof $is === "object" && $is !== null && !Array.isArray($is) && $is.$struct === "${target.name}") { ${success.join(" ")} } return ${alternative}; }())`;
  }

  return { emitIsCheck, emitPatternIsIf };
}