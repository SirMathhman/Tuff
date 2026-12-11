import type {
  ArrayLiteral,
  AssignExpression,
  BaseType,
  BinaryExpression,
  BlockExpression,
  BorrowExpression,
  CaseClause,
  CallExpression,
  DerefExpression,
  Expression,
  FnType,
  FunctionDeclaration,
  Identifier,
  IfExpression,
  IndexExpression,
  IsExpression,
  MatchExpression,
  MemberExpression,
  NamedViewExpression,
  Parameter,
  Statement,
  StructCase,
  StructDeclaration,
  StructField,
  StructLiteral,
  StructLiteralField,
  StructPattern,
  StructType,
  UnaryExpression,
} from "../ast.ts";
import type { CheckResult, ElementKind } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import type { StructTable } from "../structs.ts";
import { structOf } from "../structs.ts";
import { isQualified } from "../namespace.ts";
import {
  annotationText,
  checkAnnotation,
  checkAnnotationWithHead,
  checkAssignmentAnnotation,
  arrayElementKind,
  typeMatches,
} from "../annotations.ts";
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
  checkEqualityOperands,
  checkIfBranches,
  checkIfCondition,
  checkMatchArms,
  checkMatchExhaustive,
  checkMatchPatterns,
  checkOperandKinds,
  collapseTag,
  elementKind,
  fail,
  foldableValue,
  INTEGER_RANGES,
  isRefAnnotation,
  isStringAnnotation,
  specificTagOf,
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

// The checker context: the factory's two injected parameters, threaded
// through the per-kind helpers that recurse through the dispatcher or
// check a block's statements. The helpers hold no other state — scopes
// and structs travel as parameters — so the context is the whole of
// what the factory's closure used to carry.
interface CheckerContext {
  checkStatement: StatementChecker;
  registerFunctions: FunctionRegistrar;
}

/**
 * The resolved target of a member assignment: the declared field, the
 * name of the struct that declares it, and the field's instantiated type
 * for the declared-type check that runs after the value is walked — the
 * declared type itself for a struct that declares no type parameters, the
 * substituted type when the object's instantiation resolved the field's
 * parameters, and undefined when a substitution left one unresolved,
 * which leaves the assignment's field check unchecked.
 */
interface MemberAssignTarget {
  field: StructField;
  struct: string;
  checkType: BaseType | FnType | undefined;
}

// The assignment failures shared by every target kind: an undefined place
// name, an immutable place (a variable, an array element, or a struct
// field — the noun varies), and a target that is no place at all. Each
// returns CheckResult<never>, so any target helper can return it.
function undefinedPlaceName(name: string): CheckResult<never> {
  return fail(
    `The Tuff program assigns to an undefined name: '${name}'`,
    "Every name in a Tuff program must resolve to a let declaration in scope or to a name the runtime provides (process, args, NaN, Infinity); this name resolves to neither",
    "Declare the name with let before using it, or replace it with a name that resolves"
  );
}

function immutableVariable(name: string): CheckResult<never> {
  return fail(
    `The Tuff program assigns to the immutable variable '${name}'`,
    "Tuff bindings are immutable unless declared with let mut: a declaration without an initializer accepts one assignment as its initialization, and only a let mut binding can be assigned to again",
    "Declare the variable with let mut, or remove the assignment"
  );
}

function immutablePlace(name: string, noun: string): CheckResult<never> {
  return fail(
    `The Tuff program mutates a ${noun} of the immutable variable '${name}'`,
    `Tuff bindings are immutable unless declared with let mut; mutating a ${noun} of an immutable binding would change its value`,
    "Declare the variable with let mut, or remove the assignment"
  );
}

function notAVariable(): CheckResult<never> {
  return fail(
    "The Tuff program assigns to something that is not a variable",
    "Assignment targets are variables declared with let mut, mutable-reference dereferences (*y), elements of a let mut variable, and mut fields of a struct value held by a let mut variable",
    "Assign to a let mut variable, through a mutable reference, to an element of a let mut variable, or to a mut field of a struct value"
  );
}

// A member write whose value resolves to no struct: the field
// assignment targets a struct's field, and the scope view — or any
// other value that names no struct — has none.
function notAStructField(property: string): CheckResult<never> {
  return fail(
    `The Tuff program assigns to the field '${property}' of a value that is not a struct`,
    "A field assignment targets a field of a struct value; this value resolves to no struct",
    "Assign to a mut field of a struct value, or remove the assignment"
  );
}

// The `this` target failures: this reads the program's live top-level
// scope object — a value, not a variable or a place — so it can be
// neither assigned to nor mutably borrowed. Binding this is not the
// fix: a let, parameter, or fn named this fails at execution.
function thisIsNotAPlace(): CheckResult<never> {
  return fail(
    "The Tuff program assigns to this, which is not a place",
    "this reads the program's live top-level scope object; the view is a value, not a variable or a place, and no binding sits behind it to assign to",
    "Assign the binding the view shows — this.x = v is exactly x = v, under x's mutability rules — or assign to a let mut variable"
  );
}

function thisIsNotAVariable(): CheckResult<never> {
  return fail(
    "The Tuff program takes a mutable reference to this, which is not a variable",
    "A mutable reference (&mut) can be assigned through, so its target must be a variable; this reads the program's live top-level scope object — a value, not a variable",
    "Take the mutable reference of a let mut binding, or read the view through a shared borrow (&this)"
  );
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

// The use-after-move failure: a binding that transferred its array or
// struct into another name holds nothing, and every use of it — read,
// borrow, place, or pass — is this defect until reassignment revives it.
function useOfMoved(
  name: string,
  movedInto: string,
  action: string
): CheckResult<never> {
  return fail(
    `The Tuff program ${action} '${name}' after it moved into '${movedInto}'`,
    `Arrays and structs move: a let, an assignment, or a call transfers the value to its destination, and '${name}' holds nothing afterward — a moved binding is dead until it is reassigned`,
    `Read the value through '${movedInto}', which received it, or reassign '${name}' under a let mut to revive it`
  );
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

// The write-before-initialization failure: a place write — an element or
// a field — to a declaration written without an initializer stands
// before any assignment initializes it. Only a whole reassignment
// initializes a binding, and the binding holds no value for the place
// to write into. The place rides as a full phrase — "an element",
// "a field" — so the message reads with its article.
function writeBeforeAssigned(name: string, place: string): CheckResult<never> {
  return fail(
    `The Tuff program assigns to ${place} of '${name}' before any assignment initializes it`,
    `A let declaration written without an initializer holds no value until its first assignment — the assignment is what initializes it — and this write of ${place} of '${name}' stands before any assignment to it`,
    `Assign '${name}' before writing through it, or give the declaration an initializer`
  );
}

/**
 * Creates the expression checker, wired to checker.ts's statement checker
 * and function registrar. The block-expression bridge: a block expression's
 * statements are checked by the statement checker and its function
 * declarations are hoisted by the registrar, both reached through the
 * factory's parameters rather than an import. The parameters ride a
 * checker context built once and threaded through the per-kind helpers,
 * so the factory holds no state of its own — it returns the module-level
 * dispatcher wired to that context.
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
  };
  return {
    checkExpression: (
      expression: Expression,
      scopes: Map<string, Binding>[],
      structs: StructTable
    ) => checkExpression(expression, scopes, structs, ctx),
  };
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
    return checkAssignExpression(expression, scopes, structs, ctx);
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
    return checkMatchExpression(expression, scopes, structs, ctx);
  }
  if (expression.kind === "is") {
    return checkIsExpression(expression, scopes, structs, ctx);
  }
  return { isOk: true, value: undefined };
}

// Assignment: each target kind checks its own place rules — name,
// mutability, array kind, field mutability — in a helper of its own;
// then the assigned value is walked and checked against the target's
// declared type, if any.
function checkAssignExpression(
  expression: AssignExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const target = expression.target;
  // A deref target's operand type is resolved once here and reused for the
  // annotation check, which reaches the borrowed variable through it.
  let derefOperand: ValueType | undefined;
  // A member target's resolved field travels to the declared-type check
  // that runs after the assigned value is walked.
  let memberTarget: MemberAssignTarget | undefined;
  if (target.kind === "deref") {
    const deref = checkDerefTarget(target, scopes, structs, ctx);
    if (!deref.isOk) return deref;
    derefOperand = deref.value;
  } else if (target.kind === "identifier") {
    const checked = checkIdentifierTarget(target, scopes);
    if (!checked.isOk) return checked;
  } else if (target.kind === "index") {
    const checked = checkIndexTarget(
      target,
      expression.value,
      scopes,
      structs,
      ctx
    );
    if (!checked.isOk) return checked;
  } else if (target.kind === "member") {
    const checked = checkMemberTarget(target, scopes, structs);
    if (!checked.isOk) return checked;
    memberTarget = checked.value;
  } else {
    return notAVariable();
  }
  const value = checkExpression(expression.value, scopes, structs, ctx);
  if (!value.isOk) return value;
  // The annotation outlives the initializer: an assignment to an annotated
  // binding must satisfy it too, and assignment through a reference
  // (*y = v) reaches the borrowed variable's annotation.
  const annotation = checkAssignmentAnnotation(
    target,
    derefOperand,
    value.value,
    expression.value,
    scopes
  );
  if (!annotation.isOk) return annotation;
  // A field's instantiated type applies to a field assignment just as an
  // annotation applies to a binding: the assigned value must satisfy it.
  // An unresolved type parameter's field leaves the check unchecked.
  if (memberTarget !== undefined && memberTarget.checkType !== undefined) {
    const fieldCheck = checkAnnotationWithHead(
      `The Tuff program assigns to the field '${memberTarget.field.name}' of struct '${memberTarget.struct}'`,
      memberTarget.checkType,
      expression.value,
      value.value,
      scopes
    );
    if (!fieldCheck.isOk) return fieldCheck;
  }
  if (target.kind === "identifier") {
    const binding = lookup(target.name, scopes);
    if (binding !== undefined) {
      // Every check has passed: apply what the assignment stands for.
      // The target check decided the rule against the pre-assignment
      // state and left it standing for the value walk — the first
      // assignment initializes an uninitialized binding, and a
      // reassignment revives a moved one.
      if (!binding.initialized) binding.initialized = true;
      if (binding.movedInto !== undefined) binding.movedInto = undefined;
    }
    updateBindingAfterAssign(
      binding,
      value.value,
      expression.value,
      scopes,
      structs
    );
    // An assignment from a name transfers a movable value: the source
    // moves into the target that received it. A live borrow of the
    // source blocks the move.
    const marked = markMove(expression.value, target.name, scopes);
    if (!marked.isOk) return marked;
  }
  return { isOk: true, value: undefined };
}

// A deref target: *y = v walks the operand and requires a mutable
// reference; the reference's type is yielded for the annotation check.
function checkDerefTarget(
  target: DerefExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const operandType = checkExpression(target.operand, scopes, structs, ctx);
  if (!operandType.isOk) return operandType;
  if (operandType.value === undefined) {
    return fail(
      "The Tuff program assigns through a value that is not a reference",
      "Assigning through *y requires y to hold a reference; this value is not a reference",
      "Assign through a mutable reference, or to a variable declared with let mut"
    );
  }
  if (!operandType.value.mutable) {
    return fail(
      "The Tuff program assigns through a shared reference",
      "A shared reference (&) is read-only; only a mutable reference (&mut) can be assigned through",
      "Create the reference with &mut, or assign to the variable directly"
    );
  }
  return { isOk: true, value: operandType.value };
}

// An identifier target: the variable must exist and be let mut — an
// uninitialized declaration's first assignment excepted. The check
// decides the rule against the binding's pre-assignment state and
// mutates nothing: the assigned value is walked against the state the
// assignment stands against, where the binding is still moved or still
// uninitialized, so a self-read is the read-side defect.
// checkAssignExpression applies what the assignment stands for — the
// initialization or the revival — once every check has passed.
function checkIdentifierTarget(
  target: Identifier,
  scopes: Map<string, Binding>[]
): CheckResult<undefined> {
  if (target.name === "this") return thisIsNotAPlace();
  const binding = lookup(target.name, scopes);
  if (binding === undefined) return undefinedPlaceName(target.name);
  // A moved binding is revived by reassignment: the assignment
  // re-initializes it and it holds a value again. An immutable
  // binding cannot be revived, so the move's defect is reported.
  if (binding.movedInto !== undefined) {
    if (!binding.mutable) {
      return useOfMoved(target.name, binding.movedInto, "assigns to");
    }
    return { isOk: true, value: undefined };
  }
  // A declaration written without an initializer accepts one assignment
  // as its initialization — no let mut required. Every assignment after
  // the initializing one follows the mut rule.
  if (!binding.initialized) {
    return { isOk: true, value: undefined };
  }
  if (!binding.mutable) return immutableVariable(target.name);
  return { isOk: true, value: undefined };
}

// An index target: a plain variable's array must be a let mut
// variable whose element kind suits the assigned value; a reference
// binding decides its place by the reference, not the binding — a
// shared reference is read-only, like a deref target, and a mutable
// reference's element write is checked against the array the
// reference points at.
function checkIndexTarget(
  target: IndexExpression,
  value: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<undefined> {
  const object = target.object;
  if (object.kind !== "identifier") return notAVariable();
  if (object.name === "this") return thisIsNotAPlace();
  const binding = lookup(object.name, scopes);
  if (binding === undefined) return undefinedPlaceName(object.name);
  // An element write cannot revive a moved binding: only a whole
  // reassignment re-initializes it.
  if (binding.movedInto !== undefined) {
    return useOfMoved(
      object.name,
      binding.movedInto,
      "assigns to an element of"
    );
  }
  // An element write to a declaration written without an initializer
  // stands before any assignment initializes it: only a whole
  // reassignment initializes a binding, and no array stands here to
  // hold an element.
  if (!binding.initialized) {
    return writeBeforeAssigned(object.name, "an element");
  }
  if (binding.type !== undefined) {
    if (!binding.type.mutable) {
      return fail(
        `The Tuff program assigns to an element of '${object.name}' through a shared reference`,
        "A shared reference (&) is read-only; only a mutable reference (&mut) can be assigned through, and an element write reaches the pointee through it",
        "Create the reference with &mut, or assign to the array variable directly"
      );
    }
    const index = checkExpression(target.index, scopes, structs, ctx);
    if (!index.isOk) return index;
    // The pointee array's kind decides the assigned value's kind,
    // when the reference records the variable it borrows and that
    // binding reveals a kind; a snapshot borrow reveals none, and
    // the checker rejects only defects it can see.
    const borrowed = binding.type.borrowedFrom;
    const aliased =
      borrowed !== undefined ? lookup(borrowed, scopes) : undefined;
    if (aliased !== undefined && aliased.arrayKind !== undefined) {
      const valueKind = elementKind(value);
      if (valueKind !== undefined && valueKind !== aliased.arrayKind) {
        return fail(
          `The Tuff program assigns a value of type ${valueKind} to the ${aliased.arrayKind} array '${borrowed}' that '${object.name}' points at`,
          "Tuff arrays are homogeneous — every element of an array must have the same type",
          "Assign a value of the array's type, or point at an array of the value's type"
        );
      }
    }
    return { isOk: true, value: undefined };
  }
  if (!binding.mutable) return immutablePlace(object.name, "element");
  const index = checkExpression(target.index, scopes, structs, ctx);
  if (!index.isOk) return index;
  if (binding.arrayKind !== undefined) {
    const valueKind = elementKind(value);
    if (valueKind !== undefined && valueKind !== binding.arrayKind) {
      return fail(
        `The Tuff program assigns a value of type ${valueKind} to the ${binding.arrayKind} array '${object.name}'`,
        "Tuff arrays are homogeneous — every element of an array must have the same type",
        "Assign a value of the array's type, or build a new array of the value's type"
      );
    }
  }
  return { isOk: true, value: undefined };
}

// A member target: a field of a struct value follows the same
// mutability rule as an array element — the place holding the value must
// be a let mut variable, and the field's own declaration must say mut.
// The place must be a plain variable, mirroring the index target's rule.
function checkMemberTarget(
  target: MemberExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): CheckResult<MemberAssignTarget> {
  const object = target.object;
  if (object.kind !== "identifier") return notAVariable();
  // The view is no binding: a member write through the name "this"
  // mirrors the read path's special case, and the view names no
  // struct — the write joins the member-write family rather than the
  // undefined-name family, whose fix advice leads nowhere for the
  // view.
  if (object.name === "this") return notAStructField(target.property);
  const binding = lookup(object.name, scopes);
  if (binding === undefined) return undefinedPlaceName(object.name);
  if (binding.movedInto !== undefined) {
    return useOfMoved(
      object.name,
      binding.movedInto,
      "assigns to a field of"
    );
  }
  // A field write to a declaration written without an initializer
  // stands before any assignment initializes it: only a whole
  // reassignment initializes a binding, and no struct value stands here
  // to hold the field.
  if (!binding.initialized) {
    return writeBeforeAssigned(object.name, "a field");
  }
  if (!binding.mutable) return immutablePlace(object.name, "field");
  const structName = structOf(object, scopes, structs);
  const decl =
    structName === undefined ? undefined : structs.get(structName);
  if (decl === undefined) return notAStructField(target.property);
  const field = decl.fields.find(
    (declared) => declared.name === target.property
  );
  if (field === undefined) {
    return fail(
      `The Tuff program assigns to the unknown field '${target.property}' of struct '${decl.name}'`,
      `A struct value only has the fields its declaration names; '${decl.name}' declares no field '${target.property}'`,
      `Assign to a field '${decl.name}' declares, or declare the field in the struct`
    );
  }
  if (!field.mutable) {
    return fail(
      `The Tuff program assigns to the immutable field '${field.name}' of struct '${decl.name}'`,
      `A struct field is assignable only when its declaration marks it mut; '${decl.name}' declares '${field.name}' without mut`,
      `Declare the field with mut, or remove the assignment`
    );
  }
  return {
    isOk: true,
    value: {
      field: field,
      struct: decl.name,
      checkType: instantiatedFieldType(object, field, decl, scopes),
    },
  };
}

// Apply an assignment's effects to a variable binding: the type, array
// kind, and tag follow the assigned value, except what the binding's
// annotation decides — a specific integer annotation pins the tag, and an
// array annotation's element kind stands; everything else follows the
// value. A missing binding (impossible for a checked identifier target)
// is a no-op.
function updateBindingAfterAssign(
  binding: Binding | undefined,
  valueType: ValueType,
  value: Expression,
  scopes: Map<string, Binding>[],
  structs: StructTable
): void {
  if (binding === undefined) return;
  const specific = specificTagOf(
    typeof binding.annotation === "string" ? binding.annotation : undefined
  );
  binding.type = valueType;
  binding.arrayKind = arrayElementKind(binding.annotation) ?? arrayKindOf(value);
  binding.tag =
    specific ?? collapseTag(tagOf(value, (n) => lookup(n, scopes)?.tag, callableLookup(scopes)));
  // A function value carries its declaration through assignment, like an
  // annotation: an assigned function name rebinds the declaration;
  // anything else leaves the binding without one. A struct value likewise
  // carries its struct through assignment, and string-ness follows the
  // assigned value: a string leaves the name a string, anything else
  // leaves it one no longer.
  binding.functionDecl =
    value.kind === "identifier"
      ? lookup(value.name, scopes)?.functionDecl
      : undefined;
  binding.structName = structOf(value, scopes, structs);
  // A struct value carries its instantiation through assignment like
  // its struct name: a generic literal's stamp rebinds the parameters,
  // a generic name rebinds theirs, and anything else leaves the binding
  // without an instantiation.
  binding.structTypeArgs = structTypeArgsOf(value, scopes);
  binding.isString = isStringExpression(value, scopes);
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
      ctx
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

// An if whose condition is a pattern is-check: the operand is walked
// and gated like the is-check's, the target must be a struct the table
// declares, and every entry names a declared field. The entries'
// bindings then stand in a scope of their own — pushed for the then
// branch and popped unconditionally, mirroring the block statement —
// so the alternative walks outside it, where each binding is the
// unknown name it always was. The kind rules in kinds.ts close the
// expression.
function checkPatternIs(
  expression: IfExpression,
  cond: IsExpression,
  pattern: StructPattern,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const operand = checkExpression(cond.operand, scopes, structs, ctx);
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
  const then = checkExpression(expression.then, scopes, structs, ctx);
  scopes.pop();
  if (!then.isOk) return then;
  // The alternative walks outside the pushed scope: a binding read
  // there is the unknown name it always was.
  const alternative = checkExpression(
    expression.alternative,
    scopes,
    structs,
    ctx
  );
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

// A match expression: the scrutinee and every case body are walked first
// (first-defect policy), then the kind rules in kinds.ts check the
// patterns against the scrutinee, the arms' shared kind, and the
// wildcard requirement. A struct case's body walks in a scope of its
// entries' bindings — pushed and popped unconditionally, like an
// is-pattern's — and the coverage its struct cases decide for the
// wildcard requirement is computed here, the scopes deciding the
// scrutinee's annotation.
function checkMatchExpression(
  expression: MatchExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const scrutinee = checkExpression(expression.scrutinee, scopes, structs, ctx);
  if (!scrutinee.isOk) return scrutinee;
  for (const clause of expression.cases) {
    if (clause.pattern.kind === "structCase") {
      const caseChecked = checkStructCase(
        clause.pattern,
        clause.body,
        expression.scrutinee,
        scopes,
        structs,
        ctx
      );
      if (!caseChecked.isOk) return caseChecked;
      continue;
    }
    const body = checkExpression(clause.body, scopes, structs, ctx);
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
  ctx: CheckerContext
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
  const bodyChecked = checkExpression(body, scopes, structs, ctx);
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

// An is type-check: the operand is walked. The check itself is a runtime
// predicate, so no kind rule applies — every operand kind suits every
// type name, and an untypeable operand is checked when the program runs.
// The one compile-time decision is the type-argument gate: the runtime
// erases a generic's arguments to the struct's name, so the arguments an
// is-check target writes are decided here, against the operand's known
// instantiation.
function checkIsExpression(
  expression: IsExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  ctx: CheckerContext
): CheckResult<ValueType> {
  const operand = checkExpression(expression.operand, scopes, structs, ctx);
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