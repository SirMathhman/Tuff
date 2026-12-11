import type { Error, Result } from "../../types.ts";
import type {
  BaseType,
  Expression,
  FnType,
  FunctionDeclaration,
  Statement,
  TypeName,
} from "../ast.ts";
import type { CheckError, CheckResult } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { prepareTypes, resolveTypeAliases, structOf } from "../tables/structs.ts";
import { isQualified } from "../namespace.ts";
import { err, ok } from "../../types.ts";
import { arrayElementKind, checkAnnotation } from "../annotations.ts";
import {
  callableLookup,
  isStringExpression,
  lookup,
  markMove,
  structTypeArgsOf,
} from "../scopes.ts";
import {
  annotationPinnedTag,
  arrayKindOf,
  checkIfCondition,
  collapseTag,
  elementKind,
  fail,
  isRefAnnotation,
  isStringAnnotation,
  tagOf,
} from "../kinds.ts";
import { createExpressionChecker } from "./check-expressions.ts";

// The expression checkers, wired to this module's statement checker and
// function registrar: the expression checker reaches them through the
// factory's parameters rather than an import, keeping the import graph a
// DAG (checker → check-expressions only).
const expressionChecker = createExpressionChecker(checkStatement, registerFunctions);

// The names the runtime provides beyond let declarations: the host
// bindings and the numeric globals. A reference to one never dies, and
// none joins a function's scope view — the views list declarations, not
// host bindings, the same rule at both levels.
const HOST_NAMES = ["process", "args", "NaN", "Infinity"];

function globalScope(
  modules?: Map<string, string[]>
): Map<string, Binding> {
  const scope = new Map<string, Binding>();
  for (const name of HOST_NAMES) {
    scope.set(name, {
      depth: -1,
      type: undefined,
      mutable: false,
      arrayKind: undefined,
      isString: false,
      tag: undefined,
      annotation: undefined,
      functionDecl: undefined,
      objectDecl: undefined,
      structName: undefined,
      movedInto: undefined,
      initialized: true,
    });
  }
  // Every module the set provides stands as a record under its qualified
  // path: a binding the runtime supplies like a host name — never dead,
  // and joining no view — whose value is the module's record of out
  // declarations and whose member reads gate against the export list.
  if (modules !== undefined) {
    for (const [path, exports] of modules) {
      scope.set(path, {
        depth: -1,
        type: undefined,
        mutable: false,
        arrayKind: undefined,
        isString: false,
        tag: undefined,
        annotation: undefined,
        functionDecl: undefined,
        objectDecl: undefined,
        structName: undefined,
        movedInto: undefined,
        initialized: true,
        moduleExports: exports,
      });
    }
  }
  return scope;
}

/**
 * Checks a parsed program: names, mutability, references, and shape.
 * @param tuffSource - the program text, for error context
 * @param statements - the parsed statements
 * @param moduleTable - the module set's records — each module's path and
 * its exported names — injected into the scope as the program's other
 * runtime-supplied names, or undefined when the program stands alone
 * @returns the resolved statements to emit, or a check error
 */
export function checkProgram(
  tuffSource: string,
  statements: Statement[],
  moduleTable?: Map<string, string[]>
): Result<Statement[], Error> {
  return checkSource(
    tuffSource,
    statements,
    moduleTable,
    true,
    "checkProgram checking the Tuff program"
  );
}

/**
 * Checks a module's body statements: the program flow minus the program
 * rules — no trailing-expression requirement, the module's value being
 * its record, and no single-block unwrap — with the module set's records
 * injected into the scope, so a qualified module path resolves and a
 * member read of it gates against the export list.
 * @param moduleSource - the module text, for error context
 * @param statements - the parsed module body
 * @param moduleTable - each module's path and its exported names
 * @returns the checked statements to emit, or a check error
 */
export function checkModule(
  moduleSource: string,
  statements: Statement[],
  moduleTable: Map<string, string[]>
): Result<Statement[], Error> {
  return checkSource(
    moduleSource,
    statements,
    moduleTable,
    false,
    "checkModule checking the Tuff module"
  );
}

// The check flow the program and module entries share: type preparation
// and alias resolution, the scope seeded with the module set's records,
// and the statement walk under the entry's rules — a program's own, the
// single-block unwrap and the value rules included, or a module body's,
// which carries none of them.
function checkSource(
  source: string,
  statements: Statement[],
  moduleTable: Map<string, string[]> | undefined,
  isProgram: boolean,
  stage: string
): Result<Statement[], Error> {
  try {
    // The type declarations are prepared first: every struct and type
    // alias declaration is collected, every type name the program writes
    // is checked to resolve, and every alias use is resolved to its
    // target — all before a single statement is checked.
    const prepared = prepareTypes(statements);
    if (!prepared.isOk) return checkError(prepared.error, source, stage);
    const resolved = resolveTypeAliases(statements, prepared.value.aliases);
    if (!resolved.isOk) return checkError(resolved.error, source, stage);
    const structs = prepared.value.structs;
    // A program that is a single block takes its value from the block.
    let program = statements;
    if (isProgram) {
      const sole = program[0];
      if (program.length === 1 && sole !== undefined && sole.kind === "block") {
        program = sole.statements;
      }
    }
    const scopes: Map<string, Binding>[] = [globalScope(moduleTable)];
    const checked = checkStatements(program, scopes, isProgram, structs);
    if (!checked.isOk) return checkError(checked.error, source, stage);
    return ok(program);
  } catch (e) {
    // Nothing in this module throws; an exception here is an internal bug.
    return err({
      kind: "compile",
      message: `The Tuff program failed to check: ${String(e)}`,
      context: `${stage}: ${source}`,
      purpose:
        "The Tuff program passed parsing but broke an internal invariant",
      fix: "Report this as a bug in the Tuff compiler",
    });
  }
}

function checkError(
  error: CheckError,
  source: string,
  stage: string
): Result<never, Error> {
  return err({
    kind: "compile",
    message: error.message,
    context: `${stage}: ${source}`,
    purpose: error.purpose,
    fix: error.fix,
  });
}

function checkStatements(
  statements: Statement[],
  scopes: Map<string, Binding>[],
  isProgram: boolean,
  structs: StructTable
): CheckResult<ValueType> {
  if (isProgram && statements.length > 0) {
    const last = statements[statements.length - 1];
    if (last === undefined || last.kind !== "expr") {
      return fail(
        "The Tuff program must end in an expression",
        "A program's value is its exit code, and it comes from the program's final expression; this program ends in something else",
        "End the program with the expression whose value should be the result"
      );
    }
  }
  // Hoisting: register every function declaration in this statement list
  // into the current scope before the list is checked, so a function can
  // be called before its declaration and functions can call each other in
  // any order.
  const registered = registerFunctions(statements, scopes);
  if (!registered.isOk) return registered;
  let programValueType: ValueType = undefined;
  for (let index = 0; index < statements.length; index++) {
    const statement = statements[index];
    if (statement === undefined) continue;
    const valueType = checkStatement(statement, scopes, structs);
    if (!valueType.isOk) return valueType;
    if (isProgram && index === statements.length - 1) {
      programValueType = valueType.value;
    }
  }
  // A program's value is its exit code, and a reference is never one.
  if (isProgram && programValueType !== undefined) {
    return fail(
      "The Tuff program's value is a reference",
      "A program's value is its exit code, and a reference is never a valid exit code; this program ends in a reference",
      "End the program with a value expression, or dereference the reference"
    );
  }
  return { isOk: true, value: programValueType };
}

// Returns the type of the value the statement contributes. `let` and block
// statements discard their value, so they contribute none.
function checkStatement(
  statement: Statement,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<ValueType> {
  if (statement.kind === "struct") {
    // A struct declaration contributes no value; its name is already
    // registered (hoisting), so there is nothing here to check.
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "typeAlias") {
    // A type alias declaration contributes no value; every use of its
    // name was resolved to the target type before checking began.
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "namespace") {
    // A namespace declaration contributes no value: its struct and alias
    // declarations are already registered (hoisting), and its fn
    // declarations are checked here like any other — in the scope the
    // namespace stands in, under their qualified names — while a nested
    // namespace continues the walk.
    for (const declaration of statement.declarations) {
      const checked = checkStatement(declaration, scopes, structs);
      if (!checked.isOk) return checked;
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "let") {
    // The initializer is optional: a declaration written without one
    // states its type — the parser rejects the unannotated form — and
    // starts uninitialized: the binding holds no value until its first
    // assignment initializes it, and the read gate rejects every read
    // standing before that.
    const depth = scopes.length - 1;
    let initValue: ValueType | undefined;
    if (statement.init !== undefined) {
      const init = expressionChecker.checkExpression(statement.init, scopes, structs);
      if (!init.isOk) return init;
      initValue = init.value;
      // A reference to a variable declared at a deeper scope dies with that
      // scope, so it cannot be bound outside it.
      if (initValue !== undefined && depth < initValue.depth) {
        return fail(
          "A reference to a block-local variable escapes its block",
          "A variable declared inside a block does not exist after the block ends, so a reference to it must not outlive the block; here it is bound outside the block that declares it",
          "Declare the referenced variable outside the block, or keep the reference inside the block"
        );
      }
    }
    const scope = scopes[scopes.length - 1];
    if (scope !== undefined) {
      if (scope.has(statement.name)) {
        return fail(
          `The Tuff program declares '${statement.name}' twice in the same scope`,
          "A name declared with let cannot be declared again in the same scope; the second declaration would collide with the first",
          "Use a different name, or declare the second binding in a nested block"
        );
      }
      // The annotation is a declaration the checker verifies: a mismatch
      // is a compile error, and the binding's tag and array kind follow
      // the annotation when it decides them. A declaration without an
      // initializer has no value to verify yet — the first assignment's
      // annotation check carries the rule.
      if (statement.type !== undefined && statement.init !== undefined) {
        const annotation = checkAnnotation(
          statement.name,
          statement.type,
          statement.init,
          initValue,
          scopes
        );
        if (!annotation.isOk) return annotation;
      }
      const specific = annotationPinnedTag(statement.type);
      // A function value carries its declaration: `let f = add;` binds f
      // to add's signature, so a call through f is checked like a call
      // to add. A declaration without an initializer binds no declaration.
      const initDecl =
        statement.init !== undefined && statement.init.kind === "identifier"
          ? lookup(statement.init.name, scopes)?.functionDecl
          : undefined;
      scope.set(statement.name, {
        depth,
        type: initValue,
        mutable: statement.mutable,
        // An array annotation decides the binding's array kind from its
        // element type; otherwise the initializer's kind decides — and a
        // declaration without an initializer takes what the annotation
        // decides alone.
        arrayKind:
          arrayElementKind(statement.type) ??
          (statement.init !== undefined
            ? arrayKindOf(statement.init)
            : undefined),
        // A string initializer — a literal, or a name bound to one —
        // records string-ness, so a member of the value is checked
        // against the one member a string has. A declaration without an
        // initializer holds no value, so no string-ness records.
        isString:
          statement.init !== undefined &&
          isStringExpression(statement.init, scopes),
        // A specific integer annotation — or a suffixed numeric literal
        // type — pins the tag; every other annotation collapses the
        // initializer's like an unannotated let:
        // Int is the supertype and never makes the binding an Int itself,
        // so a specific initializer keeps its tag and a generic one
        // collapses to I32. A declaration without an initializer carries
        // the pinned tag alone, if its annotation pins one; the first
        // assignment's update re-derives the rest.
        tag:
          specific ??
          (statement.init !== undefined
            ? collapseTag(
                tagOf(
                  statement.init,
                  (n) => lookup(n, scopes)?.tag,
                  callableLookup(scopes)
                )
              )
            : undefined),
        annotation: statement.type,
        functionDecl: initDecl,
        objectDecl: undefined,
        structName: structNameOf(statement.type, statement.init, scopes, structs),
        // A generic struct literal's instantiation rides the binding:
        // its member reads substitute the field types through it, and a
        // move or an assignment carries it like the struct name. A
        // declaration without an initializer carries none.
        structTypeArgs:
          statement.init !== undefined
            ? structTypeArgsOf(statement.init, scopes)
            : undefined,
        movedInto: undefined,
        // An initializer's declaration starts initialized; one written
        // without an initializer starts uninitialized until its first
        // assignment.
        initialized: statement.init !== undefined,
      });
      // An initializer that names a binding holding a movable value — an
      // array or a struct — transfers it: the source moves into the new
      // name, and the new name carries the moved value's kind metadata,
      // so the next hop sees a movable source too. A live borrow of the
      // source blocks the move. A declaration without an initializer
      // moves nothing.
      if (statement.init !== undefined) {
        const moved = markMove(statement.init, statement.name, scopes);
        if (!moved.isOk) return moved;
        if (moved.value !== undefined) {
          const created = scope.get(statement.name);
          if (created !== undefined) {
            if (created.arrayKind === undefined) {
              created.arrayKind = moved.value.arrayKind;
            }
            if (created.structName === undefined) {
              created.structName = moved.value.structName;
            }
          }
        }
      }
    }
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "block") {
    // A block statement's value is discarded, so its statements need no
    // final expression; it still scopes its declarations.
    scopes.push(new Map());
    const inner = checkStatements(statement.statements, scopes, false, structs);
    scopes.pop();
    if (!inner.isOk) return inner;
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "while") {
    // A while loop contributes no value. The condition and body are
    // checked before the condition's kind rule, mirroring the if
    // expression's walk-first-then-check order; the body runs in its own
    // scope, like a block statement's.
    const condition = expressionChecker.checkExpression(statement.condition, scopes, structs);
    if (!condition.isOk) return condition;
    scopes.push(new Map());
    const body = checkStatement(statement.body, scopes, structs);
    scopes.pop();
    if (!body.isOk) return body;
    const conditionChecked = checkIfCondition(statement.condition, "while");
    if (!conditionChecked.isOk) return conditionChecked;
    return { isOk: true, value: undefined };
  }
  if (statement.kind === "fn") {
    // A function declaration contributes no value; the signature is
    // already registered (hoisting), so here only the body is checked.
    return checkFunction(statement, scopes, structs);
  }
  if (statement.kind === "object") {
    // An object declaration contributes no value. Its name registers
    // where the object stands — a binding like a let's, order-sensitive,
    // not hoisted like a fn's — carrying the declaration, and the body's
    // declarations are checked in the object's own scope, so a member
    // closure-reads the body's declarations like an out fn member
    // closure-reads a fn body's lets. The name registers before the body
    // is checked, so a member reaches the object's record.
    const scope = scopes[scopes.length - 1];
    if (scope !== undefined) {
      if (scope.has(statement.name)) {
        return fail(
          `The Tuff program declares '${statement.name}' twice in the same scope`,
          "A name declared with let, fn, or object cannot be declared again in the same scope; the second declaration would collide with the first",
          "Use a different name, or declare the second binding in a nested block"
        );
      }
      scope.set(statement.name, {
        depth: scopes.length - 1,
        type: undefined,
        mutable: false,
        arrayKind: undefined,
        isString: false,
        tag: undefined,
        annotation: undefined,
        functionDecl: undefined,
        objectDecl: statement,
        structName: undefined,
        movedInto: undefined,
        initialized: true,
      });
    }
    scopes.push(new Map());
    const inner = checkStatements(
      statement.declarations,
      scopes,
      false,
      structs
    );
    scopes.pop();
    if (!inner.isOk) return inner;
    return { isOk: true, value: undefined };
  }
  return expressionChecker.checkExpression(statement.expression, scopes, structs);
}

// The struct a let binding's value is: the annotation's struct when the
// binding is annotated with one, otherwise the struct the initializer
// resolves to — a literal, variable, call, dereference, branch, index, or
// field read. Anything else is not a struct. A declaration written
// without an initializer has no initializer to resolve: it carries the
// annotation's struct, if it declares one, and no struct otherwise.
function structNameOf(
  annotation: BaseType | FnType | undefined,
  init: Expression | undefined,
  scopes: Map<string, Binding>[],
  structs: StructTable
): string | undefined {
  if (
    annotation !== undefined &&
    typeof annotation !== "string" &&
    annotation.kind === "structType"
  ) {
    return annotation.name;
  }
  return init !== undefined ? structOf(init, scopes, structs) : undefined;
}

// A function declaration: the signature is already registered (hoisting);
// here the body is checked in a scope of its parameters, and the body's
// value is checked against the return type. A function declared beyond
// the program's top level first gets its scope-chain view stamped — the
// declarations visible at its declaration point, host bindings excluded —
// and a top-level function keeps the program's view, which lists the
// same names.
function checkFunction(
  statement: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable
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
  const bodyType = expressionChecker.checkExpression(statement.body, scopes, structs);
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

// Hoisting: register every function declaration in a statement list into
// the current scope before the list is checked, so a function can be
// called before its declaration and functions can call each other in any
// order. A namespace declaration's functions hoist with it, under their
// qualified names: a namespaced fn is registered like a top-level fn, and
// only its qualified path resolves it.
function registerFunctions(
  statements: Statement[],
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  for (const statement of statements) {
    if (statement.kind === "fn") {
      const registered = registerFunction(statement, scopes);
      if (!registered.isOk) return registered;
    } else if (statement.kind === "namespace") {
      const registered = registerNamespaceFunctions(
        statement.declarations,
        scopes
      );
      if (!registered.isOk) return registered;
    }
  }
  return { isOk: true, value: undefined };
}

// The fn declarations a namespace body holds, hoisted like the list the
// namespace stands in: nested namespaces continue the hoist, and a
// struct or alias declaration registers nothing.
function registerNamespaceFunctions(
  declarations: Statement[],
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  for (const declaration of declarations) {
    if (declaration.kind === "fn") {
      const registered = registerFunction(declaration, scopes);
      if (!registered.isOk) return registered;
    } else if (declaration.kind === "namespace") {
      const registered = registerNamespaceFunctions(
        declaration.declarations,
        scopes
      );
      if (!registered.isOk) return registered;
    }
  }
  return { isOk: true, value: undefined };
}

function registerFunction(
  decl: FunctionDeclaration,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const scope = scopes[scopes.length - 1];
  if (scope === undefined) return { isOk: true, value: undefined };
  if (scope.has(decl.name)) {
    return fail(
      `The Tuff program declares '${decl.name}' twice in the same scope`,
      "A name declared with fn or let cannot be declared again in the same scope; the second declaration would collide with the first",
      "Use a different name, or declare the second function in a nested block"
    );
  }
  scope.set(decl.name, {
    depth: scopes.length - 1,
    type: undefined,
    mutable: false,
    arrayKind: undefined,
    isString: false,
    tag: undefined,
    annotation: undefined,
    functionDecl: decl,
    objectDecl: undefined,
    structName: undefined,
    movedInto: undefined,
    initialized: true,
  });
  return { isOk: true, value: undefined };
}