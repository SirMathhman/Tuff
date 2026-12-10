import type {
  ArrayType,
  Expression,
  FunctionDeclaration,
  IsExpression,
  MutRefType,
  SharedRefType,
  Statement,
  Tag,
  TypeName,
} from "./ast.ts";
import type { Callable } from "./kinds.ts";
import {
  collapseTag,
  INTEGER_RANGES,
  isRefAnnotation,
  specificTagOf,
  tagOf,
} from "./kinds.ts";

// The tag environment: each binding contributes its own tag, the variable
// it borrows when its initializer was a borrow of a variable, the tag
// a specific integer annotation pins it to, if any, and whether it holds
// a reference box, so an index through the name auto-derefs. Scope-
// introducing constructs (blocks, block expressions, loop bodies) copy
// the environment, so their bindings stay inside; an assignment mutates
// the shared binding, which is correct — assignment updates the binding
// itself.
interface TaggedBinding {
  tag: Tag | undefined;
  borrowedFrom: string | undefined;
  pinnedTag: Tag | undefined;
  // Whether the binding holds a reference box: set from the initializer's
  // shape (a borrow or a reference copied from another binding) or a
  // reference-type annotation. An assignment does not update it,
  // mirroring borrowedFrom's staleness.
  isRef: boolean;
}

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

type TagEnv = Map<string, TaggedBinding>;

// The function map: the names of the callables in the statement list
// being emitted, mapped to what a call of each resolves to — a function
// declaration, or a function value bound to a name. A statement list's
// callables are visible to every statement in the list — including the
// ones before their declaration — mirroring the checker's hoisting, and
// a nested list sees the enclosing lists' callables too.
type FnDecls = Map<string, Callable>;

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

// The name-to-tag lookup tagOf takes, over the emitter's environment.
function tagLookup(env: TagEnv): (name: string) => Tag | undefined {
  return (name) => env.get(name)?.tag;
}

// The name-to-callable lookup tagOf takes for a call's tag, over the
// emitter's function map.
function fnLookup(
  fns: FnDecls
): (name: string) => Callable | undefined {
  return (name) => fns.get(name);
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
      return (
        isPureValue(expression.left) && isPureValue(expression.right)
      );
    default:
      return false;
  }
}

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
// time decides it; a nested reference type recurses with the deeper path.
// Paths below the outermost binding are pure property chains of a box,
// so nested levels inline their box check without a binding of their own.
function pointeeCheckAt(
  pointee: TypeName | ArrayType | MutRefType | SharedRefType,
  path: string,
  pointeeTag: Tag | undefined
): string {
  if (typeof pointee === "string") {
    if (pointeeTag !== undefined) {
      return tagSatisfies(pointeeTag, pointee) ? "true" : "false";
    }
    return TYPE_CHECKS[pointee](path);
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
    return `(Array.isArray(${path})${lengthClause} && ${path}.every(($element) => ${TYPE_CHECKS[pointee.element]("$element")}))`;
  }
  const comparison = pointee.kind === "mutRefType" ? "===" : "!==";
  return `(typeof ${path} === "object" && ${path} !== null && typeof Object.getOwnPropertyDescriptor(${path}, "value")?.get ${comparison} "function" && ${pointeeCheckAt(
    pointee.pointee,
    `${path}.value`,
    undefined
  )})`;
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
  const inner = pointeeCheckAt(type.pointee, "$is.value", pointeeTag);
  return `(function () { const $is = ${operand}; if (typeof $is !== "object" || $is === null) return false; const $desc = Object.getOwnPropertyDescriptor($is, "value"); return $desc !== undefined && typeof $desc.get ${comparison} "function" && ${inner} }())`;
}

/**
 * Emits the JavaScript function body for a checked Tuff program: the
 * scope view a bare `this` reads, the reference `Global.this` reads,
 * then the statements. The body returns the program's value; references
 * are boxed as `{ value }` objects and dereferenced by reading `.value`.
 * @param statements - the checked statements
 * @returns the function body source
 */
export function emitProgram(statements: Statement[]): string {
  if (statements.length === 0) return "return 0";
  // The scope view: a live getter per top-level let and fn declaration,
  // closing over the emitted body's bindings. The getters are lazy, so
  // the const may precede the declarations it reads; reading one before
  // its binding initializes is the engine's TDZ error. The view has no
  // setters, so a write through it never reaches a binding — it reads
  // only. $this cannot collide with a Tuff name: Tuff identifiers carry
  // no $.
  const members: string[] = [];
  for (const statement of statements) {
    if (statement.kind === "let" || statement.kind === "fn") {
      members.push(`get ${statement.name}() { return ${statement.name} }`);
    }
  }
  const view = `const $this = { ${members.join(", ")} };`;
  // Global.this reads the program's view through this reference: a
  // function nested beyond the top level shadows $this with its own
  // view, and $global is the name that shadowing cannot reach.
  const globalRef = `const $global = $this;`;
  return `${view}\n${globalRef}\n${emitStatements(statements, true, new Map(), new Map())}`;
}

function emitStatements(
  statements: Statement[],
  lastReturns: boolean,
  env: TagEnv,
  fns: FnDecls
): string {
  // The hoisting mirror: every function in this statement list is
  // collected before the statements are emitted, so a call site sees the
  // callee's return tag even when it comes before the declaration.
  const local: FnDecls = new Map(fns);
  for (const statement of statements) {
    if (statement.kind === "fn") local.set(statement.name, statement);
  }
  const parts: string[] = [];
  statements.forEach((statement, index) => {
    const isFinal = lastReturns && index === statements.length - 1;
    parts.push(emitStatement(statement, isFinal, env, local));
  });
  return parts.join("\n");
}

function emitStatement(
  statement: Statement,
  isFinal: boolean,
  env: TagEnv,
  fns: FnDecls
): string {
  if (statement.kind === "let") {
    // A specific integer annotation pins the binding's tag to the
    // annotation; every other annotation leaves the normal rule: the tag
    // collapses the initializer's — the generic Int becomes I32, and a
    // borrow leaves the binding untagged. A borrow of a variable also
    // records what it borrows, so a later reference check can decide its
    // pointee's tag at compile time.
    const pinned = specificTagOf(
      typeof statement.type === "string" ? statement.type : undefined
    );
    const tag =
      pinned ?? collapseTag(tagOf(statement.init, tagLookup(env), fnLookup(fns)));
    const borrowedFrom =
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
      // function-value tracking below.
      isRef:
        statement.init.kind === "borrow" ||
        isRefAnnotation(statement.type) ||
        (statement.init.kind === "identifier" &&
          env.get(statement.init.name)?.isRef === true),
    });
    // A let bound to a function value inherits the function's return
    // type, so a call through the new name resolves to the tag a direct
    // call would; any other value leaves the name without callable
    // tracking, shadowing a function of the same name if one existed.
    if (statement.init.kind === "identifier" && fns.has(statement.init.name)) {
      fns.set(statement.name, {
        returnType: fns.get(statement.init.name)?.returnType,
      });
    } else {
      fns.delete(statement.name);
    }
    return `let ${statement.name} = ${emitExpression(statement.init, env, fns)};`;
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
    return `while (${emitExpression(statement.condition, env, fns)}) { ${emitStatement(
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
      const pinned = specificTagOf(
        typeof param.type === "string" ? param.type : undefined
      );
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
      const body = emitExpression(statement.body, inner, bodyFns);
      const paramList = statement.params.map((param) => param.name).join(", ");
      return `function ${statement.name}(${paramList}) { ${scopeViewDecl(statement)}return (${body}); }`;
    } finally {
      fnFrames.pop();
    }
  }
  const expression = emitExpression(statement.expression, env, fns);
  return isFinal ? `return (${expression});` : `${expression};`;
}

// The scope view a function's body sees: one live getter per name in the
// declaration's viewNames, the same shape the program's view uses. A
// nested function's const shadows the program's $this inside its body,
// so bare `this` — emitted everywhere as $this — reads the function's
// own view; a top-level function carries no list and shadows nothing.
// The getters are lazy, so the const may precede the declarations it
// reads, and the exposure is-check asks existence without firing any.
function scopeViewDecl(statement: FunctionDeclaration): string {
  if (statement.viewNames === undefined) return "";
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
  const paramList = statement.params.map((param) => param.name).join(", ");
  return `function ${statement.name}(${paramList}) { ${scopeViewDecl(statement)}${bodyStatements}\nreturn { ${members} }; }`;
}

// The out bindings a fn body declares at its top level: the names the
// record exposes — an `out let` or an `out fn` each — in declaration
// order. The record fn's return and a member's X.this read share it.
function outBindingNames(body: Expression): string[] {
  if (body.kind !== "blockExpr") return [];
  const names: string[] = [];
  for (const statement of body.statements) {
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
  fns: FnDecls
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
    case "identifier":
      // The bare this reads the scope view the emission built; the
      // parser's desugars mean the only name-"this" identifiers reaching
      // emission are the bare form and Global.this — the flag sends the
      // explicit form to $global, the program view reference no
      // function-local view shadows.
      if (expression.name === "this") {
        return expression.global ? "$global" : "$this";
      }
      return expression.name;
    case "namedView": {
      // X.this inside an out fn member of X reads X's record: the
      // record the member belongs to — the same lazy getters the
      // record fn returns, inlined where the member stands, so the
      // out bindings are read live through the closure. Both emitted
      // literals are parenthesized — the parentheses keep a literal in
      // statement position from reading as a block.
      const memberRecord = fnFrames[fnFrames.length - 1]?.memberRecord;
      if (
        expression.viewOf !== undefined &&
        expression.viewOf === memberRecord
      ) {
        return `({ ${outBindingNames(expression.viewOf.body)
          .map((name) => `get ${name}() { return ${name} }`)
          .join(", ")} })`;
      }
      // Everywhere else X.this reads the named function's view: a
      // top-level function carries no list, and the undefined list
      // reads the program's view through $global — the name no
      // function-local shadow reaches. A nested function's stamped
      // list emits the same lazy-getter object its own view uses,
      // resolved where the reference stands.
      const names = expression.viewOf?.viewNames;
      if (names === undefined) return "$global";
      return `({ ${names
        .map((name) => `get ${name}() { return ${name} }`)
        .join(", ")} })`;
    }
    case "borrow": {
      const operand = emitExpression(expression.operand, env, fns);
      if (expression.mutable) {
        // A mutable reference aliases its variable: reads and writes
        // through it reach the variable itself.
        return `({ get value() { return (${operand}) }, set value(next) { (${operand}) = next } })`;
      }
      return `({ value: (${operand}) })`;
    }
    case "deref":
      return `(${emitExpression(expression.operand, env, fns)}).value`;
    case "unary":
      return `(${expression.op}${emitExpression(expression.operand, env, fns)})`;
    case "binary":
      return `(${emitExpression(expression.left, env, fns)} ${expression.op} ${emitExpression(
        expression.right,
        env,
        fns
      )})`;
    case "assign": {
      const target = emitExpression(expression.target, env, fns);
      const value = emitExpression(expression.value, env, fns);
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
      return `(${target} = ${value})`;
    }
    case "call":
      return `(${emitExpression(expression.callee, env, fns)})(${expression.args
        .map((arg) => emitExpression(arg, env, fns))
        .join(", ")})`;
    case "member":
      return `(${emitExpression(expression.object, env, fns)}).${expression.property}`;
    case "index": {
      const object = emitExpression(expression.object, env, fns);
      const index = emitExpression(expression.index, env, fns);
      // Indexing through a reference reads its pointee: the box is
      // dereferenced so the index reaches the value it points at — an
      // array in the pointer-to-array case.
      if (isReferenceObject(expression.object, env)) {
        return `(${object}.value)[${index}]`;
      }
      return `(${object})[${index}]`;
    }
    case "array":
      return `[${expression.elements
        .map((element) => emitExpression(element, env, fns))
        .join(", ")}]`;
    case "structLiteral":
      // A struct value is a plain JavaScript object carrying a hidden
      // name brand, so `is Name` is exact; the parentheses keep a literal
      // in statement position from reading as a block. The $struct key
      // cannot collide with a Tuff field name: Tuff identifiers cannot
      // contain '$'.
      return `({ $struct : "${expression.name}", ${expression.fields
        .map(
          (field) =>
            `${field.name} : ${emitExpression(field.value, env, fns)}`
        )
        .join(", ")} })`;
    case "if":
      return `(${emitExpression(expression.condition, env, fns)} ? ${emitExpression(
        expression.then,
        env,
        fns
      )} : ${emitExpression(expression.alternative, env, fns)})`;
    case "match": {
      // The scrutinee is evaluated once and bound to $match — a name no
      // Tuff identifier can collide with; the first matching case wins.
      // The checker guarantees a matching case exists: a _ case, or
      // patterns covering every value of a boolean scrutinee.
      const arms = expression.cases.map((clause) => {
        const body = emitExpression(clause.body, env, fns);
        if (clause.pattern.kind === "wildcard") return `return ${body};`;
        return `if ($match === ${emitExpression(
          clause.pattern,
          env,
          fns
        )}) return ${body};`;
      });
      return `(function () { const $match = ${emitExpression(
        expression.scrutinee,
        env,
        fns
      )}; ${arms.join(" ")} }())`;
    }
    case "is":
      return emitIsCheck(expression, env, fns);
    case "blockExpr": {
      // A block expression's value is its final expression's value; its
      // bindings stay inside the expression.
      const inner: TagEnv = new Map(env);
      return `(function () { ${emitStatements(expression.statements, true, inner, fns)} }())`;
    }
  }
}

// Emits the runtime shape check for an is expression: the operand is
// emitted once, and each type form decides its check. A tag known at
// compile time decides the check: the operand is then a pure literal,
// identifier, or literal arithmetic, safe to drop in favor of the
// constant. An operand carrying a call or an assignment keeps its
// evaluation — the comma form decides the constant without dropping the
// code that runs. An untagged operand satisfies no suffixed type. is
// Bool and is Str are always shape checks: neither booleans nor
// strings carry a tag.
function emitIsCheck(
  expression: IsExpression,
  env: TagEnv,
  fns: FnDecls
): string {
  const operand = emitExpression(expression.operand, env, fns);
  const type = expression.type;
  if (typeof type === "string") {
    // Bool and Str are shape checks: neither booleans nor strings
    // carry a tag, so the tag machinery never decides either.
    if (type === "Bool" || type === "Str")
      return `(${TYPE_CHECKS[type](operand)})`;
    const tag = tagOf(expression.operand, tagLookup(env), fnLookup(fns));
    if (type === "Int") {
      if (tag === undefined) return `(${TYPE_CHECKS.Int(operand)})`;
      return isPureValue(expression.operand)
        ? "true"
        : `((${operand}), true)`;
    }
    if (tag === undefined) return `((${operand}), false)`;
    const verdict = collapseTag(tag) === type;
    return isPureValue(expression.operand)
      ? verdict
        ? "true"
        : "false"
      : `((${operand}), ${verdict})`;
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
          return `((${operand}), false)`;
        }
      }
    }
    // An array type reads the operand three times, so the IIFE binds
    // it once; $is and $element cannot collide with Tuff names. The
    // length is always present here: an is operand's type is parsed at
    // a strict site, and the unsized form belongs to pointees alone.
    return `(function () { const $is = ${operand}; return Array.isArray($is) && $is.length === ${type.length} && $is.every(($element) => ${TYPE_CHECKS[type.element]("$element")}) }())`;
  }
  if (type.kind === "fnType") {
    // A function type is a runtime shape check: a function value is
    // a JavaScript function, and no other Tuff value is one.
    return `(typeof (${operand}) === "function")`;
  }
  if (type.kind === "structType") {
    // The member-exposure form (the checker's stamp): the target is a
    // let or fn name the struct table does not name. The check asks
    // whether the operand exposes the name as a member — an own
    // property. The scope view exposes every top-level let and fn, an
    // out record exposes its bindings, a struct exposes its fields;
    // nothing else does. The operand can carry side effects, so it is
    // bound once; $is cannot collide with a Tuff name.
    if (expression.exposure) {
      return `(function () { const $is = ${operand}; return typeof $is === "object" && $is !== null && Object.prototype.hasOwnProperty.call($is, "${type.name}") }())`;
    }
    // A struct value carries a hidden name brand, so the check is
    // exact: a non-null, non-array object branded as this struct. A
    // reference box or any other object carries no such brand. The
    // operand can carry side effects, so it is bound once; $is and
    // $struct cannot collide with a Tuff name.
    return `(function () { const $is = ${operand}; return typeof $is === "object" && $is !== null && !Array.isArray($is) && $is.$struct === "${type.name}" }())`;
  }
  // A string is its own *Str: the literal is a pointer to its static
  // data, so the shared-reference-to-Str check asks whether the operand
  // is a string — no box is involved, and a reference box (a Tuff
  // reference, not a static-data pointer) fails it.
  if (type.kind === "sharedRefType" && type.pointee === "Str") {
    return `(${TYPE_CHECKS.Str(operand)})`;
  }
  // A reference type: mutable boxes carry an accessor on value,
  // shared snapshot boxes a data property; the pointee is read
  // through .value either way. When the operand is a variable bound
  // to a borrow, the borrowed variable's current tag decides the
  // pointee at compile time; assignment through the reference (*y = v)
  // cannot update that tag, a disclosed limitation.
  let pointeeTag: Tag | undefined;
  if (expression.operand.kind === "identifier") {
    const binding = env.get(expression.operand.name);
    const borrowed = binding?.borrowedFrom;
    if (borrowed !== undefined) {
      pointeeTag = env.get(borrowed)?.tag;
    }
  }
  return refTypeCheck(operand, type, pointeeTag);
}