import type {
  ArrayLiteral,
  BaseType,
  BinaryExpression,
  BlockExpression,
  BorrowExpression,
  CallExpression,
  DerefExpression,
  Expression,
  FnType,
  FunctionDeclaration,
  IfExpression,
  IndexExpression,
  MemberExpression,
  NamedViewExpression,
  Parameter,
  Statement,
  StructField,
  StructLiteral,
  StructLiteralField,
  UnaryExpression,
} from "../ast.ts";
import type { CheckResult, ElementKind } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import type { StructTable } from "../structs.ts";
import { structOf } from "../structs.ts";
import { isQualified } from "../namespace.ts";
import {
  checkAnnotation,
  checkAnnotationWithHead,
} from "../annotations.ts";
import { isStringExpression, lookup, markMove } from "../scopes.ts";
import {
  checkEqualityOperands,
  checkIfBranches,
  checkIfCondition,
  checkOperandKinds,
  elementKind,
  fail,
  foldableValue,
  INTEGER_RANGES,
  tagOf,
} from "../kinds.ts";
import type { Instantiation } from "./generics.ts";
import {
  containsTypeParam,
  inferTypeFrom,
  instantiateStructTypeParams,
  instantiatedFieldType,
  substituteTypeParams,
  validateTypeArg,
} from "./generics.ts";
import {
  checkAssignExpression,
  thisIsNotAVariable,
  useOfMoved,
} from "./check-assignments.ts";
import type { ExpressionDispatcher } from "./check-patterns.ts";
import {
  checkIsExpression,
  checkMatchExpression,
  checkPatternIs,
} from "./check-patterns.ts";

// The statement checker and the function registrar, supplied by checker.ts
// so the block-expression dependency never imports it: the expression
// checker reaches the statement checker through this parameter, keeping the
// file-level import graph a DAG (checker → check-expressions only).
type StatementChecker = (
  statement: Statement,
  scopes: Map<string, Binding>[],
  structs: StructTable
) => CheckResult<ValueType>;

type FunctionRegistrar = (
  statements: Statement[],
  scopes: Map<string, Binding>[]
) => CheckResult<undefined>;

// The checker context: the factory's two injected parameters plus the
// dispatcher it builds, threaded through the per-kind helpers that
// recurse through the dispatcher or check a block's statements, and
// through the pattern checks, which recurse through the dispatcher
// alone. The helpers hold no other state — scopes and structs travel
// as parameters — so the context is the whole of what the factory's
// closure used to carry.
interface CheckerContext {
  checkStatement: StatementChecker;
  registerFunctions: FunctionRegistrar;
  dispatch: ExpressionDispatcher;
}

// X.this: an object's record — wherever the name resolves, bare or
// qualified, inside a member or outside it — or, for a function name,
// the view bare this reads inside the body of the function named X:
// the program's view for a top-level function, its stamped chain view
// for one nested beyond the top level. The view form's name must
// resolve to a function declaration: a let is no declaration even when
// it holds a function value, so the binding's declaration must carry
// the written name itself. The object form's binding carries the
// object declaration. The resolved declaration rides the node — the
// emitter reads its view list, the record's out bindings, or the
// object's getter call after every stamp is written, so a reference
// checked before its declaration's body still emits the declaration's
// view or record.
function checkNamedView(
  expression: NamedViewExpression,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  const binding = lookup(expression.name, scopes);
  // An object's name reads its record: the record form is the one rule
  // wherever the name resolves — the one cached instance, inside a
  // member or outside it — and a qualified name joins, the object's
  // qualified name being a name that resolves like any other.
  const objectDecl = binding?.objectDecl;
  if (objectDecl !== undefined) {
    expression.viewOf = objectDecl;
    return { isOk: true, value: undefined };
  }
  if (isQualified(expression.name)) {
    return fail(
      `The Tuff program asks for the view of '${expression.name}' through ${expression.name}.this, which is not a view form`,
      `The ${expression.name}.this form names the view bare this reads inside the body of the function X declares, and X is a function declared by its bare name; '${expression.name}' is a qualified name — a namespaced function's body reads the program's view, which bare this and global.this reach`,
      `Read the view through bare this or global.this inside the function, or name a function declared by a bare name in the X.this form`
    );
  }
  if (binding === undefined) {
    return fail(
      `The Tuff program refers to an undefined name: '${expression.name}'`,
      "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
      "Declare the name with let before using it, or replace it with a name that resolves"
    );
  }
  const decl = binding.functionDecl;
  if (decl === undefined || decl.name !== expression.name) {
    return fail(
      `The Tuff program asks for the view of '${expression.name}' through ${expression.name}.this, which is not a function`,
      `The ${expression.name}.this form names the view bare this reads inside the body of the function named ${expression.name}; '${expression.name}' resolves to no function declaration — a let, even one holding a function value, is no declaration — and only a function's scope has a view`,
      `Name a declared function in the ${expression.name}.this form, or read a view another way: bare this for the enclosing function's, global.this for the program's`
    );
  }
  expression.viewOf = decl;
  return { isOk: true, value: undefined };
}

// The read-before-assignment failure: a let declaration written without
// an initializer holds no value until its first assignment initializes
// it, so every read of it standing before any assignment is this
// defect.
function readBeforeAssigned(name: string): CheckResult<never> {
  return fail(
    `The Tuff program reads '${name}' before any assignment initializes it`,
    `A let declaration written without an initializer holds no value until its first assignment — the assignment is what initializes it — and this read of '${name}' stands before any assignment to it`,
    `Assign '${name}' before reading it, or give the declaration an initializer`
  );
}

/**
 * Creates the expression checker, wired to checker.ts's statement checker
 * and function registrar. The block-expression bridge: a block expression's
 * statements are checked by the statement checker and its function
 * declarations are hoisted by the registrar, both reached through the
 * factory's parameters rather than an import. The parameters ride a
 * checker context built once and threaded through the per-kind helpers;
 * the context also carries the dispatcher the pattern checks recurse
 * through — the closure the factory returns, closing over the context —
 * so the factory holds no state of its own.
 * @param checkStatement - checks a single statement in a scope
 * @param registerFunctions - hoists a statement list's function declarations
 * @returns the expression dispatcher
 */
export function createExpressionChecker(
  checkStatement: StatementChecker,
  registerFunctions: FunctionRegistrar
) {
  const ctx: CheckerContext = {
    checkStatement: checkStatement,
    registerFunctions: registerFunctions,
    // The dispatcher the pattern checks recurse through: the factory's
    // returned checkExpression, closing over the context it stands in —
    // the self-reference defers to the first call, after the context is
    // built.
    dispatch: (
      expression: Expression,
      scopes: Map<string, Binding>[],
      structs: StructTable
    ) => checkExpression(expression, scopes, structs, ctx),
  };
  return { checkExpression: ctx.dispatch };
}

// The kind dispatcher: each expression kind has a helper of its own; the
// literal kinds carry no defect the checker can see.
function checkExpression(
  expression: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.kind === "assign") {
    return checkAssignExpression(
      expression,
      scopes,
      structs,
      ctx.dispatch
    );
  }
  if (expression.kind === "borrow") {
    return checkBorrowExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "deref") {
    return checkDerefExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "blockExpr") {
    return checkBlockExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "identifier") {
    // The bare this reads the program's live top-level scope object —
    // the view the emission builds — never a binding: a let, parameter,
    // or fn named this does not read through it. The view is a value
    // the checker cannot type, so it suits every kind like any other
    // untypeable operand.
    if (expression.name === "this") return { isOk: true, value: undefined };
    const binding = lookup(expression.name, scopes);
    if (binding === undefined) {
      return fail(
        `The Tuff program refers to an undefined name: '${expression.name}'`,
        "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
        "Declare the name with let before using it, or replace it with a name that resolves"
      );
    }
    // A binding that moved its array or struct into another name holds
    // nothing: every read of it is the use-after-move defect.
    if (binding.movedInto !== undefined) {
      return useOfMoved(expression.name, binding.movedInto, "uses");
    }
    // A declaration written without an initializer holds no value until
    // its first assignment initializes it: every read standing before
    // any assignment is the read-before-assignment defect.
    if (!binding.initialized) {
      return readBeforeAssigned(expression.name);
    }
    // A function name reads as a plain value: a function value carries
    // no tag and is not a reference, so its value type is undefined.
    return { isOk: true, value: binding.type };
  }
  if (expression.kind === "namedView") {
    return checkNamedView(expression, scopes);
  }
  if (expression.kind === "unary") {
    return checkUnaryExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "binary") {
    return checkBinaryExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "call") {
    return checkCallExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "member") {
    return checkMemberExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "index") {
    return checkIndexExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "array") {
    return checkArrayExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "structLiteral") {
    return checkStructLiteralExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "if") {
    return checkIfExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "match") {
    return checkMatchExpression(expression, scopes, structs, ctx.dispatch);
  }
  if (expression.kind === "is") {
    return checkIsExpression(expression, scopes, structs, ctx.dispatch);
  }
  return { isOk: true, value: undefined };
}

// A borrow: &mut requires a let mut variable target; & walks its operand
// and reports the reference it creates.
function checkBorrowExpression(
  expression: BorrowExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.mutable) {
    // A mutable reference aliases a variable so it can be assigned
    // through; only a let mut binding may be borrowed this way.
    if (expression.operand.kind !== "identifier") {
      return fail(
        "The Tuff program takes a mutable reference to something that is not a variable",
        "A mutable reference (&mut) can be assigned through, so its target must be a variable",
        "Take a mutable reference to a let mut variable, or use a shared reference (&) instead"
      );
    }
    if (expression.operand.name === "this") return thisIsNotAVariable();
    const binding = lookup(expression.operand.name, scopes);
    if (binding === undefined) {
      return fail(
        `The Tuff program takes a mutable reference to an undefined name: '${expression.operand.name}'`,
        "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
        "Declare the name with let before using it, or replace it with a name that resolves"
      );
    }
    if (binding.movedInto !== undefined) {
      return useOfMoved(
        expression.operand.name,
        binding.movedInto,
        "takes a mutable reference to"
      );
    }
    if (!binding.mutable) {
      return fail(
        `The Tuff program takes a mutable reference to the immutable variable '${expression.operand.name}'`,
        "Only a let mut binding can be mutably borrowed, because a mutable reference can assign through its variable",
        "Declare the variable with let mut, or use a shared reference (&) if it is only read through"
      );
    }
    return {
      isOk: true,
      value: {
        depth: binding.depth,
        mutable: true,
        // The borrowed variable is recorded so an annotation check can
        // resolve the pointee through this reference.
        borrowedFrom: expression.operand.name,
      },
    };
  }
  const operand = checkExpression(expression.operand, scopes, structs, ctx);
  if (!operand.isOk) return operand;
  // A borrow of a variable aliases that variable's slot; a borrow of any
  // other expression snapshots its value, which never dies.
  if (expression.operand.kind === "identifier") {
    const binding = lookup(expression.operand.name, scopes);
    return {
      isOk: true,
      value: {
        depth: binding !== undefined ? binding.depth : -1,
        mutable: false,
        borrowedFrom: expression.operand.name,
      },
    };
  }
  return { isOk: true, value: { depth: -1, mutable: false, borrowedFrom: undefined } };
}

// A dereference: only reference values can be dereferenced.
function checkDerefExpression(
  expression: DerefExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const operandType = checkExpression(expression.operand, scopes, structs, ctx);
  if (!operandType.isOk) return operandType;
  if (operandType.value === undefined) {
    return fail(
      "The Tuff program dereferences a value that is not a reference",
      "Only reference values — created with & or &mut — can be dereferenced with *",
      "Deref only references, or remove the *"
    );
  }
  return { isOk: true, value: undefined };
}

// A block in expression position: its value is its final expression's.
function checkBlockExpression(
  expression: BlockExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.statements.length === 0) {
    return fail(
      "The Tuff block does not end in an expression",
      "A block's value is its final expression's value; this block is empty and has no value",
      "End the block with an expression"
    );
  }
  const last = expression.statements[expression.statements.length - 1];
  if (last === undefined || last.kind !== "expr") {
    return fail(
      "The Tuff block does not end in an expression",
      "A block's value is its final expression's value; this block ends in something else",
      "End the block with an expression"
    );
  }
  scopes.push(new Map());
  // Hoisting: a function declared inside this block is in scope for every
  // statement in the block, including the ones that come before it.
  const registered = ctx.registerFunctions(expression.statements, scopes);
  if (!registered.isOk) {
    scopes.pop();
    return registered;
  }
  let valueType: ValueType = undefined;
  for (const statement of expression.statements) {
    const checked =
      statement === last
        ? checkExpression(statement.expression, scopes, structs, ctx)
        : ctx.checkStatement(statement, scopes, structs);
    if (!checked.isOk) {
      scopes.pop();
      return checked;
    }
    if (statement === last) valueType = checked.value;
  }
  scopes.pop();
  return { isOk: true, value: valueType };
}

// A unary operator: the operand is walked, and !, +, - check its kind
// against the operator table.
function checkUnaryExpression(
  expression: UnaryExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const operand = checkExpression(expression.operand, scopes, structs, ctx);
  if (!operand.isOk) return operand;
  const kinds = checkOperandKinds(expression.op, [expression.operand]);
  if (!kinds.isOk) return kinds;
  const overflow = checkLiteralOverflow(expression);
  if (!overflow.isOk) return overflow;
  return { isOk: true, value: undefined };
}

// A binary operation: both operands are walked, equality requires their
// known kinds to match, and the operator checks their kinds against the
// operator table.
function checkBinaryExpression(
  expression: BinaryExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const left = checkExpression(expression.left, scopes, structs, ctx);
  if (!left.isOk) return left;
  const right = checkExpression(expression.right, scopes, structs, ctx);
  if (!right.isOk) return right;
  const equality = checkEqualityOperands(
    expression.op,
    expression.left,
    expression.right
  );
  if (!equality.isOk) return equality;
  const kinds = checkOperandKinds(expression.op, [
    expression.left,
    expression.right,
  ]);
  if (!kinds.isOk) return kinds;
  const overflow = checkLiteralOverflow(expression);
  if (!overflow.isOk) return overflow;
  return { isOk: true, value: undefined };
}

// Tagged literal arithmetic is checked at compile time: when an arithmetic
// expression evaluates entirely from literals and its merged tag is a
// specific type, the folded value must be an integer inside that type's
// range. The generic Int tag has no range, and untagged arithmetic has
// nothing to check.
function checkLiteralOverflow(
  expression: Expression
): CheckResult<undefined> {
  const value = foldableValue(expression);
  if (value === undefined) return { isOk: true, value: undefined };
  const tag = tagOf(expression);
  if (tag === undefined || tag === "Int") {
    return { isOk: true, value: undefined };
  }
  const [min, max] = INTEGER_RANGES[tag];
  if (Number.isInteger(value) && value >= min && value <= max) {
    return { isOk: true, value: undefined };
  }
  const an = tag.startsWith("I");
  return fail(
    `The Tuff program's literal arithmetic evaluates to ${value}, which ${an ? "an" : "a"} ${tag} value cannot be`,
    `${an ? "An" : "A"} ${tag} value is an integer from ${min} to ${max}; this expression evaluates from literals alone, so its value is known at compile time, and it is ${value}`,
    "Give the operands a wider type's suffix, or use operands whose result fits the type"
  );
}

// A call passes its arguments by transfer: once the call checks, each
// identifier argument of a movable kind moves into the call. A
// non-identifier callee names no destination, so it records no move.
function checkCallExpression(
  expression: CallExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const call = checkCalleeAndArgs(expression, scopes, structs, ctx);
  if (call.isOk && expression.callee.kind === "identifier") {
    for (const arg of expression.args) {
      const marked = markMove(arg, expression.callee.name, scopes);
      if (!marked.isOk) return marked;
    }
  }
  return call;
}

// A call: an identifier callee that names a function — a registered
// declaration or a binding carrying a function value — is a function
// call: arity and argument types are checked against the signature the
// callee carries, whether from its declaration or a function-type
// annotation. Any other callee (a host member call, a plain variable) is
// walked as before.
function checkCalleeAndArgs(
  expression: CallExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.callee.kind === "identifier") {
    const binding = lookup(expression.callee.name, scopes);
    if (binding !== undefined) {
      if (binding.functionDecl !== undefined) {
        return checkFunctionCall(
          expression,
          binding.functionDecl,
          scopes,
          structs,
          ctx
        );
      }
      const annotation = binding.annotation;
      if (
        annotation !== undefined &&
        typeof annotation !== "string" &&
        annotation.kind === "fnType"
      ) {
        return checkFnTypeCall(
          expression,
          expression.callee.name,
          annotation,
          scopes,
          structs,
          ctx
        );
      }
      // An object's name is its one instance, never a callable: the
      // singleton has exactly one instance, and the name binds to its
      // record — there is nothing to instantiate.
      if (binding.objectDecl !== undefined) {
        return fail(
          `The Tuff program calls '${expression.callee.name}', which is an object`,
          `An object's name binds to the object's record — the singleton always has exactly one instance, so there is nothing to instantiate, and the name is no function to call`,
          `Read the object's members through the name, or call a declared function`
        );
      }
      // A binding that resolves but is no callable: the call names a
      // value that holds no function, and a runtime throw is no
      // checking — the defect is a compile error here.
      return fail(
        `The Tuff program calls '${expression.callee.name}', which is not a function`,
        `A call invokes a callable — a declared fn, a binding carrying a function value, or a name bound to a function type — and '${expression.callee.name}' resolves to a binding that holds no function`,
        `Call a declared function, or bind the name to a function value before the call`
      );
    }
  }
  const callee = checkExpression(expression.callee, scopes, structs, ctx);
  if (!callee.isOk) return callee;
  for (const arg of expression.args) {
    const checked = checkExpression(arg, scopes, structs, ctx);
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

// A call through a binding annotated with a function type: the argument
// count must match the type's parameter count, and each argument is
// walked and checked against its parameter type. The binding carries no
// parameter names — a function type lists none — so the defect names the
// call and the argument's position.
function checkFnTypeCall(
  expression: CallExpression,
  calleeName: string,
  annotation: FnType,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.args.length !== annotation.params.length) {
    const given = expression.args.length;
    const expected = annotation.params.length;
    const givenWord = given === 1 ? "" : "s";
    const expectedWord = expected === 1 ? "" : "s";
    return fail(
      `The Tuff program calls '${calleeName}' with ${given} argument${givenWord} but its function type declares ${expected}`,
      `'${calleeName}' is bound to a function type taking ${expected} parameter${expectedWord}; a call must pass one argument per parameter`,
      `Call '${calleeName}' with ${expected} argument${expectedWord}, or change the binding's function type`
    );
  }
  for (let i = 0; i < annotation.params.length; i++) {
    const arg = expression.args[i] as Expression;
    const paramType = annotation.params[i] as BaseType;
    const argType = checkExpression(arg, scopes, structs, ctx);
    if (!argType.isOk) return argType;
    const argCheck = checkAnnotationWithHead(
      `The Tuff program passes argument ${i + 1} to '${calleeName}'`,
      paramType,
      arg,
      argType.value,
      scopes
    );
    if (!argCheck.isOk) return argCheck;
  }
  return { isOk: true, value: undefined };
}

// A function call: the argument count must match the parameter count, and
// each argument is walked and checked against its parameter's type using
// the same rules a let annotation applies. The call's value is the
// function's return value, a plain value.
function checkFunctionCall(
  expression: CallExpression,
  decl: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  if (expression.typeArgs !== undefined && decl.typeParams.length === 0) {
    const given = expression.typeArgs.length;
    const givenWord = given === 1 ? "" : "s";
    return fail(
      `The Tuff program passes ${given} type argument${givenWord} to '${decl.name}', which declares no type parameters`,
      `'${decl.name}' declares a concrete signature — no type parameters — so a call to it carries no type arguments`,
      `Remove the type arguments from the call, or declare type parameters on '${decl.name}'`
    );
  }
  if (expression.args.length !== decl.params.length) {
    const given = expression.args.length;
    const expected = decl.params.length;
    const givenWord = given === 1 ? "" : "s";
    const expectedWord = expected === 1 ? "" : "s";
    return fail(
      `The Tuff program calls '${decl.name}' with ${given} argument${givenWord} but it declares ${expected}`,
      `'${decl.name}' declares ${expected} parameter${expectedWord}; a call must pass one argument per parameter`,
      `Call '${decl.name}' with ${expected} argument${expectedWord}, or change its declaration`
    );
  }
  // A call to a function that declares type parameters instantiates
  // them — from the call's explicit type arguments, or inferred from
  // the arguments — and checks the arguments against the substituted
  // signature.
  if (decl.typeParams.length > 0) {
    return checkGenericCall(expression, decl, scopes, structs, ctx);
  }
  for (let i = 0; i < decl.params.length; i++) {
    const arg = expression.args[i] as Expression;
    const param = decl.params[i] as Parameter;
    const argType = checkExpression(arg, scopes, structs, ctx);
    if (!argType.isOk) return argType;
    const argCheck = checkAnnotation(
      param.name,
      param.type,
      arg,
      argType.value,
      scopes
    );
    if (!argCheck.isOk) return argCheck;
  }
  return { isOk: true, value: undefined };
}

// A generic call: every argument is walked first — inference reads
// the arguments' tags, and a nested generic call's stamp is written
// by its own check — then the declaration's type parameters are
// instantiated and the arguments are checked against the substituted
// signature. A type parameter no argument resolved stays unresolved:
// its positions go unchecked, like any other untypeable annotation,
// and the call stays untagged.
function checkGenericCall(
  expression: CallExpression,
  decl: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const argTypes: ValueType[] = [];
  for (const arg of expression.args) {
    const argType = checkExpression(arg, scopes, structs, ctx);
    if (!argType.isOk) return argType;
    argTypes.push(argType.value);
  }
  const instantiation = instantiateTypeParams(
    expression,
    decl,
    scopes,
    structs
  );
  if (!instantiation.isOk) return instantiation;
  const { given, unresolved } = instantiation.value;
  for (let i = 0; i < decl.params.length; i++) {
    const arg = expression.args[i] as Expression;
    const param = decl.params[i] as Parameter;
    const type = substituteTypeParams(param.type, decl.typeParams, given);
    if (containsTypeParam(type, unresolved)) continue;
    const argCheck = checkAnnotation(
      param.name,
      type,
      arg,
      argTypes[i] as ValueType,
      scopes
    );
    if (!argCheck.isOk) return argCheck;
  }
  // The call's stamp: the substituted return type when the
  // declaration annotates a return and the substitution resolved
  // every type parameter inside it.
  if (decl.returnType !== undefined) {
    const substituted = substituteTypeParams(
      decl.returnType,
      decl.typeParams,
      given
    );
    if (!containsTypeParam(substituted, unresolved)) {
      expression.instantiatedReturn = substituted;
    }
  }
  return { isOk: true, value: undefined };
}

// The instantiation: the call's explicit type arguments when it
// carries them — validated as concrete type names, one per declared
// parameter — or inference from the arguments at the type-parameter
// positions. The first argument at a position infers its parameter;
// a parameter no argument resolves infers nothing.
function instantiateTypeParams(
  expression: CallExpression,
  decl: FunctionDeclaration,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<Instantiation> {
  const given: (BaseType | undefined)[] = decl.typeParams.map(
    () => undefined
  );
  const typeArgs = expression.typeArgs;
  if (typeArgs !== undefined) {
    if (typeArgs.length !== decl.typeParams.length) {
      const givenCount = typeArgs.length;
      const expected = decl.typeParams.length;
      const givenWord = givenCount === 1 ? "" : "s";
      const expectedWord = expected === 1 ? "" : "s";
      return fail(
        `The Tuff program passes ${givenCount} type argument${givenWord} to '${decl.name}', which declares ${expected} type parameter${expectedWord}`,
        `'${decl.name}' declares ${expected} type parameter${expectedWord} — ${decl.typeParams.join(", ")} — and a call supplies either one type argument per parameter or none at all, so the arguments can infer them`,
        `Pass ${expected} type argument${expectedWord}, or omit the type arguments entirely`
      );
    }
    for (let i = 0; i < typeArgs.length; i++) {
      const valid = validateTypeArg(
        typeArgs[i] as BaseType,
        decl.name,
        structs,
        "the call infers them from its arguments"
      );
      if (!valid.isOk) return valid;
      given[i] = typeArgs[i];
    }
  } else {
    for (let i = 0; i < decl.params.length; i++) {
      const param = decl.params[i] as Parameter;
      if (typeof param.type !== "string" && param.type.kind === "structType") {
        const index = decl.typeParams.indexOf(param.type.name);
        if (index !== -1 && given[index] === undefined) {
          const inferred = inferTypeFrom(
            expression.args[i] as Expression,
            scopes
          );
          if (inferred !== undefined) given[index] = inferred;
        }
      }
    }
  }
  const unresolved = new Set(
    decl.typeParams.filter((_, i) => given[i] === undefined)
  );
  return { isOk: true, value: { given: given, unresolved: unresolved } };
}

// A member access: the object is walked; a string value's member must
// be length, its one member, and a struct value's member must be a
// field the value's struct declares — a name the value's type does not
// have would silently read undefined. A field the struct declares
// stamps the read with its instantiated type, so the read satisfies an
// annotation the field's type fits.
function checkMemberExpression(
  expression: MemberExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const object = checkExpression(expression.object, scopes, structs, ctx);
  if (!object.isOk) return object;
  if (isStringExpression(expression.object, scopes)) {
    if (expression.property !== "length") {
      return fail(
        `The Tuff program reads the member '${expression.property}' of a string value`,
        `A string value has one member, length, which yields its character count; '${expression.property}' is not length`,
        `Read the length member of the string, or remove the member access`
      );
    }
    return { isOk: true, value: undefined };
  }
  // A module record's member: the export list is the gate. The record
  // carries exactly the declarations the module's body marks out, so a
  // member outside the list is a defect the checker can see, named
  // against the list. A member read through a copy of the record stays
  // unchecked — the checker sees through no name — and the record's own
  // shape keeps the unexported declaration out of it at emission.
  if (expression.object.kind === "identifier") {
    const exports = lookup(expression.object.name, scopes)?.moduleExports;
    if (exports !== undefined) {
      if (!exports.includes(expression.property)) {
        const list =
          exports.length > 0
            ? exports.map((name) => `'${name}'`).join(", ")
            : "none";
        return fail(
          `The Tuff program reads the member '${expression.property}' of the module '${expression.object.name}', which does not export it`,
          `A module's record carries exactly the declarations its body marks out — the exports are the module's privacy surface — and '${expression.object.name}' exports ${list}; '${expression.property}' is not among them`,
          `Declare '${expression.property}' with out in the module, or read one of the module's exports`
        );
      }
      return { isOk: true, value: undefined };
    }
  }
  const structName = structOf(expression.object, scopes, structs);
  if (structName !== undefined) {
    const decl = structs.get(structName);
    if (decl !== undefined) {
      const field = decl.fields.find(
        (declared) => declared.name === expression.property
      );
      if (field === undefined) {
        return fail(
          `The Tuff program reads the unknown field '${expression.property}' of struct '${structName}'`,
          `A struct value only has the fields its declaration names; '${structName}' declares no field '${expression.property}'`,
          `Read a field '${structName}' declares, or declare the field in the struct`
        );
      }
      expression.fieldType = instantiatedFieldType(
        expression.object,
        field,
        decl,
        scopes
      );
    }
  }
  return { isOk: true, value: undefined };
}

// An index access: the object and the index are walked.
function checkIndexExpression(
  expression: IndexExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const object = checkExpression(expression.object, scopes, structs, ctx);
  if (!object.isOk) return object;
  const index = checkExpression(expression.index, scopes, structs, ctx);
  if (!index.isOk) return index;
  return { isOk: true, value: undefined };
}

// An array literal: every element is walked, and the literal must be
// homogeneous.
function checkArrayExpression(
  expression: ArrayLiteral,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  for (const element of expression.elements) {
    const checked = checkExpression(element, scopes, structs, ctx);
    if (!checked.isOk) return checked;
  }
  // Tuff arrays are homogeneous: every element must share one type.
  let firstKind: ElementKind | undefined;
  for (const element of expression.elements) {
    const kind = elementKind(element);
    if (kind === undefined) continue;
    if (firstKind === undefined) {
      firstKind = kind;
    } else if (kind !== firstKind) {
      return fail(
        `The Tuff array literal mixes element types: ${firstKind} and ${kind}`,
        "Tuff arrays are homogeneous — every element of an array must have the same type",
        "Give every element the same type, or split the values into separate arrays"
      );
    }
  }
  return { isOk: true, value: undefined };
}

// A struct literal: every field value is walked first (first-defect
// policy), keeping each value's type for the annotation check below; then
// the field list is matched against the struct declaration — no unknown
// field, no field initialized twice, no declared field left out — and
// each value is checked against its field's instantiated type with the
// same rules a let annotation applies. A generic struct's literal first
// instantiates the declaration's type parameters — from its own type
// arguments or by inference from the field initializers — and stamps
// the instantiation on the literal, so a binding it initializes carries
// it to its member reads.
function checkStructLiteralExpression(
  expression: StructLiteral,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const valueTypes: ValueType[] = [];
  for (const field of expression.fields) {
    const checked = checkExpression(field.value, scopes, structs, ctx);
    if (!checked.isOk) return checked;
    valueTypes.push(checked.value);
  }
  const decl = structs.get(expression.name);
  if (decl === undefined) {
    // prepareStructs already rejected unknown names; this is unreachable.
    return fail(
      `The Tuff program constructs the unknown struct '${expression.name}'`,
      "A struct literal's name must name a struct declared in the program; this one names none",
      "Declare the struct, or construct a value of a declared type"
    );
  }
  for (let i = 0; i < expression.fields.length; i++) {
    const field = expression.fields[i] as StructLiteralField;
    if (!decl.fields.some((declared) => declared.name === field.name)) {
      return fail(
        `The Tuff program initializes the unknown field '${field.name}' of struct '${decl.name}'`,
        `A struct literal may initialize only the fields its struct declares; '${decl.name}' declares no field '${field.name}'`,
        `Initialize only the fields '${decl.name}' declares, or declare the field in the struct`
      );
    }
    const twice = expression.fields.some(
      (other, j) => j !== i && other.name === field.name
    );
    if (twice) {
      return fail(
        `The Tuff program initializes the field '${field.name}' of struct '${decl.name}' twice`,
        "A struct literal initializes each field at most once; this literal initializes one twice",
        "Initialize each field once"
      );
    }
  }
  for (const declared of decl.fields) {
    if (!expression.fields.some((field) => field.name === declared.name)) {
      return fail(
        `The Tuff program's struct literal is missing the field '${declared.name}' of struct '${decl.name}'`,
        `A struct literal must initialize every field its struct declares; this literal omits '${decl.name}''s field '${declared.name}'`,
        `Initialize the field, or remove it from the '${decl.name}' declaration`
      );
    }
  }
  const instantiation = instantiateStructTypeParams(
    expression,
    decl,
    scopes,
    structs
  );
  if (!instantiation.isOk) return instantiation;
  const { given, unresolved } = instantiation.value;
  if (given.length > 0) {
    expression.instantiatedTypeArgs = given;
  }
  for (let i = 0; i < expression.fields.length; i++) {
    const field = expression.fields[i] as StructLiteralField;
    const declared = decl.fields.find(
      (declaredField) => declaredField.name === field.name
    ) as StructField;
    const fieldType = substituteTypeParams(
      declared.type,
      decl.typeParams,
      given
    );
    // A type parameter no initializer resolved leaves its field
    // unchecked, like any other untypeable position.
    if (containsTypeParam(fieldType, unresolved)) continue;
    const checked = checkAnnotationWithHead(
      `The Tuff program initializes the field '${field.name}' of struct '${decl.name}'`,
      fieldType,
      field.value,
      valueTypes[i],
      scopes
    );
    if (!checked.isOk) return checked;
  }
  return { isOk: true, value: undefined };
}

// An if expression: the three parts are walked first (first-defect
// policy), then the kind rules in kinds.ts check the condition and the
// branches. A pattern is-check's condition takes checkPatternIs's
// orchestrated path instead — the pattern's names bind in the then
// branch's scope, which the plain walk does not push.
function checkIfExpression(
  expression: IfExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const conditionExpr = expression.condition;
  if (conditionExpr.kind === "is" && conditionExpr.pattern !== undefined) {
    return checkPatternIs(
      expression,
      conditionExpr,
      conditionExpr.pattern,
      scopes,
      structs,
      ctx.dispatch
    );
  }
  const condition = checkExpression(conditionExpr, scopes, structs, ctx);
  if (!condition.isOk) return condition;
  const then = checkExpression(expression.then, scopes, structs, ctx);
  if (!then.isOk) return then;
  const alternative = checkExpression(expression.alternative, scopes, structs, ctx);
  if (!alternative.isOk) return alternative;
  const conditionChecked = checkIfCondition(expression.condition);
  if (!conditionChecked.isOk) return conditionChecked;
  const branchesChecked = checkIfBranches(
    expression.then,
    expression.alternative
  );
  if (!branchesChecked.isOk) return branchesChecked;
  return { isOk: true, value: undefined };
}
