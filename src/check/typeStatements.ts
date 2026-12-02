import type { ArrayNode, Expr, LoopBody, ReferenceNode, Stmt, ValueNode } from "../shared/ast";
import { unknownName, type ProjectError } from "../shared/errors";
import { walkFields } from "../shared/fields";
import { bodyScope } from "../shared/scope";
import { err, ok, type Result } from "../shared/result";
import { isArrayType, isNamedType, isRefType, isStructType, sameTy, tyText, type ArrayType, type Ty } from "../shared/types";
import { checkStructDecl } from "./typeStructs";
import { bindFn, bindName, inScope, joinBranches, kindMismatch, lookup, lookupBinding, lookupFn, noteOuterWrite, resolveTy, lookupStruct, scopeIndexOf, typeError, type Branch, type Checker, type FnFrame, type FnSig, type Typed } from "./typeState";

// The type of '&x' or '&mut x': a reference to a variable of scalar type. A reference to anything else is untyped here.
function referenceType(c: Checker, node: ReferenceNode): Typed {
  const target = lookup(c, node.name);
  return typeof target === "string" ? { target, mutable: node.mutable } : undefined;
}

export function checkExprs(c: Checker, nodes: readonly Expr[]): Result<void, ProjectError> {
  for (const node of nodes) {
    const result = c.rules.expr(c, node);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

// The type of an array literal: an array of its common element type and its length. Elements with no known type
// adopt the type of the others, and an untyped array has no type here.
export function checkArray(c: Checker, node: ArrayNode): Result<Typed, ProjectError> {
  const elements: Branch[] = [];
  for (const element of node.elements) {
    const type = element.kind === "array" ? checkArray(c, element) : c.rules.expr(c, element);
    if (!type.ok) return type;
    elements.push({ node: element, type: type.value });
  }
  const common = joinBranches(elements, "elements of the array");
  if (!common.ok || common.value === undefined) return common;
  return ok({ element: common.value, length: node.elements.length });
}

export function checkLoopBody(c: Checker, body: LoopBody): Result<void, ProjectError> {
  return inScope(c, (): Result<void, ProjectError> => {
    const statements = checkStatements(c, body.statements);
    if (!statements.ok) return statements;
    if (body.trailing === undefined) return ok(undefined);
    const trailing = c.rules.expr(c, body.trailing);
    return trailing.ok ? ok(undefined) : trailing;
  });
}

export function checkStatements(c: Checker, statements: readonly Stmt[]): Result<void, ProjectError> {
  for (const statement of statements) {
    const result = checkStatement(c, statement);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

export function checkStatement(c: Checker, statement: Stmt): Result<void, ProjectError> {
  switch (statement.kind) {
    case "let":
      return checkLet(c, statement);
    case "assign":
      return checkAssign(c, statement);
    case "break":
      return checkBreak(c, statement.value);
    case "block":
      return inScope(c, () => checkStatements(c, statement.statements));
    case "if":
      return checkIfStatement(c, statement.condition, statement.then, statement.otherwise);
    case "while":
      return checkWhile(c, statement.condition, statement.body);
    case "fn":
      return checkFn(c, statement);
    case "struct":
      return checkStructDecl(c, statement);
  }
}

// The default type of an unannotated binding whose initializer has no known type: I32, or for an array, an array of
// I32 elements with the same length (nested arrays default the same way).
function defaultType(init: ArrayNode | Expr | ReferenceNode): Ty {
  if (init.kind !== "array") return "I32";
  return defaultArrayType(init);
}

function defaultArrayType(node: ArrayNode): ArrayType {
  const nested = node.elements.filter((element): element is ArrayNode => element.kind === "array");
  const first = nested[0];
  const element: Ty = first !== undefined && nested.length === node.elements.length ? defaultArrayType(first) : "I32";
  return { element, length: node.elements.length };
}

// A binding takes the type of its annotation or of its initializer. An unannotated one with no known type takes its
// default type, and its run-time check then applies to integer values only.
function checkLet(c: Checker, statement: Extract<Stmt, { kind: "let" }>): Result<void, ProjectError> {
  const init = statement.init;
  let annotation: Ty | undefined;
  if (statement.annotation !== undefined) {
    const resolved = resolveTy(c, statement.annotation);
    if (!resolved.ok) return resolved;
    annotation = resolved.value;
  }
  let initType: Typed;
  if (init.kind === "array") {
    const elements = checkArray(c, init);
    if (!elements.ok) return elements;
    initType = elements.value;
  } else if (init.kind === "reference") {
    initType = referenceType(c, init);
  } else {
    const value = c.rules.expr(c, init, typeof annotation === "string" ? annotation : undefined);
    if (!value.ok) return value;
    initType = value.value;
  }
  if (annotation !== undefined && initType !== undefined && !sameTy(annotation, initType)) {
    return typeError(
      `cannot initialise ${JSON.stringify(statement.name)} of type ${tyText(annotation)} with a ${tyText(initType)} value`,
      "A variable declared with a type keeps that type, so its initial value must have the same type.",
      `Give the value type ${tyText(annotation)}, or change the annotation to ${tyText(initType)}.`,
    );
  }
  const defaulted = annotation === undefined && initType === undefined && init.kind !== "reference";
  if (defaulted) c.types.set(statement, "I32");
  bindName(c, statement.name, annotation ?? initType ?? (defaulted ? defaultType(init) : undefined), defaulted);
  return ok(undefined);
}

function checkAssign(c: Checker, statement: Extract<Stmt, { kind: "assign" }>): Result<void, ProjectError> {
  const indexes = checkExprs(c, statement.indexes);
  if (!indexes.ok) return indexes;
  // A write through a reference may reach any scope, so it counts as a write to the outermost one.
  if (statement.throughReference) noteOuterWrite(c, 0);
  else {
    const index = scopeIndexOf(c, statement.name);
    if (index !== undefined) noteOuterWrite(c, index);
  }
  let valueType: Typed;
  if (statement.value.kind === "array") {
    const elements = checkArray(c, statement.value);
    if (!elements.ok) return elements;
    valueType = elements.value;
  } else {
    const value = c.rules.expr(c, statement.value);
    if (!value.ok) return value;
    valueType = value.value;
  }
  const target = assignTarget(c, statement, valueType);
  if (!target.ok) return target;
  const type = target.value;
  if (type !== undefined && valueType !== undefined && !sameTy(type, valueType)) {
    return typeError(
      `cannot assign a ${tyText(valueType)} value to ${JSON.stringify(statement.name)} of type ${tyText(type)}`,
      "A variable keeps the type it was declared with, so a value of another type cannot replace it.",
      `Assign a value of type ${tyText(type)}, or declare a new variable of type ${tyText(valueType)}.`,
    );
  }
  if (type !== undefined) c.types.set(statement, type);
  return ok(undefined);
}

// The type the assigned value must have: the target of a write through a '*mut' reference, the element type an
// indexed write reaches, or the type of a whole variable. A write through a shared reference is an error here, and a
// defaulted variable takes a boolean at run time.
function assignTarget(c: Checker, statement: Extract<Stmt, { kind: "assign" }>, valueType: Typed): Result<Typed, ProjectError> {
  if (statement.throughReference) {
    const pointer = lookup(c, statement.name);
    if (pointer === undefined || !isRefType(pointer)) return ok(undefined);
    if (!pointer.mutable) {
      return typeError(
        `cannot assign through immutable reference ${JSON.stringify(statement.name)}`,
        "A reference made with '&' reads only, so writing through it would change a value it was not granted.",
        `Declare the reference as '*mut' with '&mut' to write through it.`,
      );
    }
    return ok(pointer.target);
  }
  const found = lookupBinding(c, statement.name);
  if (found?.defaulted && valueType === "Bool") return ok(undefined);
  let type: Typed = found?.type;
  for (let depth = 0; depth < statement.indexes.length; depth++) {
    if (type === undefined || !isArrayType(type)) return ok(undefined);
    type = type.element;
  }
  // Each field along the path must be declared mut, so the write reaches a mutable field of a struct.
  for (const field of statement.fields) {
    if (type === undefined || !isStructType(type)) return ok(undefined);
    const declared = type.fields.find((candidate) => candidate.name === field);
    if (declared === undefined) {
      return typeError(
        `struct ${type.struct} has no field ${JSON.stringify(field)}`,
        "A field can be written only if the struct declares it.",
        "Write a field the struct declares.",
      );
    }
    if (!declared.mutable) {
      return typeError(
        `field ${JSON.stringify(field)} of ${type.struct} is not mut`,
        "A field is written only when it is declared mut, and the struct variable is let mut.",
        `Declare the field as 'mut ${field}' in struct ${type.struct}.`,
      );
    }
    type = declared.type;
  }
  return ok(type);
}

// A break's value flows out of the innermost loop, which collects it for the loop's type.
function checkBreak(c: Checker, valueNode: Expr | undefined): Result<void, ProjectError> {
  if (valueNode === undefined) return ok(undefined);
  const value = c.rules.expr(c, valueNode);
  if (!value.ok) return value;
  c.loops[c.loops.length - 1]?.push({ node: valueNode, type: value.value });
  return ok(undefined);
}

function checkIfStatement(c: Checker, conditionNode: Expr, thenNode: Stmt, elseNode: Stmt | undefined): Result<void, ProjectError> {
  const condition = c.rules.expr(c, conditionNode);
  if (!condition.ok) return condition;
  const thenBranch = inScope(c, () => checkStatement(c, thenNode));
  if (!thenBranch.ok) return thenBranch;
  if (elseNode === undefined) return ok(undefined);
  return inScope(c, () => checkStatement(c, elseNode));
}

// A while collects no break values, so a break inside it does not reach an enclosing loop.
function checkWhile(c: Checker, conditionNode: Expr, body: Stmt): Result<void, ProjectError> {
  const condition = c.rules.expr(c, conditionNode);
  if (!condition.ok) return condition;
  c.loops.push([]);
  const checked = inScope(c, () => checkStatement(c, body));
  c.loops.pop();
  return checked;
}

// A value passed to a call or returned by a function: an array, a reference, or an expression.
export function checkArgument(c: Checker, node: ValueNode): Result<Typed, ProjectError> {
  if (node.kind === "array") return checkArray(c, node);
  if (node.kind === "reference") return ok(referenceType(c, node));
  return c.rules.expr(c, node);
}

// A function's body is checked with its parameters in scope. A written return type must match the body; without one,
// the body's type is the return type.
function checkFn(c: Checker, statement: Extract<Stmt, { kind: "fn" }>): Result<void, ProjectError> {
  const params: Ty[] = [];
  for (const param of statement.params) {
    const resolved = resolveTy(c, param.type);
    if (!resolved.ok) return resolved;
    params.push(resolved.value);
  }
  // A return type that names the function itself is the struct its body's 'this' builds, so it is found from the body.
  const namesItself = statement.returnType !== undefined && isNamedType(statement.returnType) && statement.returnType.named === statement.name;
  let annotation: Ty | undefined;
  if (statement.returnType !== undefined && !namesItself) {
    const resolved = resolveTy(c, statement.returnType);
    if (!resolved.ok) return resolved;
    annotation = resolved.value;
  }
  const sig: FnSig = { params, returnType: annotation };
  bindFn(c, statement.name, sig);
  const depth = c.scopes.length;
  const frame: FnFrame = { name: statement.name, namesItself, struct: undefined, passMembers: undefined, depth, bodyScope: bodyScope(statement.body.kind === "block", depth, depth + 1), sig };
  const checkBody = (): Result<Typed, ProjectError> => {
    frame.passMembers = undefined;
    c.fnFrames.push(frame);
    const result = inScope(c, (): Result<Typed, ProjectError> => {
      statement.params.forEach((param, index) => bindName(c, param.name, params[index]));
      return checkArgument(c, statement.body);
    });
    c.fnFrames.pop();
    return result;
  };
  let body = checkBody();
  // A body that returns its own struct is checked again once its 'this' has fixed that struct, so that the recursive calls
  // in it, which were untyped the first time, have the struct as their type.
  if (namesItself && body.ok && frame.struct !== undefined) {
    sig.returnType = frame.struct;
    body = checkBody();
  }
  if (!body.ok) return body;
  if (namesItself) {
    if (body.value === undefined || !isStructType(body.value) || body.value.struct !== statement.name) {
      return typeError(
        `the body of ${JSON.stringify(statement.name)} is not a struct named ${statement.name}, but its return type is ${statement.name}`,
        "A function that returns its own name returns the struct that its body's 'this' builds, which is named after the function.",
        `End the body with 'this' inside ${statement.name}, or change the return type.`,
      );
    }
    annotation = body.value;
    sig.returnType = body.value;
    c.types.set(statement, body.value);
  }
  const kind = annotation !== undefined && body.value === undefined ? kindMismatch(statement.body, annotation) : undefined;
  if (annotation !== undefined && kind !== undefined) {
    return typeError(
      `the body of ${JSON.stringify(statement.name)} is ${kind}, but its return type is ${tyText(annotation)}`,
      "A function returns the type it declares, so its body must have that kind.",
      `Make the body return ${tyText(annotation)}, or change the return type.`,
    );
  }
  if (annotation !== undefined && body.value !== undefined && !sameTy(annotation, body.value)) {
    return typeError(
      `the body of ${JSON.stringify(statement.name)} has type ${tyText(body.value)}, but its return type is ${tyText(annotation)}`,
      "A function returns the type it declares, so its body must have that type.",
      `Make the body return ${tyText(annotation)}, or change the return type to ${tyText(body.value)}.`,
    );
  }
  if (annotation === undefined) sig.returnType = body.value;
  return ok(undefined);
}

// A call has the return type of the function it names, once its arguments match the parameter types.
export function checkCall(c: Checker, name: string, args: readonly ValueNode[]): Result<Typed, ProjectError> {
  const sig = lookupFn(c, name);
  if (sig === undefined) {
    return err({
      code: "name",
      what: `unknown function ${JSON.stringify(name)}`,
      where: "typeStatements.ts: checkCall",
      why: "A call may refer only to a function declared earlier in the same scope or an enclosing one, and no such function exists.",
      how: `Declare the function with 'fn' before calling it.`,
    });
  }
  return checkCallSig(c, name, sig, args);
}

// A method call 'RECEIVER.NAME(ARGS)': the receiver is a struct with a member NAME, and the call is checked as a call of it.
export function checkMethodCall(c: Checker, receiver: Expr, name: string, args: readonly ValueNode[]): Result<Typed, ProjectError> {
  const receiverType = c.rules.expr(c, receiver);
  if (!receiverType.ok) return receiverType;
  const type = receiverType.value;
  if (type === undefined) return ok(undefined);
  if (!isStructType(type)) {
    return typeError(`${tyText(type)} has no functions, so ${JSON.stringify(name)} cannot be called`, "Only a struct declared by 'this' has member functions.", "Call a function of a struct value.");
  }
  const member = type.members.find((candidate) => candidate.name === name);
  if (member === undefined) {
    return typeError(`struct ${type.struct} has no function ${JSON.stringify(name)}`, "A method call calls a function declared in the block of the struct's 'this'.", "Call a function the struct declares.");
  }
  return checkCallSig(c, name, member.sig, args);
}

// Checks the arguments of a call against the parameters of a function, and yields the function's return type.
export function checkCallSig(c: Checker, name: string, sig: FnSig, args: readonly ValueNode[]): Result<Typed, ProjectError> {
  // A call writes whatever the function writes outside itself, so the caller writes it too.
  if (sig.writesOuter !== undefined) noteOuterWrite(c, sig.writesOuter);
  if (args.length !== sig.params.length) {
    return typeError(
      `the call to ${JSON.stringify(name)} gives ${args.length} arguments, but it takes ${sig.params.length}`,
      "A call passes exactly one argument for each parameter of the function.",
      `Pass ${sig.params.length} arguments.`,
    );
  }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const paramType = sig.params[index];
    if (arg === undefined || paramType === undefined) continue;
    const argType = arg.kind === "array" || arg.kind === "reference" ? checkArgument(c, arg) : c.rules.expr(c, arg, typeof paramType === "string" ? paramType : undefined);
    if (!argType.ok) return argType;
    const argKind = argType.value === undefined ? kindMismatch(arg, paramType) : undefined;
    if (argKind !== undefined) {
      return typeError(
        `argument ${index + 1} of ${JSON.stringify(name)} is ${argKind}, but the parameter has type ${tyText(paramType)}`,
        "An argument must have the type of the parameter it is passed to.",
        `Pass a value of type ${tyText(paramType)}.`,
      );
    }
    if (argType.value !== undefined && !sameTy(paramType, argType.value)) {
      return typeError(
        `argument ${index + 1} of ${JSON.stringify(name)} has type ${tyText(argType.value)}, but the parameter has type ${tyText(paramType)}`,
        "An argument must have the type of the parameter it is passed to.",
        `Pass a value of type ${tyText(paramType)}.`,
      );
    }
  }
  return ok(sig.returnType);
}

// A struct literal has its struct's type, once it names a declared struct and gives each of its fields once, with a value
// of the field's type.
export function checkStructLiteral(c: Checker, name: string, fields: readonly { readonly name: string; readonly value: ValueNode }[]): Result<Typed, ProjectError> {
  const struct = lookupStruct(c, name);
  if (struct === undefined) {
    return err({
      code: "name",
      what: `unknown struct ${JSON.stringify(name)}`,
      where: "typeStatements.ts: checkStructLiteral",
      why: "A struct literal names a struct declared before it is used.",
      how: `Declare struct ${name} before building it.`,
    });
  }
  const given = new Set<string>();
  for (const field of fields) {
    const declared = struct.fields.find((candidate) => candidate.name === field.name);
    if (declared === undefined) {
      return typeError(`struct ${name} has no field ${JSON.stringify(field.name)}`, "A literal gives only the fields the struct declares.", "Remove the field, or declare it in the struct.");
    }
    if (given.has(field.name)) {
      return typeError(`field ${JSON.stringify(field.name)} is given twice in the literal of ${name}`, "Each field is given once, so the value of a field is unambiguous.", "Remove one of the two values.");
    }
    given.add(field.name);
    const value = field.value.kind === "array" || field.value.kind === "reference" ? checkArgument(c, field.value) : c.rules.expr(c, field.value, typeof declared.type === "string" ? declared.type : undefined);
    if (!value.ok) return value;
    const kind = value.value === undefined ? kindMismatch(field.value, declared.type) : undefined;
    if (kind !== undefined) {
      return typeError(`field ${JSON.stringify(field.name)} of ${name} is ${kind}, but the field has type ${tyText(declared.type)}`, "A field's value must have the field's type.", `Give the field a value of type ${tyText(declared.type)}.`);
    }
    if (value.value !== undefined && !sameTy(declared.type, value.value)) {
      return typeError(`field ${JSON.stringify(field.name)} of ${name} has type ${tyText(declared.type)}, but the value has type ${tyText(value.value)}`, "A field's value must have the field's type.", `Give the field a value of type ${tyText(declared.type)}.`);
    }
  }
  for (const declared of struct.fields) {
    if (!given.has(declared.name)) {
      return typeError(`the literal of ${name} lacks the field ${JSON.stringify(declared.name)}`, "A struct literal gives every field of the struct.", `Give a value for ${declared.name}.`);
    }
  }
  return ok(struct);
}

// A field read has the type of the field it reaches, walking the fields from a variable.
export function checkFieldRead(c: Checker, name: string, fields: readonly string[]): Result<Typed, ProjectError> {
  if (lookupBinding(c, name) === undefined) {
    return err(unknownName(name, "typeStatements.ts: checkFieldRead", { isFunction: lookupFn(c, name) !== undefined, declare: "let" }));
  }
  return walkFieldTypes(lookup(c, name), fields);
}

// The type reached by following the fields from a value of the given type. An untyped value stays untyped.
export function walkFieldTypes(start: Typed, fields: readonly string[]): Result<Typed, ProjectError> {
  return walkFields(start, fields, (type: Typed, field: string): Result<Typed, ProjectError> => {
    if (type === undefined) return ok(undefined);
    if (!isStructType(type)) {
      return typeError(`${tyText(type)} has no fields, so ${JSON.stringify(field)} cannot be read`, "Only a struct has fields.", "Read a field of a struct.");
    }
    const declared = type.fields.find((candidate) => candidate.name === field);
    if (declared === undefined) {
      return typeError(`struct ${type.struct} has no field ${JSON.stringify(field)}`, "A field can be read only if the struct declares it.", "Read a field the struct declares.");
    }
    return ok(declared.type);
  });
}
