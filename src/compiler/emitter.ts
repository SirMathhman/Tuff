import type {
  BaseType,
  Expression,
  FnType,
  FunctionDeclaration,
  IfExpression,
  IsExpression,
  MutRefType,
  RefPointee,
  SharedRefType,
  Statement,
  StructDeclaration,
  StructPattern,
  Tag,
  TypeName,
} from "./ast.ts";
import type { Callable } from "./kinds.ts";
import {
  annotationPinnedTag,
  collapseTag,
  INTEGER_RANGES,
  isRefAnnotation,
  tagOf,
} from "./kinds.ts";
import { emittedName } from "./namespace.ts";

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

// The struct declarations the scan collected, keyed by name: the
// annotation mapping resolves a struct name's generality through them —
// a generic struct annotated bare, annotations carrying no type
// arguments, instantiates as its unknown-parameter form. Set by
// emitProgram before the statements emit and read by the mapping at
// each parameter and interface field; emission is a single synchronous
// pass, so the map is written and read between programs without
// overlap.
let declaredStructs = new Map<string, StructDeclaration>();

// The TypeScript counterpart of one Tuff type name: every integer name
// and the generic Int are numbers; Bool, Str, and Void map to their
// TypeScript counterparts.
function mapTypeName(name: TypeName): string {
  switch (name) {
    case "Bool":
      return "boolean";
    case "Str":
      return "string";
    case "Void":
      return "void";
    case "Int":
    case "U8":
    case "U16":
    case "U32":
    case "I8":
    case "I16":
    case "I32":
      return "number";
  }
  const unhandled: never = name;
  return unhandled;
}

// The TypeScript form of a reference's pointee: a type name maps
// directly, an array to its plain form — the length is a Tuff-level
// guarantee the annotation does not need — a pinned string to the string
// form for the same reason, a nested reference to the box interface
// again, and a global pointee to its pointee's form, since the
// qualifier describes storage, not a TypeScript shape.
function mapPointee(pointee: RefPointee): string {
  if (typeof pointee === "string") return mapTypeName(pointee);
  if (pointee.kind === "arrayType") return `${mapTypeName(pointee.element)}[]`;
  if (pointee.kind === "pinnedStringType") return "string";
  if (pointee.kind === "globalRefType") {
    return mapPointee(pointee.pointee);
  }
  if (pointee.kind === "mutRefType" || pointee.kind === "sharedRefType") {
    return `$TuffRef<${mapPointee(pointee.pointee)}>`;
  }
  const unvisited: never = pointee;
  return unvisited;
}

// The JavaScript form of a literal type's pinned value: the string
// quoted with its escapes, the number or boolean plain — a character
// pin's value is its code point, the number a character literal
// evaluates to — and the Tuff-only integer suffix carrying no
// JavaScript counterpart, as under every integer name.
function literalValueText(value: string | number | boolean): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

// The TypeScript annotation for one Tuff annotation type: the emitted
// fn signatures and struct interfaces carry them, and the project's
// lint rules require an explicit type annotation on every parameter.
// The enclosing declaration's type parameters pass through by name;
// every other shape maps by form — a type name to its TypeScript
// counterpart, an array to a plain array type, a pinned string to the
// string form, a reference to the box interface, a global reference to
// its pointee's form (the qualifier describes storage, not a shape), a
// struct to its interface name (a generic struct annotated bare to its
// unknown-parameter instantiation), a function type to its TypeScript
// form, and a literal type to its TypeScript literal.
function mapAnnotation(type: BaseType | FnType, typeParams: string[]): string {
  if (typeof type === "string") return mapTypeName(type);
  if (type.kind === "arrayType") return `${mapTypeName(type.element)}[]`;
  if (type.kind === "structType") {
    if (typeParams.includes(type.name)) return type.name;
    if (type.typeArgs !== undefined) {
      const args = type.typeArgs
        .map((arg) => mapAnnotation(arg, typeParams))
        .join(", ");
      return `${emittedName(type.name)}<${args}>`;
    }
    const declared = declaredStructs.get(type.name);
    if (declared !== undefined && declared.typeParams.length > 0) {
      return `${emittedName(type.name)}<unknown>`;
    }
    return emittedName(type.name);
  }
  if (type.kind === "mutRefType" || type.kind === "sharedRefType") {
    return `$TuffRef<${mapPointee(type.pointee)}>`;
  }
  if (type.kind === "fnType") {
    // Tuff fn-type parameters carry no names, but the mapped type can
    // open with an identifier followed by `[` or `<` — an array type or
    // a generic instantiation — and TypeScript then reads that leading
    // identifier as the parameter name and fails to parse. Positional
    // names make every mapped shape parseable.
    const params = type.params
      .map((param, index) => `p${index}: ${mapAnnotation(param, typeParams)}`)
      .join(", ");
    return `(${params}) => ${mapAnnotation(type.returnType, typeParams)}`;
  }
  if (type.kind === "literalType") {
    return literalValueText(type.value);
  }
  if (type.kind === "pinnedStringType") return "string";
  if (type.kind === "globalRefType") {
    return mapAnnotation(type.pointee, typeParams);
  }
  if (type.kind === "unionType") {
    return type.members
      .map((member) => mapAnnotation(member, typeParams))
      .join(" | ");
  }
  const unvisited: never = type;
  return unvisited;
}

// Whether an annotation tree carries a reference anywhere: a fn
// parameter or a struct field the emission maps needs the box
// interface. A function type's parameters and return recurse, and a
// global reference recurses through its pointee — the qualifier itself
// maps to no box, but its pointee's form may need one. Every other
// shape bottoms out.
function annotationHasRef(type: BaseType | FnType): boolean {
  if (typeof type === "string") return false;
  if (type.kind === "mutRefType" || type.kind === "sharedRefType") return true;
  if (
    type.kind === "arrayType" ||
    type.kind === "structType" ||
    type.kind === "pinnedStringType"
  ) {
    return false;
  }
  if (type.kind === "literalType") return false;
  if (type.kind === "globalRefType") return annotationHasRef(type.pointee);
  if (type.kind === "unionType") return type.members.some(annotationHasRef);
  return (
    type.params.some(annotationHasRef) || annotationHasRef(type.returnType)
  );
}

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

// The view references a program's emission makes, collected by the scan
// below: whether a surviving bare this read reaches the program's own
// view, whether a global.this read or an unresolved named view reaches
// $global, and which nested function declarations' own views a surviving
// bare this read reaches. The same walk collects the type declarations
// the emission's annotations name. The project's lint rules apply to
// the generated code like the project's own source, so a scaffolding
// piece no read consumes is never emitted — a dead declaration is a
// lint defect in the generated code.
interface ViewRefs {
  needsThis: boolean;
  needsGlobal: boolean;
  consumedFns: Set<FunctionDeclaration>;
  // Every struct declaration in the tree — hoisted and program-wide,
  // wherever it stands — and whether any fn parameter or struct field
  // carries a reference annotation, the one shape whose mapping names
  // the box interface.
  structs: StructDeclaration[];
  needsRef: boolean;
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

// The scan: a walker mirroring the emission's own view routing. A bare
// this read reaches the innermost function view that declares one — a
// top-level function declares none, so its reads fall through to the
// program's view — and a discarded statement position emits nothing, so
// a bare this standing there consumes nothing. A named view reads its
// record inline when it stands inside an out fn member of that record,
// else $global when the named function carries no stamped list, else an
// inlined getter object.
function scanViewReferences(statements: Statement[]): ViewRefs {
  const refs: ViewRefs = {
    needsThis: false,
    needsGlobal: false,
    consumedFns: new Set(),
    structs: [],
    needsRef: false,
  };
  const fnStack: FunctionDeclaration[] = [];
  scanViewStatements(statements, true, undefined, refs, fnStack);
  // $global's initializer reads $this, so a program reaching $global
  // reaches the program's view through it.
  if (refs.needsGlobal) refs.needsThis = true;
  return refs;
}

function scanViewStatements(
  statements: Statement[],
  lastReturns: boolean,
  owner: FunctionDeclaration | undefined,
  refs: ViewRefs,
  fnStack: FunctionDeclaration[]
): void {
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i] as Statement;
    scanViewStatement(
      statement,
      lastReturns && i === statements.length - 1,
      owner,
      refs,
      fnStack
    );
  }
}

function scanViewStatement(
  statement: Statement,
  isFinal: boolean,
  owner: FunctionDeclaration | undefined,
  refs: ViewRefs,
  fnStack: FunctionDeclaration[]
): void {
  if (statement.kind === "let") {
    // A declaration written without an initializer holds no value:
    // no initializer expression stands to scan for view references.
    if (statement.init !== undefined) {
      scanViewExpression(statement.init, owner, refs, fnStack);
    }
    return;
  }
  if (statement.kind === "fn") {
    fnStack.push(statement);
    // A parameter's reference annotation is one the emission maps, so
    // the walk raises the box-interface flag at the declaration.
    if (statement.params.some((param) => annotationHasRef(param.type))) {
      refs.needsRef = true;
    }
    // A function declaring a view shadows the program's $this inside its
    // body; one that declares none — a top-level function — passes the
    // enclosing owner through, so its bare this reads reach the view the
    // emission leaves in place.
    const innerOwner =
      statement.viewNames !== undefined ? statement : owner;
    // Mirror emitOutRecordFunction's interception: a body declaring out
    // bindings at its top level emits its statements inline with no
    // final statement returning — the record return follows — so the
    // scan reads that body's statements without lastReturns instead of
    // scanning it as a block expression, whose final statement returns.
    const body = statement.body;
    if (body.kind === "blockExpr" && outBindingNames(body).length > 0) {
      scanViewStatements(body.statements, false, innerOwner, refs, fnStack);
    } else {
      scanViewExpression(body, innerOwner, refs, fnStack);
    }
    fnStack.pop();
    return;
  }
  if (statement.kind === "expr") {
    // The emission skips a bare view statement — a this read in a
    // discarded position emits nothing — so it consumes no view; a final
    // statement returns its value and the read stands.
    if (
      !isFinal &&
      statement.expression.kind === "identifier" &&
      statement.expression.name === "this"
    ) {
      return;
    }
    scanViewExpression(statement.expression, owner, refs, fnStack);
    return;
  }
  if (statement.kind === "block") {
    scanViewStatements(statement.statements, false, owner, refs, fnStack);
    return;
  }
  if (statement.kind === "while") {
    scanViewExpression(statement.condition, owner, refs, fnStack);
    scanViewStatement(statement.body, false, owner, refs, fnStack);
    return;
  }
  // A struct declaration feeds the interfaces the generated annotations
  // name — collected wherever it stands, its name being program-wide —
  // and a reference annotation among its fields raises the
  // box-interface flag. A type alias holds types, not expressions:
  // nothing in it reaches a view, and its emission erases.
  if (statement.kind === "struct") {
    refs.structs.push(statement);
    if (statement.fields.some((field) => annotationHasRef(field.type))) {
      refs.needsRef = true;
    }
    return;
  }
  if (statement.kind === "typeAlias") return;
  if (statement.kind === "namespace") {
    // The scan reaches a namespace's declarations like the statements
    // the namespace stands among: its fns route the bare this reads of
    // their bodies and raise the box-interface flag at their parameter
    // annotations, its structs feed the interfaces the generated
    // annotations name, and a nested namespace continues the walk.
    for (const declaration of statement.declarations) {
      scanViewStatement(declaration, false, owner, refs, fnStack);
    }
    return;
  }
  if (statement.kind === "object") {
    // An object's body: its declarations are scanned where the object
    // stands, like a fn body's list. The object is no view owner and
    // carries no view of its own — a member's bare this reads route
    // through the member fn like any fn's, a body expression's through
    // the enclosing owner — so the owner passes through unchanged.
    scanViewStatements(statement.declarations, false, owner, refs, fnStack);
    return;
  }
  // The tripwire the traversal philosophy sets: a new Statement kind
  // fails the build here instead of silently escaping the scan.
  const unvisited: never = statement;
  return unvisited;
}

function scanViewExpression(
  expression: Expression,
  owner: FunctionDeclaration | undefined,
  refs: ViewRefs,
  fnStack: FunctionDeclaration[]
): void {
  switch (expression.kind) {
    case "number":
    case "boolean":
    case "character":
    case "string":
      return;
    case "identifier":
      if (expression.name === "this") {
        if (expression.global) refs.needsGlobal = true;
        else if (owner === undefined) refs.needsThis = true;
        else refs.consumedFns.add(owner);
      }
      return;
    case "namedView": {
      // An object's record reads the getter call — not a view read:
      // the record form consumes nothing.
      if (
        expression.viewOf !== undefined &&
        expression.viewOf.kind === "object"
      ) {
        return;
      }
      // The emission's frame routing, mirrored: the innermost fn
      // declaration's memberRecord — the enclosing declaration when the
      // innermost is an out fn — is the record X.this reads inline.
      const innermost = fnStack[fnStack.length - 1];
      const memberRecord =
        innermost !== undefined && innermost.out
          ? fnStack[fnStack.length - 2]
          : undefined;
      if (
        expression.viewOf !== undefined &&
        expression.viewOf === memberRecord
      ) {
        return;
      }
      // No stamped list — the named function is top-level or the
      // reference unresolved — reads the program's view through
      // $global; a stamped list emits its getters inline.
      if (expression.viewOf?.viewNames === undefined) refs.needsGlobal = true;
      return;
    }
    case "unary":
      scanViewExpression(expression.operand, owner, refs, fnStack);
      return;
    case "borrow":
      scanViewExpression(expression.operand, owner, refs, fnStack);
      return;
    case "deref":
      scanViewExpression(expression.operand, owner, refs, fnStack);
      return;
    case "is":
      scanViewExpression(expression.operand, owner, refs, fnStack);
      return;
    case "binary":
      scanViewExpression(expression.left, owner, refs, fnStack);
      scanViewExpression(expression.right, owner, refs, fnStack);
      return;
    case "assign":
      scanViewExpression(expression.target, owner, refs, fnStack);
      scanViewExpression(expression.value, owner, refs, fnStack);
      return;
    case "member":
      scanViewExpression(expression.object, owner, refs, fnStack);
      return;
    case "index":
      scanViewExpression(expression.object, owner, refs, fnStack);
      scanViewExpression(expression.index, owner, refs, fnStack);
      return;
    case "call":
      scanViewExpression(expression.callee, owner, refs, fnStack);
      for (const arg of expression.args) {
        scanViewExpression(arg, owner, refs, fnStack);
      }
      return;
    case "array":
      for (const element of expression.elements) {
        scanViewExpression(element, owner, refs, fnStack);
      }
      return;
    case "structLiteral":
      for (const field of expression.fields) {
        scanViewExpression(field.value, owner, refs, fnStack);
      }
      return;
    case "if":
      scanViewExpression(expression.condition, owner, refs, fnStack);
      scanViewExpression(expression.then, owner, refs, fnStack);
      scanViewExpression(expression.alternative, owner, refs, fnStack);
      return;
    case "match":
      scanViewExpression(expression.scrutinee, owner, refs, fnStack);
      for (const clause of expression.cases) {
        scanViewExpression(clause.body, owner, refs, fnStack);
      }
      return;
    case "blockExpr":
      // A block expression emits with its final statement returning, so
      // its statements scan at lastReturns — mirroring the emission.
      scanViewStatements(expression.statements, true, owner, refs, fnStack);
      return;
  }
  const unvisited: never = expression;
  return unvisited;
}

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
  declaredStructs = new Map(
    refs.structs.map((decl): [string, StructDeclaration] => [decl.name, decl])
  );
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
  declaredStructs = new Map(
    refs.structs.map((decl): [string, StructDeclaration] => [decl.name, decl])
  );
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

// The precedence tiers the emission respects, loosest first, mirroring
// the parser's TIERS table: sequence, conditional and assignment, then
// the binary operators ||, &&, equality, relational, additive, and
// multiplicative, then unary, postfix, and primary. Conditional and
// assignment share a tier: every value position — return, initializer,
// argument, property, sequence element, ternary branch — takes both
// bare, and the rule flags parens around either there. The project's
// no-extra-parens rule rejects every paren a position does not require,
// and the lint gate applies it to the generated code, so a subexpression
// is wrapped only when its tier is looser than the slot's minimum. The
// slots: a binary's left operand at the operator's tier, its right one
// tier tighter — a same-tier right operand needs the parens for
// associativity, and the rule never flags them — a base or callee at
// postfix, a typeof operand at unary, a ternary's condition one tier
// above the conditional, and an is check wraps its own form.
const TIERS = {
  sequence: 1,
  conditional: 3,
  assignment: 3,
  or: 4,
  and: 5,
  equality: 6,
  comparison: 7,
  additive: 8,
  multiplicative: 9,
  unary: 10,
  postfix: 11,
  primary: 12,
};

// The tier a binary operator's expression sits at, from the parser's
// TIERS table.
function binaryTier(op: string): number {
  switch (op) {
    case "||":
      return TIERS.or;
    case "&&":
      return TIERS.and;
    case "==":
    case "!=":
      return TIERS.equality;
    case "<":
    case ">":
    case "<=":
    case ">=":
      return TIERS.comparison;
    case "+":
    case "-":
      return TIERS.additive;
    case "*":
    case "/":
    case "%":
      return TIERS.multiplicative;
  }
  // The parser's operator set is closed; an op outside it cannot reach
  // emission. The fallback sits at the loosest tier so an unexpected
  // op wraps maximally rather than emit too little.
  return TIERS.sequence;
}

// Wraps emitted text only when its tier is looser than the slot's
// minimum requires.
function wrapIfLooser(text: string, tier: number, minTier: number): string {
  return tier < minTier ? `(${text})` : text;
}

// Wraps an object-literal emission only where the expression stands at
// a statement start, where a bare brace would read as a block; every
// other position takes the literal bare, and the rule flags parens
// around it there.
function guardStatementStart(object: string, statementStart: boolean): string {
  return statementStart ? `(${object})` : object;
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
        return emitPatternIsIf(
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
      return emitIsCheck(expression, env, fns, minTier);
    case "blockExpr": {
      // A block expression's value is its final expression's value; its
      // bindings stay inside the expression. The IIFE wraps itself —
      // the rule spares IIFE parens in every position.
      const inner: TagEnv = new Map(env);
      return `(function () { ${emitStatements(expression.statements, true, inner, fns)} }())`;
    }
  }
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
  const operand = emitExpression(cond.operand, env, fns, TIERS.assignment);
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
  success.push(
    `return ${emitExpression(expression.then, inner, fns, TIERS.sequence)};`
  );
  const alternative = emitExpression(
    expression.alternative,
    env,
    fns,
    TIERS.sequence
  );
  return `(function () { const $is = ${operand}; if (typeof $is === "object" && $is !== null && !Array.isArray($is) && $is.$struct === "${target.name}") { ${success.join(" ")} } return ${alternative}; }())`;
}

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
    emitExpression(expression.operand, env, fns, TIERS.unary);
  const slotOperand = () =>
    emitExpression(expression.operand, env, fns, TIERS.assignment);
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
    const operand = emitExpression(
      expression.operand,
      env,
      fns,
      TIERS.equality
    );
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