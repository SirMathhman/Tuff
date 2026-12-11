import type {
  BaseType,
  CaseClause,
  Expression,
  FnType,
  IfExpression,
  IsExpression,
  MatchExpression,
  StructCase,
  StructDeclaration,
  StructPattern,
  StructType,
} from "../ast.ts";
import type { CheckResult } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { arrayElementKind, typeMatches } from "../annotations.ts";
import { annotationText } from "./check-pointees.ts";
import {
  annotationPinnedTag,
  checkIfBranches,
  checkIfCondition,
  checkMatchArms,
  checkMatchExhaustive,
  checkMatchPatterns,
  fail,
  isRefAnnotation,
  isStringAnnotation,
} from "../kinds.ts";
import { lookup, structTypeArgsOf } from "../scopes.ts";
import { instantiatedFieldType } from "./generics.ts";

/**
 * The expression dispatcher the pattern checks recurse through, supplied
 * by check-expressions.ts's factory the same way the statement checker is
 * injected into the expression checker — a parameter rather than an
 * import, so the file-level import graph stays a DAG (checker →
 * check-expressions → check-patterns).
 */
export type ExpressionDispatcher = (
  expression: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable
) => CheckResult<ValueType>;

/**
 * An if whose condition is a pattern is-check: the operand is walked
 * and gated like the is-check's, the target must be a struct the table
 * declares, and every entry names a declared field. The entries'
 * bindings then stand in a scope of their own — pushed for the then
 * branch and popped unconditionally, mirroring the block statement —
 * so the alternative walks outside it, where each binding is the
 * unknown name it always was. The kind rules in kinds.ts close the
 * expression.
 * @param expression - the if expression whose condition carries the pattern
 * @param cond - the condition's is-check
 * @param pattern - the struct pattern the condition carries
 * @param scopes - the scope stack, for the operand and the branch walks
 * @param structs - the program's struct table
 * @param dispatch - the expression dispatcher, for the operand and branches
 * @returns a failure on the first defect, otherwise success
 */
export function checkPatternIs(
  expression: IfExpression,
  cond: IsExpression,
  pattern: StructPattern,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const operand = dispatch(cond.operand, scopes, structs);
  if (!operand.isOk) return operand;
  const gate = checkIsGate(
    cond.type,
    cond.operand,
    scopes,
    structs,
    "is-check"
  );
  if (!gate.isOk) return gate;
  // A pattern binds by a struct's declared fields: the target must be
  // a structType, and the struct table must name it.
  if (typeof cond.type === "string" || cond.type.kind !== "structType") {
    return fail(
      `The Tuff program's is-pattern's target '${annotationText(cond.type)}' is not a struct declaration`,
      `An is-pattern binds each entry's name to a field the target struct declares; '${annotationText(cond.type)}' names no struct declaration, so no field list stands for the pattern to bind`,
      `Pattern against a struct the program declares — 'P { x : foo }' — or check the bare form without a pattern`
    );
  }
  const decl = structs.get(cond.type.name);
  if (decl === undefined) {
    return fail(
      `The Tuff program's is-pattern reads the fields of '${cond.type.name}', which the program does not declare`,
      `An is-pattern binds each entry's name to a field the target struct declares; '${cond.type.name}' names no declaration, so no field list stands for the pattern to bind — the name reaches an is-check only through the exposure form, which carries no fields`,
      `Pattern against a struct the program declares, or drop the pattern and check the exposure form bare`
    );
  }
  // Each entry binds its own name: two entries standing on one name
  // would leave the then branch reading either field's value.
  const seen = new Set<string>();
  for (const field of pattern.fields) {
    if (seen.has(field.binding)) {
      return fail(
        `The Tuff program's is-pattern binds '${field.binding}' twice in the same pattern`,
        `An is-pattern's entries each bind one name in the then branch's scope; '${field.binding}' stands twice, so the branch could read either field's value`,
        `Give each field entry its own binding name`
      );
    }
    seen.add(field.binding);
  }
  // Every entry names a field the struct declares: the pattern binds
  // by reading it, and the read's instantiation stamps the entry for
  // the emitter.
  for (const field of pattern.fields) {
    const declared = decl.fields.find(
      (candidate) => candidate.name === field.name
    );
    if (declared === undefined) {
      return fail(
        `The Tuff program's is-pattern reads the unknown field '${field.name}' of struct '${decl.name}'`,
        `An is-pattern binds a name to each field it reads, and a struct value only has the fields its declaration names; '${decl.name}' declares no field '${field.name}'`,
        `Bind a field '${decl.name}' declares, or declare the field in the struct`
      );
    }
    field.fieldType = instantiatedFieldType(
      cond.operand,
      declared,
      decl,
      scopes
    );
  }
  scopes.push(new Map<string, Binding>());
  const scope = scopes[scopes.length - 1];
  if (scope !== undefined) {
    const depth = scopes.length - 1;
    for (const field of pattern.fields) {
      scope.set(field.binding, patternBindingRecord(field.fieldType, depth));
    }
  }
  const then = dispatch(expression.then, scopes, structs);
  scopes.pop();
  if (!then.isOk) return then;
  // The alternative walks outside the pushed scope: a binding read
  // there is the unknown name it always was.
  const alternative = dispatch(expression.alternative, scopes, structs);
  if (!alternative.isOk) return alternative;
  const conditionChecked = checkIfCondition(cond);
  if (!conditionChecked.isOk) return conditionChecked;
  const branchesChecked = checkIfBranches(
    expression.then,
    expression.alternative
  );
  if (!branchesChecked.isOk) return branchesChecked;
  return { isOk: true, value: undefined };
}

// A pattern binding's record: it mirrors a function parameter's — the
// entry binds a name to the operand's field, with no initializer — over
// the stamped instantiated field type. A reference-typed field binds
// the name to a box; the instantiated field type carries no type
// parameter — one left unresolved erases the stamp — so a struct-typed
// field's name is no parameter's; an erased stamp leaves the record
// untagged, unannotated, and untyped.
function patternBindingRecord(
  fieldType: BaseType | FnType | undefined,
  depth: number
): Binding {
  const isMutRef =
    fieldType !== undefined &&
    typeof fieldType !== "string" &&
    fieldType.kind === "mutRefType";
  return {
    depth,
    type: isRefAnnotation(fieldType)
      ? { depth: depth, mutable: isMutRef, borrowedFrom: undefined }
      : undefined,
    mutable: false,
    arrayKind: arrayElementKind(fieldType),
    isString: isStringAnnotation(fieldType),
    tag: annotationPinnedTag(fieldType),
    annotation: fieldType,
    functionDecl: undefined,
    objectDecl: undefined,
    structName:
      fieldType !== undefined &&
      typeof fieldType !== "string" &&
      fieldType.kind === "structType"
        ? fieldType.name
        : undefined,
    movedInto: undefined,
    initialized: true,
  };
}

/**
 * A match expression: the scrutinee and every case body are walked first
 * (first-defect policy), then the kind rules in kinds.ts check the
 * patterns against the scrutinee, the arms' shared kind, and the
 * wildcard requirement. A struct case's body walks in a scope of its
 * entries' bindings — pushed and popped unconditionally, like an
 * is-pattern's — and the coverage its struct cases decide for the
 * wildcard requirement is computed here, the scopes deciding the
 * scrutinee's annotation.
 * @param expression - the match expression
 * @param scopes - the scope stack, for the scrutinee and case walks
 * @param structs - the program's struct table
 * @param dispatch - the expression dispatcher, for the scrutinee and cases
 * @returns a failure on the first defect, otherwise success
 */
export function checkMatchExpression(
  expression: MatchExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const scrutinee = dispatch(expression.scrutinee, scopes, structs);
  if (!scrutinee.isOk) return scrutinee;
  for (const clause of expression.cases) {
    if (clause.pattern.kind === "structCase") {
      const caseChecked = checkStructCase(
        clause.pattern,
        clause.body,
        expression.scrutinee,
        scopes,
        structs,
        dispatch
      );
      if (!caseChecked.isOk) return caseChecked;
      continue;
    }
    const body = dispatch(clause.body, scopes, structs);
    if (!body.isOk) return body;
  }
  const patterns = checkMatchPatterns(expression.scrutinee, expression.cases);
  if (!patterns.isOk) return patterns;
  const arms = checkMatchArms(expression.cases);
  if (!arms.isOk) return arms;
  const covered = structCasesCover(
    expression.scrutinee,
    expression.cases,
    scopes
  );
  const exhaustive = checkMatchExhaustive(
    expression.scrutinee,
    expression.cases,
    covered
  );
  if (!exhaustive.isOk) return exhaustive;
  return { isOk: true, value: undefined };
}

// A match case whose pattern is a struct case: the scrutinee is walked
// by the caller, and the case's gate, declared-struct demand, entries,
// and bindings mirror the is-pattern's — the entries' names bind in a
// scope of their own, pushed for the case body and popped
// unconditionally, so a sibling case never sees them.
function checkStructCase(
  pattern: StructCase,
  body: Expression,
  scrutinee: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const gate = checkIsGate(
    pattern.type,
    scrutinee,
    scopes,
    structs,
    "match case"
  );
  if (!gate.isOk) return gate;
  // A case decides by a struct's brand: the target must be a structType,
  // and the struct table must name it. An alias target resolved in the
  // resolve pass — to the struct it stands for, or to the form it
  // stands for, a union or a type name — and the resolved form is what
  // stands here.
  if (typeof pattern.type === "string" || pattern.type.kind !== "structType") {
    return fail(
      `The Tuff program's match case decides by '${annotationText(pattern.type)}', which is no struct declaration`,
      `A match case's struct pattern binds each entry's name to a field the target struct declares; '${annotationText(pattern.type)}' names no struct declaration, so no field list stands for the pattern to bind`,
      `Decide the case against a struct the program declares — 'P { x : foo }' — or give the case a literal pattern or _`
    );
  }
  const decl = structs.get(pattern.type.name);
  if (decl === undefined) {
    return fail(
      `The Tuff program's match case reads the fields of '${pattern.type.name}', which the program does not declare`,
      `A match case's struct pattern binds each entry's name to a field the target struct declares; '${pattern.type.name}' names no declaration`,
      `Decide the case against a struct the program declares, or give the case a literal pattern or _`
    );
  }
  // Each entry binds its own name: two entries standing on one name
  // would leave the case body reading either field's value.
  const seen = new Set<string>();
  for (const field of pattern.fields) {
    if (seen.has(field.binding)) {
      return fail(
        `The Tuff program's match case binds '${field.binding}' twice in the same pattern`,
        `A match case's entries each bind one name in the body's scope; '${field.binding}' stands twice, so the body could read either field's value`,
        `Give each field entry its own binding name`
      );
    }
    seen.add(field.binding);
  }
  // Every entry names a field the struct declares: the pattern binds
  // by reading it, and the read's instantiation stamps the entry for
  // the emitter.
  for (const field of pattern.fields) {
    const declared = decl.fields.find(
      (candidate) => candidate.name === field.name
    );
    if (declared === undefined) {
      return fail(
        `The Tuff program's match case reads the unknown field '${field.name}' of struct '${decl.name}'`,
        `A match case's pattern binds a name to each field it reads, and a struct value only has the fields its declaration names; '${decl.name}' declares no field '${field.name}'`,
        `Bind a field '${decl.name}' declares, or declare the field in the struct`
      );
    }
    field.fieldType = instantiatedFieldType(
      scrutinee,
      declared,
      decl,
      scopes
    );
  }
  scopes.push(new Map<string, Binding>());
  const scope = scopes[scopes.length - 1];
  if (scope !== undefined) {
    const depth = scopes.length - 1;
    for (const field of pattern.fields) {
      scope.set(field.binding, patternBindingRecord(field.fieldType, depth));
    }
  }
  const bodyChecked = dispatch(body, scopes, structs);
  scopes.pop();
  if (!bodyChecked.isOk) return bodyChecked;
  return { isOk: true, value: undefined };
}

// Whether the match's struct cases cover every member of the
// scrutinee's annotation: the annotation names struct members — a
// single struct type or a union of them — and every member's struct
// name is named by some case. Names decide and type arguments erase,
// mirroring the brand; an annotation whose members a struct case can
// name none of — a type name, an array, a union carrying a
// non-struct member — or a scrutinee whose annotation the checker
// cannot see decides nothing, and the wildcard requirement stands.
function structCasesCover(
  scrutinee: Expression,
  cases: CaseClause[],
  scopes: Map<string, Binding>[]
): boolean {
  if (scrutinee.kind !== "identifier") return false;
  const annotation = lookup(scrutinee.name, scopes)?.annotation;
  if (annotation === undefined) return false;
  const named = new Set<string>();
  for (const clause of cases) {
    const pattern = clause.pattern;
    if (
      pattern.kind === "structCase" &&
      typeof pattern.type !== "string" &&
      pattern.type.kind === "structType"
    ) {
      named.add(pattern.type.name);
    }
  }
  if (typeof annotation === "string") return false;
  if (annotation.kind === "unionType") {
    return annotation.members.every(
      (member) =>
        typeof member !== "string" &&
        member.kind === "structType" &&
        named.has(member.name)
    );
  }
  if (annotation.kind === "structType") return named.has(annotation.name);
  return false;
}

/**
 * An is type-check: the operand is walked. The check itself is a runtime
 * predicate, so no kind rule applies — every operand kind suits every
 * type name, and an untypeable operand is checked when the program runs.
 * The one compile-time decision is the type-argument gate: the runtime
 * erases a generic's arguments to the struct's name, so the arguments an
 * is-check target writes are decided here, against the operand's known
 * instantiation.
 * @param expression - the is-check
 * @param scopes - the scope stack, for the operand walk
 * @param structs - the program's struct table
 * @param dispatch - the expression dispatcher, for the operand
 * @returns a failure on the first defect, otherwise success
 */
export function checkIsExpression(
  expression: IsExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const operand = dispatch(expression.operand, scopes, structs);
  if (!operand.isOk) return operand;
  // A pattern binds in an if's then branch: the orchestrated path in
  // checkIfExpression is the only position a pattern reaches, so the
  // is-check rejects one anywhere else.
  if (expression.pattern !== undefined) {
    return fail(
      `The Tuff program's is-pattern stands where no binding can reach: an is-pattern is valid only as the entire condition of an if`,
      `An is-pattern binds each entry's name in the then branch's scope, and the then branch is the if condition's — outside it no scope stands for the names, so the pattern binds nothing any read could reach`,
      `Make the pattern is-check the entire condition of an if — 'if (operand is Struct { field : name }) then else alternative' — or drop the pattern and check the bare form`
    );
  }
  // The type-argument gate: the target's arguments count against the
  // declaration, then each against the operand's instantiation.
  const gate = checkIsGate(
    expression.type,
    expression.operand,
    scopes,
    structs,
    "is-check"
  );
  if (!gate.isOk) return gate;
  // The member-exposure form: a bare structType target the struct table
  // does not name reached the checker only because a let or fn declares
  // it — the pre-check admits no other such name — so the check asks
  // whether the operand exposes the name as a member. The stamp routes
  // emission; struct names keep priority (the table decides first), and
  // alias names were resolved away before checking.
  if (
    typeof expression.type !== "string" &&
    expression.type.kind === "structType" &&
    !structs.has(expression.type.name)
  ) {
    expression.exposure = true;
  }
  return { isOk: true, value: undefined };
}

// The type-argument gate, read from every position a struct target can
// stand: the is-check itself, the if whose condition is a pattern
// is-check, and a match's struct case. The gate reads a target the
// struct table names; a target the table does not name keeps the
// is-check's exposure form — or, on the other paths, fails the
// declared-struct check there. The position names the defect's family.
function checkIsGate(
  target: BaseType | FnType,
  operand: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  where: string
): CheckResult<undefined> {
  if (
    typeof target === "string" ||
    target.kind !== "structType" ||
    target.typeArgs === undefined ||
    !structs.has(target.name)
  ) {
    return { isOk: true, value: undefined };
  }
  const decl = structs.get(target.name);
  if (decl === undefined) {
    return { isOk: true, value: undefined };
  }
  return gateIsTypeArgs(target, decl, operand, scopes, where);
}

// The is-check's type-argument gate: the count against the struct
// declaration, then each target argument against the operand's
// instantiation, pairwise. The count failures mirror a literal's
// instantiation errors — the same declaration, the same one argument
// per parameter or none at all — with the check's own advice. The
// pairwise comparison reads the target's argument as the annotation and
// the operand's carried argument as the declared type, so the Int rule
// the annotations use holds in the argument's position: an I32
// instantiation satisfies an Int argument. An operand carrying no
// instantiation — a call, a member read, a plain literal, an unknown
// name — or one leaving a parameter unresolved falls back to erasure:
// the check compiles and the brand decides.
function gateIsTypeArgs(
  target: StructType,
  decl: StructDeclaration,
  operand: Expression,
  scopes: Map<string, Binding>[],
  where: string
): CheckResult<undefined> {
  const given = target.typeArgs ?? [];
  if (decl.typeParams.length === 0) {
    const givenWord = given.length === 1 ? "" : "s";
    return fail(
      `The Tuff program's ${where} passes ${given.length} type argument${givenWord} to '${decl.name}', which declares no type parameters`,
      `'${decl.name}' declares a concrete field list — no type parameters — so the ${where} on it erases to the struct's name alone; the arguments the target writes decide nothing the check can verify`,
      `Check the bare '${decl.name}' form, or declare type parameters on '${decl.name}'`
    );
  }
  if (given.length !== decl.typeParams.length) {
    const givenWord = given.length === 1 ? "" : "s";
    const expectedWord = decl.typeParams.length === 1 ? "" : "s";
    return fail(
      `The Tuff program's ${where} passes ${given.length} type argument${givenWord} to '${decl.name}', which declares ${decl.typeParams.length} type parameter${expectedWord}`,
      `'${decl.name}' declares ${decl.typeParams.length} type parameter${expectedWord} — ${decl.typeParams.join(", ")} — and the ${where}'s target supplies one type argument per parameter or none at all`,
      `Pass ${decl.typeParams.length} type argument${expectedWord}, or check the bare '${decl.name}' form`
    );
  }
  const operandArgs = structTypeArgsOf(operand, scopes);
  if (
    operandArgs === undefined ||
    operandArgs.some((arg) => arg === undefined)
  ) {
    return { isOk: true, value: undefined };
  }
  for (const [i, want] of given.entries()) {
    const have = operandArgs[i];
    // The counts are equal and the erasure check above left no
    // undefined element, so the guard never fires; the index access
    // needs it under noUncheckedIndexedAccess.
    if (have === undefined) continue;
    if (!typeMatches(have, want)) {
      const targetList = given.map((arg) => annotationText(arg)).join(", ");
      const operandList = operandArgs
        .map((arg) => annotationText(arg as BaseType))
        .join(", ");
      return fail(
        `The Tuff program's ${where} names '${decl.name}<${targetList}>' for the operand, whose instantiation carries '${operandList}'`,
        `The runtime erases a generic's type arguments — the brand decides by the struct's name alone — so the arguments the ${where}'s target writes are decided here, where the operand's instantiation is visible; a target argument the instantiation does not carry can never hold`,
        `Check the operand against the instantiation it carries, or the bare '${decl.name}' form, whose arguments erase`
      );
    }
  }
  return { isOk: true, value: undefined };
}