import type {
  BaseType,
  Expression,
  FnType,
  FunctionDeclaration,
  Statement,
  StructDeclaration,
} from "../ast.ts";

/**
 * The view references a program's emission makes, collected by the scan
 * below: whether a surviving bare this read reaches the program's own
 * view, whether a global.this read or an unresolved named view reaches
 * $global, and which nested function declarations' own views a surviving
 * bare this read reaches. The same walk collects the type declarations
 * the emission's annotations name. The project's lint rules apply to
 * the generated code like the project's own source, so a scaffolding
 * piece no read consumes is never emitted — a dead declaration is a
 * lint defect in the generated code.
 */
export interface ViewRefs {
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

/**
 * The out bindings a fn body declares at its top level: the names the
 * record exposes — an `out let` or an `out fn` each — in declaration
 * order. The record fn's return, a member's X.this read, and the view
 * scan's interception mirror share it.
 * @param body - the fn body's expression
 * @returns the out binding names, in declaration order
 */
export function outBindingNames(body: Expression): string[] {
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
 * The scan: a walker mirroring the emission's own view routing. A bare
 * this read reaches the innermost function view that declares one — a
 * top-level function declares none, so its reads fall through to the
 * program's view — and a discarded statement position emits nothing, so
 * a bare this standing there consumes nothing. A named view reads its
 * record inline when it stands inside an out fn member of that record,
 * else $global when the named function carries no stamped list, else an
 * inlined getter object.
 */
export function scanViewReferences(statements: Statement[]): ViewRefs {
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
