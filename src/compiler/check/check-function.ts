import type { Expression, FunctionDeclaration, TypeName } from "../ast.ts";
import type { CheckResult } from "../kinds.ts";
import {
  annotationPinnedTag,
  elementKind,
  fail,
  isRefAnnotation,
  isStringAnnotation,
  tagOf,
} from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import { HOST_NAMES, callableLookup, lookup } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { isQualified } from "../namespace.ts";
import { arrayElementKind, checkAnnotation } from "../annotations.ts";
import type { ExpressionDispatcher } from "./check-patterns.ts";

/**
 * A function declaration: the signature is already registered (hoisting);
 * here the body is checked in a scope of its parameters, and the body's
 * value is checked against the return type. A function declared beyond
 * the program's top level first gets its scope-chain view stamped — the
 * declarations visible at its declaration point, host bindings excluded —
 * and a top-level function keeps the program's view, which lists the
 * same names. The body recurses through the expression dispatcher
 * injected as a parameter — the statement checker's own dispatcher,
 * passed in rather than imported, keeping this module's graph one-way.
 * @param statement - the function declaration
 * @param scopes - the scope stack
 * @param structs - the struct table
 * @param dispatch - the expression dispatcher the body recurses through
 * @returns undefined, or a check error
 */
export function checkFunction(
  statement: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const depth = scopes.length;
  if (depth > 1) {
    const names = new Set<string>();
    for (const scope of scopes) {
      for (const [name, binding] of scope) {
        // A qualified name — a namespaced fn registered under its path —
        // is no view member: the view lists declarations by the bare
        // names they are read with, and a getter named after a path is
        // not a name the engine binds. An object's name joins no view
        // either — its record is reached by the name and its X.this
        // form, and a getter emitted for it would reference a binding
        // the emission never writes.
        if (
          !HOST_NAMES.includes(name) &&
          !isQualified(name) &&
          binding.objectDecl === undefined
        ) {
          names.add(name);
        }
      }
    }
    statement.viewNames = [...names];
  }
  const paramScope = new Map<string, Binding>();
  for (const param of statement.params) {
    const specific = annotationPinnedTag(param.type);
    // A reference-type annotation binds the parameter to a reference:
    // dereferences and assignments through it are checked like a
    // let-bound reference's. The reference records no borrowed variable
    // — a parameter aliases whatever the caller passed, which the
    // checker does not track through the call — so a pointee chain
    // through a parameter stays invisible, per the strict rule.
    const isMutRef =
      typeof param.type !== "string" && param.type.kind === "mutRefType";
    paramScope.set(param.name, {
      depth,
      type: isRefAnnotation(param.type)
        ? { depth: depth, mutable: isMutRef, borrowedFrom: undefined }
        : undefined,
      mutable: false,
      arrayKind: arrayElementKind(param.type),
      // A bare Str parameter — or one annotated with a length-pinned
      // string, a string literal type, or a *global reference to a
      // string, whose value binds directly — is a string; a *Str
      // parameter holds a box and a [Str; N] parameter holds an array,
      // so neither is one.
      isString: isStringAnnotation(param.type),
      tag: specific,
      annotation: param.type,
      functionDecl: undefined,
      objectDecl: undefined,
      // A type parameter's name is no struct: the parameter's member
      // reads stay unchecked, like any other untypeable position.
      structName:
        typeof param.type !== "string" &&
        param.type.kind === "structType" &&
        !statement.typeParams.includes(param.type.name)
          ? param.type.name
          : undefined,
      movedInto: undefined,
      initialized: true,
    });
  }
  scopes.push(paramScope);
  const bodyType = dispatch(statement.body, scopes, structs);
  if (!bodyType.isOk) {
    scopes.pop();
    return bodyType;
  }
  // A body that declares out bindings returns a record of them: a value
  // no Tuff type can name. The return type is therefore never inferred,
  // and an explicit annotation on the declaration is the visible defect —
  // it claims a type the function cannot return.
  if (declaresOutBindings(statement.body)) {
    if (statement.returnType !== undefined) {
      scopes.pop();
      return fail(
        `The Tuff program annotates the return type of '${statement.name}', whose body declares out bindings`,
        `A function body that declares out bindings returns a record of them, and a record is not a Tuff type — no annotation can name one, so '${statement.name}' carries a return type it cannot satisfy`,
        `Omit the return type on '${statement.name}', or move the out bindings out of the body`
      );
    }
    scopes.pop();
    return { isOk: true, value: undefined };
  }
  // A type-parameter return annotation is the generic promise: the
  // declaration's value is typed at each call site's instantiation,
  // which stamps the substituted return on the call — so the body
  // value is neither checked nor typed here, like Void's and the
  // record promise's.
  if (
    statement.returnType !== undefined &&
    typeof statement.returnType !== "string" &&
    statement.returnType.kind === "structType" &&
    statement.typeParams.includes(statement.returnType.name)
  ) {
    scopes.pop();
    return { isOk: true, value: undefined };
  }
  // A record-return promise: the annotation may name an out-record
  // fn — the record its body declares is the value a member returns.
  // A record is no Tuff type, so like Void the body value is neither
  // checked nor typed; the name's validity is the promise's own work.
  const promise = checkRecordPromise(statement, scopes, structs);
  if (promise !== undefined) {
    scopes.pop();
    return promise;
  }
  // A Void return annotation promises no value: the body was checked
  // above for its own defects, and its value is neither checked nor
  // typed — the declaration keeps Void, every call is untypeable like
  // any call, and the emission leaves the body value flowing.
  if (statement.returnType === "Void") {
    scopes.pop();
    return { isOk: true, value: undefined };
  }
  if (statement.returnType === undefined) {
    // An omitted return type is inferred from the body and recorded on
    // the declaration, so later call sites type the call's value; the
    // body defines the type, so no return check runs.
    statement.returnType = inferReturnType(statement.body, scopes);
    scopes.pop();
    return { isOk: true, value: undefined };
  }
  const returnType = statement.returnType;
  const returnCheck = checkReturnAnnotation(
    statement.name,
    returnType,
    statement.body,
    bodyType.value,
    scopes
  );
  scopes.pop();
  if (!returnCheck.isOk) return returnCheck;
  return { isOk: true, value: undefined };
}

// Whether a function body declares out bindings at its top level: the
// parser admits `out let` and `out fn` only in a function body's
// statement list, so a body with any is a record-returning one — its
// return value is a record of the out bindings, which no Tuff type can
// name.
function declaresOutBindings(body: Expression): boolean {
  if (body.kind !== "blockExpr") return false;
  return body.statements.some(
    (statement) =>
      (statement.kind === "let" || statement.kind === "fn") && statement.out
  );
}

// The record-return promise: a ': X' return annotation whose X names
// no struct promises the body returns the record of X — the record
// X's body declares out bindings for, which a member returns through
// X.this. A record is no Tuff type, so like Void the body value is
// neither checked nor typed; what this check owns is the name: it
// must resolve to the declaration of a function whose body declares
// out bindings. Undefined when the annotation is not a promise — no
// annotation, a plain type name, a struct, or an alias target — so
// the normal return check runs.
function checkRecordPromise(
  statement: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<undefined> | undefined {
  const returnType = statement.returnType;
  if (
    returnType === undefined ||
    typeof returnType === "string" ||
    returnType.kind !== "structType" ||
    structs.has(returnType.name)
  ) {
    return undefined;
  }
  const name = returnType.name;
  const decl = lookup(name, scopes)?.functionDecl;
  if (decl === undefined || decl.name !== name) {
    return fail(
      `The Tuff program annotates the return type of '${statement.name}' with '${name}', which is not a function`,
      `A ': X' return annotation promises the body returns the record of X, and a record belongs to a function whose body declares out bindings — '${name}' resolves to no function declaration`,
      `Name a declared function in the annotation, or omit the return type`
    );
  }
  if (!declaresOutBindings(decl.body)) {
    return fail(
      `The Tuff program annotates the return type of '${statement.name}' as the record of '${name}', which declares no record`,
      `A record is the out bindings a fn body declares, and '${name}' declares none — no record exists for the annotation to name`,
      `Name a function whose body declares out bindings in the annotation, or omit the return type`
    );
  }
  return { isOk: true, value: undefined };
}

// The return type inferred for a body whose declaration omitted the
// return type: the tag the body carries (an integer name or Bool), an
// array literal's element type and length, a block's final expression's
// inference, or a call to a function whose own return type is known.
// Anything else is not inferrable, and the declaration's return type
// stays undefined and unchecked.
function inferReturnType(
  body: Expression,
  scopes: Map<string, Binding>[]
): FunctionDeclaration["returnType"] {
  const callable = callableLookup(scopes);
  if (body.kind === "blockExpr") {
    const last = body.statements[body.statements.length - 1];
    return last !== undefined && last.kind === "expr"
      ? inferReturnType(last.expression, scopes)
      : undefined;
  }
  if (body.kind === "boolean") return "Bool";
  if (body.kind === "array") {
    const first = body.elements[0];
    if (first === undefined) return undefined;
    const tag = tagOf(first, (n) => lookup(n, scopes)?.tag, callable);
    // With no tag to decide, the element kind picks the element name:
    // a boolean element is Bool, a string element is Str, and anything
    // else is Int.
    const kind = elementKind(first, callable);
    const element: TypeName =
      tag ??
      (kind === "boolean"
        ? "Bool"
        : kind === "string"
          ? "Str"
          : "Int");
    return {
      kind: "arrayType",
      element: element,
      length: body.elements.length,
    };
  }
  if (body.kind === "call") {
    // A generic call's stamp — the substituted, resolved return type —
    // is the inference; the callee's own return type serves every
    // other call.
    if (body.instantiatedReturn !== undefined) return body.instantiatedReturn;
    if (body.callee.kind !== "identifier") return undefined;
    return callable(body.callee.name)?.returnType;
  }
  return tagOf(body, (n) => lookup(n, scopes)?.tag, callable);
}

// Check a function body against the return type. A body whose tag and
// kind the checker can see is checked strictly against the annotation;
// a body the checker cannot type — a block ending in a block-local
// variable — is allowed, since the checker rejects only defects it can
// see. A call's tag and kind come from the callee's return type, so
// nested calls are checked, a function-value body carries its
// declaration's signature, and a struct literal body names its struct,
// so those are checked strictly too.
function checkReturnAnnotation(
  name: string,
  returnType: NonNullable<FunctionDeclaration["returnType"]>,
  body: Expression,
  bodyType: ValueType,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const callable = callableLookup(scopes);
  const tag = tagOf(body, (n) => lookup(n, scopes)?.tag, callable);
  const kind = elementKind(body, callable);
  const functionInit =
    body.kind === "identifier" &&
    lookup(body.name, scopes)?.functionDecl !== undefined;
  if (
    tag === undefined &&
    kind === undefined &&
    !functionInit &&
    body.kind !== "structLiteral"
  ) {
    return { isOk: true, value: undefined };
  }
  return checkAnnotation(name, returnType, body, bodyType, scopes);
}
