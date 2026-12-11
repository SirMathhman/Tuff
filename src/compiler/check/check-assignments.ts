import type {
  AssignExpression,
  BaseType,
  DerefExpression,
  Expression,
  FnType,
  Identifier,
  IndexExpression,
  MemberExpression,
  StructField,
} from "../ast.ts";
import type { CheckResult } from "../kinds.ts";
import {
  arrayKindOf,
  collapseTag,
  elementKind,
  fail,
  specificTagOf,
  tagOf,
} from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import {
  callableLookup,
  isStringExpression,
  lookup,
  markMove,
  structTypeArgsOf,
} from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import { structOf } from "../tables/structs.ts";
import {
  arrayElementKind,
  checkAnnotationWithHead,
  checkAssignmentAnnotation,
} from "../annotations.ts";
import { instantiatedFieldType } from "./generics.ts";
import type { ExpressionDispatcher } from "./check-patterns.ts";

// The assignment family, split from check-expressions.ts: the assignment
// dispatcher and its target place rules. The cluster recurses through
// the expression dispatcher injected as a parameter — the discipline the
// pattern checks follow — keeping the file-level import graph a DAG.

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

/**
 * The mutable-borrow `this` failure, the pair's borrow side: &mut's
 * target must be a variable, and this reads the program's live
 * top-level scope object — a value, not a variable. check-expressions.ts's
 * borrow check imports it; the pair's shared comment stands above.
 * @returns the failure result
 */
export function thisIsNotAVariable(): CheckResult<never> {
  return fail(
    "The Tuff program takes a mutable reference to this, which is not a variable",
    "A mutable reference (&mut) can be assigned through, so its target must be a variable; this reads the program's live top-level scope object — a value, not a variable",
    "Take the mutable reference of a let mut binding, or read the view through a shared borrow (&this)"
  );
}

/**
 * The use-after-move failure: a binding that transferred its array or
 * struct into another name holds nothing, and every use of it — read,
 * borrow, place, or pass — is this defect until reassignment revives it.
 * The assignment targets raise it, and check-expressions.ts's identifier
 * read and borrow checks import it.
 * @param name - the moved binding's name
 * @param movedInto - the name that received the value
 * @param action - the use being reported, for the message
 * @returns the failure result
 */
export function useOfMoved(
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
 * Assignment: each target kind checks its own place rules — name,
 * mutability, array kind, field mutability — in a helper of its own;
 * then the assigned value is walked and checked against the target's
 * declared type, if any. The value walk recurses through the expression
 * dispatcher injected as a parameter — the discipline the pattern checks
 * follow — keeping the file-level import graph a DAG.
 * @param expression - the assignment expression
 * @param scopes - the scope stack, for the target and value walks
 * @param structs - the program's struct table
 * @param dispatch - the expression dispatcher, for the value walk
 * @returns a failure on the first defect, otherwise success
 */
export function checkAssignExpression(
  expression: AssignExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const target = expression.target;
  // A deref target's operand type is resolved once here and reused for the
  // annotation check, which reaches the borrowed variable through it.
  let derefOperand: ValueType | undefined;
  // A member target's resolved field travels to the declared-type check
  // that runs after the assigned value is walked.
  let memberTarget: MemberAssignTarget | undefined;
  if (target.kind === "deref") {
    const deref = checkDerefTarget(target, scopes, structs, dispatch);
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
      dispatch
    );
    if (!checked.isOk) return checked;
  } else if (target.kind === "member") {
    const checked = checkMemberTarget(target, scopes, structs);
    if (!checked.isOk) return checked;
    memberTarget = checked.value;
  } else {
    return notAVariable();
  }
  const value = dispatch(expression.value, scopes, structs);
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
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const operandType = dispatch(target.operand, scopes, structs);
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
  dispatch: ExpressionDispatcher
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
    const index = dispatch(target.index, scopes, structs);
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
  const index = dispatch(target.index, scopes, structs);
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
