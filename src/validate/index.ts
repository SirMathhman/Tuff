import type {
  Expression,
  Program,
} from "../ast.ts";
import {
  isTypeName,
  joinPath,
  typeNameToTuffType,
} from "../ast.ts";
import { type TuffError } from "../errors.ts";
import { isUnsignedInt, widenInt } from "../intwidth.ts";
import type { Result } from "../result.ts";
import { checkAssignmentTarget } from "./assignment.ts";
import { checkComparison } from "./comparison.ts";
import { makeValidatorRules } from "./statements.ts";
import {
  formatType,
  isArrayType,
  isFnScopeType,
  isGlobalScopeType,
  isIntType,
  isObjectType,
  isScopeType,
  isStructType,
  structError,
  typesEqual,
  typeMismatch,
  type FunctionSignature,
  type TuffType,
  type ValidateContext,
} from "./types.ts";
import { typesSatisfy } from "./helpers.ts";
import {
  validateQualifiedCall,
  validateQualifiedRef,
} from "./qualified.ts";

// The program and statement rules close over validateExpression below; the
// mutual recursion resolves because both sides are only invoked after every
// module has finished loading.
const { validateProgram } = makeValidatorRules(validateExpression);

/**
 * Validates a parsed program: every variable reference and assignment target must be declared beforehand and mutable when assigned, and every expression must respect the type rules.
 *
 * @param program - The program to validate.
 * @returns The same program on success, or a validate diagnostic at the first unresolved, non-mutable, or mistyped construct.
 * @purpose Catches name-related and type errors statically, before evaluation executes any arithmetic.
 */
export function validate(program: Program): Result<Program, TuffError> {
  // The root table doubles as the target of 'global.this' reads and writes:
  // it is created here and threaded down so inner scopes never mistake their
  // own bindings for top-level ones.
  const root = new Map();
  const ctx: ValidateContext = {
    bindings: root,
    globalBindings: root,
    functions: new Map(),
    structs: new Map(),
    namespaces: new Map(),
    objects: new Map(),
  };
  const result = validateProgram(program, ctx);
  if (!result.ok) {
    return result;
  }
  return { ok: true, value: program };
}

/**
 * Validates an expression, resolving every name it contains and inferring its type.
 *
 * @param expr - The expression to validate.
 * @param ctx - The validation context: current-scope bindings, the root table for `global.this`, and the function/struct tables.
 * @returns The inferred type on success, or the first validate diagnostic found.
 * @purpose Walks the AST without computing values, checking references, assignment targets, and type rules.
 */
export function validateExpression(
  expr: Expression,
  ctx: ValidateContext,
): Result<TuffType, TuffError> {
  const { bindings, globalBindings, functions, structs } = ctx;
  if (expr.kind === "int") {
    // A suffixed literal carries its width; a plain literal is plain int.
    return {
      ok: true,
      value: expr.width ? typeNameToTuffType[expr.width] : "int",
    };
  }
  if (expr.kind === "bool") {
    return { ok: true, value: "bool" };
  }
  if (expr.kind === "var") {
    // A 'global.this.name' read resolves against the top-level table only,
    // ignoring any inner binding that shadows the name.
    const bound = (expr.global ? globalBindings : bindings).get(expr.name);
    if (bound === undefined) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `undefined variable '${expr.name}'`,
          position: expr.position,
          hint: expr.global
            ? "declare it at the top level with 'let name = value' before using it"
            : "declare it with 'let name = value' before using it",
        },
      };
    }
    return { ok: true, value: bound.type };
  }
  if (expr.kind === "qualified") {
    return validateQualifiedRef(expr, ctx);
  }
  if (expr.kind === "scope") {
    // A bare 'this' snapshots the bindings in scope at this point; the type
    // carries a frozen copy so later declarations cannot grow the stored
    // snapshot and diverge from what the evaluator captured. A bare
    // 'global.this' snapshots only the top-level bindings.
    if (expr.objectName !== undefined) {
      // 'Name::this' names the object itself (an instance of Name); it is
      // valid only inside that object's own methods.
      if (ctx.currentObject !== expr.objectName) {
        return {
          ok: false,
          error: {
            kind: "validate",
            message: `'${expr.objectName}::this' is only valid inside ${expr.objectName}'s own methods`,
            position: expr.position,
            hint: "use 'Name::this' only within a method declared in object Name",
          },
        };
      }
      return { ok: true, value: { kind: "object", name: expr.objectName } };
    }
    // A bare 'this' in an object's own method body names the object itself,
    // not a scope snapshot; a nested function inside the method snapshots as usual.
    if (ctx.inObjectMethodBody === true && ctx.currentObject !== undefined) {
      return { ok: true, value: { kind: "object", name: ctx.currentObject } };
    }
    if (expr.fnName !== undefined) {
      // 'NAME.this' snapshots the running frame of the named function; its
      // contents (parameters plus locals declared so far) are unknown
      // statically, so the type is open-ended and field reads resolve at
      // runtime. The name must be a known function.
      if (!functions.has(expr.fnName)) {
        return {
          ok: false,
          error: {
            kind: "validate",
            message: `undefined function '${expr.fnName}'`,
            position: expr.position,
            hint: "name a function defined with 'fn' before using 'NAME.this'",
          },
        };
      }
      return { ok: true, value: { kind: "fn_scope", fnName: expr.fnName } };
    }
    return expr.global
      ? { ok: true, value: { kind: "global_scope", bindings: new Map(globalBindings) } }
      : { ok: true, value: { kind: "scope", bindings: new Map(bindings) } };
  }
  if (expr.kind === "call") {
    // A non-bare callee (a field read, index, or prior call) is validated as
    // an expression. When it reads a name out of a function-scope snapshot,
    // the called function's signature is known, so the usual argument and
    // return checks apply; any other callee has unknown parameters, so its
    // arguments are accepted here and checked at runtime.
    if (expr.callee.kind === "qualified") {
      return validateQualifiedCall(
        expr.callee,
        expr.args,
        expr.position,
        ctx,
        validateExpression,
      );
    }
    if (expr.callee.kind !== "var") {
      const calleeType = validateExpression(expr.callee, ctx);
      if (!calleeType.ok) {
        return calleeType;
      }
      // A field read on a function-scope snapshot collapses to 'int' in the
      // field case, so recover the receiver's type from the field's target to
      // find the called function's signature.
      let methodSignature: FunctionSignature | undefined;
      let methodName = "";
      if (expr.callee.kind === "field") {
        methodName = expr.callee.field;
        const receiver = validateExpression(expr.callee.target, ctx);
        if (receiver.ok && isFnScopeType(receiver.value)) {
          methodSignature = functions.get(methodName);
        }
      }
      // A 'Name::method' callee resolves through the object table; a method
      // member carries its parameters, so the usual argument checks apply.
      if (expr.callee.kind === "member") {
        methodName = expr.callee.member;
        const receiver = validateExpression(expr.callee.target, ctx);
        if (!receiver.ok) {
          return receiver;
        }
        if (isObjectType(receiver.value)) {
          const member = ctx.objects.get(receiver.value.name)?.get(methodName);
          if (member?.params !== undefined) {
            methodSignature = { params: member.params, returnType: member.type };
          }
        }
      }
      if (methodSignature === undefined) {
        for (const arg of expr.args) {
          const argResult = validateExpression(arg, ctx);
          if (!argResult.ok) {
            return argResult;
          }
        }
        return { ok: true, value: "int" };
      }
      if (expr.args.length !== methodSignature.params.length) {
        return {
          ok: false,
          error: {
            kind: "validate",
            message: `${methodName} takes ${methodSignature.params.length} argument${methodSignature.params.length === 1 ? "" : "s"}, got ${expr.args.length}`,
            position: expr.position,
            hint: "pass one argument per parameter",
          },
        };
      }
      for (let i = 0; i < expr.args.length; i += 1) {
        const arg = validateExpression(
          expr.args[i]!,
          ctx
        );
        if (!arg.ok) {
          return arg;
        }
        if (!typesSatisfy(arg.value, methodSignature.params[i]!)) {
          return typeMismatch(
            arg.value,
            methodSignature.params[i]!,
            expr.args[i]!.position,
            "function argument",
          );
        }
      }
      return { ok: true, value: methodSignature.returnType };
    }
    const signature = functions.get(expr.callee.name);
    if (signature === undefined) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `undefined function '${expr.callee.name}'`,
          position: expr.position,
          hint: "define it with 'fn name(...) : Type => ...' before calling it",
        },
      };
    }
    if (expr.args.length !== signature.params.length) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `${expr.callee.name} takes ${signature.params.length} argument${signature.params.length === 1 ? "" : "s"}, got ${expr.args.length}`,
          position: expr.position,
          hint: "pass one argument per parameter",
        },
      };
    }
    for (let i = 0; i < expr.args.length; i += 1) {
      const arg = validateExpression(
        expr.args[i]!,
        ctx
      );
      if (!arg.ok) {
        return arg;
      }
      // An argument must satisfy its parameter's type, so a suffixed literal
      // may stand in for a plain Int parameter but not the reverse.
      if (!typesSatisfy(arg.value, signature.params[i]!)) {
        return typeMismatch(
          arg.value,
          signature.params[i]!,
          expr.args[i]!.position,
          "function argument",
        );
      }
    }
    return { ok: true, value: signature.returnType };
  }
  if (expr.kind === "assign") {
    const value = validateExpression(
      expr.value,
      ctx
    );
    if (!value.ok) {
      return value;
    }
    // A 'global.this.name = v' write rebinds the top-level variable, so the
    // defined-and-mutable rule applies to the root table.
    return checkAssignmentTarget(
      expr.target.name,
      expr.position,
      value.value,
      expr.target.global ? globalBindings : bindings,
    );
  }
  if (expr.kind === "array_literal") {
    // All elements must share one primitive type; that type is the array's
    // element type. Array-typed elements are rejected so the evaluator never
    // has to hold a non-number inside an array.
    let elementType: TuffType | null = null;
    for (const element of expr.elements) {
      const validated = validateExpression(
        element,
        ctx
      );
      if (!validated.ok) {
        return validated;
      }
      if (isArrayType(validated.value)) {
        return {
          ok: false,
          error: {
            kind: "validate",
            message: "array elements cannot be arrays",
            position: element.position,
            hint: "use only integers or booleans as array elements",
          },
        };
      }
      if (elementType === null) {
        elementType = validated.value;
      } else if (!typesEqual(validated.value, elementType)) {
        return typeMismatch(
          validated.value,
          elementType,
          element.position,
          "array element",
        );
      }
    }
    return {
      ok: true,
      value: { kind: "array", element: elementType ?? "int" },
    };
  }
  if (expr.kind === "index") {
    const target = validateExpression(
      expr.target,
      ctx
    );
    if (!target.ok) {
      return target;
    }
    if (!isArrayType(target.value)) {
      return typeMismatch(
        target.value,
        { kind: "array", element: "int" },
        expr.position,
        "index target",
      );
    }
    const index = validateExpression(expr.index, ctx);
    if (!index.ok) {
      return index;
    }
    if (!isIntType(index.value)) {
      return typeMismatch(index.value, "int", expr.position, "index");
    }
    return { ok: true, value: target.value.element };
  }
  if (expr.kind === "struct_literal") {
    // A namespaced literal ('Foo::Point { ... }') looks up its struct under
    // the joined key the namespace registered it with.
    const structKey =
      expr.path !== undefined ? joinPath([...expr.path, expr.name]) : expr.name;
    const definition = structs.get(structKey);
    if (definition === undefined) {
      return structError(
        `undefined struct '${structKey}'`,
        expr.position,
        "define it with 'struct Name { ... }' before using it",
      );
    }
    // Every field must appear exactly once, in any order, satisfying its type.
    const seen = new Set<string>();
    for (const field of expr.fields) {
      const fieldType = definition.fields.get(field.name);
      if (fieldType === undefined) {
        return structError(
          `struct '${expr.name}' has no field '${field.name}'`,
          field.position,
          `name one of ${expr.name}'s fields: ${[...definition.fields.keys()].join(", ")}`,
        );
      }
      if (seen.has(field.name)) {
        return structError(
          `duplicate field '${field.name}' in a ${expr.name} literal`,
          field.position,
          "give each field exactly one value",
        );
      }
      seen.add(field.name);
      const value = validateExpression(
        field.value,
        ctx
      );
      if (!value.ok) {
        return value;
      }
      if (!typesSatisfy(value.value, fieldType)) {
        return typeMismatch(
          value.value,
          fieldType,
          field.position,
          "struct field",
        );
      }
    }
    for (const fieldName of definition.fields.keys()) {
      if (!seen.has(fieldName)) {
        return structError(
          `missing field '${fieldName}' in a ${expr.name} literal`,
          expr.position,
          `give every field of ${expr.name} a value`,
        );
      }
    }
    return { ok: true, value: { kind: "struct", name: structKey } };
  }
  if (expr.kind === "member") {
    // 'Name::member' reads a field or method off an object value; the target
    // must be an object, and the member resolves through the object table.
    const target = validateExpression(expr.target, ctx);
    if (!target.ok) {
      return target;
    }
    if (!isObjectType(target.value)) {
      return structError(
        `cannot read a member from ${formatType(target.value)}`,
        expr.position,
        "only object values have members",
      );
    }
    const members = ctx.objects.get(target.value.name);
    const member = members?.get(expr.member);
    if (member === undefined) {
      return structError(
        `object '${target.value.name}' has no member '${expr.member}'`,
        expr.position,
        `name one of ${target.value.name}'s members: ${members ? [...members.keys()].join(", ") : ""}`,
      );
    }
    return { ok: true, value: member.type };
  }
  if (expr.kind === "field") {
    const target = validateExpression(
      expr.target,
      ctx
    );
    if (!target.ok) {
      return target;
    }
    if (isFnScopeType(target.value)) {
      // A 'NAME.this' snapshot's members are the named function's live frame
      // (parameters plus locals declared so far), which is unknown statically;
      // the read is accepted here and resolved against the running frame by
      // the evaluator, which reports a missing name.
      return { ok: true, value: "int" };
    }
    if (isScopeType(target.value) || isGlobalScopeType(target.value)) {
      // A snapshot's members are the bindings that were in scope when it was
      // taken, so a field reads back the binding's type from the table the
      // snapshot captured — not the surrounding scope where the read happens.
      // A 'global.this' snapshot captured only the top-level bindings.
      const bound = target.value.bindings.get(expr.field);
      if (bound === undefined) {
        return structError(
          `no variable '${expr.field}' in scope`,
          expr.position,
          "name a variable declared before the 'this' snapshot",
        );
      }
      return { ok: true, value: bound.type };
    }
    if (!isStructType(target.value)) {
      return structError(
        `cannot read a field from ${formatType(target.value)}`,
        expr.position,
        "only struct values have fields",
      );
    }
    const definition = structs.get(target.value.name);
    const fieldType = definition?.fields.get(expr.field);
    if (fieldType === undefined) {
      return structError(
        `struct '${target.value.name}' has no field '${expr.field}'`,
        expr.position,
        `name one of ${target.value.name}'s fields: ${definition ? [...definition.fields.keys()].join(", ") : ""}`,
      );
    }
    return { ok: true, value: fieldType };
  }
  if (expr.kind === "block") {
    const body = validateProgram(
      { statements: expr.statements, tail: expr.tail },
      ctx
    );
    if (!body.ok) {
      return body;
    }
    if (body.value === undefined) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: "empty program has no value",
          position: 0,
          hint: "add an expression after the statements",
        },
      };
    }
    return { ok: true, value: body.value };
  }
  if (expr.kind === "unary") {
    const operand = validateExpression(
      expr.operand,
      ctx
    );
    if (!operand.ok) {
      return operand;
    }
    if (expr.op === "!") {
      if (operand.value !== "bool") {
        return typeMismatch(operand.value, "bool", expr.position, "!");
      }
      return { ok: true, value: "bool" };
    }
    if (!isIntType(operand.value)) {
      return typeMismatch(operand.value, "int", expr.position);
    }
    // Negating an unsigned width would leave its range, so it is rejected.
    if (isUnsignedInt(operand.value)) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `cannot negate ${formatType(operand.value)}`,
          position: expr.position,
          hint: "unsigned integers have no negative values",
        },
      };
    }
    return { ok: true, value: operand.value };
  }
  if (expr.kind === "comparison") {
    const left = validateExpression(expr.left, ctx);
    if (!left.ok) {
      return left;
    }
    const right = validateExpression(expr.right, ctx);
    if (!right.ok) {
      return right;
    }
    return checkComparison(expr.op, left.value, right.value, expr.position);
  }
  if (expr.kind === "type_check") {
    const operand = validateExpression(
      expr.operand,
      ctx
    );
    if (!operand.ok) {
      return operand;
    }
    // The check is resolved here, where types are known: evaluation only
    // reads this flag, so a boolean and an integer that share a numeric
    // value can still be told apart. The check passes when the operand's
    // type is any of the named types.
    // A named type matches when the operand's type satisfies it; this lets
    // `is Int` accept any fixed-width integer as a subtype of plain int.
    // A name that is not a primitive must name a struct in scope, matched
    // by identity; anything else is reported as an unknown type name.
    let resolved = false;
    for (const typeNameRef of expr.typeNames) {
      const typeName = typeNameRef.name;
      if (isTypeName(typeName)) {
        if (typesSatisfy(operand.value, typeNameToTuffType[typeName])) {
          resolved = true;
        }
        continue;
      }
      if (!structs.has(typeName)) {
        return structError(
          "expected a type name after 'is'",
          typeNameRef.position,
          "name the types being checked: 'Int' and/or 'Bool', separated by '|'",
        );
      }
      if (isStructType(operand.value) && operand.value.name === typeName) {
        resolved = true;
      }
    }
    expr.resolved = resolved;
    return { ok: true, value: "bool" };
  }
  if (expr.kind === "logical_or") {
    const left = validateExpression(expr.left, ctx);
    if (!left.ok) {
      return left;
    }
    if (left.value !== "bool") {
      return typeMismatch(left.value, "bool", expr.position);
    }
    const right = validateExpression(expr.right, ctx);
    if (!right.ok) {
      return right;
    }
    if (right.value !== "bool") {
      return typeMismatch(right.value, "bool", expr.position);
    }
    return { ok: true, value: "bool" };
  }
  if (expr.kind === "if") {
    const condition = validateExpression(
      expr.condition,
      ctx
    );
    if (!condition.ok) {
      return condition;
    }
    if (condition.value !== "bool") {
      return typeMismatch(
        condition.value,
        "bool",
        expr.position,
        "if condition",
      );
    }
    const thenBranch = validateExpression(
      expr.thenBranch,
      ctx
    );
    if (!thenBranch.ok) {
      return thenBranch;
    }
    if (expr.elseBranch === null) {
      // Unreachable: the parser only produces a missing else branch in
      // statement position, which the statement path handles separately.
      return {
        ok: false,
        error: {
          kind: "validate",
          message: "if-expression has no else branch",
          position: expr.position,
          hint: "add an 'else' branch: 'if (condition) then else other'",
        },
      };
    }
    const elseBranch = validateExpression(
      expr.elseBranch,
      ctx
    );
    if (!elseBranch.ok) {
      return elseBranch;
    }
    if (!typesEqual(thenBranch.value, elseBranch.value)) {
      return typeMismatch(
        elseBranch.value,
        thenBranch.value,
        expr.position,
        "if branch",
      );
    }
    return { ok: true, value: thenBranch.value };
  }
  if (expr.kind === "logical_and") {
    const left = validateExpression(expr.left, ctx);
    if (!left.ok) {
      return left;
    }
    if (left.value !== "bool") {
      return typeMismatch(left.value, "bool", expr.position, "&&");
    }
    const right = validateExpression(expr.right, ctx);
    if (!right.ok) {
      return right;
    }
    if (right.value !== "bool") {
      return typeMismatch(right.value, "bool", expr.position, "&&");
    }
    return { ok: true, value: "bool" };
  }
  if (expr.kind === "match") {
    const subject = validateExpression(
      expr.subject,
      ctx
    );
    if (!subject.ok) {
      return subject;
    }
    // Every pattern must name a value of the subject's type.
    for (const matchCase of expr.cases) {
      const pattern = matchCase.pattern;
      if (pattern.kind === "wildcard") {
        continue;
      }
      if (pattern.kind === "int") {
        // An int pattern matches only when its width equals the subject's.
        const patternType = pattern.width
          ? typeNameToTuffType[pattern.width]
          : "int";
        if (
          !isIntType(subject.value) ||
          !typesEqual(patternType, subject.value)
        ) {
          return typeMismatch(
            patternType,
            subject.value,
            pattern.position,
            "match pattern",
          );
        }
      }
      if (pattern.kind === "bool" && subject.value !== "bool") {
        return typeMismatch(
          "bool",
          subject.value,
          pattern.position,
          "match pattern",
        );
      }
    }
    // Exhaustiveness: a wildcard covers everything; otherwise every value of
    // the subject's type needs its own case.
    const hasWildcard = expr.cases.some(
      (matchCase) => matchCase.pattern.kind === "wildcard",
    );
    if (!hasWildcard && subject.value === "bool") {
      const seenTrue = expr.cases.some(
        (matchCase) =>
          matchCase.pattern.kind === "bool" && matchCase.pattern.value === true,
      );
      const seenFalse = expr.cases.some(
        (matchCase) =>
          matchCase.pattern.kind === "bool" &&
          matchCase.pattern.value === false,
      );
      if (!seenTrue || !seenFalse) {
        return {
          ok: false,
          error: {
            kind: "validate",
            message: "match is not exhaustive",
            position: expr.position,
            hint: "cover both 'true' and 'false', or add a '_' case",
          },
        };
      }
    }
    if (!hasWildcard && subject.value === "int") {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: "match is not exhaustive",
          position: expr.position,
          hint: "integer matches need a '_' case to cover every value",
        },
      };
    }
    // Every arm must yield the same type; that type is the match's type.
    let resultType: TuffType | null = null;
    for (const matchCase of expr.cases) {
      const body = validateExpression(
        matchCase.body,
        ctx
      );
      if (!body.ok) {
        return body;
      }
      if (resultType === null) {
        resultType = body.value;
      } else if (!typesEqual(body.value, resultType)) {
        return typeMismatch(
          body.value,
          resultType,
          matchCase.position,
          "match case",
        );
      }
    }
    return { ok: true, value: resultType ?? "int" };
  }
  const left = validateExpression(expr.left, ctx);
  if (!left.ok) {
    return left;
  }
  if (!isIntType(left.value)) {
    return typeMismatch(left.value, "int", expr.position);
  }
  const right = validateExpression(expr.right, ctx);
  if (!right.ok) {
    return right;
  }
  if (!isIntType(right.value)) {
    return typeMismatch(right.value, "int", expr.position);
  }
  const widened = widenInt(left.value, right.value);
  if (widened === null) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `no common type for ${formatType(left.value)} and ${formatType(right.value)}`,
        position: expr.position,
        hint: "these integer widths cannot be combined in arithmetic",
      },
    };
  }
  return { ok: true, value: widened };
}

