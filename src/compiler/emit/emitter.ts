import type { FunctionDeclaration, Statement } from "../ast.ts";
import {
  annotationPinnedTag,
  collapseTag,
  isRefAnnotation,
  tagOf,
} from "../kinds.ts";
import { emittedName } from "../namespace.ts";
import type { FnDecls, TagEnv } from "./emission-env.ts";
import {
  fnFrames,
  fnLookup,
  objectGetters,
  tagLookup,
} from "./emission-env.ts";
import { mapAnnotation, setDeclaredStructs } from "./emitted-types.ts";
import { createExpressionEmission } from "./expression-emission.ts";
import { TIERS } from "./precedence.ts";
import type { ViewRefs } from "./view-scan.ts";
import { outBindingNames, scanViewReferences } from "./view-scan.ts";

// The generic parameter list a fn declaration's signature carries,
// empty when it declares none: the parameter annotations name the type
// parameters, so TypeScript must see them declared on the signature.
function typeParameterList(decl: FunctionDeclaration): string {
  return decl.typeParams.length > 0
    ? `<${decl.typeParams.join(", ")}>`
    : "";
}

// The parameter list with its TypeScript annotations: each parameter
// carries the mapped form of its Tuff annotation, resolved against the
// declaration's own type parameters.
function parameterList(decl: FunctionDeclaration): string {
  return decl.params
    .map(
      (param) =>
        `${param.name}: ${mapAnnotation(param.type, decl.typeParams)}`
    )
    .join(", ");
}

// The nested function declarations whose own views a surviving bare this
// read reaches, set by emitProgram before the statements emit and read by
// scopeViewDecl at each declaration. Emission is a single synchronous
// pass, so the set is written and read between programs without overlap.
let viewConsumers = new Set<FunctionDeclaration>();

/**
 * Emits the JavaScript function body for a checked Tuff program: the
 * type interfaces the generated annotations name — one per struct
 * declaration, plus the shared box interface when a reference annotation
 * appears — the view scaffolding the program's own reads consume, a bare
 * `this` reading the scope view and `global.this` the program view
 * through $global — then the statements. A view scaffolding piece no read
 * reaches is not emitted: the generated code is held to the project's
 * lint rules like the project's own source. The body returns the
 * program's value; references are boxed as `{ value }` objects and
 * dereferenced by reading `.value`.
 * @param statements - the checked statements
 * @returns the function body source
 */
export function emitProgram(statements: Statement[]): string {
  if (statements.length === 0) return "return 0";
  const refs = scanViewReferences(statements);
  viewConsumers = refs.consumedFns;
  objectGetters.clear();
  setDeclaredStructs(refs.structs);
  const scaffolding = emitScaffolding(statements, refs);
  const prefix = scaffolding.length > 0 ? `${scaffolding.join("\n")}\n` : "";
  return `${prefix}${emitStatements(statements, true, new Map(), new Map())}`;
}

// The scaffolding the scan decides, mirrored by the program's emission
// and by each module's record emission for its own body. The interfaces
// the generated annotations name: one per struct declaration — the
// brand member its literals carry, the fields mapped through the
// declaration's own type parameters — and, when a fn parameter or a
// struct field carries a reference annotation, the box interface that
// annotation maps to. An interface no annotation consumes draws the
// unused-vars rule, which the lint gate exempts; at runtime every
// interface erases. The scope view: a live getter per top-level let and
// fn declaration, closing over the emitted body's bindings — the getters
// are lazy, so the const may precede the declarations it reads; reading
// one before its binding initializes is the engine's TDZ error. The view
// has no setters, so a write through it never reaches a binding — it
// reads only. $this cannot collide with a Tuff name: Tuff identifiers
// carry no $. global.this reads the view through this reference: a
// function nested beyond the top level shadows $this with its own view,
// and $global is the name that shadowing cannot reach — its initializer
// reads $this, so $global's presence carries $this.
function emitScaffolding(statements: Statement[], refs: ViewRefs): string[] {
  const typeInterfaces: string[] = refs.structs.map((decl) => {
    const generics =
      decl.typeParams.length > 0 ? `<${decl.typeParams.join(", ")}>` : "";
    const members = [
      "$struct: string",
      ...decl.fields.map(
        (field) =>
          `${field.name}: ${mapAnnotation(field.type, decl.typeParams)}`
      ),
    ];
    return `interface ${emittedName(decl.name)}${generics} { ${members.join(", ")} }`;
  });
  if (refs.needsRef) {
    typeInterfaces.push("interface $TuffRef<T> { value: T }");
  }
  const scaffolding: string[] = [...typeInterfaces];
  if (refs.needsThis || refs.needsGlobal) {
    const members: string[] = [];
    for (const statement of statements) {
      if (statement.kind === "let" || statement.kind === "fn") {
        members.push(`get ${statement.name}() { return ${statement.name} }`);
      }
    }
    scaffolding.push(`const $this = { ${members.join(", ")} };`);
    if (refs.needsGlobal) scaffolding.push("const $global = $this;");
  }
  return scaffolding;
}

/**
 * Emits one module's record construction: the module's body inside an
 * IIFE — the scan's scaffolding and interfaces for the module's own
 * reads, the statements emitted with their final value discarded as an
 * out fn body discards it — returning one lazy getter per out
 * declaration, the record shape an out fn body emits. The IIFE's const
 * carries the module's emitted name, so a qualified path reads the
 * record its module built, and the module's privacy falls out of the
 * record's shape: only the out declarations stand in it.
 * @param moduleName - the module's qualified path
 * @param statements - the checked module body
 * @returns the module's record-construction source
 */
export function emitModule(
  moduleName: string,
  statements: Statement[]
): string {
  const refs = scanViewReferences(statements);
  viewConsumers = refs.consumedFns;
  objectGetters.clear();
  setDeclaredStructs(refs.structs);
  const scaffolding = emitScaffolding(statements, refs);
  const prefix = scaffolding.length > 0 ? `${scaffolding.join("\n")}\n` : "";
  const outNames = outDeclarationNames(statements);
  const record =
    outNames.length > 0
      ? `return { ${outNames
          .map((name) => `get ${name}() { return ${name} }`)
          .join(", ")} };`
      : "return {};";
  const body = emitStatements(statements, false, new Map(), new Map());
  return `const ${emittedName(moduleName)} = (function () {\n${prefix}${body}\n${record}\n})();`;
}

function emitStatements(
  statements: Statement[],
  lastReturns: boolean,
  env: TagEnv,
  fns: FnDecls
): string {
  // The hoisting mirror: every function in this statement list is
  // collected before the statements are emitted, so a call site sees the
  // callee's return tag even when it comes before the declaration. A
  // namespace's fns join the map under their qualified names — the paths
  // a call to one carries.
  const local: FnDecls = new Map(fns);
  for (const statement of statements) {
    if (statement.kind === "fn") {
      local.set(statement.name, statement);
    } else if (statement.kind === "namespace") {
      collectNamespaceFns(statement.declarations, local);
    }
  }
  const parts: string[] = [];
  statements.forEach((statement, index) => {
    const isFinal = lastReturns && index === statements.length - 1;
    parts.push(emitStatement(statement, isFinal, env, local));
  });
  return parts.join("\n");
}

// The fn declarations a namespace body holds, joined to the emission's
// function map under their qualified names: a nested namespace continues
// the collect, and a struct or alias declaration contributes nothing.
function collectNamespaceFns(declarations: Statement[], local: FnDecls): void {
  for (const declaration of declarations) {
    if (declaration.kind === "fn") {
      local.set(declaration.name, declaration);
    } else if (declaration.kind === "namespace") {
      collectNamespaceFns(declaration.declarations, local);
    }
  }
}

function emitStatement(
  statement: Statement,
  isFinal: boolean,
  env: TagEnv,
  fns: FnDecls
): string {
  if (statement.kind === "let") {
    // A specific integer annotation — or a suffixed numeric literal
    // type — pins the binding's tag to the annotation; every other
    // annotation leaves the normal rule: the tag collapses the
    // initializer's — the generic Int becomes I32, and a borrow leaves
    // the binding untagged. A borrow of a variable also records what it
    // borrows, so a later reference check can decide its pointee's tag
    // at compile time. A declaration written without an initializer has
    // no initializer's tag to collapse: it carries the pinned tag alone,
    // if its annotation pins one, and the assignment that initializes it
    // updates the record like any reassignment.
    const pinned = annotationPinnedTag(statement.type);
    const tag =
      pinned ??
      (statement.init !== undefined
        ? collapseTag(tagOf(statement.init, tagLookup(env), fnLookup(fns)))
        : undefined);
    const borrowedFrom =
      statement.init !== undefined &&
      statement.init.kind === "borrow" &&
      statement.init.operand.kind === "identifier"
        ? statement.init.operand.name
        : undefined;
    env.set(statement.name, {
      tag: tag,
      borrowedFrom: borrowedFrom,
      pinnedTag: pinned,
      // A borrow initializer produces a box directly; a reference-type
      // annotation does too, even when the initializer is a name bound
      // to a reference; and a name bound to a reference carries its
      // reference-ness into a binding it is copied into, mirroring the
      // function-value tracking below. A declaration written without an
      // initializer carries only what its annotation decides.
      isRef:
        isRefAnnotation(statement.type) ||
        statement.init !== undefined &&
          (statement.init.kind === "borrow" ||
            statement.init.kind === "identifier" &&
              env.get(statement.init.name)?.isRef === true),
    });
    // A let bound to a function value inherits the function's return
    // type, so a call through the new name resolves to the tag a direct
    // call would; any other value — and a declaration written without
    // an initializer, which binds no value — leaves the name without
    // callable tracking, shadowing a function of the same name if one
    // existed.
    if (
      statement.init !== undefined &&
      statement.init.kind === "identifier" &&
      fns.has(statement.init.name)
    ) {
      fns.set(statement.name, {
        returnType: fns.get(statement.init.name)?.returnType,
      });
    } else {
      fns.delete(statement.name);
    }
    // A declaration written without an initializer emits as an
    // uninitialized let: `let x = undefined;` with the prefer-const
    // disable covering the line. A declaration the program assigns to
    // sees no unused disable — the assignment reassigns the name — and
    // one never assigned keeps the disable carrying the never-reassigned
    // let past prefer-const; every read before that assignment is a
    // compile error anyway.
    if (statement.init === undefined) {
      return `// eslint-disable-next-line prefer-const\nlet ${statement.name} = undefined;`;
    }
    // A non-mut binding is never reassigned — the checker rejects every
    // assignment to it — so it emits as const. A mut binding emits as
    // let: the checker cannot promise it is reassigned, and a let the
    // program never reassigns would fail prefer-const, so the disable
    // covers the line — the line only, never the body.
    const declaration = statement.mutable ? "let" : "const";
    const pragma = statement.mutable
      ? "// eslint-disable-next-line prefer-const\n"
      : "";
    return `${pragma}${declaration} ${statement.name} = ${emitExpression(
      statement.init,
      env,
      fns,
      TIERS.assignment
    )};`;
  }
  if (statement.kind === "struct") {
    // A struct declaration emits nothing: the struct exists only at
    // compile time, and its values are plain JavaScript objects.
    return "";
  }
  if (statement.kind === "typeAlias") {
    // A type alias emits nothing: every use of its name was resolved to
    // the target type before emission.
    return "";
  }
  if (statement.kind === "block") {
    // A block statement's value is discarded; its bindings stay inside.
    const inner: TagEnv = new Map(env);
    return `{ ${emitStatements(statement.statements, false, inner, fns)} }`;
  }
  if (statement.kind === "while") {
    // The body is wrapped in braces so every body statement — including a
    // bare let — is a valid JS loop body; the loop contributes no value.
    // The body gets a copy of the environment so its bindings stay inside.
    return `while (${emitExpression(
      statement.condition,
      env,
      fns,
      TIERS.sequence
    )}) { ${emitStatement(
      statement.body,
      false,
      new Map(env),
      fns
    )} }`;
  }
  if (statement.kind === "fn") {
    // A function declaration emits a JavaScript function declaration;
    // JavaScript hoists it, so the function is available at every call
    // site. The body is emitted in an environment that starts from the
    // enclosing environment (so captured variables keep their tags) and
    // then overlays the parameters.
    const inner: TagEnv = new Map(env);
    const bodyFns: FnDecls = new Map(fns);
    for (const param of statement.params) {
      const pinned = annotationPinnedTag(param.type);
      inner.set(param.name, {
        tag: pinned,
        borrowedFrom: undefined,
        pinnedTag: pinned,
        // A reference-type annotation binds the parameter to a box, so
        // an index through the parameter auto-derefs it.
        isRef: isRefAnnotation(param.type),
      });
      // A parameter annotated with a function type is callable in the
      // body, and its annotation's return type tags the body's calls.
      if (typeof param.type !== "string" && param.type.kind === "fnType") {
        bodyFns.set(param.name, { returnType: param.type.returnType });
      }
    }
    // The emission frame: an out fn member's record is the fn whose
    // body it was declared in — the enclosing frame's declaration.
    const enclosing = fnFrames[fnFrames.length - 1];
    fnFrames.push({
      decl: statement,
      memberRecord: statement.out ? enclosing?.decl : undefined,
    });
    try {
      const outFunction = emitOutRecordFunction(statement, inner, bodyFns);
      if (outFunction !== undefined) return outFunction;
      // The body stands in a return slot, which takes any expression
      // bare — a comma sequence included.
      const body = emitExpression(statement.body, inner, bodyFns, TIERS.sequence);
      return `function ${emittedName(statement.name)}${typeParameterList(statement)}(${parameterList(statement)}) { ${scopeViewDecl(statement)}return ${body}; }`;
    } finally {
      fnFrames.pop();
    }
  }
  if (statement.kind === "namespace") {
    // A namespace declaration emits its declarations where it stands:
    // the structs and aliases contribute nothing — their interfaces are
    // hoisted ahead of the body — and the fns emit as the JavaScript
    // function declarations they are, hoisted by the engine to every
    // call site, each under the identifier its qualified name maps to.
    // A nested namespace continues the emission.
    return statement.declarations
      .map((declaration) => emitStatement(declaration, false, env, fns))
      .join("\n");
  }
  if (statement.kind === "object") {
    // An object declaration emits its one-instance machinery: the
    // record cell and the getter function that runs the body once, on
    // the name's first use, and caches the record. The body's
    // declarations emit like a fn body's list — the members are the
    // function declarations they are, closure-reading the body's lets
    // — and the record carries one lazy getter per out binding, the
    // fn-world record shape. Every use of the name emits the getter
    // call: the identifier case routes the name, and the object's
    // record form reads it too.
    const getter = `${emittedName(statement.name)}$get`;
    const record = `${emittedName(statement.name)}$record`;
    objectGetters.set(statement.name, getter);
    const inner: TagEnv = new Map(env);
    const bodyFns: FnDecls = new Map(fns);
    const bodyStatements = emitStatements(
      statement.declarations,
      false,
      inner,
      bodyFns
    );
    const members = outDeclarationNames(statement.declarations)
      .map((name) => `get ${name}() { return ${name} }`)
      .join(", ");
    return `let ${record} = undefined;
function ${getter}() {
  if (${record} === undefined) {
    ${bodyStatements}
    ${record} = { ${members} };
  }
  return ${record};
}`;
  }
  // A bare view statement emits nothing: the read stands in a discarded
  // position, the view has no side effects, and a bare expression
  // statement fails the generated code's lint rules — the emission drops
  // it. A final statement returns its value and the read stands.
  if (
    !isFinal &&
    statement.expression.kind === "identifier" &&
    statement.expression.name === "this"
  ) {
    return "";
  }
  // The final statement returns its value: the return slot takes any
  // expression bare, a sequence included. A discarded statement keeps
  // its sequence bare too, and an object literal's parens stand — the
  // statement-start flag — where a bare brace would read as a block.
  if (isFinal) {
    return `return ${emitExpression(
      statement.expression,
      env,
      fns,
      TIERS.sequence
    )};`;
  }
  let expression = emitExpression(
    statement.expression,
    env,
    fns,
    TIERS.sequence,
    true
  );
  // The statement-start flag guards the top-level object literals, but
  // a nested leftmost position — a member read, an index, or a binary
  // operand over a struct literal or a box — can still leave the
  // finished statement opening with a bare brace, which parses as a
  // block. The wrap is a paren the position requires, so the rule
  // spares it, and the check is depth-blind.
  if (expression.startsWith("{")) {
    expression = `(${expression})`;
  }
  // A discarded expression statement must satisfy the generated code's
  // no-unused-expressions: the rule allows a call or an assignment, and
  // rejects any other shape — a literal, a member read, an if's ternary.
  // The rejection lands on the statement's own line, so a targeted
  // disable on the line before covers it wherever the statement emits —
  // inside a one-line block the pragma trails the opening brace, and
  // the disable still covers the next line.
  if (
    statement.expression.kind !== "call" &&
    statement.expression.kind !== "assign"
  ) {
    return `// eslint-disable-next-line @typescript-eslint/no-unused-expressions\n${expression};`;
  }
  return `${expression};`;
}

// The scope view a function's body sees: one live getter per name in the
// declaration's viewNames, the same shape the program's view uses. A
// nested function's const shadows the program's $this inside its body,
// so bare `this` — emitted everywhere as $this — reads the function's
// own view; a top-level function carries no list and shadows nothing.
// The getters are lazy, so the const may precede the declarations it
// reads, and the exposure is-check asks existence without firing any.
// The scan attributes each surviving bare this read to the innermost
// function view that declares one: a function whose view no read reaches
// emits no declaration — a dead view is a lint defect in the generated
// code, and the generated code is held to the project's rules.
function scopeViewDecl(statement: FunctionDeclaration): string {
  if (statement.viewNames === undefined) return "";
  if (!viewConsumers.has(statement)) return "";
  const members = statement.viewNames
    .map((name) => `get ${name}() { return ${name} }`)
    .join(", ");
  return `const $this = { ${members} };\n`;
}

// A function body that declares out bindings at its top level emits the
// record of them: the block's statements emit inline in the function
// body — the final expression evaluates and discards its value like any
// other statement — and the return is one lazy getter per out binding,
// the shape the scope view uses, so the record reads the bindings live.
// An out binding is an `out let` or an `out fn`: an out function's
// getter returns its hoisted function declaration, so the record member
// is callable. A reserved-word out name is a valid property name; the
// engine's own `arguments`/`eval` bindings are the view's pre-existing
// corner, unchanged here. Returns undefined when the body declares no
// out bindings, leaving the caller the ordinary emission.
function emitOutRecordFunction(
  statement: FunctionDeclaration,
  inner: TagEnv,
  bodyFns: FnDecls
): string | undefined {
  const body = statement.body;
  if (body.kind !== "blockExpr") return undefined;
  const outNames = outBindingNames(body);
  if (outNames.length === 0) return undefined;
  const bodyStatements = emitStatements(body.statements, false, inner, bodyFns);
  const members = outNames
    .map((name) => `get ${name}() { return ${name} }`)
    .join(", ");
  return `function ${emittedName(statement.name)}${typeParameterList(statement)}(${parameterList(statement)}) { ${scopeViewDecl(statement)}${bodyStatements}\nreturn { ${members} }; }`;
}

/**
 * The out bindings an object or module body declares: the names the
 * record exposes — an `out let` or an `out fn` each — in declaration
 * order, the same shape the fn body's list produces. The module set's
 * table keys its export lists on this, so the record emission and the
 * checker's member gate name the same declarations.
 * @param declarations - the body's statement list
 * @returns the out binding names, in declaration order
 */
export function outDeclarationNames(declarations: Statement[]): string[] {
  const names: string[] = [];
  for (const statement of declarations) {
    if (
      (statement.kind === "let" || statement.kind === "fn") &&
      statement.out
    ) {
      names.push(statement.name);
    }
  }
  return names;
}

// The expression emission: the dispatcher and its per-kind cases stand
// in their own module's factory, which takes the statement-list emitter
// injected — a block expression's IIFE reaches the statement emission
// through it, the injection that breaks the expression ↔ statement
// cycle without an import — and wires the dispatcher into the check
// emission the is cases reach.
const emitExpression = createExpressionEmission(emitStatements);
