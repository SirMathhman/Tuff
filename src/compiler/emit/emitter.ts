import type {
  Expression,
  FunctionDeclaration,
  Statement,
} from "../ast.ts";
import {
  annotationPinnedTag,
  collapseTag,
  isRefAnnotation,
  tagOf,
} from "../kinds.ts";
import { emittedName } from "../namespace.ts";
import { createCheckEmission } from "./check-emission.ts";
import type { FnDecls, TagEnv } from "./emission-env.ts";
import { fnLookup, tagLookup } from "./emission-env.ts";
import { mapAnnotation, setDeclaredStructs } from "./emitted-types.ts";
import {
  binaryTier,
  guardStatementStart,
  TIERS,
  wrapIfLooser,
} from "./precedence.ts";
import type { ViewRefs } from "./view-scan.ts";
import { outBindingNames, scanViewReferences } from "./view-scan.ts";

// Whether an expression's value is a reference box: a name the
// environment records as a reference, or a borrow expression, which
// always produces one. An index through such a value auto-derefs.
function isReferenceObject(expression: Expression, env: TagEnv): boolean {
  if (expression.kind === "borrow") return true;
  if (expression.kind === "identifier") {
    return env.get(expression.name)?.isRef === true;
  }
  return false;
}

// The pointee text of a reference operand under an equality that reads
// through: a borrow's pointee is the expression it borrows, emitted
// bare — the box the emission would build reads no more than its
// operand — and a reference-recorded name's pointee is the box's value
// member, read at the postfix tier a member sits at.
function pointeeText(
  expression: Expression,
  env: TagEnv,
  fns: FnDecls,
  minTier: number
): string {
  if (expression.kind === "borrow") {
    return emitExpression(expression.operand, env, fns, minTier);
  }
  return `${emitExpression(expression, env, fns, TIERS.postfix)}.value`;
}

// The function emission frames: one per fn declaration being emitted,
// innermost last, so a reference inside a function body knows the fn it
// stands in. A frame records the declaration and — for an out fn member
// — the declaration of the record fn whose body it was declared in: the
// record the member belongs to, the fn X.this reads inside it. Emission
// is a single synchronous pass with balanced pushes, so the stack is
// empty between programs.
interface FnFrame {
  decl: FunctionDeclaration;
  memberRecord: FunctionDeclaration | undefined;
}
const fnFrames: FnFrame[] = [];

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

// The object declarations an emission has passed, mapped from the
// object's name to the getter function its record machinery emits. The
// identifier and record-form emissions route an object's name through
// the getter call — the one cached instance. The map is filled where
// the object declaration emits, and the checker's registration order —
// the name registers where the object stands — keeps every use after
// its declaration, so the map holds the name by the time any use
// emits. Emission is a single synchronous pass, so the map is written
// and read between programs without overlap.
let objectGetters = new Map<string, string>();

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
  objectGetters = new Map();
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
  objectGetters = new Map();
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

function emitExpression(
  expression: Expression,
  env: TagEnv,
  fns: FnDecls,
  minTier: number,
  statementStart = false
): string {
  switch (expression.kind) {
    case "number":
    case "boolean":
      return expression.text;
    case "character":
      return String(expression.char.codePointAt(0));
    case "string":
      // The lexer already unescaped the text; JSON.stringify escapes it
      // for the emitted JavaScript — quotes, backslashes, and control
      // characters all come out valid.
      return JSON.stringify(expression.text);
    case "identifier": {
      // The bare this reads the scope view the emission built; the
      // parser's desugars mean the only name-"this" identifiers reaching
      // emission are the bare form and global.this — the flag sends the
      // explicit form to $global, the program view reference no
      // function-local view shadows. A qualified name — a namespaced
      // fn's path — emits as the identifier the path maps to, the name
      // its declaration emits under. An object's name emits its getter
      // call: the record is the one cached instance the getter builds
      // on first use.
      if (expression.name === "this") {
        return expression.global ? "$global" : "$this";
      }
      // A binding the environment carries shadows the name: the
      // emission routes object names by name and the checker resolves
      // innermost-first, and every scope-introducing construct copies
      // the environment while an object's name is never set in it — so
      // the environment's keys mirror the checker's innermost
      // resolution, and a shadowed object name emits as its binding.
      if (env.has(expression.name)) return emittedName(expression.name);
      const objectGetter = objectGetters.get(expression.name);
      if (objectGetter !== undefined) return `${objectGetter}()`;
      return emittedName(expression.name);
    }
    case "namedView": {
      // X.this inside an out fn member of X reads X's record: the
      // record the member belongs to — the same lazy getters the
      // record fn returns, inlined where the member stands, so the
      // out bindings are read live through the closure. Everywhere
      // else X.this reads the named function's view: a top-level
      // function carries no list, and the undefined list reads the
      // program's view through $global — the name no function-local
      // shadow reaches. A nested function's stamped list emits the
      // same lazy-getter object its own view uses, resolved where
      // the reference stands. The getter object's parens stand only
      // at a statement start, where a bare brace reads as a block.
      // An object's record: the getter call — the one cached instance,
      // wherever the form stands, inside a member or outside it.
      if (
        expression.viewOf !== undefined &&
        expression.viewOf.kind === "object"
      ) {
        return `${objectGetters.get(expression.viewOf.name)}()`;
      }
      const memberRecord = fnFrames[fnFrames.length - 1]?.memberRecord;
      if (
        expression.viewOf !== undefined &&
        expression.viewOf === memberRecord
      ) {
        return guardStatementStart(
          `{ ${outBindingNames(expression.viewOf.body)
            .map((name) => `get ${name}() { return ${name} }`)
            .join(", ")} }`,
          statementStart
        );
      }
      const names = expression.viewOf?.viewNames;
      if (names === undefined) return "$global";
      return guardStatementStart(
        `{ ${names
          .map((name) => `get ${name}() { return ${name} }`)
          .join(", ")} }`,
        statementStart
      );
    }
    case "borrow": {
      const operand = emitExpression(
        expression.operand,
        env,
        fns,
        TIERS.assignment
      );
      // A mutable reference aliases its variable: reads and writes
      // through it reach the variable itself. The getter's return and
      // the setter's target take the operand bare — the rule flags
      // parens around them in every position.
      const object = expression.mutable
        ? `{ get value() { return ${operand} }, set value(next) { ${operand} = next } }`
        : `{ value: ${operand} }`;
      return guardStatementStart(object, statementStart);
    }
    case "deref":
      return `${emitExpression(
        expression.operand,
        env,
        fns,
        TIERS.postfix
      )}.value`;
    case "unary":
      return wrapIfLooser(
        `${expression.op}${emitExpression(
          expression.operand,
          env,
          fns,
          TIERS.unary
        )}`,
        TIERS.unary,
        minTier
      );
    case "binary": {
      // The left operand wraps only below the operator's tier; the
      // right one one tier tighter — a same-tier right operand needs
      // the parens for associativity, and the rule never flags them.
      const tier = binaryTier(expression.op);
      // An equality whose operands are both references reads their
      // pointees: a reference's value is its box, and two boxes are
      // never the same object, so a box comparison would answer false
      // for every borrow pair — one record compared with itself
      // included. The pointee comparison is the identity the reference
      // asks: one value, one record. A mixed comparison — one side
      // not a reference — keeps the box reading.
      if (
        (expression.op === "==" || expression.op === "!=") &&
        isReferenceObject(expression.left, env) &&
        isReferenceObject(expression.right, env)
      ) {
        const leftPointee = pointeeText(expression.left, env, fns, tier);
        const rightPointee = pointeeText(expression.right, env, fns, tier + 1);
        return wrapIfLooser(
          `${leftPointee} ${expression.op} ${rightPointee}`,
          tier,
          minTier
        );
      }
      const left = emitExpression(expression.left, env, fns, tier);
      const right = emitExpression(expression.right, env, fns, tier + 1);
      return wrapIfLooser(`${left} ${expression.op} ${right}`, tier, minTier);
    }
    case "assign": {
      const target = emitExpression(
        expression.target,
        env,
        fns,
        TIERS.postfix
      );
      const value = emitExpression(
        expression.value,
        env,
        fns,
        TIERS.assignment
      );
      // A plain-variable assignment updates the binding's tag to the
      // value's, unless a specific integer annotation pins it; assignment
      // through a reference (*y = v) cannot reach the aliased variable's
      // tag, a disclosed limitation.
      if (expression.target.kind === "identifier") {
        const binding = env.get(expression.target.name);
        if (binding !== undefined && binding.pinnedTag === undefined) {
          binding.tag = collapseTag(
            tagOf(expression.value, tagLookup(env), fnLookup(fns))
          );
        }
        // A function value carried through assignment rebinds the
        // name's callable tracking, mirroring the checker's binding
        // update: the assigned function's callable replaces it, and
        // anything else leaves the name without one.
        if (
          expression.value.kind === "identifier" &&
          fns.has(expression.value.name)
        ) {
          fns.set(expression.target.name, {
            returnType: fns.get(expression.value.name)?.returnType,
          });
        } else {
          fns.delete(expression.target.name);
        }
      }
      return wrapIfLooser(`${target} = ${value}`, TIERS.assignment, minTier);
    }
    case "call":
      return wrapIfLooser(
        `${emitExpression(
          expression.callee,
          env,
          fns,
          TIERS.postfix
        )}(${expression.args
          .map((arg) => emitExpression(arg, env, fns, TIERS.assignment))
          .join(", ")})`,
        TIERS.postfix,
        minTier
      );
    case "member":
      return wrapIfLooser(
        `${emitExpression(
          expression.object,
          env,
          fns,
          TIERS.postfix
        )}.${expression.property}`,
        TIERS.postfix,
        minTier
      );
    case "index": {
      const object = emitExpression(
        expression.object,
        env,
        fns,
        TIERS.postfix
      );
      const index = emitExpression(
        expression.index,
        env,
        fns,
        TIERS.assignment
      );
      // Indexing through a reference reads its pointee: the box is
      // dereferenced so the index reaches the value it points at — an
      // array in the pointer-to-array case.
      const base = isReferenceObject(expression.object, env)
        ? `${object}.value`
        : object;
      return wrapIfLooser(`${base}[${index}]`, TIERS.postfix, minTier);
    }
    case "array":
      return `[${expression.elements
        .map((element) =>
          emitExpression(element, env, fns, TIERS.assignment)
        )
        .join(", ")}]`;
    case "structLiteral":
      // A struct value is a plain JavaScript object carrying a hidden
      // name brand, so `is Name` is exact. The $struct key cannot
      // collide with a Tuff field name: Tuff identifiers cannot contain
      // '$'. The literal's parens stand only at a statement start,
      // where a bare brace reads as a block.
      return guardStatementStart(
        `{ $struct : "${expression.name}", ${expression.fields
          .map(
            (field) =>
              `${field.name} : ${emitExpression(
                field.value,
                env,
                fns,
                TIERS.assignment
              )}`
          )
          .join(", ")} }`,
        statementStart
      );
    case "if": {
      // A pattern is-check's condition takes the desugaring below; a
      // plain condition sits one tier above the conditional — a nested
      // conditional there needs its parens; the branches take the
      // conditional bare, its right-associativity making the nesting
      // parse the same.
      const condition = expression.condition;
      if (condition.kind === "is" && condition.pattern !== undefined) {
        return checkEmission.emitPatternIsIf(
          expression,
          condition,
          condition.pattern,
          env,
          fns
        );
      }
      return wrapIfLooser(
        `${emitExpression(
          condition,
          env,
          fns,
          TIERS.or
        )} ? ${emitExpression(
          expression.then,
          env,
          fns,
          TIERS.conditional
        )} : ${emitExpression(
          expression.alternative,
          env,
          fns,
          TIERS.conditional
        )}`,
        TIERS.conditional,
        minTier
      );
    }
    case "match": {
      // The scrutinee is evaluated once and bound to $match — a name no
      // Tuff identifier can collide with; the first matching case wins.
      // The checker guarantees a matching case exists: a _ case, or
      // patterns covering every value — a boolean scrutinee's true and
      // false, or struct cases covering every member of the scrutinee's
      // annotation. The emitted IIFE wraps itself — the rule spares IIFE
      // parens in every position — each arm's body stands in a return,
      // bare to the sequence tier, and a literal pattern a right
      // operand of ===.
      const arms = expression.cases.map((clause) => {
        if (clause.pattern.kind === "structCase") {
          // A struct case's arm decides by the struct's brand as the
          // is-check's does, and the success path declares each binding
          // from $match's field before the body stands.
          const target = clause.pattern.type;
          if (typeof target === "string" || target.kind !== "structType") {
            // The checker admits a struct case only on a struct target;
            // this arm is unreachable.
            const body = emitExpression(clause.body, env, fns, TIERS.sequence);
            return `if (false) { return ${body}; }`;
          }
          const inner: TagEnv = new Map(env);
          const declarations: string[] = [];
          for (const field of clause.pattern.fields) {
            const pinned = annotationPinnedTag(field.fieldType);
            inner.set(field.binding, {
              tag: pinned,
              borrowedFrom: undefined,
              pinnedTag: pinned,
              isRef: isRefAnnotation(field.fieldType),
            });
            declarations.push(
              `const ${field.binding} = $match.${field.name};`
            );
          }
          const body = emitExpression(clause.body, inner, fns, TIERS.sequence);
          declarations.push(`return ${body};`);
          return `if (typeof $match === "object" && $match !== null && !Array.isArray($match) && $match.$struct === "${target.name}") { ${declarations.join(" ")} }`;
        }
        const body = emitExpression(clause.body, env, fns, TIERS.sequence);
        if (clause.pattern.kind === "wildcard") return `return ${body};`;
        return `if ($match === ${emitExpression(
          clause.pattern,
          env,
          fns,
          TIERS.comparison + 1
        )}) return ${body};`;
      });
      return `(function () { const $match = ${emitExpression(
        expression.scrutinee,
        env,
        fns,
        TIERS.assignment
      )}; ${arms.join(" ")} }())`;
    }
    case "is":
      // The is check's form decides its tier — a comma sequence, a
      // typeof comparison, a call, an IIFE — so emitIsCheck wraps the
      // finished text itself.
      return checkEmission.emitIsCheck(expression, env, fns, minTier);
    case "blockExpr": {
      // A block expression's value is its final expression's value; its
      // bindings stay inside the expression. The IIFE wraps itself —
      // the rule spares IIFE parens in every position.
      const inner: TagEnv = new Map(env);
      return `(function () { ${emitStatements(expression.statements, true, inner, fns)} }())`;
    }
  }
}

// The runtime check emissions the is and pattern-is cases reach through:
// the dispatcher injects itself as the emitter these checks recurse
// through, the injection discipline that keeps the emit family acyclic.
const checkEmission = createCheckEmission(emitExpression);
