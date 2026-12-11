import type { Error, Result } from "../../types.ts";
import type {
  BaseType,
  Expression,
  FnType,
  FunctionDeclaration,
  Statement,
} from "../ast.ts";
import type { CheckError, CheckResult } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { prepareTypes, resolveTypeAliases, structOf } from "../tables/structs.ts";
import { err, ok } from "../../types.ts";
import { arrayElementKind, checkAnnotation } from "../annotations.ts";
import {
  HOST_NAMES,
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
  fail,
  tagOf,
} from "../kinds.ts";
import { createExpressionChecker } from "./check-expressions.ts";
import { checkFunction } from "./check-function.ts";

// The expression checkers, wired to this module's statement checker and
// function registrar: the expression checker reaches them through the
// factory's parameters rather than an import, keeping the import graph a
// DAG (checker → check-expressions, never the reverse).
const expressionChecker = createExpressionChecker(checkStatement, registerFunctions);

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
    return checkFunction(
      statement,
      scopes,
      structs,
      expressionChecker.checkExpression
    );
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