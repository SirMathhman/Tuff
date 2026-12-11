import type {
  BaseType,
  CallExpression,
  Expression,
  FnType,
  FunctionDeclaration,
  Parameter,
} from "../ast.ts";
import { checkAnnotation, checkAnnotationWithHead } from "../annotations.ts";
import type { CheckResult } from "../kinds.ts";
import { fail } from "../kinds.ts";
import type { Binding, ValueType } from "../scopes.ts";
import { lookup, markMove } from "../scopes.ts";
import type { StructTable } from "../tables/structs.ts";
import type { Instantiation } from "./generics.ts";
import {
  containsTypeParam,
  inferTypeFrom,
  substituteTypeParams,
  validateTypeArg,
} from "./generics.ts";
import type { ExpressionDispatcher } from "./check-patterns.ts";

/**
 * Checks a call expression: the callee and its arguments are walked, and
 * an identifier callee that names a declared fn or a binding carrying a
 * function value is checked against its signature — arity and argument
 * types — while any other callee is walked as a value. An identifier
 * call's arguments that move a variable are marked moved. It recurses
 * through the expression dispatcher injected as a parameter, the
 * injection discipline of the block-expression bridge, keeping the
 * check family's graph acyclic.
 * @param expression - the call expression
 * @param scopes - the scope stack
 * @param structs - the struct table
 * @param dispatch - the expression dispatcher the callee and arguments recurse through
 * @returns the call's value type, or a check error
 */
export function checkCallExpression(
  expression: CallExpression,
  scopes: Map<string, Binding>[],
  structs: StructTable,
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const call = checkCalleeAndArgs(expression, scopes, structs, dispatch);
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
  dispatch: ExpressionDispatcher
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
          dispatch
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
          dispatch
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
  const callee = dispatch(expression.callee, scopes, structs);
  if (!callee.isOk) return callee;
  for (const arg of expression.args) {
    const checked = dispatch(arg, scopes, structs);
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
  dispatch: ExpressionDispatcher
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
    const argType = dispatch(arg, scopes, structs);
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
  dispatch: ExpressionDispatcher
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
    return checkGenericCall(expression, decl, scopes, structs, dispatch);
  }
  for (let i = 0; i < decl.params.length; i++) {
    const arg = expression.args[i] as Expression;
    const param = decl.params[i] as Parameter;
    const argType = dispatch(arg, scopes, structs);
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
  dispatch: ExpressionDispatcher
): CheckResult<ValueType> {
  const argTypes: ValueType[] = [];
  for (const arg of expression.args) {
    const argType = dispatch(arg, scopes, structs);
    if (!argType.isOk) return argType;
    argTypes.push(argType.value);
  }
  const instantiation = instantiateTypeParams(expression, decl, scopes, structs);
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