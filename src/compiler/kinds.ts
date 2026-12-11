import type { Result } from "../types.ts";
import type {
  BaseType,
  CaseClause,
  Expression,
  FnType,
  FunctionDeclaration,
  IntTypeName,
  Tag,
  TypeName,
} from "./ast.ts";

/**
 * What a call of a name resolves to for its value's tag and kind: the
 * callable's return type. A function declaration carries its own return
 * type; a binding annotated with a function type carries the annotation's
 * return type.
 */
export interface Callable {
  returnType: FunctionDeclaration["returnType"];
}

/**
 * An internal check defect: what went wrong (message), why it occurred
 * (purpose), and how to fix it (fix); the checker boundary adds the
 * program context.
 */
export interface CheckError {
  message: string;
  purpose: string;
  fix: string;
}

/**
 * Internal check results carry a CheckError; the exported boundary in
 * checker.ts converts it to a TuffError. Nothing in this module throws.
 */
export type CheckResult<T> = Result<T, CheckError>;

/**
 * Builds a failed check result.
 * @param message - what went wrong
 * @param purpose - why it occurred
 * @param fix - how to fix it
 * @returns the failure result
 */
export function fail(
  message: string,
  purpose: string,
  fix: string
): CheckResult<never> {
  return { isOk: false, error: { message, purpose, fix } };
}

/**
 * The element kind an expression carries. Character literals are numbers
 * because their value is a code point; string literals carry the string
 * kind; anything the checker cannot type is compatible with every kind —
 * the checker rejects only defects it can see.
 */
export type ElementKind = "number" | "boolean" | "array" | "string";

/**
 * The element kind a type name implies: Bool is boolean, Str is
 * string, and every other name is number.
 * @param name - the type name to map
 * @returns the kind the name's values carry
 */
export function kindOfName(name: TypeName): ElementKind {
  if (name === "Bool") return "boolean";
  if (name === "Str") return "string";
  return "number";
}

/**
 * The type names the is operator recognizes. The parser validates a
 * name against this set; the emitter maps each name to its runtime
 * shape check.
 */
export const TYPE_NAMES: TypeName[] = [
  "Int",
  "Bool",
  "U8",
  "U16",
  "U32",
  "I8",
  "I16",
  "I32",
  "Str",
];

/**
 * The value range each suffixed integer type accepts. A numeric literal
 * with an attached suffix must be an integer inside its type's range; the
 * is operator range-checks any value against the same table.
 */
export const INTEGER_RANGES: Record<IntTypeName, [number, number]> = {
  U8: [0, 255],
  U16: [0, 65535],
  U32: [0, 4294967295],
  I8: [-128, 127],
  I16: [-32768, 32767],
  I32: [-2147483648, 2147483647],
};

/**
 * The value range a suffixed integer name accepts, or undefined when the
 * name takes no literal suffix. The cast is guarded: only names present
 * in INTEGER_RANGES are cast and looked up.
 * @param name - the name to look up
 * @returns its [min, max] range, or undefined
 */
export function intRange(name: string): [number, number] | undefined {
  return Object.hasOwn(INTEGER_RANGES, name)
    ? INTEGER_RANGES[name as IntTypeName]
    : undefined;
}

/** The arithmetic operators: the only operators whose result can carry a numeric tag. */
export const ARITHMETIC_OPS = ["+", "-", "*", "/", "%"];

/**
 * Merge two operand tags into an operation's result tag: a specific type
 * wins over the generic Int; two different specific types collapse to the
 * left operand's; either side untagged leaves the result untagged.
 * @param left - the left operand's tag
 * @param right - the right operand's tag
 * @returns the merged tag, or undefined
 */
export function mergeTags(
  left: Tag | undefined,
  right: Tag | undefined
): Tag | undefined {
  if (left === undefined || right === undefined) return undefined;
  if (left === right) return left;
  if (left === "Int") return right;
  if (right === "Int") return left;
  return left;
}

/**
 * Collapse a tag to the concrete type a definite type needs: the generic
 * Int becomes I32; every other tag is already concrete.
 * @param tag - the tag to collapse
 * @returns I32 for the generic Int, the tag itself otherwise
 */
export function collapseTag(tag: Tag | undefined): Tag | undefined {
  return tag === "Int" ? "I32" : tag;
}

/**
 * The tag a specific integer type name pins a binding to, or undefined
 * when the name does not pin one: Int is the supertype of every integer
 * tag and never pins, Bool is not a numeric type, and array and reference
 * annotations carry no numeric tag.
 * @param name - the type name to inspect
 * @returns the name as a tag when it is a specific integer type, otherwise undefined
 */
export function specificTagOf(
  name: TypeName | undefined
): IntTypeName | undefined {
  return name !== undefined && intRange(name) !== undefined
    ? (name as IntTypeName)
    : undefined;
}

/**
 * The tag an annotation pins a binding or parameter to: a specific
 * integer name pins it, and a literal type pins the integer name its
 * numeric slot carries — `3U8` pins U8 as `U8` does, while a plain
 * `3`, a float, a character, a string, and a boolean pin nothing,
 * mirroring Int's and the non-numeric names.
 * @param annotation - the annotation to inspect, if any
 * @returns the specific integer name the annotation pins, or undefined
 */
export function annotationPinnedTag(
  annotation: BaseType | FnType | undefined
): IntTypeName | undefined {
  if (annotation === undefined) return undefined;
  if (typeof annotation === "string") return specificTagOf(annotation);
  return annotation.kind === "literalType"
    ? specificTagOf(annotation.tag)
    : undefined;
}

/**
 * Whether an annotation is a reference type: a *T or *mut T annotation.
 * The checker records reference-ness for a reference-annotated binding
 * or parameter; the emitter boxes such a name so an index through it
 * auto-derefs.
 * @param type - the annotation to inspect, if any
 * @returns whether it is a mutable or shared reference type
 */
export function isRefAnnotation(
  type: BaseType | FnType | undefined
): boolean {
  return (
    type !== undefined &&
    typeof type !== "string" &&
    (type.kind === "mutRefType" || type.kind === "sharedRefType")
  );
}

/**
 * Whether an annotation makes the value a string: a bare Str, a
 * length-pinned string, a string literal type, or a global reference to
 * one — a value of it is that string, and a string like any other. A
 * global reference never boxes, so the qualifier erases and the
 * pointee decides. A *Str parameter holds a box and a [Str; N]
 * parameter holds an array, and neither is one, as under Str.
 * @param annotation - the annotation to inspect, if any
 * @returns whether the annotation makes the value a string
 */
export function isStringAnnotation(
  annotation: BaseType | FnType | undefined
): boolean {
  if (annotation === "Str") return true;
  if (annotation === undefined || typeof annotation === "string") {
    return false;
  }
  if (annotation.kind === "pinnedStringType") return true;
  if (annotation.kind === "globalRefType") {
    return isStringAnnotation(annotation.pointee);
  }
  return (
    annotation.kind === "literalType" && typeof annotation.value === "string"
  );
}

// The tag an annotation type carries: a specific integer name pins its
// own tag, the generic Int pins Int, and every other name or type
// structure — Bool, Str, a struct, an array, a reference, a function —
// is untagged. A literal type pins the tag its numeric slot carries: a
// suffixed number pins that integer name, a plain integer pins Int, and
// a float, a character, a string, and a boolean are untagged.
function tagOfAnnotation(type: BaseType | FnType | undefined): Tag | undefined {
  if (type === undefined) return undefined;
  if (typeof type === "string") {
    return specificTagOf(type) ?? (type === "Int" ? "Int" : undefined);
  }
  if (type.kind === "literalType") {
    return specificTagOf(type.tag) ?? (type.tag === "Int" ? "Int" : undefined);
  }
  return undefined;
}

/**
 * The tag an expression's value carries, or undefined when the expression
 * produces no tagged number: suffixed and plain integer literals carry a
 * tag, an identifier read yields its binding's tag, arithmetic merges
 * its operands' tags, a function call carries its callee's return tag,
 * and a struct field read carries its field's instantiated tag. The
 * lookup supplies binding tags, by name, when bindings are in scope; the
 * callable lookup supplies return types by callee name.
 * @param expression - the expression to inspect
 * @param lookup - the binding-tag lookup, when bindings are in scope
 * @param functionLookup - the callable lookup, for call tags
 * @returns the value's tag, or undefined
 */
export function tagOf(
  expression: Expression,
  lookup?: (name: string) => Tag | undefined,
  functionLookup?: (name: string) => Callable | undefined
): Tag | undefined {
  switch (expression.kind) {
    case "number":
      return expression.tag;
    case "identifier":
      return lookup?.(expression.name);
    case "unary":
      return expression.op === "+" || expression.op === "-"
        ? tagOf(expression.operand, lookup, functionLookup)
        : undefined;
    case "binary":
      return ARITHMETIC_OPS.includes(expression.op)
        ? mergeTags(
            tagOf(expression.left, lookup, functionLookup),
            tagOf(expression.right, lookup, functionLookup)
          )
        : undefined;
    case "blockExpr": {
      // A block expression's value is its final expression's value, so its
      // tag is that expression's tag.
      const last = expression.statements[expression.statements.length - 1];
      return last !== undefined && last.kind === "expr"
        ? tagOf(last.expression, lookup, functionLookup)
        : undefined;
    }
    case "call": {
      // A call's value is its callee's return value, which carries the
      // return type's tag. A generic call's checker stamp — the
      // substituted, resolved return type — is the call's return
      // type; the declaration's own serves every other call.
      if (expression.instantiatedReturn !== undefined) {
        return tagOfAnnotation(expression.instantiatedReturn);
      }
      if (expression.callee.kind !== "identifier" || functionLookup === undefined) {
        return undefined;
      }
      const decl = functionLookup(expression.callee.name);
      if (decl === undefined) return undefined;
      return tagOfAnnotation(decl.returnType);
    }
    case "member": {
      // A struct field read carries the tag of its field's instantiated
      // type — the checker's stamp — and a field no concrete type names
      // (an unresolved type parameter's) leaves the read untagged, as
      // every untypeable position does.
      return expression.fieldType !== undefined
        ? tagOfAnnotation(expression.fieldType)
        : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * The value a literal-only arithmetic expression evaluates to, or
 * undefined when any part is not a literal. Static evaluation exists so
 * tagged arithmetic that cannot fit its type is a compile error, and so an
 * annotation's range adaptation can check a generic initializer's value.
 * @param expression - the expression to fold
 * @returns its literal value, or undefined when it is not literal-only
 */
export function foldableValue(expression: Expression): number | undefined {
  if (expression.kind === "number") return Number(expression.text);
  if (expression.kind === "unary") {
    if (expression.op !== "-" && expression.op !== "+") return undefined;
    const operand = foldableValue(expression.operand);
    if (operand === undefined) return undefined;
    return expression.op === "-" ? -operand : operand;
  }
  if (expression.kind === "binary" && ARITHMETIC_OPS.includes(expression.op)) {
    const left = foldableValue(expression.left);
    const right = foldableValue(expression.right);
    if (left === undefined || right === undefined) return undefined;
    switch (expression.op) {
      case "+":
        return left + right;
      case "-":
        return left - right;
      case "*":
        return left * right;
      case "/":
        return left / right;
      default:
        return left % right;
    }
  }
  return undefined;
}

// The operator families the error messages name: the noun each family's
// operators work on, and the operator list each family names.
type OperatorGroup = "arithmetic" | "logical" | "comparison";

// The message words for one operator group.
interface GroupWords {
  noun: string;
  family: string;
}

const GROUP_WORDS: Record<OperatorGroup, GroupWords> = {
  arithmetic: { noun: "number", family: "+, -, *, /, %" },
  logical: { noun: "boolean", family: "||, &&, !" },
  comparison: { noun: "number", family: "<, >, <=, >=" },
};

// The rule one table operator applies to its operands.
interface OperandRule {
  kind: ElementKind;
  group: OperatorGroup;
}

// The operand kind each table operator requires. The equality operators
// (==, !=) sit outside the table: their operands must share one known
// kind rather than share one required kind.
const OPERAND_KINDS: Record<string, OperandRule> = {
  "+": { kind: "number", group: "arithmetic" },
  "-": { kind: "number", group: "arithmetic" },
  "*": { kind: "number", group: "arithmetic" },
  "/": { kind: "number", group: "arithmetic" },
  "%": { kind: "number", group: "arithmetic" },
  "!": { kind: "boolean", group: "logical" },
  "||": { kind: "boolean", group: "logical" },
  "&&": { kind: "boolean", group: "logical" },
  "<": { kind: "number", group: "comparison" },
  ">": { kind: "number", group: "comparison" },
  "<=": { kind: "number", group: "comparison" },
  ">=": { kind: "number", group: "comparison" },
};

/**
 * The element kind an expression literal carries, or undefined when the
 * checker cannot type the expression. A call's kind is its callee's
 * return type's kind and a struct field read's is its field's
 * instantiated type's kind; the callable lookup supplies return types by
 * callee name.
 * @param expression - the expression to inspect
 * @param functionLookup - the callable lookup, for call kinds
 * @returns its element kind, or undefined
 */
export function elementKind(
  expression: Expression,
  functionLookup?: (name: string) => Callable | undefined
): ElementKind | undefined {
  switch (expression.kind) {
    case "number":
    case "character":
      return "number";
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    case "array":
      return "array";
    case "blockExpr": {
      // A block expression's kind is its final expression's kind.
      const last = expression.statements[expression.statements.length - 1];
      return last !== undefined && last.kind === "expr"
        ? elementKind(last.expression, functionLookup)
        : undefined;
    }
    case "call": {
      // A generic call's kind comes from the checker's stamp — the
      // substituted, resolved return type — and every other call's kind
      // is its callee's return kind; the stamp table decides both.
      const stamp = expression.instantiatedReturn;
      if (stamp !== undefined) {
        return stampKind(stamp);
      }
      if (expression.callee.kind !== "identifier" || functionLookup === undefined) {
        return undefined;
      }
      const decl = functionLookup(expression.callee.name);
      if (decl === undefined || decl.returnType === undefined) {
        return undefined;
      }
      // A reference return's kind is its pointee's, but a
      // mutability-carrying reference decides no kind — references are
      // never kinds the element table decides — while a global return
      // erases to its pointee's. The stamp table decides.
      return stampKind(decl.returnType);
    }
    case "member": {
      // A struct field read's kind comes from the checker's stamp — the
      // field's instantiated type — under the same rules a call's return
      // kind follows, the stamp table deciding it; a field stamped no
      // type at all is untypeable.
      const stamp = expression.fieldType;
      if (stamp === undefined) return undefined;
      return stampKind(stamp);
    }
    default:
      return undefined;
  }
}

// The kind one annotation stamp decides, shared by the call stamp, the
// callee's return annotation, and the field stamp: a name maps through
// the kind table, except Void, which promises no value and maps to no
// kind — a call to it is untypeable like its tag says, the kind
// machinery must not see through the body value the flow semantics
// leave untyped; an array maps through its element; a pinned string
// maps through the string kind, as the kind rules read Str's; a literal
// type maps through its pinned value's kind; and a global reference
// maps through its pointee, the qualifier erasing so the pointee's form
// decides exactly as a bare one. A mutability-carrying reference maps to
// nothing — a reference's kind is its pointee's, but references are
// never kinds the element table decides — and struct and function types
// map to none either.
function stampKind(stamp: BaseType | FnType): ElementKind | undefined {
  if (typeof stamp === "string") {
    return stamp === "Void" ? undefined : kindOfName(stamp);
  }
  if (stamp.kind === "arrayType") return kindOfName(stamp.element);
  if (stamp.kind === "pinnedStringType") return "string";
  if (stamp.kind === "literalType") return literalKind(stamp.value);
  if (stamp.kind === "globalRefType") return stampKind(stamp.pointee);
  return undefined;
}

// The kind a literal type's pinned value carries: a string pin is the
// string kind, a boolean pin the boolean, and a numeric pin — a number
// or a character's code point — the number, the kind the literal itself
// carries.
function literalKind(value: string | number | boolean): ElementKind {
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  return "number";
}

// The defect for an operator applied to a known operand of the wrong kind.
function operandDefect(
  op: string,
  kind: ElementKind,
  group: OperatorGroup
): CheckResult<never> {
  const { noun, family } = GROUP_WORDS[group];
  return fail(
    `The Tuff program applies ${op} to a value of type ${kind}`,
    `Tuff's ${group} operators (${family}) work on ${noun}s; a value of type ${kind} is not a ${noun}`,
    `Give the operator ${noun} operands, or remove the operation`
  );
}

/**
 * Check every operand of an operator against its required kind. Operands
 * the checker cannot type suit every kind; operators outside the table
 * are unchecked.
 * @param op - the operator symbol
 * @param operands - the operand expressions
 * @returns a failure on the first known mismatch, otherwise success
 */
export function checkOperandKinds(
  op: string,
  operands: Expression[]
): CheckResult<undefined> {
  const rule = OPERAND_KINDS[op];
  if (rule === undefined) return { isOk: true, value: undefined };
  for (const operand of operands) {
    const kind = elementKind(operand);
    if (kind !== undefined && kind !== rule.kind) {
      return operandDefect(op, kind, rule.group);
    }
  }
  return { isOk: true, value: undefined };
}

// The equality operators (==, !=) require both operands' known kinds to
// match; operands the checker cannot type suit every kind.
const EQUALITY_OPS = ["==", "!="];

/**
 * Check the equality operators' operands: both known kinds must match.
 * @param op - the operator symbol
 * @param left - the left operand
 * @param right - the right operand
 * @returns a failure when the known kinds differ, otherwise success
 */
export function checkEqualityOperands(
  op: string,
  left: Expression,
  right: Expression
): CheckResult<undefined> {
  if (!EQUALITY_OPS.includes(op)) return { isOk: true, value: undefined };
  const leftKind = elementKind(left);
  const rightKind = elementKind(right);
  if (
    leftKind !== undefined &&
    rightKind !== undefined &&
    leftKind !== rightKind
  ) {
    return fail(
      `The Tuff program compares a value of type ${leftKind} with one of type ${rightKind}`,
      `Tuff's equality operators (==, !=) require both operands to share one type; this comparison pairs a value of type ${leftKind} with one of type ${rightKind}`,
      "Give the operator operands of one type, or remove the comparison"
    );
  }
  return { isOk: true, value: undefined };
}

/**
 * Check a condition: it must be a known boolean. Conditions the
 * checker cannot type suit every kind.
 * @param condition - the condition expression
 * @param construct - the syntax the condition belongs to; its name appears in the defect
 * @returns a failure when the condition is a known non-boolean, otherwise success
 */
export function checkIfCondition(
  condition: Expression,
  construct: "if" | "while" = "if"
): CheckResult<undefined> {
  const kind = elementKind(condition);
  if (kind !== undefined && kind !== "boolean") {
    const an = construct === "if";
    return fail(
      `The Tuff program tests a value of type ${kind} as ${an ? "an" : "a"} ${construct} condition`,
      `${an ? "An" : "A"} ${construct} condition must be a boolean; a value of type ${kind} is not a boolean`,
      `Make the condition a boolean, or remove the ${construct}`
    );
  }
  return { isOk: true, value: undefined };
}

/**
 * Check an if's two branches: their known kinds must match. Branches the
 * checker cannot type suit every kind.
 * @param then - the then-branch expression
 * @param alternative - the else-branch expression
 * @returns a failure when the known kinds differ, otherwise success
 */
export function checkIfBranches(
  then: Expression,
  alternative: Expression
): CheckResult<undefined> {
  const thenKind = elementKind(then);
  const alternativeKind = elementKind(alternative);
  if (
    thenKind !== undefined &&
    alternativeKind !== undefined &&
    thenKind !== alternativeKind
  ) {
    return fail(
      `The Tuff program's if branches have different types: ${thenKind} and ${alternativeKind}`,
      "An if expression takes its value from one branch, so both branches must share one type; here they differ",
      "Give both branches values of the same type, or restructure the if"
    );
  }
  return { isOk: true, value: undefined };
}

/**
 * Check each case pattern against the scrutinee: when both are known
 * literals their kinds must match; the _ wildcard suits every kind,
 * and a struct case decides by the struct's brand, carrying no kind
 * the rule compares.
 * @param scrutinee - the matched expression
 * @param cases - the match's case clauses
 * @returns a failure on the first known mismatch, otherwise success
 */
export function checkMatchPatterns(
  scrutinee: Expression,
  cases: CaseClause[]
): CheckResult<undefined> {
  const scrutineeKind = elementKind(scrutinee);
  for (const clause of cases) {
    if (
      clause.pattern.kind === "wildcard" ||
      clause.pattern.kind === "structCase"
    ) {
      continue;
    }
    const patternKind = elementKind(clause.pattern);
    if (
      scrutineeKind !== undefined &&
      patternKind !== undefined &&
      scrutineeKind !== patternKind
    ) {
      return fail(
        `The Tuff program matches a value of type ${scrutineeKind} against a pattern of type ${patternKind}`,
        `A match case's pattern must share the scrutinee's type when both are known; this case pairs a value of type ${scrutineeKind} with a pattern of type ${patternKind}`,
        "Give the case a pattern of the scrutinee's type, or remove the case"
      );
    }
  }
  return { isOk: true, value: undefined };
}

/**
 * Check a match's case bodies: their known kinds must share one kind,
 * like the branches of an if.
 * @param cases - the match's case clauses
 * @returns a failure when two known body kinds differ, otherwise success
 */
export function checkMatchArms(cases: CaseClause[]): CheckResult<undefined> {
  let firstKind: ElementKind | undefined;
  for (const clause of cases) {
    const kind = elementKind(clause.body);
    if (kind === undefined) continue;
    if (firstKind === undefined) {
      firstKind = kind;
    } else if (kind !== firstKind) {
      return fail(
        `The Tuff program's match arms have different types: ${firstKind} and ${kind}`,
        "A match takes its value from one arm, so every arm must share one type; here they differ",
        "Give every arm a value of the same type, or restructure the match"
      );
    }
  }
  return { isOk: true, value: undefined };
}

/**
 * Check the wildcard requirement: a match must include a _ case unless
 * its patterns cover every value of the scrutinee's kind. A boolean
 * scrutinee can be covered by its literals alone, booleans being the
 * only kind with finitely many values; struct cases cover the match
 * when every member of the scrutinee's annotation names a struct some
 * case decides — the checker computes that coverage from the scopes,
 * and the flag carries its verdict.
 * @param scrutinee - the matched expression
 * @param cases - the match's case clauses
 * @param structCovered - whether the match's struct cases name every
 * member of the scrutinee's annotation, the checker's coverage verdict
 * @returns a failure when no _ case exists and coverage is incomplete, otherwise success
 */
export function checkMatchExhaustive(
  scrutinee: Expression,
  cases: CaseClause[],
  structCovered: boolean
): CheckResult<undefined> {
  for (const clause of cases) {
    if (clause.pattern.kind === "wildcard") return { isOk: true, value: undefined };
  }
  if (elementKind(scrutinee) === "boolean") {
    let hasTrue = false;
    let hasFalse = false;
    for (const clause of cases) {
      if (clause.pattern.kind !== "boolean") continue;
      if (clause.pattern.text === "true") hasTrue = true;
      if (clause.pattern.text === "false") hasFalse = true;
    }
    if (hasTrue && hasFalse) return { isOk: true, value: undefined };
  }
  if (structCovered) return { isOk: true, value: undefined };
  return fail(
    "The Tuff program's match is not exhaustive and has no _ case",
    "A match with no matching case has no value; unless the patterns cover every value of the scrutinee's kind, a _ case guarantees one",
    "Add a _ case, or cover every value of the scrutinee's kind"
  );
}

/**
 * The element kind of an array literal; homogeneity is already checked
 * before a literal is bound, so the first known kind is the kind.
 * @param expression - the expression to inspect
 * @returns its element kind, or undefined for non-array expressions
 */
export function arrayKindOf(expression: Expression): ElementKind | undefined {
  if (expression.kind !== "array") return undefined;
  for (const element of expression.elements) {
    const kind = elementKind(element);
    if (kind !== undefined) return kind;
  }
  return undefined;
}